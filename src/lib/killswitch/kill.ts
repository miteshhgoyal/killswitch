import { BK_COLL, KS, KS_COLL, backupCollectionName, checkpointBackupName, type LinkId, type RunState } from "./config";
import { KsError, RAW_READ, fault, type Doc, type KsContext } from "./context";
import { insertManyIgnoreDup } from "./dbutil";
import { getFilter } from "./filters";
import { Checksum, chunk, docHash, idKey } from "./hash";
import { itemGroups, iterItems, writeItems } from "./items";
import { updateLink } from "./links";
import type { StepEnv, StepExecutor } from "./runner";
import { releaseRunLocks } from "./runner";
import { resolveScopes } from "./scope";
import { addTombstones } from "./tombstones";
import type { Run, RunItem } from "./types";

/* ───────────────────────── checkpoints ───────────────────────── */

function pick(doc: Doc | null, path: string): unknown {
  if (!doc) return null;
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Doc)[k] : undefined), doc) ?? null;
}

/** Compact, PII-free flow checkpoint per link (what backfill resumes from). */
export async function readCheckpoint(ctx: KsContext, linkId: LinkId): Promise<Doc> {
  const crm = ctx.crm;
  if (linkId === "crm.leads_capture_extraction") {
    const s = await crm.collection("settings").findOne({ key: "lead_extraction" });
    return {
      watermarkCreatedAt: pick(s, "value.watermarkCreatedAt") ?? pick(s, "watermarkCreatedAt"),
      watermarkLeadId: pick(s, "value.watermarkLeadId") ?? pick(s, "watermarkLeadId"),
      enabled: pick(s, "value.enabled") ?? pick(s, "enabled"),
      settingsUpdatedAt: s?.updatedAt ?? null,
    };
  }
  if (linkId === "crm.website_leads_pull") {
    const s = await crm.collection("lead_feed_syncs").findOne({ feed: "website" });
    return { lastSyncedAt: s?.lastSyncedAt ?? null, status: s?.status ?? null, fetched: s?.fetched ?? null };
  }
  if (linkId === "crm.ads_leads_pull") {
    const last = await crm.collection("social_lead_syncs").find({ status: "success" }).sort({ createdAt: -1 }).limit(1).toArray();
    return { cursor: last[0]?.cursor ?? null, syncId: last[0]?._id ?? null, syncAt: last[0]?.createdAt ?? null };
  }
  const sources = await crm.collection("lead_sources").find({}, { projection: { key: 1, lastSyncAt: 1 } }).toArray();
  const ads = await crm.collection("ad_sources").find({}, { projection: { adId: 1, lastSyncAt: 1 } }).toArray();
  const lastIngestAt = [...sources, ...ads].map((s) => s.lastSyncAt).filter(Boolean).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;
  return {
    sheetCursorsLiveInAppsScript: true,
    lastIngestAt,
    sources: sources.map((s) => ({ key: s.key, lastSyncAt: s.lastSyncAt ?? null })),
    adSources: ads.map((s) => ({ adId: s.adId, lastSyncAt: s.lastSyncAt ?? null })),
  };
}

async function saveCheckpoints(ctx: KsContext, run: Run): Promise<Record<string, Doc>> {
  const cps: Record<string, Doc> = {};
  for (const l of run.links) {
    cps[l] = await readCheckpoint(ctx, l);
    await updateLink(ctx, l, { checkpoint: cps[l], checkpointAt: ctx.now() });
  }
  await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { checkpoints: cps, updatedAt: ctx.now() } });
  run.checkpoints = cps;
  return cps;
}

/* ───────────────────────── PAUSING ───────────────────────── */

async function crmBusy(ctx: KsContext, links: LinkId[]): Promise<string | null> {
  const now = ctx.now().getTime();
  if (links.includes("crm.leads_capture_extraction")) {
    const lock = await ctx.crm.collection("settings").findOne({ key: "lead_extraction_lock" });
    const until = [pick(lock, "value.lockedUntil"), pick(lock, "value.expiresAt"), pick(lock, "lockedUntil"), pick(lock, "expiresAt")]
      .filter(Boolean)
      .map((d) => new Date(d as string).getTime());
    if (until.some((t) => t > now)) return "extraction lock held";
  }
  if (links.includes("crm.ads_leads_pull")) {
    const running = await ctx.crm.collection("social_lead_syncs").countDocuments({
      status: "running",
      createdAt: { $gt: new Date(now - KS.CRM_SOCIAL_SYNC_RUNNING_MAX_AGE_MS) },
    });
    if (running > 0) return "social poll in progress";
  }
  if (links.includes("crm.website_leads_pull")) {
    const running = await ctx.crm.collection("lead_feed_syncs").countDocuments({
      feed: "website",
      status: "running",
      startedAt: { $gt: new Date(now - KS.CRM_WEBSITE_SYNC_RUNNING_MAX_AGE_MS) },
    });
    if (running > 0) return "website leads sync in progress";
  }
  return null;
}

