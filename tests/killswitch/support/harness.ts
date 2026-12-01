/**
 * Test harness. Uses mongodb-memory-server when it is installed
 * (`pnpm add -D mongodb-memory-server`), otherwise the in-memory double.
 * Hard rule: every database name used here ends with `_killswitch_test`.
 */
import mongoose from "mongoose";
import type { FaultInjector, KsContext, KsDb } from "../../../src/lib/killswitch/context";
import { KS } from "../../../src/lib/killswitch/config";
import { ensureKillSwitchIndexes } from "../../../src/lib/killswitch/indexes";
import { tick } from "../../../src/lib/killswitch/runner";
import { FakeServer } from "./fake-mongo";
import { seedFixtures, type Fixture } from "./fixtures";

export const TEST_DB = {
  crm: "crm_killswitch_test",
  backup: "backup_killswitch_test",
  leadsCapture: "leadscapture_killswitch_test",
  socialLeads: "adsleads_killswitch_test",
} as const;

for (const n of Object.values(TEST_DB)) {
  if (!n.endsWith("_killswitch_test")) throw new Error(`unsafe test DB name ${n}`);
}

export class SimulatedCrash extends Error {
  name = "SimulatedCrash";
}

export class Faults implements FaultInjector {
  private armed = new Set<string>();
  hits: string[] = [];
  arm(point: string) {
    this.armed.add(point);
  }
  hit(point: string) {
    if (this.armed.has(point)) {
      this.armed.delete(point);
      this.hits.push(point);
      throw new SimulatedCrash(`crash at ${point}`);
    }
  }
}

export type TestEnv = {
  ctx: KsContext;
  clock: { now: Date; advance(ms: number): void };
  faults: Faults;
  fx: Fixture;
  backend: "fake" | "mongodb-memory-server";
  /** Raw handles for assertions. */
  crm: KsDb;
  backup: KsDb;
  leadsCapture: KsDb;
  socialLeads: KsDb;
  sourceWrites(): number;
  close(): Promise<void>;
  /** Drive the runner until idle; crashes are recovered by advancing past the lease. */
  drain(maxTicks?: number): Promise<{ crashes: number }>;
  newWorker(id: string): KsContext;
};

async function realBackend(): Promise<null | { crm: KsDb; backup: KsDb; lc: KsDb; sl: KsDb; close(): Promise<void>; sourceWrites(): number }> {
  let mms: any;
  try {
    mms = await import("mongodb-memory-server" as string);
  } catch {
    return null;
  }
  const crmSrv = await mms.MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  const bkSrv = await mms.MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  const srcSrv = await mms.MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  const c1 = new mongoose.mongo.MongoClient(crmSrv.getUri());
  const c2 = new mongoose.mongo.MongoClient(bkSrv.getUri());
  const c3 = new mongoose.mongo.MongoClient(srcSrv.getUri());
  await Promise.all([c1.connect(), c2.connect(), c3.connect()]);
  return {
    crm: c1.db(TEST_DB.crm) as unknown as KsDb,
    backup: c2.db(TEST_DB.backup) as unknown as KsDb,
    lc: c3.db(TEST_DB.leadsCapture) as unknown as KsDb,
    sl: c3.db(TEST_DB.socialLeads) as unknown as KsDb,
    sourceWrites: () => 0, // real backend: checked by byte snapshots instead
    async close() {
      await Promise.all([c1.close(), c2.close(), c3.close()]);
      await Promise.all([crmSrv.stop(), bkSrv.stop(), srcSrv.stop()]);
    },
  };
}

export async function setup(opts: { allowDestructive?: boolean; backupSeparateError?: string | null; seed?: boolean } = {}): Promise<TestEnv> {
  const clock = {
    now: new Date("2026-12-01T10:00:00.000Z"),
    advance(ms: number) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const faults = new Faults();
  let crm: KsDb, backup: KsDb, lc: KsDb, sl: KsDb;
  let close = async () => {};
  let sourceWrites = () => 0;
  let backend: TestEnv["backend"] = "fake";
  const real = process.env.KS_TEST_FAKE_ONLY ? null : await realBackend();
  if (real) {
    ({ crm, backup, lc, sl } = real);
    close = real.close;
    backend = "mongodb-memory-server";
  } else {
    const crmSrv = new FakeServer("crm");
    const bkSrv = new FakeServer("backup");
    const srcSrv = new FakeServer("sources");
    crm = crmSrv.db(TEST_DB.crm) as unknown as KsDb;
    backup = bkSrv.db(TEST_DB.backup) as unknown as KsDb;
    lc = srcSrv.db(TEST_DB.leadsCapture) as unknown as KsDb;
    sl = srcSrv.db(TEST_DB.socialLeads) as unknown as KsDb;
    sourceWrites = () => srcSrv.writes;
  }
  const mk = (workerId: string): KsContext => ({
    crm,
    backup,
    leadsCapture: lc,
    socialLeads: sl,
    allowDestructive: opts.allowDestructive ?? true,
    backupSeparateError: opts.backupSeparateError ?? null,
    now: () => clock.now,
    workerId,
    faults,
  });
  const ctx = mk("w1");
  await ensureKillSwitchIndexes(ctx);
  const fx = opts.seed === false ? ({} as Fixture) : await seedFixtures(ctx, clock.now);
  const baseWrites = sourceWrites();
  const env: TestEnv = {
    ctx,
    clock,
    faults,
    fx,
    backend,
    crm,
    backup,
    leadsCapture: lc,
    socialLeads: sl,
    sourceWrites: () => sourceWrites() - baseWrites,
    close,
    newWorker: mk,
    async drain(maxTicks = 400) {
      let crashes = 0;
      for (let i = 0; i < maxTicks; i++) {
        let r;
        try {
          r = await tick(env.ctx);
        } catch (e) {
          if ((e as Error).name !== "SimulatedCrash") throw e;
          crashes++;
          clock.advance(KS.JOB_LEASE_MS + 1_000); // the crashed worker's lease expires
          continue;
        }
        if (!r.claimed) {
          // Waiting jobs (drain timers / backoff): jump the clock to the next due job.
          const next = await crm.collection("ks_jobs").find({ state: { $in: ["queued", "running"] } }).sort({ nextRunAt: 1 }).limit(1).toArray();
          if (!next.length) return { crashes };
          const due = new Date(next[0].nextRunAt).getTime();
          const lease = next[0].leaseUntil ? new Date(next[0].leaseUntil).getTime() : 0;
          const target = Math.max(due, lease + 1);
          clock.now = new Date(Math.max(clock.now.getTime() + 1, target));
        }
      }
      throw new Error("drain: too many ticks");
    },
  };
  return env;
}
