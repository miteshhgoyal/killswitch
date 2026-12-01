import { KS, KS_COLL, type RunState } from "./config";
import { KsError, fault, type Doc, type KsContext } from "./context";
import { audit } from "./audit";
import { insertManyIgnoreDup } from "./dbutil";
import { killStepExecutors, finalizeKill } from "./kill";
import { releaseLock, updateLink } from "./links";
import { safeError } from "./pii";
import { restoreStepExecutors, finalizeRestore } from "./restore";
import { TERMINAL, KILL_STEPS, RESTORE_STEPS, type Run, type StepRec } from "./types";

export type StepOutcome = { status: "done"; counts?: Doc } | { status: "wait"; until: Date; note: string };

export type StepEnv = {
  ctx: KsContext;
  run: Run;
  /** Renew the job lease; throws LeaseLost when another worker took the job. */
  beat(): Promise<void>;
  /** Persist resumable progress for the current step (merged into run.progress). */
  saveProgress(patch: Doc): Promise<void>;
  /** Throws when the run was cancelled meanwhile. */
  checkCancelled(): Promise<void>;
};

export type StepExecutor = (env: StepEnv) => Promise<StepOutcome>;

class LeaseLost extends Error {
  name = "LeaseLost";
}
class Cancelled extends Error {
  name = "Cancelled";
}

/** Errors that must not be retried: the run fails at once and stays paused. */
const FATAL = new Set([
  "VERIFY_FAILED",
  "CHANGED_SINCE_VERIFY",
  "DESTRUCTIVE_DISABLED",
  "BACKUP_NOT_SEPARATE",
  "PAUSE_TIMEOUT",
  "BACKUP_UNSTABLE",
  "RESTORE_VERIFY_FAILED",
  "NOT_VERIFIED",
]);

const DESTRUCTIVE_STEPS = new Set<RunState>([
  "BACKING_UP",
  "VERIFYING",
  "DELETING",
  "TOMBSTONING",
  ...RESTORE_STEPS,
]);

function jobs(ctx: KsContext) {
  return ctx.crm.collection(KS_COLL.jobs);
}

export async function enqueueJob(ctx: KsContext, runId: string): Promise<void> {
  await insertManyIgnoreDup(jobs(ctx), [
    {
      _id: runId,
      runId,
      state: "queued",
      attempts: 0,
      nextRunAt: ctx.now(),
      leaseOwner: null,
      leaseUntil: null,
      heartbeatAt: null,
      lastError: null,
      createdAt: ctx.now(),
    },
  ]);
}

function stepList(run: Run): RunState[] {
  return run.type === "KILL" ? KILL_STEPS[run.mode] : RESTORE_STEPS;
}

function nextState(run: Run, current: RunState): RunState {
  const list = stepList(run);
  const i = list.indexOf(current);
  return i >= 0 && i < list.length - 1 ? list[i + 1] : "DONE";
}

async function setStep(ctx: KsContext, run: Run, name: RunState, patch: Partial<StepRec>): Promise<void> {
  const steps = (run.steps ?? []).map((s) => (s.name === name ? { ...s, ...patch, counts: { ...s.counts, ...(patch.counts ?? {}) } } : s));
  run.steps = steps;
  await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { steps, updatedAt: ctx.now() } });
}

function executorFor(run: Run, state: RunState): StepExecutor | undefined {
  return run.type === "KILL" ? killStepExecutors[state] : restoreStepExecutors[state];
}

/**
 * Claim one due job and drive its run until it finishes or must wait.
 * Safe to call from many workers at once: claims are atomic lease updates.
 */
