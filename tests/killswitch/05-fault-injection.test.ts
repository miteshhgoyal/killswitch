/** 5. Fault injection: a crash after every step (and mid-batch) resumes with no duplicates or loss. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { backupCollectionName, KS_COLL } from "../../src/lib/killswitch/config";
import { getRun } from "../../src/lib/killswitch/runs";
import { KILL_STEPS, RESTORE_STEPS } from "../../src/lib/killswitch/types";
import { setup, type TestEnv } from "./support/harness";
import { snapshotCollections, TARGET_COLLECTIONS } from "./support/fixtures";
import { ALL_LINKS, kill, restore } from "./support/flows";

const OPTIONS = { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" } as const;

const KILL_POINTS = [
  ...KILL_STEPS.UNLINK_BACKUP_DELETE.flatMap((s) => [`before-advance:${s}`, `after-advance:${s}`]),
  "batch:PAUSING",
  "batch:SNAPSHOTTING",
  "batch:BACKING_UP",
  "batch:VERIFYING",
  "batch:DELETING",
  "batch:TOMBSTONING",
];
const RESTORE_POINTS = [
  ...RESTORE_STEPS.flatMap((s) => [`before-advance:${s}`, `after-advance:${s}`]),
  "batch:RESTORING_DATA",
  "batch:BACKFILLING",
  "batch:UNHIDING",
];

async function reference(): Promise<{ afterKill: Record<string, string[]>; tombstones: number }> {
  const env = await setup();
  const k = await kill(env, "UNLINK_BACKUP_DELETE", ALL_LINKS, OPTIONS);
  const snap = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
  const out: Record<string, string[]> = {};
  for (const c of TARGET_COLLECTIONS) out[c] = [...snap[c].keys()].sort();
  const tombstones = await env.crm.collection(KS_COLL.tombstones).countDocuments({ runId: k._id });
  await env.close();
  return { afterKill: out, tombstones };
}

describe("crash at every step resumes correctly", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());
  let ref: Awaited<ReturnType<typeof reference>> | null = null;

  for (const point of KILL_POINTS) {
    it(`kill (mode 3) crash at ${point}`, async () => {
      ref ??= await reference();
      env = await setup();
      const before = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      env.faults.arm(point);
      const k = await kill(env, "UNLINK_BACKUP_DELETE", ALL_LINKS, OPTIONS);
      assert.equal(k.state, "DONE", k.error ?? "");
      assert.deepEqual(env.faults.hits, [point], "the crash happened");
      const snap = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      for (const c of TARGET_COLLECTIONS) assert.deepEqual([...snap[c].keys()].sort(), ref.afterKill[c], `${c} after kill`);
      // no duplicate backup docs and exactly the deleted set backed up
      for (const c of TARGET_COLLECTIONS) {
        const deleted = [...before[c].keys()].filter((id) => !snap[c].has(id)).sort();
        const bk = await env.backup.collection(backupCollectionName(k._id, c)).find({}, { projection: { _id: 1 } }).toArray();
        assert.deepEqual(bk.map((d) => String(d._id)).sort(), deleted, `${c} backup == deleted set`);
      }
      assert.equal(await env.crm.collection(KS_COLL.tombstones).countDocuments({ runId: k._id }), ref.tombstones);
      // and the restore brings everything back byte for byte
      const r = await restore(env, k._id);
      assert.equal(r.state, "DONE", r.error ?? "");
      const back = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      for (const c of TARGET_COLLECTIONS) assert.deepEqual(back[c], before[c], `${c} restored`);
    });
  }

  for (const point of RESTORE_POINTS) {
    it(`restore crash at ${point}`, async () => {
      env = await setup();
      const before = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      const k = await kill(env, "UNLINK_BACKUP_DELETE", ALL_LINKS, OPTIONS);
      env.faults.arm(point);
      const r = await restore(env, k._id);
      assert.equal(r.state, "DONE", r.error ?? "");
      assert.deepEqual(env.faults.hits, [point]);
      const back = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      for (const c of TARGET_COLLECTIONS) assert.deepEqual(back[c], before[c], `${c} restored`);
      const syncRows = await env.crm.collection("social_lead_syncs").countDocuments({ ksRunId: r._id });
      assert.ok(syncRows <= 3, "backfill cursor rows not duplicated beyond retries");
      assert.equal((await getRun(env.ctx, k._id))!.restoredBy, r._id);
    });
  }

  it("mode 2 crash while hiding resumes without double flags", async () => {
    env = await setup();
    env.faults.arm("batch:ksHidden");
    const k = await kill(env, "UNLINK_MASK", ALL_LINKS, OPTIONS);
    assert.equal(k.state, "DONE", k.error ?? "");
    const hidden = await env.crm.collection("social_leads").countDocuments({ "ksHidden.runId": k._id });
    assert.equal(hidden, 6);
  });
});