const pausing: StepExecutor = async ({ ctx, run, saveProgress }) => {
  if (!run.progress?.checkpointsSaved) {
    await saveCheckpoints(ctx, run); // checkpoints first, before anything changes
    await saveProgress({ checkpointsSaved: true });
  }
  let pausedAt = run.pausedAt ? new Date(run.pausedAt) : null;
  if (!pausedAt) {
    pausedAt = ctx.now();
    for (const l of run.links) {
      await updateLink(ctx, l, { desiredState: "paused", actualState: "pausing", mode: run.mode, pausedAt, lastError: null });
    }
    await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { pausedAt, updatedAt: ctx.now() } });
    run.pausedAt = pausedAt;
  }
  fault(ctx, "batch:PAUSING");
  const drainUntil = new Date(pausedAt.getTime() + KS.GATE_CACHE_MS + KS.DRAIN_MARGIN_MS);
  if (ctx.now() < drainUntil) return { status: "wait", until: drainUntil, note: "waiting for CRM gate caches to expire" };
  const busy = await crmBusy(ctx, run.links);
  if (busy) {
    if (ctx.now().getTime() - pausedAt.getTime() > KS.PAUSE_MAX_WAIT_MS) throw new KsError("PAUSE_TIMEOUT", `CRM still busy: ${busy}`);
    return { status: "wait", until: new Date(ctx.now().getTime() + 5_000), note: busy };
  }
  for (const l of run.links) await updateLink(ctx, l, { actualState: "paused" });
  return { status: "done", counts: { pausedAt } };
};

/* ───────────────────────── SNAPSHOTTING ───────────────────────── */

const snapshotting: StepExecutor = async ({ ctx, run }) => {
  await saveCheckpoints(ctx, run); // authoritative values, taken after the drain
  if (run.mode === "UNLINK_ONLY") return { status: "done", counts: { checkpoints: Object.keys(run.checkpoints ?? {}).length } };
  const scopes = await resolveScopes(ctx, run.links, run.options);
  fault(ctx, "batch:SNAPSHOTTING");
  const n = await writeItems(ctx, run._id, scopes);
  const collections = [...new Set(scopes.flatMap((s) => [s.collection, ...s.children.map((c) => c.collection)]))];
  await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { collections, updatedAt: ctx.now() } });
  run.collections = collections;
  const counts: Doc = { itemsWritten: n };
  for (const s of scopes) counts[s.linkId] = { primary: s.targets.length, detached: s.detached.length, skipped: s.skipped.length, shared: s.shared.length };
  return { status: "done", counts };
};

/* ───────────────────────── MASKING (Mode 2) ───────────────────────── */

async function flagItems(ctx: KsContext, run: Run, roles: RunItem["role"][], field: "ksHidden" | "ksDetached"): Promise<number> {
  let n = 0;
  const at = ctx.now();
  for await (const batch of iterItems(ctx, { runId: run._id, role: { $in: roles }, vanished: { $ne: true } })) {
    const byColl = new Map<string, unknown[]>();
    for (const it of batch) byColl.set(it.collection, [...(byColl.get(it.collection) ?? []), it.docId]);
    for (const [coll, ids] of byColl) {
      const r = await ctx.crm
        .collection(coll)
        .updateMany({ _id: { $in: ids }, [field]: { $exists: false } }, { $set: { [field]: { runId: run._id, at } } });
      n += r?.modifiedCount ?? 0;
    }
    fault(ctx, `batch:${field}`);
  }
  return n;
}

const masking: StepExecutor = async ({ ctx, run }) => {
  const hidden = await flagItems(ctx, run, ["primary", "owned", "calls"], "ksHidden");
  const detached = await flagItems(ctx, run, ["detached"], "ksDetached");
  return { status: "done", counts: { hidden, detached } };
};

/* ───────────────────────── BACKING_UP (Mode 3) ───────────────────────── */

export function backedRoles(run: Pick<Run, "options">): RunItem["role"][] {
  return (run.options.callsPolicy as string) === "KEEP_HIDDEN" ? ["primary", "owned"] : ["primary", "owned", "calls"];
}