export async function tick(ctx: KsContext): Promise<{ claimed: string | null; result?: string }> {
  const now = ctx.now();
  const busy = await jobs(ctx).countDocuments({ state: "running", leaseUntil: { $gt: now } });
  if (busy >= KS.MAX_PARALLEL_LINKS) return { claimed: null, result: "concurrency_cap" };
  const job = await jobs(ctx).findOneAndUpdate(
    {
      state: { $in: ["queued", "running"] },
      nextRunAt: { $lte: now },
      $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }],
    },
    {
      $set: {
        state: "running",
        leaseOwner: ctx.workerId,
        leaseUntil: new Date(now.getTime() + KS.JOB_LEASE_MS),
        heartbeatAt: now,
      },
    },
    { sort: { nextRunAt: 1 }, returnDocument: "after" }
  );
  if (!job) return { claimed: null };
  const result = await drive(ctx, job as Doc);
  return { claimed: String(job._id), result };
}

async function drive(ctx: KsContext, job: Doc): Promise<string> {
  const runId = String(job._id);
  const beat = async () => {
    const r = await jobs(ctx).updateOne(
      { _id: runId, leaseOwner: ctx.workerId },
      { $set: { leaseUntil: new Date(ctx.now().getTime() + KS.JOB_LEASE_MS), heartbeatAt: ctx.now() } }
    );
    if ((r?.matchedCount ?? 0) !== 1) throw new LeaseLost("lease lost");
  };
  const releaseJob = async (set: Doc) => {
    await jobs(ctx).updateOne({ _id: runId, leaseOwner: ctx.workerId }, { $set: { leaseUntil: null, leaseOwner: null, ...set } });
  };

  let run = (await ctx.crm.collection(KS_COLL.runs).findOne({ _id: runId })) as Run | null;
  if (!run) {
    await releaseJob({ state: "dead", lastError: "run missing" });
    return "run_missing";
  }
  let state: RunState = run.state;
  try {
    for (;;) {
      run = (await ctx.crm.collection(KS_COLL.runs).findOne({ _id: runId })) as Run;
      state = run.state;
      if (TERMINAL.includes(state)) {
        if (state === "DONE" && !run.finalizedAt) await finalize(ctx, run);
        await releaseJob({ state: "done" });
        return state;
      }
      if (state === "CONFIRMED") {
        state = stepList(run)[0];
        await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: runId, state: "CONFIRMED" }, { $set: { state, updatedAt: ctx.now() } });
        continue;
      }
      const exec = executorFor(run, state);
      if (!exec) throw new KsError("BAD_STATE", `no executor for ${run.type} ${state}`);
      if (DESTRUCTIVE_STEPS.has(state) && (run.type === "RESTORE" || run.mode === "UNLINK_BACKUP_DELETE")) {
        if (!ctx.allowDestructive) throw new KsError("DESTRUCTIVE_DISABLED", "KILLSWITCH_ALLOW_DESTRUCTIVE is not true");
        if (ctx.backupSeparateError) throw new KsError("BACKUP_NOT_SEPARATE", ctx.backupSeparateError);
      }
      const rec = run.steps.find((s) => s.name === state);
      if (rec && rec.state !== "running") await setStep(ctx, run, state, { state: "running", startedAt: rec.startedAt ?? ctx.now(), error: null });

      const env: StepEnv = {
        ctx,
        run,
        beat,
        saveProgress: async (patch) => {
          const set: Doc = { updatedAt: ctx.now() };
          for (const [k, v] of Object.entries(patch)) set[`progress.${k}`] = v;
          await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: runId }, { $set: set });
          run!.progress = { ...(run!.progress ?? {}), ...patch };
          await beat();
        },
        checkCancelled: async () => {
          const cur = await ctx.crm.collection(KS_COLL.runs).findOne({ _id: runId }, { projection: { state: 1 } });
          if (cur?.state === "CANCELLED") throw new Cancelled("cancelled");
        },
      };
      const out = await exec(env);
      if (out.status === "wait") {
        await setStep(ctx, run, state, { counts: { waiting: out.note } });
        await releaseJob({ state: "queued", nextRunAt: out.until });
        return "waiting";
      }
      fault(ctx, `before-advance:${state}`);
      await setStep(ctx, run, state, { state: "done", endedAt: ctx.now(), counts: out.counts ?? {} });
      const next = nextState(run, state);
      await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: runId, state }, { $set: { state: next, error: null, updatedAt: ctx.now() } });
      await jobs(ctx).updateOne({ _id: runId }, { $set: { attempts: 0, lastError: null } });
      fault(ctx, `after-advance:${state}`);
      if (next === "DONE") {
        await finalize(ctx, (await ctx.crm.collection(KS_COLL.runs).findOne({ _id: runId })) as Run);
        await releaseJob({ state: "done" });
        return "DONE";
      }
      await beat();
    }
  } catch (e) {
    if ((e as Error)?.name === "SimulatedCrash") throw e; // a crash leaves everything as is
    if (e instanceof LeaseLost) return "lease_lost";
    if (e instanceof Cancelled) {
      await releaseJob({ state: "done", cancelled: true });
      return "CANCELLED";
    }
    return handleFailure(ctx, runId, state, e);
  }
}

