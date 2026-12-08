import { BK_COLL, KS, KS_COLL, backupCollectionName, type LinkId, type RunOptions, type RunState } from "./config";
import { KsError, RAW_READ, fault, type Doc, type KsContext } from "./context";
import { adsLagMs, backfillAdsBatch, backfillExtraction, currentAdsCursor } from "./backfill";
import { insertManyIgnoreDup } from "./dbutil";
import { Checksum, docHash, idKey } from "./hash";
import { readCheckpoint } from "./kill";
import { updateLink } from "./links";
import type { StepEnv, StepExecutor } from "./runner";
import { releaseRunLocks } from "./runner";
import { clearTombstones } from "./tombstones";
import type { Run } from "./types";

const SHEET_LINKS: LinkId[] = ["crm.meta_export_sheets", "crm.meta_ad_sheets"];
const BUSINESS_KEY: Record<string, string> = {
  extracted_leads: "sourceLeadId",
  social_leads: "externalId",
  meta_leads: "leadgen_id",
};
const ROLE_ORDER = ["primary", "calls", "owned"]; // parents first, then children

export async function resolveRestoreSources(ctx: KsContext, run: Run): Promise<Run[]> {
  const ids = run.sourceRunIds?.length ? run.sourceRunIds : run.sourceRunId ? [run.sourceRunId] : [];
  if (!ids.length) throw new KsError("BAD_SOURCE", "source kill run missing");
  const docs = (await ctx.crm.collection(KS_COLL.runs).find({ _id: { $in: ids } }).sort({ createdAt: 1 }).toArray()) as Run[];
  if (!docs.length) throw new KsError("BAD_SOURCE", "source kill run missing");
  return docs;
}

async function manifestFor(ctx: KsContext, runId: string): Promise<Doc | null> {
  return ctx.backup.collection(BK_COLL.manifests).findOne({ _id: runId });
}

function orderedCollections(manifest: Doc): { collection: string; role: string }[] {
  return Object.entries(manifest.collections ?? {})
    .map(([collection, m]) => ({ collection, role: String((m as Doc).role) }))
    .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
}

/* ───────────────────────── dry run ───────────────────────── */

