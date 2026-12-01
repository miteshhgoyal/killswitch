import { KS } from "./config";
import { KsError, type Doc, type KsContext } from "./context";
import { tombstonedKeys } from "./tombstones";

/**
 * Automatic backfill run by RESTORE (and usable as the ads "sync" in tests).
 * Mirrors the CRM's own mapping (investigation 01 §F1/§F2) so rows look the
 * same as CRM-created ones. Source DBs are only read.
 */

function last10(v: unknown): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : null;
}

function normSource(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "online") return "Online";
  if (s === "offline") return "Offline";
  if (!s) return "No Source";
  return "unknown";
}

function attribution(src: Doc): Doc {
  const t: Doc = src.lastTracking ?? src.tracking ?? {};
  return {
    utm_source: t.utm_source ?? null,
    utm_medium: t.utm_medium ?? null,
    utm_campaign: t.utm_campaign ?? null,
    utm_content: t.utm_content ?? null,
    fbclid: t.fbclid ?? null,
    hasFbclid: Boolean(t.fbclid),
    landingUrl: t.landingUrl ?? null,
    referrer: t.referrer ?? null,
    ip: t.ip ?? null,
  };
}

const FILL_IF_EMPTY = ["age", "city", "occupation", "tradingCapital", "tradingExperience"] as const;

/** Upsert one onestock_ads_leads doc into social_leads (by externalId, else phoneKey). */
export async function upsertSocialLead(ctx: KsContext, src: Doc, runId: string): Promise<"inserted" | "updated" | "unchanged"> {
  const col = ctx.crm.collection("social_leads");
  const externalId = String(src._id);
  const phoneKey = last10(src.phone);
  const or: Doc[] = [{ externalId }];
  if (phoneKey) or.push({ phoneKey });
  const existing = await col.findOne({ $or: or });
  const now = ctx.now();
  if (!existing) {
    await col.insertOne({
      externalId,
      name: src.name ?? null,
      email: src.email ?? null,
      phone: src.phone ?? null,
      phoneLast10: phoneKey,
      phoneKey,
      hasPhoneMatch: false,
      matchingSources: [],
      age: src.age ?? null,
      city: src.city ?? null,
      occupation: src.occupation ?? null,
      tradingCapital: src.tradingCapital ?? null,
      tradingExperience: src.tradingExperience ?? null,
      leadSource: "social_media",
      originalSource: normSource(src.source),
      registeredAt: src.createdAt ?? now,
      consent: src.consent ?? false,
      consentAt: src.consentAt ?? null,
      attribution: attribution(src),
      duplicateCount: src.duplicateCount ?? 0,
      lastSubmittedAt: src.lastSubmittedAt ?? null,
      sourceStatus: src.status ?? null,
      sourceNotes: src.notes ?? "",
      isTest: false,
      assignedTo: null,
      assignedAt: null,
      assignedBy: null,
      status: "new",
      crmNotes: "",
      callCount: 0,
      lastCallAt: null,
      nextFollowUpAt: null,
      ksBackfill: { runId, at: now },
      createdAt: now,
      updatedAt: now,
    });
    return "inserted";
  }
  const set: Doc = {
    email: src.email ?? existing.email ?? null,
    phone: src.phone ?? existing.phone ?? null,
    attribution: attribution(src),
    sourceStatus: src.status ?? null,
    sourceNotes: src.notes ?? "",
    lastSubmittedAt: src.lastSubmittedAt ?? existing.lastSubmittedAt ?? null,
    originalSource: normSource(src.source),
  };
  for (const f of FILL_IF_EMPTY) if ((existing[f] == null || existing[f] === "") && src[f] != null) set[f] = src[f];
  const changed = Object.entries(set).some(([k, v]) => JSON.stringify(existing[k] ?? null) !== JSON.stringify(v ?? null));
  const update: Doc = {};
  if (changed) update.$set = { ...set, updatedAt: now };
  if (existing.externalId !== externalId && !(existing.duplicateExternalIds ?? []).includes(externalId)) {
    update.$addToSet = { duplicateExternalIds: externalId };
    update.$inc = { duplicateCount: 1 };
  }
  if (!Object.keys(update).length) return "unchanged";
  await col.updateOne({ _id: existing._id }, update);
  return "updated";
}

export type AdsBatchResult = { pulled: number; inserted: number; updated: number; skippedTombstoned: number; cursor: Date | null; more: boolean };

/**
 * One batch from the saved cursor. The CRM's checkpoint (a social_lead_syncs
 * "success" row) is written only AFTER every upsert of the batch succeeded.
 */