async function handleFailure(ctx: KsContext, runId: string, state: RunState, e: unknown): Promise<string> {
  const msg = safeError(e);
  const fatal = e instanceof KsError && FATAL.has(e.code);
  const job = await jobs(ctx).findOne({ _id: runId });
  const attempts = Number(job?.attempts ?? 0) + 1;
  const run = (await ctx.crm.collection(KS_COLL.runs).findOne({ _id: runId })) as Run;
  if (!fatal && attempts < KS.JOB_MAX_ATTEMPTS) {
    const delay = KS.JOB_BACKOFF_MS[Math.min(attempts - 1, KS.JOB_BACKOFF_MS.length - 1)];
    await jobs(ctx).updateOne(
      { _id: runId },
      { $set: { state: "queued", attempts, lastError: msg, leaseUntil: null, leaseOwner: null, nextRunAt: new Date(ctx.now().getTime() + delay) } }
    );
    await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: runId }, { $set: { error: `retrying (attempt ${attempts}): ${msg}`, updatedAt: ctx.now() } });
    return "retry";
  }
  await jobs(ctx).updateOne(
    { _id: runId },
    { $set: { state: fatal ? "failed" : "dead", attempts, lastError: msg, leaseUntil: null, leaseOwner: null } }
  );
  if (run) {
    await setStep(ctx, run, state, { state: "failed", error: msg, endedAt: ctx.now() });
    await ctx.crm
      .collection(KS_COLL.runs)
      .updateOne({ _id: runId }, { $set: { state: "FAILED", failedAtState: state, error: msg, updatedAt: ctx.now() } });
    // Links stay paused. The run keeps its locks so only Resume / Roll back can continue.
    for (const l of run.links) await updateLink(ctx, l, { actualState: "error", lastError: msg });
    await audit(ctx, { actor: "runner", action: `${run.type.toLowerCase()}.failed`, runId, linkIds: run.links, details: { state, error: msg } });
  }
  return "FAILED";
}

/** Idempotent end-of-run work (link states, locks). Re-run after a crash at DONE. */
async function finalize(ctx: KsContext, run: Run): Promise<void> {
  if (run.type === "KILL") await finalizeKill(ctx, run);
  else await finalizeRestore(ctx, run);
  await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { finalizedAt: ctx.now() } });
  await audit(ctx, { actor: "runner", action: `${run.type.toLowerCase()}.done`, runId: run._id, linkIds: run.links });
}

/** Release a run's locks (used by finalizers). */
export async function releaseRunLocks(ctx: KsContext, run: Run): Promise<void> {
  for (const l of run.links) await releaseLock(ctx, l, run._id);
}

/** Drain the queue (tests and the standalone worker). */
export async function runUntilIdle(ctx: KsContext, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    const r = await tick(ctx);
    if (!r.claimed) return;
  }
}
