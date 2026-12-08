/** 11. Simplified 2-click flow: applyKill/applyRestore, member-shared protection, API validation & auth. */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import mongoose from "mongoose";
import { ADMIN_COOKIE, signAdminToken } from "../../lib/admin-auth";
import { resetServerEnvCache } from "../../lib/env";
import { LINK_IDS, MODES } from "../../src/lib/killswitch/config";
import { RAW_READ } from "../../src/lib/killswitch/context";
import { Checksum } from "../../src/lib/killswitch/hash";
import { closeClients, getKsContext } from "../../src/lib/killswitch/mongo";
import { applyKill, applyRestore, getRun } from "../../src/lib/killswitch/runs";
import { tick } from "../../src/lib/killswitch/runner";
import { seedFixtures, snapshotCollections, TARGET_COLLECTIONS } from "./support/fixtures";
import { setup, TEST_DB, type TestEnv } from "./support/harness";

async function checksums(crm: TestEnv["crm"]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of TARGET_COLLECTIONS) {
    const ck = new Checksum();
    for (const d of await crm.collection(c).find({}, RAW_READ).toArray()) ck.add(d);
    out[c] = `${ck.count}:${ck.hex}`;
  }
  return out;
}

describe("applyKill and applyRestore", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  for (const mode of MODES) {
    it(`applyKill(${mode}) -> applyRestore round trip with no phrase/ack`, async () => {
      env = await setup();
      const before = await checksums(env.crm);
      const beforeBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);

      const k = await applyKill(env.ctx, { mode, by: "admin@test" });
      assert.equal(k.state, "CONFIRMED");
      assert.deepEqual(k.links, [...LINK_IDS]);
      assert.equal(k.options.callsPolicy, "DELETE_WITH_LEADS_EXCEPT_MEMBER_SHARED");
      assert.equal(k.options.humanTouchedPolicy, "INCLUDE");
      assert.equal(k.options.autoBackfillExtraction, false);

      await env.drain();
      const kDone = (await getRun(env.ctx, k._id))!;
      assert.equal(kDone.state, "DONE", kDone.error ?? "");

      if (mode === "UNLINK_MASK") {
        // Non-member leads & children hidden; member-shared call/message/identity untouched.
        assert.equal(await env.crm.collection("extracted_leads").countDocuments({ ksHidden: { $exists: true } }), 5);
        assert.equal(await env.crm.collection("calllogs").countDocuments({ _id: { $in: env.fx.neverTouch.calllogs }, ksHidden: { $exists: true } }), 0);
        assert.equal(await env.crm.collection("telegrammessages").countDocuments({ _id: { $in: env.fx.neverTouch.telegrammessages }, ksHidden: { $exists: true } }), 0);
        assert.equal(await env.crm.collection("telegramidentities").countDocuments({ _id: { $in: env.fx.neverTouch.telegramidentities }, ksHidden: { $exists: true } }), 0);
      }

      if (mode === "UNLINK_BACKUP_DELETE") {
        // Non-member leads & children deleted; member-shared call/message/identity still present.
        assert.equal(await env.crm.collection("extracted_leads").countDocuments({ fromOldCrm: { $ne: true }, isSeed: { $ne: true }, sourceLeadId: { $type: "string" } }), 0);
        assert.equal(await env.crm.collection("calllogs").countDocuments({ _id: { $in: env.fx.neverTouch.calllogs } }), env.fx.neverTouch.calllogs.length);
        assert.equal(await env.crm.collection("telegrammessages").countDocuments({ _id: { $in: env.fx.neverTouch.telegrammessages } }), env.fx.neverTouch.telegrammessages.length);
        assert.equal(await env.crm.collection("telegramidentities").countDocuments({ _id: { $in: env.fx.neverTouch.telegramidentities } }), env.fx.neverTouch.telegramidentities.length);
      }

      const r = await applyRestore(env.ctx, { sourceRunId: k._id, by: "admin@test" });
      assert.equal(r.state, "CONFIRMED");
      await env.drain();
      const rDone = (await getRun(env.ctx, r._id))!;
      assert.equal(rDone.state, "DONE", rDone.error ?? "");

      assert.deepEqual(await checksums(env.crm), before, "checksums identical after round trip");
      const afterBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
      for (const coll of TARGET_COLLECTIONS) {
        assert.deepEqual([...afterBytes[coll].keys()].sort(), [...beforeBytes[coll].keys()].sort(), `${coll} _ids`);
        for (const [id, b] of beforeBytes[coll]) assert.equal(afterBytes[coll].get(id), b, `${coll} ${id} bytes`);
      }
    });
  }

  it("refuses Mode 3 applyKill and applyRestore when KILLSWITCH_ALLOW_DESTRUCTIVE is false, changing nothing", async () => {
    env = await setup({ allowDestructive: false });
    await assert.rejects(applyKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", by: "admin@test" }), /KILLSWITCH_ALLOW_DESTRUCTIVE/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({}), 0);
    assert.equal(await env.crm.collection("ks_jobs").countDocuments({}), 0);

    // Mode 1 still works, then restore is refused when destructive flag is off.
    const k1 = await applyKill(env.ctx, { mode: "UNLINK_ONLY", by: "admin@test" });
    await env.drain();
    await assert.rejects(applyRestore(env.ctx, { sourceRunId: k1._id, by: "admin@test" }), /KILLSWITCH_ALLOW_DESTRUCTIVE/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({}), 1);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({ type: "RESTORE" }), 0);
  });

  it("refuses Mode 3 applyKill and applyRestore on same-cluster backup, changing nothing", async () => {
    env = await setup({ backupSeparateError: "BACKUP_MONGODB_URI resolves to the same cluster as SALES_CRM_MONGODB_URI; refusing" });
    await assert.rejects(applyKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", by: "admin@test" }), /same cluster/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({}), 0);

    const k1 = await applyKill(env.ctx, { mode: "UNLINK_ONLY", by: "admin@test" });
    await env.drain();
    await assert.rejects(applyRestore(env.ctx, { sourceRunId: k1._id, by: "admin@test" }), /same cluster/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({ type: "RESTORE" }), 0);
  });

  it("refuses Mode 3 applyKill and applyRestore on unhealthy backup DB, changing nothing", async () => {
    env = await setup();
    const origCmd = env.backup.command.bind(env.backup);
    // 1. Backup ping fails
    env.backup.command = async () => {
      throw new Error("backup unreachable");
    };
    await assert.rejects(applyKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", by: "admin@test" }), /unreachable|unhealthy/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({}), 0);

    // 2. Backup dbStats missing fs sizes (unknown free space)
    env.backup.command = async (cmd) => {
      if (cmd.ping) return { ok: 1 };
      if (cmd.dbStats) return { db: "backup_killswitch_test" };
      return origCmd(cmd);
    };
    await assert.rejects(applyKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", by: "admin@test" }), /free space unknown/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({}), 0);
    assert.equal(await env.crm.collection("ks_jobs").countDocuments({}), 0);

    // 3. Complete a Mode 3 kill with healthy backup, then fail backup ping on applyRestore
    env.backup.command = origCmd;
    const k3 = await applyKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", by: "admin@test" });
    await env.drain();
    env.backup.command = async () => {
      throw new Error("backup down");
    };
    await assert.rejects(applyRestore(env.ctx, { sourceRunId: k3._id, by: "admin@test" }), /unreachable|unhealthy/);
    assert.equal(await env.crm.collection("ks_runs").countDocuments({ type: "RESTORE" }), 0);
  });

  it("escalating Mode 1 -> Mode 2 -> Mode 3 without restoring, then one-click applyRestore restores all byte-for-byte", async () => {
    env = await setup();
    const before = await checksums(env.crm);
    const beforeBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);

    // 1. Mode 1 (Unlink only)
    const k1 = await applyKill(env.ctx, { mode: "UNLINK_ONLY", by: "admin@test" });
    await env.drain();
    assert.equal((await getRun(env.ctx, k1._id))?.state, "DONE");

    // Re-applying Mode 1 or lower is refused until restored
    await assert.rejects(applyKill(env.ctx, { mode: "UNLINK_ONLY", by: "admin@test" }), /already active/);

    // 2. Escalate to Mode 2 (Unlink + hide) without restoring Mode 1
    const k2 = await applyKill(env.ctx, { mode: "UNLINK_MASK", by: "admin@test" });
    await env.drain();
    assert.equal((await getRun(env.ctx, k2._id))?.state, "DONE");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ "ksHidden.runId": k2._id }), 6);

    // 3. Escalate to Mode 3 (Unlink + backup + delete) without restoring Mode 1 or Mode 2
    const k3 = await applyKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", by: "admin@test" });
    await env.drain();
    assert.equal((await getRun(env.ctx, k3._id))?.state, "DONE");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 0);

    // 4. One-click Restore All (no sourceRunId): restores Mode 3 data, clears tombstones, strips Mode 2 ksHidden, marks all 3 restored
    const r = await applyRestore(env.ctx, { by: "admin@test" });
    await env.drain();
    const rDone = (await getRun(env.ctx, r._id))!;
    assert.equal(rDone.state, "DONE", rDone.error ?? "");
    assert.deepEqual(rDone.sourceRunIds, [k1._id, k2._id, k3._id]);

    for (const id of [k1._id, k2._id, k3._id]) {
      assert.equal((await getRun(env.ctx, id))?.restoredBy, r._id);
    }
    assert.equal(await env.crm.collection("ks_tombstones").countDocuments({}), 0);
    assert.equal(await env.crm.collection("social_leads").countDocuments({ ksHidden: { $exists: true } }), 0);
    assert.deepEqual(await checksums(env.crm), before, "all target collections identical by checksum after multi-kill restore");
    const afterBytes = await snapshotCollections(env.crm, TARGET_COLLECTIONS);
    for (const coll of TARGET_COLLECTIONS) {
      assert.deepEqual([...afterBytes[coll].keys()].sort(), [...beforeBytes[coll].keys()].sort(), `${coll} _ids`);
      for (const [id, b] of beforeBytes[coll]) assert.equal(afterBytes[coll].get(id), b, `${coll} ${id} bytes`);
    }
    for (const l of LINK_IDS) {
      const link = await env.crm.collection("ks_links").findOne({ _id: l });
      assert.equal(link!.desiredState, "active");
      assert.equal(link!.lock, null);
    }
  });
});

