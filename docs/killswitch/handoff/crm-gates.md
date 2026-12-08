# CRM gate handoff (onestock_sales_crm)

The Kill Switch app writes the registry `ks_links` (and `ks_tombstones`) into the **sales CRM database itself**. The CRM must read it at every entry point of the four target flows. **Until this is merged and deployed, pausing a link in the Kill Switch has no effect on the CRM** (the admin UI says so in a banner).

Line numbers below are from `investigation/01-data-flow-map.md` and `04-unlink-points.md` (working tree of 30 Nov 2026). Re-check them before editing.

## 1. Link ids

| Link id (`ks_links._id`) | CRM flow | Entry points to gate |
|---|---|---|
| `crm.leads_capture_extraction` | F1 leads_capture → `extracted_leads` (+ F1b Telegram lookup) | G1, G2, G3 |
| `crm.ads_leads_pull` | F2 onestock_ads_leads → `social_leads` | G4 (covers G5 timer, G6 cron + admin button) |
| `crm.meta_export_sheets` | F3a `POST /api/meta-leads/ingest` → `meta_leads` | G7, G9 |
| `crm.meta_ad_sheets` | F3b `POST /api/leads/ingest` → `meta_leads` | G8 |
| `crm.website_leads_pull` | F5 website MySQL `online_offline_leads` → `website_leads` | G11 (covers timer, cron + Sync now) |

`ks_links` row shape (read only `desiredState`): `{ _id, linkId, desiredState: 'active'|'paused', actualState, mode, checkpoint, lock, lastError, version, updatedAt }`.

**Do NOT gate:** the AppX webhook (`/api/webhooks/appx`, `src/ingest/gate.ts` mode `appx`), the 50crclub poller (`src/ingest/sources/club50/poller.ts`, `/api/cron/club50-poll`, `/api/admin/ingest/poll`), members, payments, Smartflo, Telegram plumbing other than G2. They are KEEP flows. Never read or write `member_data_source` from gate code.

## 2. Gate helper (copy as `src/lib/killSwitch.ts`)

Copied verbatim from `src/lib/killswitch/gate.ts` in the Kill Switch repo (tested there: paused → blocked, active → pass, registry down → fail closed, 10 s cache). Pass `mongoose.connection.db` (same DB as the CRM).

```ts
type GateDb = {
  collection(name: string): { findOne(filter: Record<string, unknown>, options?: Record<string, unknown>): Promise<any> };
};

export type GateResult = { allowed: boolean; reason: "active" | "paused" | "registry_unreadable" | "link_missing" };

export const GATE_CACHE_MS = 10_000;
const cache = new Map<string, { at: number; result: GateResult }>();

export async function linkGate(db: GateDb, linkId: string, now: () => number = Date.now): Promise<GateResult> {
  const hit = cache.get(linkId);
  if (hit && now() - hit.at < GATE_CACHE_MS) return hit.result;
  let result: GateResult;
  try {
    const row = await db.collection("ks_links").findOne({ _id: linkId }, { projection: { desiredState: 1 } });
    if (!row) result = { allowed: false, reason: "link_missing" };
    else if (row.desiredState === "active") result = { allowed: true, reason: "active" };
    else result = { allowed: false, reason: "paused" };
  } catch {
    result = { allowed: false, reason: "registry_unreadable" };
  }
  cache.set(linkId, { at: now(), result });
  return result;
}

/** Throws when unreadable: callers must abort the batch WITHOUT advancing any cursor. */
export async function isTombstoned(db: GateDb, linkId: string, collection: string, sourceKey: string): Promise<boolean> {
  const row = await db.collection("ks_tombstones").findOne({ linkId, collection, sourceKey }, { projection: { _id: 1 } });
  return row != null;
}

export function resetLinkGateCache(): void {
  cache.clear();
}
```

**Fail closed.** A missing row is "paused" too. The Kill Switch creates all four rows (`active`) the first time it starts, so deploy and start the Kill Switch **before** deploying this CRM change, or every flow will stop. Quick check: `db.ks_links.find({}, {desiredState:1})` must list the four ids.

The visibility helper for Mode 2 is in `MASK_COVERAGE.md`.

## 3. Entry points and required paused behaviour

### G1 — Extraction button (`crm.leads_capture_extraction`)
`src/services/leadExtraction.service.ts`, top of `extractLeads()` (around `:248-261`), **before** `acquireExtractionLock` and before any read of leads_capture:

```ts
const gate = await linkGate(mongoose.connection.db!, "crm.leads_capture_extraction");
if (!gate.allowed) {
  throw new AppError("SERVICE_UNAVAILABLE", "Lead extraction is temporarily unavailable"); // HTTP 503, no writes
}
```
Keep the existing `settings.enabled` toggle untouched (it is a business setting, checked in addition).
Inside the per-lead mapping loop (`:484` skip checks), skip a source lead when `await isTombstoned(db, "crm.leads_capture_extraction", "extracted_leads", String(src._id))`. If that call throws, abort the run before the insert and before moving the watermark (`:577-582`).

### G2 — Telegram unknown-number lookup (`crm.leads_capture_extraction`)
`src/services/telegram/telegramResolution.service.ts` before `findSourceLeads` (`:205-215`): when gated, skip the external lookup and continue as "no match" (`NEEDS_ADMIN`). No lead is created there anyway.

### G3 — Extraction UI (cosmetic)
`RmExtractLeadsPage.tsx` / `ExtractionSettingsCard.tsx`: read the link state (small `/api/killswitch/link-state` endpoint or `/api/me`) and disable the button with the text **"Lead extraction is temporarily unavailable"**. G1 is the real gate.

