# 04 — Unlink points (every place to gate)

Proposed shared mechanism: a **link registry** collection `kill_switch_links` in the sales CRM DB (owned by the new Kill Switch app, read by the CRM). One document per link:

```js
{ _id: 'leads_capture_extraction' | 'ads_leads_social' | 'meta_sheets' | 'meta_sheets_export' | 'meta_sheets_ad' | 'fcl_sales_db_read',
  state: 'LINKED' | 'UNLINKING' | 'UNLINKED' | 'MASKED' | 'BACKING_UP' | 'DELETING' | 'KILLED' | 'RESTORING' | 'RELINKING' | 'BACKFILLING' | 'ERROR',
  ingestAllowed: false,        // the ONLY field gates read
  visible: true,               // Mode 2 mask (read paths)
  tombstoneRunId: null,        // Mode 3 permanent: skip keys in kill_switch_tombstones
  version: 12, updatedAt, updatedBy }
```

CRM helper (new, one file, e.g. `src/lib/killSwitch.ts`): `await linkGate(id)` → `{ allowed, reason, state }`. It reads through a **10 s in-process cache** and **fails closed** when the doc says unlinked. If the registry cannot be read, it fails open to the last known value, and to `allowed` only if it never saw a value. That mirrors `src/ingest/dataSource.ts:25-36`, which fails open to today's behaviour. The pattern already exists for AppX/50crclub (`src/ingest/gate.ts`, `getDataSourceMode` with a 30 s cache). Reuse it rather than invent a new one. The 10 s TTL bounds how long a stopped flow can still write after the switch flips. The Kill job therefore waits `TTL + max run time` before taking its snapshot (see 05).

## 1. Gate points per repo

### onestock_sales_crm (all four target flows terminate here)

| # | Flow | Location (current code) | Current behaviour | Proposed gate | Events arriving while paused | Backfill later? |
|---|---|---|---|---|---|---|
| G1 | F1 | `src/services/leadExtraction.service.ts:248-261` (`extractLeads`, after settings load) | `settings.enabled=false` → 400 "disabled by administrator" (`:250-252`) | `if (!(await linkGate('leads_capture_extraction')).allowed) throw AppError('CONFLICT','Lead extraction is paused')`. Keep the existing `enabled` toggle as is (a business setting, not the kill switch) | Nothing arrives: pull model. RMs see "paused" | **Yes, fully.** The source keeps every lead. The watermark (`settings.lead_extraction`) is untouched while paused |
| G2 | F1b | `src/services/telegram/telegramResolution.service.ts:205-215` (before `findSourceLeads`) | Reads leads_capture for unknown Telegram numbers | Skip the external lookup when gated (treat as "no match", resolution `UNKNOWN`) | Message still routed to admin as `NEEDS_ADMIN` | Not needed (no lead copied) |
| G3 | F1 (UI) | `src/features/leads/components/RmExtractLeadsPage.tsx`, `ExtractionSettingsCard.tsx` | Button always active when configured | Read link state from `/api/me` or a small endpoint; disable button + banner. Cosmetic; G1 is the real gate | — | — |
| G4 | F2 | `src/services/socialLeads/sync.service.ts:73` (first line of `syncSocialLeads`) | **No gate.** Runs whenever `SOCIAL_LEADS_DB_URI` is set | Gate first, return `{ok:false, error:'paused by kill switch'}` **without creating a `social_lead_syncs` row** (so the checkpoint stays the last success) | Nothing arrives: pull model | **Yes, fully.** Resumes from `cursor` (`updatedAt > cursor`). Source rows deleted in lead.onestockacademy while paused are lost for the CRM (same as today) |
| G5 | F2 | `src/services/socialLeads/scheduler.ts:19` (`tick`) | Calls sync every 60 s | Covered by G4. Optional: skip `tick` work and log once | — | — |
| G6 | F2 | `src/app/api/cron/social-leads/route.ts:20`, `src/app/api/social-leads/route.ts:22` (admin "Sync") | Run sync | Covered by G4 (same function). Admin button shows "paused" | — | — |
| G7 | F3a | `src/app/api/meta-leads/ingest/route.ts` after auth (`:35`), or top of `ingestBatch()` (`src/services/metaLeads/ingest.service.ts:169`) | `lead_sources.enabled=false` → **200 `{skipped:true}`** (`:176`): the script's cursor advances, rows lost | Gate **before** `ingestBatch`: respond **503** `{ok:false, code:'PAUSED'}` + `Retry-After: 600`. The Apps Script treats 5xx as transient, retries `MAX_RETRIES` times, then throws without moving its cursor (`metaLeadAppsScript.ts:99-101,108-131`). Next 5-min trigger tries again | **Held in the sheet** (cursor not advanced) | **Yes, automatic.** Once 2xx returns, the next trigger sends everything after the cursor. The script logs failures in its execution log every 5 min while paused (noise, harmless). Optional later: a `423`/`PAUSED` code the script understands, to skip retries |
| G8 | F3b | `src/app/api/leads/ingest/route.ts` after auth (`:31`) | **No gate** | Same 503 + `Retry-After` | **Held in the sheet** (rows marked `error: HTTP 503 …`, `ad-sheet-script.gs:148-149`) | **Yes, semi-automatic.** Re-sent by the next `onFormSubmit`/`onChange` of that sheet (`syncRows_(false)` re-sends all non-`synced` rows, `:124`). Idle sheet: one menu click, or add a time trigger (recommended script change, R4) |
| G9 | F3 | `src/services/metaLeads/sla.service.ts` (`checkStaleSources`) via `/api/cron/meta-leads` | Alerts admins when a source stops syncing | Skip sources whose link is not `LINKED` | — | — |
| G10 | F3 | `scripts/seed-meta-leads.ts` | Dev seed through `ingestBatch` | Add the same gate (or leave: dev only) | — | — |
| G11 | all | `src/instrumentation.ts:9-10` | Starts the social poller | No change (G4 covers it). **Do not** rely on unsetting env vars: that needs a restart/redeploy and is not one-click | — | — |

