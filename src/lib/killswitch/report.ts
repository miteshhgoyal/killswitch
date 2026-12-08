import { KS_COLL, LINK_LABELS } from "./config";
import type { Doc, KsContext } from "./context";
import { getLinks } from "./links";
import { maskDeep } from "./pii";
import { getManifest, getRun, listRuns, confirmationPhrase } from "./runs";
import type { Run } from "./types";

/**
 * Run view for the UI / report. A run doc holds counts, step states and
 * opaque ids only (never lead fields), so it is safe to show as is.
 */
export function publicRun(run: Run): Doc {
  return {
    id: run._id,
    code: run.code,
    type: run.type,
    mode: run.mode,
    links: run.links,
    options: run.options,
    state: run.state,
    steps: run.steps,
    dryRun: run.dryRun,
    restoreDryRun: run.restoreDryRun,
    confirmation: run.confirmation,
    phrase: confirmationPhrase(run),
    requestedBy: run.requestedBy,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    sourceRunId: run.sourceRunId,
    sourceRunIds: run.sourceRunIds ?? (run.sourceRunId ? [run.sourceRunId] : []),
    pausedAt: run.pausedAt,
    failedAtState: run.failedAtState,
    error: run.error,
    verifiedAt: run.verifiedAt,
    restoredBy: run.restoredBy,
    conflicts: (run.conflicts ?? []).slice(0, 200),
    conflictCount: (run.conflicts ?? []).length,
    progress: run.progress,
  };
}

export async function buildReport(ctx: KsContext, runId: string): Promise<Doc | null> {
  const run = await getRun(ctx, runId);
  if (!run) return null;
  const manifest = await getManifest(ctx, run.type === "KILL" ? run._id : (run.sourceRunIds?.slice(-1)[0] ?? run.sourceRunId ?? ""));
  const auditRows = await ctx.crm.collection(KS_COLL.audit).find({ runId }).sort({ at: 1 }).limit(500).toArray();
  return {
    generatedAt: ctx.now(),
    run: publicRun(run),
    backup: manifest
      ? maskDeep({
          verified: manifest.verified,
          verifiedAt: manifest.verifiedAt ?? null,
          state: manifest.state,
          collections: manifest.collections,
          filterVersions: manifest.filterVersions,
          passes: manifest.passes,
          restoredAt: manifest.restoredAt ?? null,
        })
      : null,
    conflicts: run.conflicts ?? [],
    audit: auditRows.map((a) => maskDeep({ at: a.at, actor: a.actor, action: a.action, details: a.details })),
  };
}

export async function statusSnapshot(ctx: KsContext): Promise<Doc> {
  const links = await getLinks(ctx);
  const runs = await listRuns(ctx, 30);
  const now = ctx.now().getTime();
  const lastSyncs = await linkLastSync(ctx);
  return {
    now: ctx.now(),
    allowDestructive: ctx.allowDestructive,
    backupSeparateError: ctx.backupSeparateError,
    links: links.map((l) => {
      const syncAt = lastSyncs[l.linkId]?.at ?? null;
      return {
      linkId: l.linkId,
      label: LINK_LABELS[l.linkId],
      desiredState: l.desiredState,
      actualState: l.actualState,
      mode: l.mode,
      lock: l.lock,
      lastError: l.lastError,
      lastRunId: l.lastRunId,
      pausedAt: l.pausedAt,
      checkpointAgeMs: l.checkpointAt ? now - new Date(l.checkpointAt).getTime() : null,
      checkpoint: maskDeep(l.checkpoint),
      lastSyncAt: syncAt,
      lagMs: syncAt ? now - new Date(syncAt).getTime() : null,
      waitingForResend: l.waitingForResend ?? null,
      version: l.version,
      };
    }),
    runs: runs.map(publicRun),
  };
}

async function linkLastSync(ctx: KsContext): Promise<Record<string, { at: Date | null }>> {
  const out: Record<string, { at: Date | null }> = {};
  try {
    const s = await ctx.crm.collection("social_lead_syncs").find({ status: "success" }).sort({ createdAt: -1 }).limit(1).toArray();
    out["crm.ads_leads_pull"] = { at: s[0]?.createdAt ?? null };
    const e = await ctx.crm.collection("extracted_leads").find({ extractionSource: "New CRM" }, { projection: { extractedAt: 1 } }).sort({ extractedAt: -1 }).limit(1).toArray();
    out["crm.leads_capture_extraction"] = { at: e[0]?.extractedAt ?? null };
    const ls = await ctx.crm.collection("lead_sources").find({}, { projection: { lastSyncAt: 1 } }).sort({ lastSyncAt: -1 }).limit(1).toArray();
    out["crm.meta_export_sheets"] = { at: ls[0]?.lastSyncAt ?? null };
    const ad = await ctx.crm.collection("meta_leads").find({ sourceKey: { $regex: "^ad:" } }, { projection: { createdAt: 1 } }).sort({ createdAt: -1 }).limit(1).toArray();
    out["crm.meta_ad_sheets"] = { at: ad[0]?.createdAt ?? null };
    const ws = await ctx.crm.collection("lead_feed_syncs").findOne({ feed: "website" }, { projection: { lastSyncedAt: 1 } });
    out["crm.website_leads_pull"] = { at: ws?.lastSyncedAt ?? null };
  } catch {
    /* status must still render */
  }
  return out;
}