async function backupCheckpointDocs(ctx: KsContext, run: Run): Promise<number> {
  const rows: Doc[] = [];
  for (const l of run.links) {
    for (const cp of getFilter(l).checkpoints) {
      let cur = ctx.crm.collection(cp.collection).find(cp.filter, RAW_READ);
      if (cp.sort) cur = cur.sort(cp.sort);
      if (cp.limit) cur = cur.limit(cp.limit);
      for (const d of await cur.toArray()) rows.push({ _id: `${l}|${cp.collection}|${idKey(d._id)}`, linkId: l, collection: cp.collection, label: cp.label, doc: d });
    }
  }
  return insertManyIgnoreDup(ctx.backup.collection(checkpointBackupName(run._id)), rows);
}

/** One pass over the snapshot: copy missing docs, refresh changed ones. Returns #changes. */
async function backupPass(env: StepEnv, pass: number): Promise<number> {
  const { ctx, run } = env;
  let changed = 0;
  for await (const batch of iterItems(ctx, { runId: run._id, role: { $in: backedRoles(run) }, vanished: { $ne: true } })) {
    const byColl = new Map<string, RunItem[]>();
    for (const it of batch) byColl.set(it.collection, [...(byColl.get(it.collection) ?? []), it]);
    for (const [coll, items] of byColl) {
      const ids = items.map((i) => i.docId);
      const live = await ctx.crm.collection(coll).find({ _id: { $in: ids } }, RAW_READ).toArray();
      const bkCol = ctx.backup.collection(backupCollectionName(run._id, coll));
      const bk = await bkCol.find({ _id: { $in: ids } }, RAW_READ).toArray();
      const liveMap = new Map(live.map((d) => [idKey(d._id), d]));
      const bkMap = new Map(bk.map((d) => [idKey(d._id), d]));
      const toInsert: Doc[] = [];
      for (const it of items) {
        const k = idKey(it.docId);
        const l = liveMap.get(k);
        if (!l) {
          // Gone from the CRM before we copied it: nothing to back up or delete.
          // Drop it from this run's (not yet verified) working copy too, by explicit _id.
          await ctx.crm.collection(KS_COLL.runItems).updateOne({ _id: it._id }, { $set: { vanished: true } });
          if (bkMap.has(k)) await bkCol.deleteMany({ _id: { $in: [it.docId] } });
          changed++;
          continue;
        }
        const b = bkMap.get(k);
        if (!b) {
          toInsert.push(l);
          if (pass > 1) changed++;
        } else if (!docHash(l).equals(docHash(b))) {
          await bkCol.replaceOne({ _id: l._id }, l);
          changed++;
        }
      }
      await insertManyIgnoreDup(bkCol, toInsert);
    }
    await env.beat();
    fault(ctx, "batch:BACKING_UP");
    await env.checkCancelled();
  }
  return changed;
}

/** Records created after the snapshot that match the filter (should be none while paused). */
async function rescope(ctx: KsContext, run: Run): Promise<number> {
  const scopes = await resolveScopes(ctx, run.links, run.options);
  const before = await ctx.crm.collection(KS_COLL.runItems).countDocuments({ runId: run._id });
  await writeItems(ctx, run._id, scopes);
  const after = await ctx.crm.collection(KS_COLL.runItems).countDocuments({ runId: run._id });
  return after - before;
}

async function manifestCollections(ctx: KsContext, run: Run): Promise<Doc> {
  const out: Doc = {};
  for (const g of await itemGroups(ctx, run._id)) {
    if (!backedRoles(run).includes(g.role)) continue;
    const ck = new Checksum();
    const bkCol = ctx.backup.collection(backupCollectionName(run._id, g.collection));
    for await (const batch of iterItems(ctx, { runId: run._id, collection: g.collection, role: g.role, vanished: { $ne: true } })) {
      const docs = await bkCol.find({ _id: { $in: batch.map((b) => b.docId) } }, RAW_READ).toArray();
      for (const d of docs) ck.add(d);
    }
    out[g.collection] = { role: g.role, linkIds: g.linkIds, items: g.count, ...ck.toJSON() };
  }
  return out;
}