Existing switches that are **not** suitable as the kill switch:
* `LEADS_CAPTURE_DATABASE_URL` / `SOCIAL_LEADS_DB_URI` / `SHEET_SYNC_SECRET` / `LEADS_INGEST_KEY` env vars: removing them needs a redeploy. Removing the ingest secrets also makes the routes answer 503 "Not configured" (`meta-leads/ingest/route.ts:30-33`, `leads/ingest/route.ts:26-29`). That would work as an emergency manual stop, but it is not one-click.
* `lead_sources.enabled`: silent data loss (G7).
* `ad_sources.archived`: hides tabs only.
* `settings.lead_extraction.enabled`: fine for F1 alone, but it is an admin business setting, and an admin re-enabling it would bypass the kill switch. Keep the two separate. The gate is checked **in addition** to it.

### freecourselink.com (FCL)

| # | Flow | Location | Current behaviour | Proposed gate | Paused events | Backfill |
|---|---|---|---|---|---|---|
| G12 | F4 reverse read (CRM → FCL) | `lib/sales-db.ts:33` (`getSalesDb`) used by `lib/partner-revenue.ts`, `lib/partner-payments.ts` | Reads CRM `payments`/`webhookevents` | **Optional**, only if Option B of Open Question 1 is chosen (cut FCL off from the CRM DB): FCL reads link `fcl_sales_db_read` over HTTP (`GET /api/killswitch/links/fcl_sales_db_read`, cached 30 s) or from the registry with its existing `SALES_DB_URI` (read-only find is allowed). If paused, return `{available:false, reason:'paused'}`. The UI already handles `available:false` (`app/admin/payments/PaymentsClient.tsx:86`); today it shows the generic "could not be reached" text, so a `paused` message needs one extra branch | Nothing lost (read) | n/a |
| — | FCL lead capture (`app/api/leads/route.ts`) | writes `leads_capture` | **Do not gate** (source system stays UNTOUCHED per brief) | — | — |

### lead.onestockacademy.com

No change. It only writes its own DB (`onestock_ads_leads`), which stays untouched. Its admin can still delete leads (`app/api/admin/leads/route.ts:135,144`). While F2 is paused those deletions never reach the CRM, and they never did before either.

### 50cr

No change. Neither `fiftycr` nor `50crclub` feeds a target flow. K2 (50crclub HTTP poll) is gated today by `member_data_source` (`src/ingest/gate.ts:15-17`) and must stay `LINKED`. The Kill Switch app must never write `member_data_source`.

### Google Apps Script (outside every repo)

| # | Script | Change | Why |
|---|---|---|---|
| G13 | Ad-sheet script (`docs/ad-sheet-script.gs`) | Add `ScriptApp.newTrigger('syncPendingRows').timeBased().everyMinutes(10)` in `setupTriggers` and move `INGEST_KEY` to Script properties | Automatic backfill of idle sheets after relink (R4); secret hygiene (R14) |
| G14 | Meta export script (`src/config/metaLeadAppsScript.ts`) | Optional: on 503 with `code:'PAUSED'` stop retrying for this run (still keep the cursor) | Less retry noise while paused |

## 2. What is lost vs backfillable (summary)

| Flow | While UNLINKED | Backfill mechanism on RELINK | Can data be lost? |
|---|---|---|---|
| F1 leads_capture | Nothing enters (pull) | RMs extract again. Oldest-first resumes from the watermark; newest-first rescans and skips existing `sourceLeadId`s | No (source keeps everything) |
| F1b Telegram lookup | External lookup skipped | none needed | Only the `PARTNER_LEADS_CAPTURE` hint on new identities during the pause |
| F2 ads_leads | Nothing enters (pull) | Poller resumes at `social_lead_syncs.cursor` (last success) | Only rows deleted in the source during the pause (same as today) |
| F3a Meta export sheets | Script gets 503, keeps its cursor | Next 5-min trigger after relink | No, **provided** the gate answers 5xx (not 200) and nobody edits/deletes sheet rows (a deleted row resets the cursor to 1: `metaLeadAppsScript.ts:73`; re-sending is idempotent) |
| F3b Ad sheets | Rows marked `error: HTTP 503` | Next submission/change event on that sheet, or the menu, or the new time trigger (G13) | No (rows stay in the sheet). Delay only |
| F4 | n/a (no write) | n/a | n/a |
