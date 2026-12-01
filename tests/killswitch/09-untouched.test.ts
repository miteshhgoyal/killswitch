/** 9. AppX / 50crclub data and every source DB are unchanged after a full kill + restore. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { setup, type TestEnv } from "./support/harness";
import { NATIVE_COLLECTIONS, snapshotCollections } from "./support/fixtures";
import { ALL_LINKS, kill, restore } from "./support/flows";

describe("never-touch data", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  for (const mode of ["UNLINK_MASK", "UNLINK_BACKUP_DELETE"] as const) {
    it(`${mode}: native collections, protected rows and source DBs are byte-identical`, async () => {
      env = await setup();
      const native = await snapshotCollections(env.crm, NATIVE_COLLECTIONS);
      const lc = await snapshotCollections(env.leadsCapture, ["leads"]);
      const sl = await snapshotCollections(env.socialLeads, ["leads"]);
      const protectedBefore: Record<string, Map<string, string>> = {};
      const all = await snapshotCollections(env.crm, Object.keys(env.fx.neverTouch));
      for (const [coll, list] of Object.entries(env.fx.neverTouch)) {
        protectedBefore[coll] = new Map(list.map((id) => [String(id), all[coll].get(String(id))!]));
      }

      const k = await kill(env, mode, ALL_LINKS, { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" });
      assert.equal(k.state, "DONE", k.error ?? "");
      const mid = await snapshotCollections(env.crm, Object.keys(env.fx.neverTouch));
      for (const [coll, m] of Object.entries(protectedBefore)) for (const [id, b] of m) assert.equal(mid[coll].get(id), b, `${coll} ${id} untouched during kill`);

      const r = await restore(env, k._id);
      assert.equal(r.state, "DONE", r.error ?? "");

      assert.deepEqual(await snapshotCollections(env.crm, NATIVE_COLLECTIONS), native);
      assert.deepEqual(await snapshotCollections(env.leadsCapture, ["leads"]), lc);
      assert.deepEqual(await snapshotCollections(env.socialLeads, ["leads"]), sl);
      assert.equal(env.sourceWrites(), 0, "no write ever reached a source DB");
      const after = await snapshotCollections(env.crm, Object.keys(env.fx.neverTouch));
      for (const [coll, m] of Object.entries(protectedBefore)) for (const [id, b] of m) assert.equal(after[coll].get(id), b, `${coll} ${id}`);
      // AppX / 50crclub settings untouched
      const ds = await env.crm.collection("settings").findOne({ key: "member_data_source" });
      assert.equal(ds!.value, "club50");
    });
  }
});