export async function computeRestoreDryRun(ctx: KsContext, sourceOrSources: Run | Run[], options: RunOptions): Promise<Doc> {
  const sources = Array.isArray(sourceOrSources) ? sourceOrSources : [sourceOrSources];
  if (!sources.length) throw new KsError("BAD_SOURCE", "no kill runs to restore");
  const earliest = sources[0];
  const latest = sources[sources.length - 1];
  const sourceIds = sources.map((s) => s._id);
  const mode3Sources = sources.filter((s) => s.mode === "UNLINK_BACKUP_DELETE");
  const out: Doc = {
    at: ctx.now(),
    sourceRunId: latest._id,
    sourceRunIds: sourceIds,
    mode: mode3Sources.length ? "UNLINK_BACKUP_DELETE" : latest.mode,
    modes: sources.map((s) => s.mode),
    collections: {},
    backfill: {},
  };
  let anyManifest = false;
  let allVerified = true;
  let missingVerifiedManifest = false;
  let conflicts = 0;
  for (const src of mode3Sources) {
    const manifest = await manifestFor(ctx, src._id);
    if (!manifest) {
      if (src.verifiedAt) missingVerifiedManifest = true;
      continue;
    }
    anyManifest = true;
    if (!manifest.verified) allVerified = false;
    for (const { collection } of orderedCollections(manifest)) {
      const bkCol = ctx.backup.collection(backupCollectionName(src._id, collection));
      const c = (out.collections[collection] ??= { backup: 0, toRestore: 0, alreadyPresent: 0, conflicts: 0 });
      let last: unknown;
      for (;;) {
        const bk = await bkCol.find(last === undefined ? {} : { _id: { $gt: last } }, RAW_READ).sort({ _id: 1 }).limit(KS.BATCH_SIZE).toArray();
        if (!bk.length) break;
        last = bk[bk.length - 1]._id;
        const live = await ctx.crm.collection(collection).find({ _id: { $in: bk.map((d) => d._id) } }, RAW_READ).toArray();
        const liveMap = new Map(live.map((d) => [idKey(d._id), d]));
        const key = BUSINESS_KEY[collection];
        for (const b of bk) {
          c.backup++;
          const l = liveMap.get(idKey(b._id));
          if (l) {
            if (docHash(l).equals(docHash(b))) c.alreadyPresent++;
            else {
              c.conflicts++;
              conflicts++;
            }
          } else if (key && b[key] != null && (await ctx.crm.collection(collection).countDocuments({ [key]: b[key] }))) {
            c.conflicts++;
            conflicts++;
          } else c.toRestore++;
        }
        if (bk.length < KS.BATCH_SIZE) break;
      }
    }
  }
  out.backupFound = mode3Sources.length > 0 && anyManifest && !missingVerifiedManifest;
  out.backupVerified = mode3Sources.length > 0 && anyManifest && allVerified && !missingVerifiedManifest;
  out.conflicts = conflicts;
  out.tombstonesToClear = await ctx.crm.collection(KS_COLL.tombstones).countDocuments({ runId: { $in: sourceIds } });
  const allColls = [...new Set(sources.flatMap((s) => s.collections ?? []))];
  let hidden = 0;
  let detached = 0;
  for (const coll of allColls) {
    hidden += await ctx.crm.collection(coll).countDocuments({ "ksHidden.runId": { $in: sourceIds } });
    detached += await ctx.crm.collection(coll).countDocuments({ "ksDetached.runId": { $in: sourceIds } });
  }
  out.toUnhide = hidden;
  out.toUndetach = detached;
  const allLinks = [...new Set(sources.flatMap((s) => s.links))];
  for (const l of allLinks) {
    if (l === "crm.ads_leads_pull") {
      const cursor = (await currentAdsCursor(ctx)) ?? (earliest.checkpoints?.[l]?.cursor ? new Date(earliest.checkpoints[l].cursor) : null);
      let pending: number | string = "unknown (source unreachable)";
      try {
        pending = ctx.socialLeads ? await ctx.socialLeads.collection("leads").countDocuments(cursor ? { updatedAt: { $gt: cursor } } : {}) : pending;
      } catch {
        /* reported as unknown */
      }
      out.backfill[l] = { kind: "pull from saved cursor", cursor, pending };
    } else if (l === "crm.leads_capture_extraction") {
      let pending: number | string = "not counted";
      if (options.autoBackfillExtraction && earliest.pausedAt) {
        try {
          pending = ctx.leadsCapture ? await ctx.leadsCapture.collection("leads").countDocuments({ createdAt: { $gte: new Date(earliest.pausedAt) } }) : pending;
        } catch {
          pending = "unknown (source unreachable)";
        }
      }
      out.backfill[l] = {
        kind: options.autoBackfillExtraction ? "button re-enabled + bulk extract of leads created while paused" : "button re-enabled (RMs extract on demand)",
        pending,
      };
    } else if (l === "crm.website_leads_pull") {
      const cp = await readCheckpoint(ctx, l);
      out.backfill[l] = { kind: "CRM re-reads the full website table on its next sync (tombstoned lead_ids skipped)", lastSyncedAt: cp.lastSyncedAt ?? null };
    } else {
      const cp = await readCheckpoint(ctx, l);
      out.backfill[l] = { kind: "waiting for sheet re-send (Apps Script keeps its cursor on 503)", lastIngestAt: cp.lastIngestAt ?? null };
    }
  }
  return out;
}

/* ───────────────────────── RESTORING_DATA ───────────────────────── */

