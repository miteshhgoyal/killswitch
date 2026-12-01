import { randomBytes } from "node:crypto";
import { BK_COLL, DEFAULT_OPTIONS, KS, KS_COLL, LINK_IDS, MODES, type LinkId, type Mode, type RunOptions, type RunState } from "./config";
import { KsError, type Doc, type KsContext } from "./context";
import { audit } from "./audit";
import { computeDryRun, countDrift } from "./dryrun";
import { acquireLocks, isLinkId, releaseLock, updateLink } from "./links";
import { computeRestoreDryRun } from "./restore";
import { enqueueJob } from "./runner";
import { CANCELLABLE, KILL_STEPS, RESTORE_STEPS, TERMINAL, type Run, type StepRec } from "./types";

export function newRunId(now: Date): string {
  const ts = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `ks${ts}${randomBytes(3).toString("hex")}`;
}

function runsCol(ctx: KsContext) {
  return ctx.crm.collection(KS_COLL.runs);
}

export async function getRun(ctx: KsContext, runId: string): Promise<Run | null> {
  return (await runsCol(ctx).findOne({ _id: runId })) as Run | null;
}

export async function mustGetRun(ctx: KsContext, runId: string): Promise<Run> {
  const r = await getRun(ctx, runId);
  if (!r) throw new KsError("NOT_FOUND", "run not found", 404);
  return r;
}

export async function listRuns(ctx: KsContext, limit = 30): Promise<Run[]> {
  return (await runsCol(ctx).find({}).sort({ createdAt: -1 }).limit(limit).toArray()) as Run[];
}

export async function saveRun(ctx: KsContext, runId: string, set: Partial<Run>, expectState?: RunState): Promise<boolean> {
  const filter: Doc = { _id: runId };
  if (expectState) filter.state = expectState;
  const r = await runsCol(ctx).updateOne(filter, { $set: { ...set, updatedAt: ctx.now() } });
  return (r?.matchedCount ?? 0) === 1;
}

function stepsFor(names: RunState[]): StepRec[] {
  return names.map((name) => ({ name, state: "pending", startedAt: null, endedAt: null, counts: {}, error: null }));
}

/** Destructive = deletes or restores data: Mode 3 kills and every restore. */
export function isDestructive(run: Pick<Run, "type" | "mode">): boolean {
  return run.type === "RESTORE" || run.mode === "UNLINK_BACKUP_DELETE";
}

export function assertDestructiveAllowed(ctx: KsContext, run: Pick<Run, "type" | "mode">): void {
  if (!isDestructive(run)) return;
  if (!ctx.allowDestructive) {
    throw new KsError("DESTRUCTIVE_DISABLED", "KILLSWITCH_ALLOW_DESTRUCTIVE is not true: delete/restore jobs are refused", 403);
  }
  if (ctx.backupSeparateError) throw new KsError("BACKUP_NOT_SEPARATE", ctx.backupSeparateError, 403);
}

export function normalizeOptions(o: Partial<RunOptions> | undefined): RunOptions {
  const opt = { ...DEFAULT_OPTIONS, ...(o ?? {}) };
  if (!["KEEP_HIDDEN", "DELETE_WITH_LEADS"].includes(opt.callsPolicy)) throw new KsError("BAD_OPTIONS", "invalid callsPolicy");
  if (!["INCLUDE", "EXCLUDE"].includes(opt.humanTouchedPolicy)) throw new KsError("BAD_OPTIONS", "invalid humanTouchedPolicy");
  opt.autoBackfillExtraction = Boolean(opt.autoBackfillExtraction);
  return opt;
}

function validLinks(links: unknown): LinkId[] {
  if (!Array.isArray(links) || !links.length) throw new KsError("BAD_LINKS", "pick at least one link");
  const out = [...new Set(links)].filter(isLinkId);
  if (out.length !== links.length) throw new KsError("BAD_LINKS", "unknown link id");
  return LINK_IDS.filter((l) => out.includes(l));
}

/** Preview / Kill request: creates the run and its mandatory dry run (read-only; writes only the run doc). */
export async function requestKill(
  ctx: KsContext,
  input: { mode: Mode; links: LinkId[]; options?: Partial<RunOptions>; by: string }
): Promise<Run> {
  if (!MODES.includes(input.mode)) throw new KsError("BAD_MODE", "invalid mode");
  const links = validLinks(input.links);
  const options = normalizeOptions(input.options);
  const now = ctx.now();
  const id = newRunId(now);
  const run: Run = {
    _id: id,
    code: id.slice(-6).toUpperCase(),
    type: "KILL",
    mode: input.mode,
    links,
    options,
    state: "REQUESTED",
    steps: stepsFor(KILL_STEPS[input.mode]),
    dryRun: null,
    restoreDryRun: null,
    confirmation: null,
    requestedBy: input.by,
    createdAt: now,
    updatedAt: now,
    sourceRunId: null,
    pausedAt: null,
    failedAtState: null,
    error: null,
    checkpoints: null,
    collections: [],
    progress: {},
    conflicts: [],
    restoredBy: null,
    verifiedAt: null,
  };
  await runsCol(ctx).insertOne(run);
  await audit(ctx, { actor: input.by, action: "kill.requested", runId: id, linkIds: links, details: { mode: input.mode, options } });
  const dryRun = await computeDryRun(ctx, links, input.mode, options);
  await saveRun(ctx, id, { dryRun, state: "DRY_RUN_DONE" });
  await audit(ctx, { actor: input.by, action: "kill.dry_run", runId: id, linkIds: links, details: { totals: dryRun.totals } });
  return (await getRun(ctx, id))!;
}

