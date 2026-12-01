/** 4. Kill -> Restore round trip for all 3 modes returns target collections identical by _id and checksum. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Checksum } from "../../src/lib/killswitch/hash";
import { RAW_READ } from "../../src/lib/killswitch/context";
import { setup, type TestEnv } from "./support/harness";
import { snapshotCollections, TARGET_COLLECTIONS } from "./support/fixtures";
import { ALL_LINKS, ids, kill, restore } from "./support/flows";

async function checksums(env: TestEnv): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of TARGET_COLLECTIONS) {
    const ck = new Checksum();
    for (const d of await env.crm.collection(c).find({}, RAW_READ).toArray()) ck.add(d);
    out[c] = `${ck.count}:${ck.hex}`;
  }
  return out;
}

const CASES = [
  { mode: "UNLINK_ONLY", options: {} },
  { mode: "UNLINK_MASK", options: { callsPolicy: "KEEP_HIDDEN", humanTouchedPolicy: "EXCLUDE" } },
  { mode: "UNLINK_MASK", options: { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" } },
  { mode: "UNLINK_BACKUP_DELETE", options: { callsPolicy: "KEEP_HIDDEN", humanTouchedPolicy: "EXCLUDE" } },
  { mode: "UNLINK_BACKUP_DELETE", options: { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" } },
] as const;

describe("kill -> restore round trip", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  for (const c of CASES) {
    it(`${c.mode} ${JSON.stringify(c.options)}`, async () => {
      env = await setup();
      const before = await checksums(env);
      const beforeBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);

      const k = await kill(env, c.mode, ALL_LINKS, c.options as any);
      assert.equal(k.state, "DONE", k.error ?? "");
      for (const l of ALL_LINKS) {
        const link = await env.crm.collection("ks_links").findOne({ _id: l });
        assert.equal(link!.desiredState, "paused");
        assert.equal(link!.lock, null);
      }
      if (c.mode === "UNLINK_ONLY") assert.deepEqual(await checksums(env), before, "mode 1 keeps data untouched");
      if (c.mode === "UNLINK_MASK") {
        assert.equal(await env.crm.collection("social_leads").countDocuments({ ksHidden: { $exists: true } }), c.options.humanTouchedPolicy === "EXCLUDE" ? 4 : 6);
        assert.equal(await env.crm.collection("calllogs").countDocuments({ "ksHidden.runId": k._id, fromOldCrm: true }), 0);
      }
      if (c.mode === "UNLINK_BACKUP_DELETE") {
        const remainingF2 = await ids(env, "social_leads", { externalId: { $exists: true } });
        assert.equal(remainingF2.length, c.options.humanTouchedPolicy === "EXCLUDE" ? 2 : 0);
        const tomb = await env.crm.collection("ks_tombstones").countDocuments({ runId: k._id });
        assert.ok(tomb > 0);
        const calls = await env.crm.collection("calllogs").countDocuments({ leadSource: "meta_ads_lead", fromOldCrm: { $ne: true }, isSeed: { $ne: true } });
        assert.equal(calls, c.options.callsPolicy === "KEEP_HIDDEN" ? 2 : 0, "kept-hidden calls stay; DELETE_WITH_LEADS removes them");
      }

      const r = await restore(env, k._id);
      assert.equal(r.state, "DONE", r.error ?? "");
      assert.equal(r.conflicts.length, 0);
      assert.deepEqual(await checksums(env), before, "target collections identical by checksum");
      const afterBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      for (const coll of TARGET_COLLECTIONS) {
        assert.deepEqual([...afterBytes[coll].keys()].sort(), [...beforeBytes[coll].keys()].sort(), `${coll} _ids`);
        for (const [id, b] of beforeBytes[coll]) assert.equal(afterBytes[coll].get(id), b, `${coll} ${id} bytes`);
      }
      assert.equal(await env.crm.collection("ks_tombstones").countDocuments({ runId: k._id }), 0);
      for (const l of ALL_LINKS) {
        const link = await env.crm.collection("ks_links").findOne({ _id: l });
        assert.equal(link!.desiredState, "active");
        assert.equal(link!.lock, null);
      }
    });
  }

  it("restore with autoBackfillExtraction pulls leads captured while paused, without duplicates", async () => {
    env = await setup();
    const k = await kill(env, "UNLINK_ONLY", ["crm.leads_capture_extraction"]);
    env.clock.advance(2 * 3_600_000); // leads were captured during the pause
    const r = await restore(env, k._id, { autoBackfillExtraction: true });
    assert.equal(r.state, "DONE", r.error ?? "");
    for (const s of env.fx.pausedSourceLeadIds) assert.equal(await env.crm.collection("extracted_leads").countDocuments({ sourceLeadId: s }), 1);
  });
});