const restoringData: StepExecutor = async (env) => {
  const { ctx, run } = env;
  const sources = await resolveRestoreSources(ctx, run);
  const sourceIds = sources.map((s) => s._id);
  for (const l of run.links) await updateLink(ctx, l, { actualState: "restoring" });
  const mode3Sources = sources.filter((s) => s.mode === "UNLINK_BACKUP_DELETE");
  if (!mode3Sources.length) return { status: "done", counts: { note: "no data to restore in this mode" } };

  const manifests: { src: Run; manifest: Doc }[] = [];
  for (const src of [...mode3Sources].reverse()) {
    const manifest = await manifestFor(ctx, src._id);
    if (manifest) manifests.push({ src, manifest });
  }
  if (!manifests.length) {
    // Kill failed before any backup existed: nothing was deleted.
    return { status: "done", counts: { note: "no backup manifest: nothing was deleted" } };
  }

  const counts: Doc = {};
  const conflicts: Doc[] = [...(run.conflicts ?? [])];
  const done: Doc = { ...(run.progress?.restored ?? {}) };
  const conflictKeys = new Set(conflicts.map((c) => `${c.collection}|${c.id}`));

  for (const { src, manifest } of manifests) {
    for (const { collection } of orderedCollections(manifest)) {
      const progKey = manifests.length === 1 ? collection : `${src._id}:${collection}`;
      if (done[progKey]) {
        counts[collection] = done[progKey];
        continue;
      }
      const bkCol = ctx.backup.collection(backupCollectionName(src._id, collection));
      const c = { restored: 0, alreadyPresent: 0, conflicts: 0 };
      let last: unknown;
      for (;;) {
        const bk = await bkCol.find(last === undefined ? {} : { _id: { $gt: last } }, RAW_READ).sort({ _id: 1 }).limit(KS.BATCH_SIZE).toArray();
        if (!bk.length) break;
        last = bk[bk.length - 1]._id;
        const ids = bk.map((d) => d._id);
        const liveBefore = new Map((await ctx.crm.collection(collection).find({ _id: { $in: ids } }, RAW_READ).toArray()).map((d) => [idKey(d._id), d]));
        const candidates = bk.filter((b) => !liveBefore.has(idKey(b._id)));
        if (candidates.length && !manifest.verified) {
          throw new KsError("NOT_VERIFIED", "backup was never verified and some records are missing live: manual review needed");
        }
        // Idempotent upsert-by-_id: insert only what is missing; never overwrite a live record.
        await insertManyIgnoreDup(ctx.crm.collection(collection), candidates);
        fault(ctx, "batch:RESTORING_DATA");
        const liveAfter = new Map((await ctx.crm.collection(collection).find({ _id: { $in: ids } }, RAW_READ).toArray()).map((d) => [idKey(d._id), d]));
        for (const b of bk) {
          const k = idKey(b._id);
          const l = liveAfter.get(k);
          const same = l && docHash(l).equals(docHash(b));
          if (same) {
            if (liveBefore.has(k)) c.alreadyPresent++;
            else c.restored++;
            continue;
          }
          c.conflicts++;
          if (!conflictKeys.has(`${collection}|${k}`) && conflicts.length < KS.MAX_CONFLICTS_LOGGED) {
            conflictKeys.add(`${collection}|${k}`);
            conflicts.push({
              collection,
              id: k,
              reason: l ? "live record differs from backup (edited or re-created while killed): kept live" : "unique key collision: a record with the same source key was re-created; kept live",
            });
          }
        }
        await env.beat();
        if (bk.length < KS.BATCH_SIZE) break;
      }
      done[progKey] = c;
      const prev = counts[collection] as { restored: number; alreadyPresent: number; conflicts: number } | undefined;
      counts[collection] = prev
        ? { restored: prev.restored + c.restored, alreadyPresent: prev.alreadyPresent + c.alreadyPresent, conflicts: prev.conflicts + c.conflicts }
        : c;
      await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { conflicts, updatedAt: ctx.now() } });
      await env.saveProgress({ restored: done });
    }

    // Verify the restore: every backup doc is live and identical, except logged conflicts.
    for (const { collection } of orderedCollections(manifest)) {
      const bkCol = ctx.backup.collection(backupCollectionName(src._id, collection));
      const a = new Checksum();
      const b = new Checksum();
      let last: unknown;
      for (;;) {
        const bk = await bkCol.find(last === undefined ? {} : { _id: { $gt: last } }, RAW_READ).sort({ _id: 1 }).limit(KS.BATCH_SIZE).toArray();
        if (!bk.length) break;
        last = bk[bk.length - 1]._id;
        const keep = bk.filter((d) => !conflictKeys.has(`${collection}|${idKey(d._id)}`));
        for (const d of keep) b.add(d);
        const live = await ctx.crm.collection(collection).find({ _id: { $in: keep.map((d) => d._id) } }, RAW_READ).toArray();
        for (const d of live) a.add(d);
        if (bk.length < KS.BATCH_SIZE) break;
      }
      if (a.count !== b.count || a.hex !== b.hex) {
        throw new KsError("RESTORE_VERIFY_FAILED", `${collection}: restored data does not match the backup`);
      }
    }
    await ctx.backup.collection(BK_COLL.manifests).updateOne({ _id: src._id }, { $set: { restoredAt: ctx.now(), restoredBy: run._id } });
  }

  let cleared = 0;
  for (const sid of sourceIds) cleared += await clearTombstones(ctx, sid); // only after a verified restore
  await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { verifiedAt: ctx.now() } });
  return { status: "done", counts: { ...counts, conflicts: conflicts.length, tombstonesCleared: cleared } };
};