const backingUp: StepExecutor = async (env) => {
  const { ctx, run } = env;
  const manifests = ctx.backup.collection(BK_COLL.manifests);
  await manifests.updateOne(
    { _id: run._id },
    {
      $setOnInsert: {
        createdAt: ctx.now(),
        links: run.links,
        mode: run.mode,
        options: run.options,
        filterVersions: Object.fromEntries(run.links.map((l) => [l, getFilter(l).version])),
        checkpoints: run.checkpoints,
        verified: false,
        state: "BACKING_UP",
      },
    },
    { upsert: true }
  );
  const cpDocs = await backupCheckpointDocs(ctx, run);
  let pass = Number(run.progress?.backupPass ?? 0);
  let lastChanged = -1;
  let boundary = ctx.now();
  for (;;) {
    pass++;
    if (pass > KS.BACKUP_MAX_PASSES) throw new KsError("BACKUP_UNSTABLE", `records kept changing after ${KS.BACKUP_MAX_PASSES} passes`);
    boundary = ctx.now();
    let changed = await backupPass(env, pass);
    if (pass > 1) changed += await rescope(ctx, run);
    await env.saveProgress({ backupPass: pass, backupBoundary: boundary, backupLastChanged: changed });
    lastChanged = changed;
    if (pass > 1 && changed === 0) break;
  }
  const collections = await manifestCollections(ctx, run);
  await manifests.updateOne({ _id: run._id }, { $set: { collections, boundary, state: "BACKED_UP", passes: pass } });
  return { status: "done", counts: { passes: pass, lastChanged, checkpointDocs: cpDocs, collections: Object.keys(collections).length } };
};

/* ───────────────────────── VERIFYING ───────────────────────── */

const verifying: StepExecutor = async (env) => {
  const { ctx, run } = env;
  const manifest = await ctx.backup.collection(BK_COLL.manifests).findOne({ _id: run._id });
  if (!manifest?.collections) throw new KsError("VERIFY_FAILED", "backup manifest missing");
  const problems: string[] = [];
  const counts: Doc = {};
  for (const g of await itemGroups(ctx, run._id)) {
    if (!backedRoles(run).includes(g.role)) continue;
    const m = manifest.collections[g.collection];
    const liveCk = new Checksum();
    const bkCk = new Checksum();
    const bkCol = ctx.backup.collection(backupCollectionName(run._id, g.collection));
    let filterMatches = 0;
    for await (const batch of iterItems(ctx, { runId: run._id, collection: g.collection, role: g.role, vanished: { $ne: true } })) {
      const ids = batch.map((b) => b.docId);
      for (const d of await ctx.crm.collection(g.collection).find({ _id: { $in: ids } }, RAW_READ).toArray()) liveCk.add(d);
      for (const d of await bkCol.find({ _id: { $in: ids } }, RAW_READ).toArray()) bkCk.add(d);
      if (g.role === "primary") {
        // Live recount with the EXACT provenance filter of each link.
        for (const l of g.linkIds) {
          const linkIds = batch.filter((b) => b.linkId === l).map((b) => b.docId);
          if (linkIds.length) {
            filterMatches += await ctx.crm.collection(g.collection).countDocuments({ $and: [getFilter(l).primary.filter, { _id: { $in: linkIds } }] });
          }
        }
      }
      await env.beat();
    }
    const bkTotal = await bkCol.countDocuments({});
    counts[g.collection] = { items: g.count, live: liveCk.count, backup: bkCk.count, backupTotal: bkTotal };
    if (!m) problems.push(`${g.collection}: not in manifest`);
    else {
      if (liveCk.count !== g.count || bkCk.count !== g.count || bkTotal !== g.count) problems.push(`${g.collection}: count mismatch`);
      if (liveCk.hex !== bkCk.hex) problems.push(`${g.collection}: live checksum != backup checksum`);
      if (m.count !== bkCk.count || m.checksum !== bkCk.hex) problems.push(`${g.collection}: backup != manifest`);
    }
    if (g.role === "primary" && filterMatches !== g.count) problems.push(`${g.collection}: ${g.count - filterMatches} records no longer match the filter`);
  }
  fault(ctx, "batch:VERIFYING");
  if (problems.length) {
    await ctx.backup.collection(BK_COLL.manifests).updateOne({ _id: run._id }, { $set: { verified: false, state: "VERIFY_FAILED", problems } });
    throw new KsError("VERIFY_FAILED", `backup verification failed, nothing deleted: ${problems.join("; ")}`);
  }
  const at = ctx.now();
  await ctx.backup.collection(BK_COLL.manifests).updateOne({ _id: run._id }, { $set: { verified: true, verifiedAt: at, state: "VERIFIED" } });
  await ctx.crm.collection(KS_COLL.runs).updateOne({ _id: run._id }, { $set: { verifiedAt: at } });
  return { status: "done", counts };
};