export async function refreshDryRun(ctx: KsContext, runId: string, by: string): Promise<Run> {
  const run = await mustGetRun(ctx, runId);
  if (run.state !== "DRY_RUN_DONE" && run.state !== "REQUESTED") throw new KsError("BAD_STATE", `cannot re-run dry run in ${run.state}`);
  if (run.type === "KILL") {
    const dryRun = await computeDryRun(ctx, run.links, run.mode, run.options);
    await saveRun(ctx, runId, { dryRun, state: "DRY_RUN_DONE" });
  } else {
    const source = await mustGetRun(ctx, run.sourceRunId!);
    const restoreDryRun = await computeRestoreDryRun(ctx, source, run.options);
    await saveRun(ctx, runId, { restoreDryRun, state: "DRY_RUN_DONE" });
  }
  await audit(ctx, { actor: by, action: `${run.type.toLowerCase()}.dry_run`, runId });
  return mustGetRun(ctx, runId);
}

export function confirmationPhrase(run: Pick<Run, "type" | "code">): string {
  return `${run.type === "KILL" ? "KILL" : "RESTORE"} ${run.code}`;
}

export type ConfirmResult = { ok: true; run: Run } | { ok: false; code: string; message: string; run: Run };

export async function confirmRun(
  ctx: KsContext,
  runId: string,
  input: { phrase: string; ackHumanTouched?: boolean; by: string }
): Promise<ConfirmResult> {
  const run = await mustGetRun(ctx, runId);
  if (run.state !== "DRY_RUN_DONE") {
    // Double-click: already confirmed -> same answer, no second job.
    if (run.confirmation && !TERMINAL.includes(run.state)) return { ok: true, run };
    throw new KsError("BAD_STATE", `cannot confirm a run in state ${run.state}`, 409);
  }
  if ((input.phrase ?? "").trim() !== confirmationPhrase(run)) {
    return { ok: false, code: "BAD_PHRASE", message: `type exactly: ${confirmationPhrase(run)}`, run };
  }
  assertDestructiveAllowed(ctx, run);

  let takeOverFrom: string | null = null;
  if (run.type === "KILL") {
    const dr = run.dryRun;
    if (!dr || ctx.now().getTime() - new Date(dr.at).getTime() > KS.DRY_RUN_MAX_AGE_MS) {
      return { ok: false, code: "DRY_RUN_STALE", message: "dry run older than 30 min: run a new dry run", run };
    }
    const fresh = await computeDryRun(ctx, run.links, run.mode, run.options);
    const drift = countDrift(dr, fresh);
    if (drift > KS.COUNT_DRIFT_MAX) {
      await saveRun(ctx, runId, { dryRun: fresh });
      return {
        ok: false,
        code: "COUNTS_DRIFTED",
        message: `counts changed by ${(drift * 100).toFixed(1)}% since the dry run: review the new dry run and confirm again`,
        run: (await getRun(ctx, runId))!,
      };
    }
    if (run.mode === "UNLINK_BACKUP_DELETE" && !fresh.freeSpace.ok) {
      return { ok: false, code: "NO_BACKUP_SPACE", message: fresh.freeSpace.message, run };
    }
    if (run.mode !== "UNLINK_ONLY" && fresh.totals.humanTouched > 0 && !input.ackHumanTouched) {
      return { ok: false, code: "ACK_REQUIRED", message: "acknowledge the human-touched records first", run };
    }
  } else {
    const rd = run.restoreDryRun;
    if (!rd || ctx.now().getTime() - new Date(rd.at).getTime() > KS.DRY_RUN_MAX_AGE_MS) {
      return { ok: false, code: "DRY_RUN_STALE", message: "restore dry run older than 30 min: run it again", run };
    }
    takeOverFrom = run.sourceRunId;
  }

  const locks = await acquireLocks(ctx, run.links, runId, takeOverFrom);
  if (!locks.ok) {
    return { ok: false, code: "LINK_BUSY", message: `${locks.linkId} is locked by run ${locks.heldBy}`, run };
  }
  const moved = await saveRun(
    ctx,
    runId,
    { state: "CONFIRMED", confirmation: { at: ctx.now(), by: input.by, ackHumanTouched: Boolean(input.ackHumanTouched) } },
    "DRY_RUN_DONE"
  );
  if (!moved) return { ok: true, run: (await getRun(ctx, runId))! }; // concurrent confirm won
  if (run.type === "RESTORE" && run.sourceRunId) {
    const src = await getRun(ctx, run.sourceRunId);
    if (src && src.state === "FAILED") await saveRun(ctx, src._id, { state: "ROLLING_BACK" });
  }
  await enqueueJob(ctx, runId);
  await audit(ctx, { actor: input.by, action: `${run.type.toLowerCase()}.confirmed`, runId, linkIds: run.links });
  return { ok: true, run: (await getRun(ctx, runId))! };
}