describe("simplified killswitch API routes", () => {
  const prevEnv: Record<string, string | undefined> = {};
  let crmSrv: any;
  let bkSrv: any;
  let srcSrv: any;
  let cookieHeader = "";

  async function reqJson<P = Record<string, never>>(
    mod: { POST: (req: Request, routeCtx?: { params?: Promise<P> }) => Promise<Response> },
    body: unknown,
    params?: P
  ) {
    const req = new Request("https://ks.example.test/api/admin/killswitch/test", {
      method: "POST",
      headers: {
        origin: "https://ks.example.test",
        "content-type": "application/json",
        cookie: cookieHeader,
      },
      body: JSON.stringify(body),
    });
    const res: Response = await mod.POST(req, params ? { params: Promise.resolve(params) } : undefined);
    const data = await res.json();
    return { status: res.status, data };
  }

  before(async () => {
    for (const k of [
      "NODE_ENV",
      "SALES_CRM_MONGODB_URI",
      "LEADS_CAPTURE_MONGODB_URI",
      "SOCIAL_LEADS_MONGODB_URI",
      "BACKUP_MONGODB_URI",
      "ADMIN_EMAIL",
      "ADMIN_PASSWORD",
      "SESSION_SECRET",
      "NEXT_PUBLIC_SITE_URL",
      "KILLSWITCH_ALLOW_DESTRUCTIVE",
    ]) {
      prevEnv[k] = process.env[k];
    }

    const mms = await import("mongodb-memory-server");
    crmSrv = await mms.MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
    bkSrv = await mms.MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
    srcSrv = await mms.MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });

    const withDb = (uri: string, db: string) => {
      const clean = uri.replace(/\/+$/, "");
      return `${clean}/${db}`;
    };

    Object.assign(process.env, {
      NODE_ENV: "test",
      SALES_CRM_MONGODB_URI: withDb(crmSrv.getUri(), TEST_DB.crm),
      LEADS_CAPTURE_MONGODB_URI: withDb(srcSrv.getUri(), TEST_DB.leadsCapture),
      SOCIAL_LEADS_MONGODB_URI: withDb(srcSrv.getUri(), TEST_DB.socialLeads),
      BACKUP_MONGODB_URI: withDb(bkSrv.getUri(), TEST_DB.backup),
      ADMIN_EMAIL: "admin@example.test",
      ADMIN_PASSWORD: "test-password",
      SESSION_SECRET: "x".repeat(40),
      NEXT_PUBLIC_SITE_URL: "https://ks.example.test",
      KILLSWITCH_ALLOW_DESTRUCTIVE: "true",
    });

    resetServerEnvCache();
    await closeClients();
    (globalThis as any)._ksIndexes = null;

    const ctx = await getKsContext("api-test");
    await seedFixtures(ctx, new Date("2026-12-01T10:00:00.000Z"));
    const token = await signAdminToken({ email: "admin@example.test" });
    cookieHeader = `${ADMIN_COOKIE}=${token}`;
  });

  after(async () => {
    await closeClients();
    (globalThis as any)._ksIndexes = null;
    await Promise.all([crmSrv?.stop(), bkSrv?.stop(), srcSrv?.stop()]);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetServerEnvCache();
    await mongoose.disconnect().catch(() => {});
  });

  it("POST /api/admin/killswitch/runs rejects removed options (links, options, callsPolicy, humanTouchedPolicy, phrase, ackHumanTouched)", async () => {
    const runsRoute = await import("../../app/api/admin/killswitch/runs/route");
    for (const bad of [
      { mode: "UNLINK_ONLY", links: ["crm.ads_leads_pull"] },
      { mode: "UNLINK_ONLY", options: { callsPolicy: "KEEP_HIDDEN" } },
      { mode: "UNLINK_ONLY", callsPolicy: "KEEP_HIDDEN" },
      { mode: "UNLINK_ONLY", humanTouchedPolicy: "EXCLUDE" },
      { mode: "UNLINK_ONLY", autoBackfillExtraction: true },
      { mode: "UNLINK_ONLY", phrase: "KILL ABC123" },
      { mode: "UNLINK_ONLY", ackHumanTouched: true },
    ]) {
      const r = await reqJson(runsRoute, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.data.error, "BAD_OPTIONS");
    }
  });

  it("POST /api/admin/killswitch/restore rejects removed options", async () => {
    const restoreRoute = await import("../../app/api/admin/killswitch/restore/route");
    for (const bad of [
      { sourceRunId: "abc", options: { autoBackfillExtraction: true } },
      { sourceRunId: "abc", autoBackfillExtraction: true },
      { sourceRunId: "abc", callsPolicy: "KEEP_HIDDEN" },
      { sourceRunId: "abc", humanTouchedPolicy: "EXCLUDE" },
      { sourceRunId: "abc", links: ["crm.ads_leads_pull"] },
      { sourceRunId: "abc", phrase: "RESTORE ABC" },
    ]) {
      const r = await reqJson(restoreRoute, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.data.error, "BAD_OPTIONS");
    }
  });

  it("removed actions (confirm, dry-run) are 404 and action route rejects removed body fields", async () => {
    const actionRoute = await import("../../app/api/admin/killswitch/runs/[id]/[action]/route");
    const c = await reqJson(actionRoute, {}, { id: "ks1", action: "confirm" });
    assert.equal(c.status, 404);
    const d = await reqJson(actionRoute, {}, { id: "ks1", action: "dry-run" });
    assert.equal(d.status, 404);
    const bad = await reqJson(actionRoute, { phrase: "KILL X", ackHumanTouched: true }, { id: "ks1", action: "resume" });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, "BAD_OPTIONS");
  });

  it("supports preview (apply:false) and immediate apply (apply:true) for kill and restore", async () => {
    const runsRoute = await import("../../app/api/admin/killswitch/runs/route");
    const restoreRoute = await import("../../app/api/admin/killswitch/restore/route");
    const ctx = await getKsContext("api-test");

    // 1. Kill preview: read-only, creates no run doc.
    const prev = await reqJson(runsRoute, { mode: "UNLINK_MASK", apply: false });
    assert.equal(prev.status, 200);
    assert.equal(prev.data.ok, true);
    assert.equal(prev.data.dryRun.links.length, LINK_IDS.length);
    assert.equal(await ctx.crm.collection("ks_runs").countDocuments({}), 0);

    // 2. Kill apply: starts immediately across all links.
    const appKill = await reqJson(runsRoute, { mode: "UNLINK_ONLY", apply: true });
    assert.equal(appKill.status, 200);
    assert.equal(appKill.data.run.state, "CONFIRMED");
    assert.deepEqual(appKill.data.run.links, [...LINK_IDS]);

    let now = Date.now();
    const drain = async () => {
      const c = { ...ctx, now: () => new Date(now) };
      for (let i = 0; i < 100; i++) {
        const r = await tick(c);
        if (!r.claimed) {
          const next = await ctx.crm.collection("ks_jobs").find({ state: { $in: ["queued", "running"] } }).sort({ nextRunAt: 1 }).limit(1).toArray();
          if (!next.length) return;
          now = Math.max(now + 1, new Date(next[0].nextRunAt).getTime() + 1);
        }
      }
      throw new Error("drain: too many ticks");
    };

    // Advance past pause drain and finish kill.
    await drain();
    const finishedKill = await getRun(ctx, appKill.data.run.id);
    assert.equal(finishedKill?.state, "DONE");

    // 3. Restore all preview (without sourceRunId): read-only.
    const prevRest = await reqJson(restoreRoute, { apply: false });
    assert.equal(prevRest.status, 200);
    assert.equal(prevRest.data.ok, true);
    assert.equal(prevRest.data.restoreDryRun.sourceRunId, finishedKill!._id);
    assert.equal(await ctx.crm.collection("ks_runs").countDocuments({ type: "RESTORE" }), 0);

    // 4. Restore all apply (without sourceRunId): starts immediately.
    const appRest = await reqJson(restoreRoute, { apply: true });
    assert.equal(appRest.status, 200);
    assert.equal(appRest.data.run.state, "CONFIRMED");
    await drain();
    const finishedRest = await getRun(ctx, appRest.data.run.id);
    assert.equal(finishedRest?.state, "DONE");
  });
});
