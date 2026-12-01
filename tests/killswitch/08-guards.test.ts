/** 8. Safety guards: destructive flag, same-DB/cluster backup, admin auth on every route. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url"; // FIX 1: needed to import route files on Windows
import { afterEach, before, describe, it } from "node:test";
import { assertBackupSeparate, parseMongoTarget, sameCluster, validateKillSwitchEnv } from "../../src/lib/killswitch/env";
import { confirmRun, confirmationPhrase, getRun, requestKill } from "../../src/lib/killswitch/runs";
import { setup, type TestEnv } from "./support/harness";

const ROOT = process.cwd(); // tests run from the repo root

const TEST_ENV = {
  NODE_ENV: "test",
  SALES_CRM_MONGODB_URI: "mongodb://crm-a.test:27017/crm_killswitch_test",
  LEADS_CAPTURE_MONGODB_URI: "mongodb://src.test:27017/leadscapture_killswitch_test",
  SOCIAL_LEADS_MONGODB_URI: "mongodb://src.test:27017/adsleads_killswitch_test",
  BACKUP_MONGODB_URI: "mongodb://bk.test:27017/backup_killswitch_test",
  ADMIN_EMAIL: "admin@example.test",
  ADMIN_PASSWORD: "test-password",
  SESSION_SECRET: "x".repeat(40),
  NEXT_PUBLIC_SITE_URL: "https://ks.example.test",
  KILLSWITCH_ALLOW_DESTRUCTIVE: "false",
};

describe("env and backup separation", () => {
  it("fail-fast loader rejects missing / bad vars without echoing values", () => {
    assert.throws(() => validateKillSwitchEnv({ ...TEST_ENV, BACKUP_MONGODB_URI: "" } as any), /BACKUP_MONGODB_URI is required/);
    try {
      validateKillSwitchEnv({ ...TEST_ENV, SALES_CRM_MONGODB_URI: "postgres://user:SECRETPW@h/db" } as any);
      assert.fail("should throw");
    } catch (e) {
      assert.doesNotMatch((e as Error).message, /SECRETPW/);
    }
  });

  it("refuses a backup on the same cluster / DB", () => {
    assert.throws(() => assertBackupSeparate("mongodb://u:p@db1.x:27017/onestock_sales_crm", "mongodb://u:p@db1.x:27017/killswitch_backups"), /same cluster/);
    assert.throws(() => assertBackupSeparate("mongodb://a:1,b:2/crm", "mongodb://b:2/other"), /same cluster/);
    assert.throws(() => assertBackupSeparate("mongodb://a/killswitch_backups", "mongodb://z/x"), /backup database name/);
    assert.doesNotThrow(() => assertBackupSeparate("mongodb://a.x/crm", "mongodb+srv://bk.cluster.example/x"));
    assert.equal(sameCluster("mongodb://h1", "mongodb://h1:27017"), true);
    assert.equal(parseMongoTarget("mongodb://u:pw@h:1/db?x=1").db, "db");
    const v = validateKillSwitchEnv({ ...TEST_ENV, BACKUP_MONGODB_URI: "mongodb://crm-a.test:27017/x" } as any);
    assert.match(v.backupSeparateError ?? "", /same cluster/);
  });
});

describe("destructive guards", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  it("KILLSWITCH_ALLOW_DESTRUCTIVE off: Mode 3 confirm refused, nothing paused", async () => {
    env = await setup({ allowDestructive: false });
    const run = await requestKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", links: ["crm.ads_leads_pull"], by: "a" });
    await assert.rejects(confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "a" }), /KILLSWITCH_ALLOW_DESTRUCTIVE/);
    const link = await env.crm.collection("ks_links").findOne({ _id: "crm.ads_leads_pull" });
    assert.equal(link!.desiredState, "active");
    assert.equal(await env.crm.collection("ks_jobs").countDocuments({}), 0);
  });

  it("flag turned off after confirm: the job refuses to run destructive steps", async () => {
    env = await setup({ allowDestructive: true });
    const run = await requestKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", links: ["crm.ads_leads_pull"], options: { humanTouchedPolicy: "INCLUDE" }, by: "a" });
    assert.equal((await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "a" })).ok, true);
    env.ctx.allowDestructive = false;
    await env.drain();
    const r = (await getRun(env.ctx, run._id))!;
    assert.equal(r.state, "FAILED");
    assert.equal(r.failedAtState, "BACKING_UP");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 6);
  });

  it("same-cluster backup: destructive confirm refused; Mode 1 still allowed", async () => {
    env = await setup({ backupSeparateError: "BACKUP_MONGODB_URI resolves to the same cluster as SALES_CRM_MONGODB_URI; refusing" });
    const r3 = await requestKill(env.ctx, { mode: "UNLINK_BACKUP_DELETE", links: ["crm.ads_leads_pull"], by: "a" });
    await assert.rejects(confirmRun(env.ctx, r3._id, { phrase: confirmationPhrase(r3), ackHumanTouched: true, by: "a" }), /same cluster/);
    const r1 = await requestKill(env.ctx, { mode: "UNLINK_ONLY", links: ["crm.meta_ad_sheets"], by: "a" });
    assert.equal((await confirmRun(env.ctx, r1._id, { phrase: confirmationPhrase(r1), by: "a" })).ok, true);
  });

  it("wrong phrase, stale dry run and missing acknowledgement are refused", async () => {
    env = await setup();
    const run = await requestKill(env.ctx, { mode: "UNLINK_MASK", links: ["crm.ads_leads_pull"], options: { humanTouchedPolicy: "INCLUDE" }, by: "a" });
    assert.equal((await confirmRun(env.ctx, run._id, { phrase: "KILL nope", by: "a" }) as any).code, "BAD_PHRASE");
    assert.equal((await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), by: "a" }) as any).code, "ACK_REQUIRED");
    env.clock.advance(31 * 60_000);
    assert.equal((await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "a" }) as any).code, "DRY_RUN_STALE");
  });

  it("counts drifting more than 2% since the dry run force a new dry run", async () => {
    env = await setup();
    const run = await requestKill(env.ctx, { mode: "UNLINK_MASK", links: ["crm.ads_leads_pull"], options: { humanTouchedPolicy: "INCLUDE" }, by: "a" });
    await env.crm.collection("social_leads").insertOne({ externalId: "new-ext-1", name: "Lead NEW", phone: "919100000777", status: "new", callCount: 0 });
    const c = await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "a" });
    assert.equal((c as any).code, "COUNTS_DRIFTED");
  });
});

/* ───────────── auth on every route ───────────── */

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (name === "route.ts") out.push(p);
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("admin auth", () => {
  before(() => Object.assign(process.env, TEST_ENV));

  const files = routeFiles(join(ROOT, "app", "api", "admin")).filter((f) => !/[\\/]login[\\/]/.test(f) && !/[\\/]logout[\\/]/.test(f));

  it("finds the kill switch routes", () => {
    assert.ok(files.some((f) => f.includes("killswitch")));
  });

  for (const file of files) {
    it(`${relative(ROOT, file)}: every method answers 401 without a valid session`, async () => {
      const mod = await import(pathToFileURL(file).href); // FIX 2: file:// URL instead of a raw Windows path
      const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => typeof mod[m] === "function");
      assert.ok(methods.length > 0);
      for (const m of methods) {
        for (const cookie of [null, "osa_admin=forged.token.value"]) {
          const headers: Record<string, string> = { origin: "https://ks.example.test", "content-type": "application/json" };
          if (cookie) headers.cookie = cookie;
          const req = new Request("https://ks.example.test/api/admin/x", { method: m, headers, body: m === "GET" ? undefined : "{}" });
          const res: Response = await mod[m](req, { params: Promise.resolve({ id: "x", action: "confirm" }) });
          assert.ok([401, 403].includes(res.status), `${m} ${relative(ROOT, file)} -> ${res.status}`);
        }
      }
    });
  }

  it("there are no server actions (only routes), so every mutation goes through a checked route", () => {
    const offenders = sourceFiles(join(ROOT, "app")).filter((f) => /^\s*["']use server["']/m.test(readFileSync(f, "utf8")));
    assert.deepEqual(offenders, []);
  });

  it("the kill switch page re-checks the session server-side", () => {
    const page = readFileSync(join(ROOT, "app", "admin", "killswitch", "page.tsx"), "utf8");
    assert.match(page, /requireAdmin\(\)/);
  });
});