export async function cancelRun(ctx: KsContext, runId: string, by: string): Promise<Run> {
  const run = await mustGetRun(ctx, runId);
  const allowed = run.type === "KILL" ? CANCELLABLE : (["REQUESTED", "DRY_RUN_DONE", "CONFIRMED"] as RunState[]);
  if (!allowed.includes(run.state)) throw new KsError("BAD_STATE", `cannot cancel in state ${run.state}`, 409);
  const ok = await saveRun(ctx, runId, { state: "CANCELLED", error: null }, run.state);
  if (!ok) throw new KsError("CONFLICT", "run moved on; refresh and retry", 409);
  await ctx.crm.collection(KS_COLL.jobs).updateOne({ _id: runId }, { $set: { state: "done", cancelled: true, leaseUntil: null } });
  for (const l of run.links) {
    await releaseLock(ctx, l, runId);
    if (run.pausedAt) await updateLink(ctx, l, { actualState: "paused", lastError: "kill cancelled; flow stays paused until Restore" });
  }
  await audit(ctx, { actor: by, action: `${run.type.toLowerCase()}.cancelled`, runId, linkIds: run.links });
  return mustGetRun(ctx, runId);
}

export async function resumeRun(ctx: KsContext, runId: string, by: string): Promise<Run> {
  const run = await mustGetRun(ctx, runId);
  if (run.state !== "FAILED" || !run.failedAtState) throw new KsError("BAD_STATE", "only failed runs can be resumed", 409);
  assertDestructiveAllowed(ctx, run);
  const locks = await acquireLocks(ctx, run.links, runId);
  if (!locks.ok) throw new KsError("LINK_BUSY", `${locks.linkId} is locked by run ${locks.heldBy}`, 409);
  await saveRun(ctx, runId, { state: run.failedAtState, failedAtState: null, error: null }, "FAILED");
  await ctx.crm.collection(KS_COLL.jobs).updateOne(
    { _id: runId },
    { $set: { state: "queued", attempts: 0, nextRunAt: ctx.now(), leaseUntil: null, leaseOwner: null, lastError: null } },
    { upsert: true }
  );
  await audit(ctx, { actor: by, action: `${run.type.toLowerCase()}.resumed`, runId, linkIds: run.links });
  return mustGetRun(ctx, runId);
}

/** Restore (or Roll back): creates a RESTORE run for a kill run + its dry run. Safe to click twice. */
export async function requestRestore(
  ctx: KsContext,
  input: { sourceRunId: string; options?: Partial<RunOptions>; by: string }
): Promise<Run> {
  const source = await mustGetRun(ctx, input.sourceRunId);
  if (source.type !== "KILL") throw new KsError("BAD_SOURCE", "pick a kill run to restore");
  if (!source.pausedAt) throw new KsError("BAD_SOURCE", "this run never paused anything: nothing to restore");
  if (!["DONE", "FAILED", "CANCELLED", "ROLLING_BACK"].includes(source.state)) {
    throw new KsError("BAD_SOURCE", `kill run is still ${source.state}`, 409);
  }
  const existing = (await runsCol(ctx)
    .find({ type: "RESTORE", sourceRunId: source._id, state: { $nin: ["DONE", "FAILED", "CANCELLED"] } })
    .limit(1)
    .toArray()) as Run[];
  if (existing[0]) return existing[0];
  if (source.restoredBy) {
    const prev = await getRun(ctx, source.restoredBy);
    if (prev?.state === "DONE") throw new KsError("ALREADY_RESTORED", "this run was already restored", 409);
  }
  const options = normalizeOptions({ ...source.options, ...(input.options ?? {}) });
  const now = ctx.now();
  const id = newRunId(now);
  const run: Run = {
    _id: id,
    code: id.slice(-6).toUpperCase(),
    type: "RESTORE",
    mode: source.mode,
    links: source.links,
    options,
    state: "REQUESTED",
    steps: stepsFor(RESTORE_STEPS),
    dryRun: null,
    restoreDryRun: null,
    confirmation: null,
    requestedBy: input.by,
    createdAt: now,
    updatedAt: now,
    sourceRunId: source._id,
    pausedAt: null,
    failedAtState: null,
    error: null,
    checkpoints: null,
    collections: source.collections ?? [],
    progress: {},
    conflicts: [],
    restoredBy: null,
    verifiedAt: null,
  };
  await runsCol(ctx).insertOne(run);
  await audit(ctx, { actor: input.by, action: "restore.requested", runId: id, linkIds: run.links, details: { sourceRunId: source._id } });
  const restoreDryRun = await computeRestoreDryRun(ctx, source, options);
  await saveRun(ctx, id, { restoreDryRun, state: "DRY_RUN_DONE" });
  return (await getRun(ctx, id))!;
}

export async function getManifest(ctx: KsContext, runId: string): Promise<Doc | null> {
  return ctx.backup.collection(BK_COLL.manifests).findOne({ _id: runId });
}
