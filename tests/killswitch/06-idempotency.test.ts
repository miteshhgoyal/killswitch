/** 6. Double-click and two-worker idempotency. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { backupCollectionName, KS_COLL } from "../../src/lib/killswitch/config";
import { confirmRun, confirmationPhrase, getRun, requestKill, requestRestore } from "../../src/lib/killswitch/runs";
import { tick } from "../../src/lib/killswitch/runner";
import { setup, type TestEnv } from "./support/harness";
import { ALL_LINKS, kill } from "./support/flows";

describe("idempotency", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  it("double-click confirm creates one job and one run", async () => {
    env = await setup();
    const run = await requestKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", links: ["crm.ads_leads_pull"], options: { humanTouchedPolicy: "INCLUDE" }, by: "a" });
    const input = { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "a" };
    const [a, b] = await Promise.all([confirmRun(env.ctx, run._id, input), confirmRun(env.ctx, run._id, input)]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(await env.crm.collection(KS_COLL.jobs).countDocuments({}), 1);
    assert.equal(await env.crm.collection(KS_COLL.runs).countDocuments({}), 1);
  });

  it("a second kill on a locked link is refused", async () => {
    env = await setup();
    const r1 = await requestKill(env.ctx, { mode: "UNLINK_ONLY", links: ["crm.ads_leads_pull"], by: "a" });
    const r2 = await requestKill(env.ctx, { mode: "UNLINK_ONLY", links: ["crm.ads_leads_pull"], by: "a" });
    assert.equal((await confirmRun(env.ctx, r1._id, { phrase: confirmationPhrase(r1), by: "a" })).ok, true);
    const c2 = await confirmRun(env.ctx, r2._id, { phrase: confirmationPhrase(r2), by: "a" });
    assert.equal(c2.ok, false);
    assert.equal((c2 as any).code, "LINK_BUSY");
  });

  it("two workers ticking at once: one claims, result identical, no duplicates", async () => {
    env = await setup();
    const run = await requestKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", links: ALL_LINKS, options: { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" }, by: "a" });
    await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "a" });
    const w2 = env.newWorker("w2");
    for (let i = 0; i < 100; i++) {
      const [a, b] = await Promise.all([tick(env.ctx), tick(w2)]);
      assert.ok(!(a.claimed && b.claimed && a.claimed === b.claimed && a.result === b.result && a.result === "DONE"), "never both finish the same run");
      const r = (await getRun(env.ctx, run._id))!;
      if (r.state === "DONE") break;
      if (!a.claimed && !b.claimed) env.clock.advance(20_000);
    }
    const r = (await getRun(env.ctx, run._id))!;
    assert.equal(r.state, "DONE", r.error ?? "");
    const tomb = await env.crm.collection(KS_COLL.tombstones).find({ runId: run._id }).toArray();
    const keys = tomb.map((t) => `${t.linkId}|${t.collection}|${t.sourceKey}`);
    assert.equal(new Set(keys).size, keys.length, "no duplicate tombstones");
    const bk = await env.backup.collection(backupCollectionName(run._id, "social_leads")).countDocuments({});
    assert.equal(bk, 6);
  });

  it("restore is safe to click twice (same restore run returned)", async () => {
    env = await setup();
    const k = await kill(env, "UNLINK_ONLY", ["crm.ads_leads_pull"]);
    const a = await requestRestore(env.ctx, { sourceRunId: k._id, by: "a" });
    const b = await requestRestore(env.ctx, { sourceRunId: k._id, by: "a" });
    assert.equal(a._id, b._id);
    const input = { phrase: confirmationPhrase(a), by: "a" };
    const [c1, c2] = await Promise.all([confirmRun(env.ctx, a._id, input), confirmRun(env.ctx, a._id, input)]);
    assert.ok(c1.ok && c2.ok);
    await env.drain();
    assert.equal((await getRun(env.ctx, a._id))!.state, "DONE");
    await assert.rejects(requestRestore(env.ctx, { sourceRunId: k._id, by: "a" }), /already restored/);
  });
});