/* ───────────────────────── RELINK_CHECK ───────────────────────── */

async function writePrivileges(db: { command(c: Doc): Promise<Doc> }): Promise<boolean | null> {
  try {
    const s = await db.command({ connectionStatus: 1, showPrivileges: true });
    const privs: Doc[] = s?.authInfo?.authenticatedUserPrivileges ?? [];
    return privs.some((p) => (p.actions ?? []).some((a: string) => ["insert", "update", "remove", "dropCollection"].includes(a)));
  } catch {
    return null;
  }
}

const relinkCheck: StepExecutor = async ({ ctx, run }) => {
  const counts: Doc = {};
  const needs: [string, KsContext["leadsCapture"]][] = [];
  if (run.links.includes("crm.leads_capture_extraction")) needs.push(["leads_capture", ctx.leadsCapture]);
  if (run.links.includes("crm.ads_leads_pull")) needs.push(["onestock_ads_leads", ctx.socialLeads]);
  for (const [name, db] of needs) {
    if (!db) throw new KsError("SOURCE_UNAVAILABLE", `${name} not configured`);
    await db.command({ ping: 1 }); // read-only health check; throws -> retry with backoff
    const canWrite = await writePrivileges(db);
    counts[name] = { ping: "ok", warning: canWrite ? "source DB user can write (should be read-only)" : null };
  }
  return { status: "done", counts };
};

/* ───────────────────────── BACKFILLING / CATCHING_UP ───────────────────────── */

async function adsLoop(env: StepEnv, untilLagMs: number | null): Promise<Doc> {
  const { ctx, run } = env;
  const sources = await resolveRestoreSources(ctx, run);
  const earliest = sources[0];
  let cursor = (await currentAdsCursor(ctx)) ?? (earliest.checkpoints?.["crm.ads_leads_pull"]?.cursor ? new Date(earliest.checkpoints["crm.ads_leads_pull"].cursor) : null);
  const tot = { batches: 0, pulled: 0, inserted: 0, updated: 0, skippedTombstoned: 0 };
  for (let i = 0; i < KS.BACKFILL_MAX_LOOPS; i++) {
    const r = await backfillAdsBatch(ctx, run._id, cursor);
    tot.batches++;
    tot.pulled += r.pulled;
    tot.inserted += r.inserted;
    tot.updated += r.updated;
    tot.skippedTombstoned += r.skippedTombstoned;
    cursor = r.cursor;
    await env.beat();
    fault(ctx, "batch:BACKFILLING");
    if (!r.more) {
      if (untilLagMs == null) break;
      if ((await adsLagMs(ctx, cursor)) <= untilLagMs) break;
    }
  }
  return { ...tot, cursor, lagMs: await adsLagMs(ctx, cursor) };
}

