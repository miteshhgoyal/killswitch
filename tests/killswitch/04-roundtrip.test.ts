/** 4. Kill -> Restore round trip for all 3 modes returns target collections identical by _id and checksum. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { backfillExtraction } from "../../src/lib/killswitch/backfill";
import { MODES } from "../../src/lib/killswitch/config";
import { RAW_READ } from "../../src/lib/killswitch/context";
import { Checksum } from "../../src/lib/killswitch/hash";
import { snapshotCollections, TARGET_COLLECTIONS } from "./support/fixtures";
import { ALL_LINKS, ids, kill, restore } from "./support/flows";
import { setup, type TestEnv } from "./support/harness";

async function checksums(env: TestEnv): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of TARGET_COLLECTIONS) {
    const ck = new Checksum();
    for (const d of await env.crm.collection(c).find({}, RAW_READ).toArray()) ck.add(d);
    out[c] = `${ck.count}:${ck.hex}`;
  }
  return out;
}

describe("kill -> restore round trip", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  for (const mode of MODES) {
    it(`${mode} (fixed policy: human-touched included, calls/messages deleted except member-shared)`, async () => {
      env = await setup();
      const before = await checksums(env);
      const beforeBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);

      const k = await kill(env, mode, ALL_LINKS);
      assert.equal(k.state, "DONE", k.error ?? "");
      for (const l of ALL_LINKS) {
        const link = await env.crm.collection("ks_links").findOne({ _id: l });
        assert.equal(link!.desiredState, "paused");
        assert.equal(link!.lock, null);
      }

      if (mode === "UNLINK_ONLY") {
        assert.deepEqual(await checksums(env), before, "mode 1 keeps data untouched");
      }

      if (mode === "UNLINK_MASK") {
        assert.equal(await env.crm.collection("social_leads").countDocuments({ ksHidden: { $exists: true } }), 6);
        assert.equal(await env.crm.collection("telegramidentities").countDocuments({ ksHidden: { $exists: true } }), 1);
        assert.equal(await env.crm.collection("raw_queries").countDocuments({ ksHidden: { $exists: true } }), 1);
        assert.equal(await env.crm.collection("calllogs").countDocuments({ "ksHidden.runId": k._id, fromOldCrm: true }), 0);
        // Member-shared call, telegram message, and telegram identity must NOT be hidden.
        for (const [coll, list] of Object.entries(env.fx.neverTouch)) {
          if (["calllogs", "telegrammessages", "telegramidentities"].includes(coll)) {
            assert.equal(
              await env.crm.collection(coll).countDocuments({ _id: { $in: list }, ksHidden: { $exists: true } }),
              0,
              `${coll} member-shared/protected rows must not be hidden`
            );
          }
        }
      }

      if (mode === "UNLINK_BACKUP_DELETE") {
        const remainingF2 = await ids(env, "social_leads", { externalId: { $exists: true } });
        assert.equal(remainingF2.length, 0);
        const tomb = await env.crm.collection("ks_tombstones").countDocuments({ runId: k._id });
        assert.ok(tomb > 0);
        const metaCalls = await env.crm.collection("calllogs").countDocuments({ leadSource: "meta_ads_lead", fromOldCrm: { $ne: true }, isSeed: { $ne: true } });
        assert.equal(metaCalls, 0);
        // Non-member children deleted; member-shared call/message/identity still present.
        assert.equal(await env.crm.collection("telegramidentities").countDocuments({ _id: { $in: env.fx.ids.tgIdentity } }), 0);
        assert.equal(await env.crm.collection("raw_queries").countDocuments({ _id: { $in: env.fx.ids.rawQuery } }), 0);
        for (const [coll, list] of Object.entries(env.fx.neverTouch)) {
          if (["calllogs", "telegrammessages", "telegramidentities"].includes(coll)) {
            assert.equal(
              await env.crm.collection(coll).countDocuments({ _id: { $in: list } }),
              list.length,
              `${coll} member-shared/protected rows must stay present`
            );
          }
        }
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

  it("backfillExtraction pulls leads captured while paused, without duplicates", async () => {
    env = await setup();
    const k = await kill(env, "UNLINK_ONLY", ["crm.leads_capture_extraction"]);
    env.clock.advance(2 * 3_600_000); // leads were captured during the pause
    const bf = await backfillExtraction(env.ctx, k._id, new Date(k.pausedAt!));
    assert.equal(bf.inserted, env.fx.pausedSourceLeadIds.length);
    for (const s of env.fx.pausedSourceLeadIds) assert.equal(await env.crm.collection("extracted_leads").countDocuments({ sourceLeadId: s }), 1);
  });
});
