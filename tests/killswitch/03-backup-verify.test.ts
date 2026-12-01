/** 3. Backup/verify: a corrupted or mutated backup blocks deletion. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { backupCollectionName } from "../../src/lib/killswitch/config";
import { getRun } from "../../src/lib/killswitch/runs";
import { setup, type TestEnv } from "./support/harness";
import { ids, startKill } from "./support/flows";

describe("backup verification gate", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  async function stopAfterBackup(): Promise<string> {
    env = await setup();
    env.faults.arm("after-advance:BACKING_UP");
    const run = await startKill(env, "UNLINK_BACKUP_DELETE", ["crm.ads_leads_pull"], { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" });
    // drain until the armed crash fires (the backup exists, nothing deleted yet)
    for (let i = 0; i < 50 && !env.faults.hits.length; i++) {
      try {
        const { tick } = await import("../../src/lib/killswitch/runner");
        const r = await tick(env.ctx);
        if (!r.claimed) env.clock.advance(20_000);
      } catch (e) {
        if ((e as Error).name !== "SimulatedCrash") throw e;
      }
    }
    assert.equal(env.faults.hits.length, 1);
    assert.equal((await getRun(env.ctx, run._id))!.state, "VERIFYING");
    return run._id;
  }

  it("corrupted backup document -> FAILED at VERIFYING, nothing deleted", async () => {
    const runId = await stopAfterBackup();
    const bk = env.backup.collection(backupCollectionName(runId, "social_leads"));
    const one = await bk.findOne({});
    await bk.updateOne({ _id: one!._id }, { $set: { name: "tampered" } });
    env.clock.advance(120_000);
    await env.drain();
    const run = (await getRun(env.ctx, runId))!;
    assert.equal(run.state, "FAILED");
    assert.equal(run.failedAtState, "VERIFYING");
    assert.match(run.error ?? "", /checksum/);
    assert.deepEqual(await ids(env, "social_leads", { externalId: { $exists: true } }), env.fx.ids.f2.map(String).sort());
    assert.equal((await env.crm.collection("calllogs").countDocuments({ leadSource: { $in: ["social_media", "social_ads_lead"] } })), 2);
    const link = await env.crm.collection("ks_links").findOne({ _id: "crm.ads_leads_pull" });
    assert.equal(link!.desiredState, "paused", "stays paused on failure");
  });

  it("missing backup document -> FAILED, nothing deleted", async () => {
    const runId = await stopAfterBackup();
    const bk = env.backup.collection(backupCollectionName(runId, "calllogs"));
    const one = await bk.findOne({});
    await bk.deleteMany({ _id: { $in: [one!._id] } });
    env.clock.advance(120_000);
    await env.drain();
    assert.equal((await getRun(env.ctx, runId))!.state, "FAILED");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 6);
  });

  it("live record mutated after the backup -> FAILED, nothing deleted", async () => {
    const runId = await stopAfterBackup();
    await env.crm.collection("social_leads").updateOne({ _id: env.fx.ids.f2[3] }, { $set: { crmNotes: "edited during kill" } });
    env.clock.advance(120_000);
    await env.drain();
    const run = (await getRun(env.ctx, runId))!;
    assert.equal(run.state, "FAILED");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 6);
  });
});