/* ───────────────────────── DELETING ───────────────────────── */

const ROLE_ORDER: RunItem["role"][] = ["calls", "owned", "primary"]; // children first

const deleting: StepExecutor = async (env) => {
  const { ctx, run } = env;
  const manifest = await ctx.backup.collection(BK_COLL.manifests).findOne({ _id: run._id });
  if (!manifest?.verified) throw new KsError("NOT_VERIFIED", "backup not verified: delete refused");
  const counts: Doc = {};
  if ((run.options.callsPolicy as string) === "KEEP_HIDDEN") counts.callsHidden = await flagItems(ctx, run, ["calls"], "ksHidden");
  counts.detached = await flagItems(ctx, run, ["detached"], "ksDetached");
  const done: Doc = { ...(run.progress?.deleted ?? {}) };
  const groups = (await itemGroups(ctx, run._id)).filter((g) => backedRoles(run).includes(g.role));
  groups.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
  for (const g of groups) {
    if (done[g.collection]) continue;
    const bkCol = ctx.backup.collection(backupCollectionName(run._id, g.collection));
    let deleted = 0;
    let last: unknown;
    // The _id list comes from the VERIFIED backup collection, never from re-running the filter.
    for (;;) {
      const f = last === undefined ? {} : { _id: { $gt: last } };
      const bk = await bkCol.find(f, RAW_READ).sort({ _id: 1 }).limit(KS.BATCH_SIZE).toArray();
      if (!bk.length) break;
      last = bk[bk.length - 1]._id;
      const ids = bk.map((d) => d._id);
      const live = await ctx.crm.collection(g.collection).find({ _id: { $in: ids } }, RAW_READ).toArray();
      const bkMap = new Map(bk.map((d) => [idKey(d._id), d]));
      const toDelete: unknown[] = [];
      for (const l of live) {
        const b = bkMap.get(idKey(l._id))!;
        if (!docHash(l).equals(docHash(b))) {
          throw new KsError("CHANGED_SINCE_VERIFY", `${g.collection}: a record changed after verification; delete stopped`);
        }
        toDelete.push(l._id);
      }
      for (const part of chunk(toDelete, KS.BATCH_SIZE)) {
        if (!part.length) continue;
        const r = await ctx.crm.collection(g.collection).deleteMany({ _id: { $in: part } });
        deleted += r?.deletedCount ?? 0;
      }
      await env.beat();
      fault(ctx, "batch:DELETING");
      if (bk.length < KS.BATCH_SIZE) break;
    }
    done[g.collection] = true;
    counts[g.collection] = deleted;
    await env.saveProgress({ deleted: done });
  }
  return { status: "done", counts };
};

/* ───────────────────────── TOMBSTONING ───────────────────────── */

const tombstoning: StepExecutor = async (env) => {
  const { ctx, run } = env;
  let n = 0;
  for await (const batch of iterItems(ctx, { runId: run._id, role: "primary", vanished: { $ne: true } })) {
    const groups = new Map<string, { linkId: LinkId; collection: string; keys: string[] }>();
    for (const it of batch) {
      const k = `${it.linkId}|${it.collection}`;
      const g = groups.get(k) ?? { linkId: it.linkId, collection: it.collection, keys: [] };
      g.keys.push(...(it.sourceKeys ?? []));
      groups.set(k, g);
    }
    for (const g of groups.values()) n += await addTombstones(ctx, run._id, g.linkId, g.collection, [...new Set(g.keys)]);
    await env.beat();
    fault(ctx, "batch:TOMBSTONING");
  }
  return { status: "done", counts: { tombstones: n } };
};

export const killStepExecutors: Partial<Record<RunState, StepExecutor>> = {
  PAUSING: pausing,
  SNAPSHOTTING: snapshotting,
  MASKING: masking,
  BACKING_UP: backingUp,
  VERIFYING: verifying,
  DELETING: deleting,
  TOMBSTONING: tombstoning,
};

export async function finalizeKill(ctx: KsContext, run: Run): Promise<void> {
  const actual = run.mode === "UNLINK_ONLY" ? "paused" : run.mode === "UNLINK_MASK" ? "masked" : "deleted";
  for (const l of run.links) await updateLink(ctx, l, { actualState: actual, mode: run.mode, lastError: null });
  if (run.mode === "UNLINK_BACKUP_DELETE") {
    await ctx.backup.collection(BK_COLL.manifests).updateOne({ _id: run._id }, { $set: { state: "DONE", doneAt: ctx.now() } });
  }
  await releaseRunLocks(ctx, run);
}