const backfilling: StepExecutor = async (env) => {
  const { ctx, run } = env;
  const counts: Doc = {};
  for (const l of run.links) await updateLink(ctx, l, { actualState: "backfilling" });
  if (run.links.includes("crm.ads_leads_pull")) counts["crm.ads_leads_pull"] = await adsLoop(env, null);
  if (run.links.includes("crm.leads_capture_extraction")) {
    if (run.options.autoBackfillExtraction) {
      const sources = await resolveRestoreSources(ctx, run);
      const earliest = sources[0];
      if (!run.progress?.extractionBackfilled) {
        counts["crm.leads_capture_extraction"] = await backfillExtraction(ctx, run._id, new Date(earliest.pausedAt ?? ctx.now()));
        await env.saveProgress({ extractionBackfilled: true });
      }
    } else counts["crm.leads_capture_extraction"] = { note: "button re-enabled at go-live; RMs extract on demand" };
  }
  if (run.links.includes("crm.website_leads_pull")) {
    // MySQL source: the CRM pulls it (full table, skips tombstones) on its next timer / cron run or Sync now.
    counts["crm.website_leads_pull"] = { note: "CRM re-pulls the website table on its next sync after go-live" };
  }
  for (const l of run.links.filter((x) => SHEET_LINKS.includes(x))) {
    const cp = await readCheckpoint(ctx, l);
    await updateLink(ctx, l, { waitingForResend: { since: ctx.now(), lastIngestAt: cp.lastIngestAt ?? null } });
    counts[l] = { note: "waiting for sheet re-send", lastIngestAt: cp.lastIngestAt ?? null };
  }
  return { status: "done", counts };
};

const catchingUp: StepExecutor = async (env) => {
  if (!env.run.links.includes("crm.ads_leads_pull")) return { status: "done", counts: { note: "nothing to catch up" } };
  return { status: "done", counts: { "crm.ads_leads_pull": await adsLoop(env, KS.BACKFILL_MAX_LAG_MS) } };
};

/* ───────────────────────── GOING_LIVE / UNHIDING ───────────────────────── */

const goingLive: StepExecutor = async ({ ctx, run }) => {
  for (const l of run.links) {
    await updateLink(ctx, l, {
      desiredState: "active",
      actualState: SHEET_LINKS.includes(l) ? "waiting_resend" : "active",
      lastError: null,
    });
  }
  return { status: "done", counts: { live: run.links } };
};

const unhiding: StepExecutor = async ({ ctx, run }) => {
  const sources = await resolveRestoreSources(ctx, run);
  const sourceIds = sources.map((s) => s._id);
  const colls = [...new Set([...(run.collections ?? []), ...sources.flatMap((s) => s.collections ?? [])])];
  let unhidden = 0;
  let undetached = 0;
  for (const coll of colls) {
    const a = await ctx.crm.collection(coll).updateMany({ "ksHidden.runId": { $in: sourceIds } }, { $unset: { ksHidden: "" } });
    const b = await ctx.crm.collection(coll).updateMany({ "ksDetached.runId": { $in: sourceIds } }, { $unset: { ksDetached: "" } });
    unhidden += a?.modifiedCount ?? 0;
    undetached += b?.modifiedCount ?? 0;
    fault(ctx, "batch:UNHIDING");
  }
  return { status: "done", counts: { unhidden, undetached } };
};

export const restoreStepExecutors: Partial<Record<RunState, StepExecutor>> = {
  RESTORING_DATA: restoringData,
  RELINK_CHECK: relinkCheck,
  BACKFILLING: backfilling,
  CATCHING_UP: catchingUp,
  GOING_LIVE: goingLive,
  UNHIDING: unhiding,
};

export async function finalizeRestore(ctx: KsContext, run: Run): Promise<void> {
  for (const l of run.links) {
    await updateLink(ctx, l, { mode: null, lastError: null, ...(SHEET_LINKS.includes(l) ? {} : { actualState: "active" }) });
  }
  const sourceIds = run.sourceRunIds?.length ? run.sourceRunIds : run.sourceRunId ? [run.sourceRunId] : [];
  if (sourceIds.length) {
    await ctx.crm.collection(KS_COLL.runs).updateMany({ _id: { $in: sourceIds } }, { $set: { restoredBy: run._id, updatedAt: ctx.now() } });
  }
  await releaseRunLocks(ctx, run);
}