export async function backfillAdsBatch(ctx: KsContext, runId: string, cursor: Date | null): Promise<AdsBatchResult> {
  if (!ctx.socialLeads) throw new KsError("SOURCE_UNAVAILABLE", "SOCIAL_LEADS_MONGODB_URI not connected");
  const src = ctx.socialLeads.collection("leads");
  let docs = await src
    .find(cursor ? { updatedAt: { $gt: cursor } } : {})
    .sort({ updatedAt: 1, _id: 1 })
    .limit(KS.BATCH_SIZE)
    .toArray();
  const full = docs.length === KS.BATCH_SIZE;
  if (full) {
    // Never split one updatedAt value across two batches ($gt would skip the rest).
    const lastTs = +new Date(docs[docs.length - 1].updatedAt);
    const trimmed = docs.filter((d) => +new Date(d.updatedAt) < lastTs);
    if (trimmed.length) docs = trimmed;
  }
  const res: AdsBatchResult = { pulled: docs.length, inserted: 0, updated: 0, skippedTombstoned: 0, cursor, more: full };
  if (!docs.length) return res;
  const tomb = await tombstonedKeys(ctx, "crm.ads_leads_pull", "social_leads", docs.map((d) => String(d._id)));
  for (const d of docs) {
    if (tomb.has(String(d._id))) {
      res.skippedTombstoned++;
      continue;
    }
    const r = await upsertSocialLead(ctx, d, runId);
    if (r === "inserted") res.inserted++;
    else if (r === "updated") res.updated++;
  }
  const newCursor = docs.reduce<Date | null>((m, d) => (d.updatedAt && (!m || new Date(d.updatedAt) > m) ? new Date(d.updatedAt) : m), cursor);
  await ctx.crm.collection("social_lead_syncs").insertOne({
    status: "success",
    cursor: newCursor,
    pulled: res.pulled,
    inserted: res.inserted,
    updated: res.updated,
    skippedTombstoned: res.skippedTombstoned,
    triggeredBy: "killswitch_backfill",
    ksRunId: runId,
    createdAt: ctx.now(),
    finishedAt: ctx.now(),
  });
  res.cursor = newCursor;
  return res;
}

export async function currentAdsCursor(ctx: KsContext): Promise<Date | null> {
  const last = await ctx.crm.collection("social_lead_syncs").find({ status: "success" }).sort({ createdAt: -1 }).limit(1).toArray();
  return last[0]?.cursor ? new Date(last[0].cursor) : null;
}

export async function adsLagMs(ctx: KsContext, cursor: Date | null): Promise<number> {
  if (!ctx.socialLeads) return 0;
  const newest = await ctx.socialLeads.collection("leads").find({}, { projection: { updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(1).toArray();
  if (!newest[0]?.updatedAt) return 0;
  return Math.max(0, +new Date(newest[0].updatedAt) - (cursor ? +cursor : 0));
}

/** Optional bulk extraction of leads_capture leads created while paused (unassigned pool). */
export async function backfillExtraction(ctx: KsContext, runId: string, since: Date): Promise<{ scanned: number; inserted: number; skipped: number }> {
  if (!ctx.leadsCapture) throw new KsError("SOURCE_UNAVAILABLE", "LEADS_CAPTURE_MONGODB_URI not connected");
  const out = { scanned: 0, inserted: 0, skipped: 0 };
  const src = ctx.leadsCapture.collection("leads");
  const dst = ctx.crm.collection("extracted_leads");
  let last: Doc | null = null;
  for (let loop = 0; loop < KS.BACKFILL_MAX_LOOPS; loop++) {
    const f: Doc = last
      ? { $or: [{ createdAt: { $gt: last.createdAt } }, { createdAt: last.createdAt, _id: { $gt: last._id } }] }
      : { createdAt: { $gte: since } };
    const docs = await src.find(f).sort({ createdAt: 1, _id: 1 }).limit(KS.BATCH_SIZE).toArray();
    if (!docs.length) break;
    last = docs[docs.length - 1];
    const tomb = await tombstonedKeys(ctx, "crm.leads_capture_extraction", "extracted_leads", docs.map((d) => String(d._id)));
    for (const d of docs) {
      out.scanned++;
      const sourceLeadId = String(d._id);
      const p10 = last10(d.phone);
      if (tomb.has(sourceLeadId) || d.isDuplicate === true) {
        out.skipped++;
        continue;
      }
      const exists = await dst.findOne({ $or: [{ sourceLeadId }, ...(p10 ? [{ phoneLast10: p10 }] : [])] }, { projection: { _id: 1 } });
      if (exists) {
        out.skipped++;
        continue;
      }
      const now = ctx.now();
      const t: Doc = d.utm ?? d.tracking ?? {};
      await dst.insertOne({
        sourceLeadId,
        extractionBatchId: `ks-${runId}`,
        extractionSource: "New CRM",
        extractedBy: null,
        extractedAt: now,
        assignedTo: null,
        assignedAt: null,
        inPool: true,
        name: d.name ?? null,
        nameLower: d.name ? String(d.name).toLowerCase() : null,
        phone: d.phone ?? null,
        phoneLast10: p10,
        countryCode: d.countryCode ?? "+91",
        country: d.country ?? "India",
        email: d.email ? String(d.email).toLowerCase() : null,
        age: d.age ?? null,
        professionOriginal: d.profession ?? null,
        capitalOriginal: d.capital ?? null,
        partnerId: d.partnerId ?? null,
        partnerSlug: d.partnerSlug ?? "direct",
        partnerName: d.partnerName ?? "Direct",
        source: d.source ?? null,
        referrer: d.referrer ?? null,
        landingUrl: d.landingUrl ?? null,
        utmSource: d.utm_source ?? t.utm_source ?? null,
        utmMedium: d.utm_medium ?? t.utm_medium ?? null,
        utmCampaign: d.utm_campaign ?? t.utm_campaign ?? null,
        sourceStatus: d.status ?? null,
        sourceNotes: d.notes ?? "",
        sourceCreatedAt: d.createdAt ?? null,
        isDuplicate: false,
        duplicateCount: d.duplicateCount ?? 0,
        status: "NEW",
        crmNotes: "",
        callCount: 0,
        isSeed: false,
        ksBackfill: { runId, at: now },
        createdAt: now,
        updatedAt: now,
      });
      out.inserted++;
    }
    if (docs.length < KS.BATCH_SIZE) break;
  }
  return out;
}