### G4 — Ads poller (`crm.ads_leads_pull`)
`src/services/socialLeads/sync.service.ts`, first line of `syncSocialLeads(triggeredBy)` (`:73`), before the overlap-lock check and before creating any `social_lead_syncs` row:

```ts
const gate = await linkGate(mongoose.connection.db!, "crm.ads_leads_pull");
if (!gate.allowed) {
  logger.info({ triggeredBy, reason: gate.reason }, "skipped_paused");
  return { ok: false, skipped: "skipped_paused" }; // do NOT create a sync row, do NOT advance the cursor
}
```
This one check covers the 60 s timer (`scheduler.ts`), the cron route and the admin "Sync" button. In the per-document loop, skip (count as `skippedTombstoned`) a source doc whose `String(_id)` is tombstoned under `("crm.ads_leads_pull", "social_leads")`. The cursor may move past tombstoned docs (that is the point). If `isTombstoned` throws, fail the run without writing a success row, so the cursor stays at the last success.

The Kill Switch's own Restore backfill writes `social_lead_syncs` rows with `status:'success'`, `triggeredBy:'killswitch_backfill'` and the advanced `cursor`; the poller then continues from there. No CRM change is needed for that.

### G11 — Website leads pull (`crm.website_leads_pull`)
`src/services/socialLeads/website/sync.service.ts`, first step of `syncWebsiteLeads(triggeredBy)`, before the sync lock and before touching `lead_feed_syncs` or MySQL. Paused / missing / unreadable registry = `{ ok: false, skipReason: 'skipped_paused' }`, nothing written, MySQL not read. This one check covers the built-in timer, `/api/cron/website-leads` and the admin "Sync now" (which answers 503 "paused by the Kill Switch").
Every source row whose `lead_id` is tombstoned under `("crm.website_leads_pull", "website_leads")` is skipped (counted in `skipped`). Tombstones are read in one batch per sync; if that read throws, the run fails without a success time (nothing is upserted).
Restore: no Kill Switch backfill (the Kill Switch has no MySQL access). After go-live the CRM's next sync re-reads the full table (upsert by `lead_id`), so everything not tombstoned comes back.

### G7 — Meta export sheets ingest (`crm.meta_export_sheets`)
`src/app/api/meta-leads/ingest/route.ts`, right after the `x-sync-secret` check (`:35`), before `ingestBatch()`:

```ts
const gate = await linkGate(mongoose.connection.db!, "crm.meta_export_sheets");
if (!gate.allowed) {
  return NextResponse.json(
    { ok: false, code: "PAUSED", error: "temporarily paused" },
    { status: 503, headers: { "Retry-After": "600" } }
  );
}
```
**Never** answer `200 {skipped:true}` while paused (that is what `lead_sources.enabled=false` does today, `ingest.service.ts:176`): the Apps Script would advance its cursor and the rows would be lost. 503 keeps the script's cursor in place and the rows are re-sent after relink.
Inside `ingestBatch`, skip rows whose `leadgen_id` is tombstoned under `("crm.meta_export_sheets", "meta_leads")` and answer 200 for them (they were deleted on purpose).

### G8 — Ad sheets ingest (`crm.meta_ad_sheets`)
`src/app/api/leads/ingest/route.ts` after the `x-ingest-key` check (`:31`): same 503 + `Retry-After: 600` block with `"crm.meta_ad_sheets"`. Tombstone key: `leadgen_id` = `"ad:<adId>:<rowKey>"` (`adLeads/ingest.service.ts:34`), collection `meta_leads`.

### G9 — Stale-source alerts
`src/services/metaLeads/sla.service.ts` `checkStaleSources`: skip all sources while `crm.meta_export_sheets` (and for ad sources `crm.meta_ad_sheets`) is paused, so a kill does not page admins.

### G10 — `scripts/seed-meta-leads.ts`
Dev only. Optional: same gate as G7.

## 4. Tests the CRM team should add

1. `linkGate`: active → allowed; paused → blocked; `findOne` throws → blocked (`registry_unreadable`); missing row → blocked; cache: a change is seen after 10 s, not before.
2. G1: with `crm.leads_capture_extraction` paused, `POST /api/rm/extracted-leads/extract` answers 503 "temporarily unavailable", inserts nothing into `extracted_leads`, does not take `lead_extraction_lock`, and leaves `settings.lead_extraction` (watermark) unchanged.
3. G4: with `crm.ads_leads_pull` paused, `syncSocialLeads('cron')`, the cron route and the admin button create **no** `social_lead_syncs` row, write nothing to `social_leads`, and log `skipped_paused`. After setting `active`, the next run continues from the previous success cursor.
4. G7 / G8: paused → HTTP 503 with `Retry-After`, body `code:'PAUSED'`, nothing written to `meta_leads`, `lead_sources`, `ad_sources`, `meta_lead_audit`. Never 200.
5. Tombstones: a tombstoned `externalId` / `sourceLeadId` / `leadgen_id` is never re-created by sync / extraction / ingest; a tombstone read error aborts without advancing the cursor.
6. **Not gated**: with all four `ks_links` rows paused, the AppX webhook and the 50crclub poll still process an event end to end (members/payments written).
7. Registry down (point the gate at a stub that throws): every target entry point refuses (503 / skip), AppX and 50crclub still work.
8. Mask coverage: see `MASK_COVERAGE.md` §4 (a grep test over read sites).

## 5. Deployment order

1. Deploy and start the Kill Switch app (creates `ks_links` with all four links `active`, plus its indexes).
2. Deploy the CRM with this handoff. Check every instance runs the new build (a second instance on an old build is a gate leak).
3. Apply the Apps Script changes (`leads-apps-scripts.md`).
4. Only then use the Kill Switch, starting with a Mode 1 kill + restore of `crm.meta_ad_sheets` (0 rows today) as a smoke test.
