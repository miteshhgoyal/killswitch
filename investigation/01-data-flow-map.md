# 01 — Data-flow map (source → mechanism → target)

Scope: repos `freecourselink.com` (FCL), `lead.onestockacademy.com`, `onestock_sales_crm`, `50cr` (read for consumers only).
All paths are relative to `D:\onestockacademy\`. Line numbers are from the working tree on 30 Nov 2026.
Status legend: **VERIFIED (code)** = read in code; **ASSUMPTION** = inferred, not verified; **PENDING (DB)** = needs `queries/run-readonly-inventory.cjs`.

## 1. Repos at a glance

| Repo | Stack | DB driver | DB(s) it connects to (env var names only) | Background jobs |
|---|---|---|---|---|
| freecourselink.com (FCL, `lead-capture-system`) | Next.js 16.4.3, React 19.3 | mongoose 9.11 | `MONGODB_URI` → db `leads_capture` (read/write). `SALES_DB_URI` + `SALES_DB_NAME` → db `onestock_sales_crm` (**read-only by design**, `lib/sales-db.ts:4-5`) | `instrumentation.ts` internal cron (FOGM/telegram, not lead related) |
| lead.onestockacademy.com | Next.js, mongoose | mongoose | `MONGODB_URI` → db `onestock_ads_leads` (`lib/db.ts:14`) | none for leads |
| onestock_sales_crm | Next.js 16.3.4, React 19.2.8, Mongoose 9.12, ioredis 6 (`CLAUDE.md` Stack) | mongoose + 2 extra raw mongoose connections | `DATABASE_URL` → `onestock_sales_crm` (main). `LEADS_CAPTURE_DATABASE_URL` → `leads_capture` (read, `src/lib/leadsDb.ts:51-56`). `SOCIAL_LEADS_DB_URI` → `onestock_ads_leads` (read, `src/lib/socialLeadsDb.ts:66`). `REDIS_URL` (cache) | `src/instrumentation.ts:5-11` starts the 50crclub poller and the social-leads poller in-process |
| 50cr (backend Express + admin/app/user-web) | Node/Express, mongoose | mongoose | `MONGODB_URI` → `fiftycr` (`EXPECTED_DB_NAME=fiftycr`); `LEGACY_MONGODB_URI` is **empty** in `.env` | internal scheduler (`SCHEDULER_ENABLED`) |

Every Mongo URI points at the same host family `***.onestockacademy.com:27017` (TLS, authSource). The database name is the only difference. **ASSUMPTION:** one cluster/replica set. Whether it is a replica set is still PENDING (DB). The CRM's own rule says "No Mongo transactions (DB may not be a replica set)" (`onestock_sales_crm/CLAUDE.md`, Architecture rules).

## 2. Complete source → target map

| # | Source | Mechanism | Target collection(s) in `onestock_sales_crm` | Trigger(s) | Evidence | Brief treatment |
|---|---|---|---|---|---|---|
| F1 | `leads_capture.leads` (written by FCL `app/api/leads/route.ts:92-148`) | Direct DB read through a second connection (`LEADS_CAPTURE_DATABASE_URL`). Copy into the CRM | `extracted_leads` (+ `settings[key=lead_extraction]` watermark, `settings[key=lead_extraction_lock]`) | **RM button "Extract leads"** → `POST /api/rm/extracted-leads/extract` (`src/app/api/rm/extracted-leads/extract/route.ts:12-20`) → `extractLeads()` (`src/services/leadExtraction.service.ts:230-606`). On demand only, no cron | `leadExtraction.service.ts:408` (source read), `:494-552` (mapping), `:556` (insert), `:577-582` (cursor) | **TARGET** |
| F1b | `leads_capture.leads` | Direct DB read (lookup only, **no lead copy**) | `telegramidentities` (resolution `PARTNER_LEADS_CAPTURE`, `partnerSlug`, `resolutionDetails.sourceLeadId`) | Inbound Telegram message from an unknown number | `src/services/telegram/telegramResolution.service.ts:211-240` ("never create local CRM lead automatically") | TARGET (gate with F1) |
| F1c | `leads_capture.leads` | Direct DB read (admin settings UI) | none (reads distinct partners / health) | Admin > Extracted leads > Settings | `src/app/api/admin/extracted-leads/source-partners/route.ts`, `leadsDb.ts:174-226` | read only, no data |
| F2 | `onestock_ads_leads.leads` (written by `lead.onestockacademy.com/app/api/leads/route.ts:166-212`) | Polling, direct DB read (`SOCIAL_LEADS_DB_URI`), copy + merge by phone | `social_leads` (+ `social_lead_syncs` checkpoint, `social_lead_counters` round-robin) | (a) **in-process timer every 60 s** `src/services/socialLeads/scheduler.ts:10,50-63` started from `src/instrumentation.ts:9-10` (disabled only on serverless, `:55-58`); (b) **cron** `GET/POST /api/cron/social-leads` (Bearer `CRON_SECRET`) `src/app/api/cron/social-leads/route.ts:8-29`; (c) **admin button** `POST /api/social-leads` (`src/app/api/social-leads/route.ts:20-24`) | `src/services/socialLeads/sync.service.ts:73-389` | **TARGET** |
| F3a | Google Sheets that hold the **Meta lead export** (Apps Script served by `GET /api/meta-leads/apps-script`, source `src/config/metaLeadAppsScript.ts`) | Push webhook from Apps Script (time trigger every 5 min, `metaLeadAppsScript.ts:139`), header `x-sync-secret` = `SHEET_SYNC_SECRET`, optional per-source `x-source-token` | `meta_leads` (+ `lead_sources`, `ad_sources`, `meta_lead_audit`, `meta_lead_notifications`, `meta_lead_counters`) | `POST /api/meta-leads/ingest` (`src/app/api/meta-leads/ingest/route.ts:29-54`) → `ingestBatch()` (`src/services/metaLeads/ingest.service.ts:169-252`) | as cited | **TARGET** ("Meta ads leads sheets") |
| F3b | Google Sheets per **ad** (lead-form answer sheets; script `docs/ad-sheet-script.gs`) | Push webhook from Apps Script (`onFormSubmit` + `onChange` triggers, `ad-sheet-script.gs:40-58`), header `x-ingest-key` = `LEADS_INGEST_KEY` | `meta_leads` (same collection, `sourceKey = "ad:<adId>"`), `ad_sources` | `POST /api/leads/ingest` (`src/app/api/leads/ingest/route.ts:25-49`) → `ingestAdLeads()` (`src/services/adLeads/ingest.service.ts:133-250`) | as cited | **TARGET** (also a Meta-ads sheet) |
| F3c | Script | `scripts/seed-meta-leads.ts:85` calls `ingestBatch` | `meta_leads` with `isSeed: true` | manual `pnpm seed:meta-leads` | — | demo data, not a flow |
| F4 | "FCL → sales CRM DB" | **No write path exists.** FCL only *reads* `payments` and `webhookevents` from the CRM DB for partner revenue | none (FCL writes nothing to `onestock_sales_crm`) | FCL admin Payments / partner revenue pages (`lib/partner-revenue.ts:89-107`, `lib/partner-payments.ts:48`) | `freecourselink.com/lib/sales-db.ts:3-27` ("READ ONLY from this app: only `find` queries"); grep of FCL for `getSalesDb` finds only these 3 files | see Open Question 1 |
| K1 | AppX | Webhook `POST /api/webhooks/appx` and CSV import | `members`, `payments`, `purchaserecords`, `webhookevents`, `ingestlogs` | webhook / admin import | gate `src/ingest/gate.ts:7-11` (mode `appx`) | KEEP (inactive) |
| K2 | 50crclub purchases | **HTTP polling** of `VIP_MARKET_ADMIN_URL` (`vip-market-edge.emergent.host/api/admin/purchases`), *not* a direct DB read | `members`, `payments`, `webhookevents`, `ingestlogs` | in-process scheduler (`CLUB50_SCHEDULER_ENABLED=true`), `GET/POST /api/cron/club50-poll`, admin `POST /api/admin/ingest/poll` | `src/ingest/sources/club50/poller.ts:102,208-255`, `src/ingest/gate.ts:15-17`, `src/lib/env.ts:68` | KEEP |
| K3 | Old CRM JSON export (`old-crm-data/*.json`) | One-off script, insert-only | `extracted_leads` + `calllogs` with `fromOldCrm: true`, `partnerSlug: 'old-crm'` | `pnpm seed:old-crm --apply` | `scripts/seed-old-crm.ts:1-24`, `scripts/seed-old-crm/lib.ts:173-174,274-310` | **Not in the brief.** Mixed into `extracted_leads` (see 02) |
| K4 | Smartflo (Tata) telephony / IVR | Webhooks + click-to-call | `call_attempts`, `calllogs`, `smartflo_*` | `/api/webhooks/smartflo/*`, `/api/calls/click-to-call` | `src/models/CallAttempt.ts:13` (leadId → MetaLead) | native, but references target leads |
| K5 | Telegram Business | Webhook | `telegram*` collections (link to `extracted_leads` and `members`) | `/api/webhooks/telegram` | `src/models/TelegramIdentity.ts:11-12`, `TelegramMessage.ts:22-23` | native, references F1 leads |

### Consumers of the UNTOUCHED sources (who reads them)

| Source | Read by | Evidence |
|---|---|---|
| `leads_capture` | FCL itself (owner), sales CRM F1/F1b/F1c. FCL's partner-revenue code joins `leads_capture.leads` with the CRM's payments | `onestock_sales_crm/src/lib/leadsDb.ts`, `freecourselink.com/lib/partner-revenue.ts:181-246` |
| `onestock_ads_leads` | lead.onestockacademy.com (owner, its admin can **delete** leads: `app/api/admin/leads/route.ts:135,144`), sales CRM F2 | as cited |
| `fiftycr` | 50cr backend (owner). FCL writes into it **through the 50cr API** (`POST /api/integrations/fcl/club-account`, `50cr/backend/src/controllers/fclPartner.controller.js`, `routes/fclPartner.routes.js:7`) | not a CRM flow |
| `50crclub` | Not reached through Mongo by any repo in scope (no URI in any `.env`; `LEGACY_MONGODB_URI` empty). The CRM reaches 50crclub purchases over HTTP (K2). **ASSUMPTION:** `vip-market-edge.emergent.host` is the 50crclub backend | `.env` scan |

## 3. Mermaid diagram

```mermaid
flowchart LR
  subgraph FCL[freecourselink.com]
    FCLAPI[/POST /api/leads/]
  end
  subgraph LOA[lead.onestockacademy.com]
    LOAAPI[/POST /api/leads/]
  end
  LC[(leads_capture.leads)]
  AL[(onestock_ads_leads.leads)]
  FCLAPI --> LC
  LOAAPI --> AL

  subgraph Sheets[Google Sheets + Apps Script]
    MS[Meta export sheets\ncursor in DocumentProperties\nevery 5 min]
    AS[Ad lead sheets\n'CRM sync status' column\nonFormSubmit / onChange]
  end

  subgraph CRM[onestock_sales_crm app]
    EX[RM button: POST /api/rm/extracted-leads/extract]
    TG[Telegram resolution lookup]
    SOC[Social poller: in-process 60s\n+ /api/cron/social-leads\n+ admin POST /api/social-leads]
    MI[/POST /api/meta-leads/ingest/]
    AI[/POST /api/leads/ingest/]
    APPX[/POST /api/webhooks/appx/]
    C50[50crclub HTTP poller]
  end

  LC -- read, copy --> EX
  LC -- read lookup --> TG
  AL -- read updatedAt cursor --> SOC
  MS -- x-sync-secret --> MI
  AS -- x-ingest-key --> AI

  subgraph DB[(onestock_sales_crm DB)]
    XL[extracted_leads]
    SL[social_leads]
    ML[meta_leads]
    MEM[members / payments / purchaserecords / webhookevents]
    CL[calllogs / call_attempts / raw_queries / telegram*]
  end
  EX --> XL
  TG --> CL
  SOC --> SL
  MI --> ML
  AI --> ML
  APPX -. inactive .-> MEM
  C50 --> MEM
  XL & SL & ML & MEM --- CL
  MEM -. read only .-> FCLRO[FCL partner revenue\nSALES_DB_URI find only]

  classDef target fill:#fde2e1,stroke:#c0392b;
  classDef keep fill:#e1f5e1,stroke:#27ae60;
  class EX,TG,SOC,MI,AI,XL,SL,ML target;
  class APPX,C50,MEM keep;
```

Red = TARGET flows and the collections they fill; green = KEEP.

## 4. Per-flow deep dive (Workstream B)

### F1 — leads_capture → `extracted_leads` ("extraction button")

* **Entry points (all):** `POST /api/rm/extracted-leads/extract` only (`extract/route.ts:12-20`, role RM). No cron, no script. Related admin endpoints that **move** already-extracted leads but never read the source: `POST /api/admin/extracted-leads/pull-back`, `/assign`, `settings`, `settings/reset-cursor` (`reset-cursor/route.ts:5-8`). F1b Telegram lookup reads the source but copies no lead.
* **Gates that already exist:** `settings.enabled` (Admin > Extracted leads > Settings) checked at `leadExtraction.service.ts:250-252`, read through a 15 s in-process cache (`leadSettings.service.ts:26-27`). Per-RM allow-list `isRmAllowedToExtract` (`:255-257`). Env presence `isLeadsSourceConfigured()` (`:259-261`). The `enabled` flag is a usable **no-redeploy gate** today, except for F1b.
* **Query on the source:** `leads_capture.leads`, filters built from settings (`:317-363`), sorted by `createdAt,_id` (oldest or newest first, `:407`), chunks of 150, max 30 chunks (`:312-313`).
* **Field mapping (source → `extracted_leads`)** (`:494-552`): `_id → sourceLeadId` (**unique index**, `ExtractedLead.ts:36`), `name → name/nameLower`, `phone → phone` + `phoneLast10` (last 10 digits), `countryCode` (default `+91`), `country` (default `India`), `email` (lower-cased), `age`, `profession → professionOriginal`, `capital → capitalOriginal` + `capitalTier` (classified), `partnerId/partnerSlug/partnerName` (default `direct`/`Direct`), `source, referrer, landingUrl, ip, userAgent, device`, `utm_* → utm*` (camelCase), `status → sourceStatus`, `notes → sourceNotes`, `createdAt → sourceCreatedAt`, `isDuplicate`, `duplicateCount`. CRM defaults: `extractionSource: 'New CRM'`, `extractionBatchId` (uuid), `extractedBy/assignedTo = RM`, `extractedAt/assignedAt = now`, `status: 'NEW'`, empty `profile`, `searchText`.
* **Dedupe / skip rules:** in-chunk dedupe by `phoneLast10` (`:443-447`). Skip if `sourceLeadId` already in CRM (`:484`), if the phone is owned by another RM in **any** source (members, Meta, Social, extracted) (`:463-466,486`), if `phoneLast10` already in `extracted_leads` (`:487`), optionally if the phone is an existing member (`:488-490`). Test leads skipped (`:205-212,433`).
* **On duplicates:** skip. Never overwrite and never merge. Insert is `bulkWrite insertOne, ordered:false`; E11000 duplicates are swallowed (`:92-110`).
* **Incremental sync:** watermark `(watermarkCreatedAt, watermarkLeadId)` in `settings[key=lead_extraction].value`, used only for `claimOrder = 'oldest'` and invalidated when the filter fingerprint changes (`leadSettings.service.ts:57-94,212-241`; `leadExtraction.service.ts:388-389,577-583`). With `claimOrder = 'newest'` there is **no checkpoint**: each run re-scans from the newest down and relies on the `sourceLeadId` skip.
* **Copy vs reference:** **both**. A full copy, plus `sourceLeadId` pointing back to `leads_capture.leads._id`.
* **Source-side behaviour:** FCL marks the *existing* lead `isDuplicate = true` when the same person submits again (`freecourselink.com/app/api/leads/route.ts:99-106`), and `createdAt` never moves. With `skipDuplicates`, a person who submitted twice is never extracted (pre-existing behaviour, noted only).
* **Gate insertion point (no redeploy):** top of `extractLeads()` beside `settings.enabled`, and in `telegramResolution.service.ts` before `findSourceLeads` (`:211`). See 04.

### F2 — onestock_ads_leads → `social_leads`

* **Entry points:** in-process poller (`scheduler.ts:14-44`, every 60 s with backoff; started unconditionally on non-serverless, **no env/DB flag**); cron route (`api/cron/social-leads/route.ts`); admin manual sync (`api/social-leads/route.ts:20-24`). One service: `syncSocialLeads(triggeredBy)` (`sync.service.ts:73`).
* **Checkpoint:** `social_lead_syncs.cursor` (max `updatedAt` seen), taken from the **last successful** run (`:104-105`); query `updatedAt > cursor`, sort `updatedAt` asc, batches of 500, 50 s time budget per run (`:120-141`). Overlap lock: a `running` row younger than 10 min (`:77-101`).
* **Field mapping** (`:221-252`): `_id → externalId` (**unique**, `SocialLead.ts:22`), `name, email, phone`, `phoneLast10`, `phoneKey` (canonical via `parsePhone`), `age, city, occupation, tradingCapital, tradingExperience`, `source → originalSource` (normalized Online/Offline/No Source), `createdAt → registeredAt`, `consent, consentAt`, `tracking/lastTracking → attribution{utm_*, fbclid, landingUrl, referrer, ip}` (`:24-55`), `duplicateCount`, `lastSubmittedAt`, `status → sourceStatus`, `notes → sourceNotes`. CRM defaults: `leadSource: 'social_media'`, `status: 'new'`, unassigned.
* **Dedupe / duplicates:** match an existing row by `externalId` **or `phoneKey`** (`:171-173`). If found, update **source-owned fields only** (`:182-205`): email, phone, attribution, sourceStatus/Notes, lastSubmittedAt, originalSource. Fill-if-empty for age/city/occupation/capital/experience. Name kept. A different `externalId` adds it to `duplicateExternalIds` and bumps `duplicateCount`. **So one `social_leads` doc can stand for several source docs (merge stored in `duplicateExternalIds`).** CRM fields (assignment, status, notes, calls) are never overwritten (`SocialLead.ts:58`).
* **Cross-source side effects on insert:** computes `matchingSources` (meta/extracted phone presence, `:208-217`). Auto-assigns to the existing owner across Meta/Social or round-robin (`social_lead_counters`, `settings.service.ts:229-230`), then `adoptOwnerSafely` **writes `assignedTo` onto unassigned records of the same phone in `members`, `extracted_leads`, `meta_leads`, `social_leads`** (`sync.service.ts:307`, `crossAssignment.service.ts:146-191`). It also notifies the existing owner (`:309-321`).
* **Copy vs reference:** copy + `externalId` reference.
* **Source deletions:** never propagated. lead.onestockacademy.com admin can `deleteMany` (`app/api/admin/leads/route.ts:135,144`); the CRM keeps its copy.
* **Gate insertion point:** at the top of `syncSocialLeads()` (covers timer, cron and button), plus in `scheduler.tick()`.
* **Performance note:** `onestock_ads_leads.leads` has no index on `updatedAt` (`lead.onestockacademy.com/lib/models/Lead.ts:147-151`). Each poll is a collection scan + sort. Backfill after a long pause is still correct but slow (time budget 50 s, then resumes next tick).

### F3 — Meta ads sheets → `meta_leads` (two paths into one collection)

**F3a Meta export sheets** (`/api/meta-leads/ingest`):
* Auth `SHEET_SYNC_SECRET` (`route.ts:30-35`), optional per-source token (`ingest.service.ts:77-80`). Source auto-registered in `lead_sources` keyed `"<spreadsheetId>:<sheetId>"` (`:38-74`).
* **Existing gate:** `lead_sources.enabled=false` → returns **HTTP 200 `{skipped:true}`** (`ingest.service.ts:176`). The Apps Script treats any 2xx as done and **advances its row cursor** (`metaLeadAppsScript.ts:99-101,123`). So rows sent while disabled are **dropped from incremental sync**; recovery is the script's `resetAndResync()` (`:149-154`). Do NOT use this gate for the kill switch as is (see 04).
* Mapping: `parseRow` (`src/lib/metaLeads/parse.ts`) → `toInsertDoc` (`ingest.service.ts:82-145`): `leadgen_id` (**unique**), `sourceKey`, `sourceLabel`, `adSourceId`, name/phone/phoneKey/email/emailKey/city, `customFields` (all other columns), Meta columns `ad_id, ad_name, adset_*, campaign_*, form_*, platform, isOrganic`, `leadChannel` (required in body), `adId = toAdId(sourceKey)`, `sourceRowKey = leadgen_id`, `created_time`, initial status from settings, history entry `created`, `ingestBatchId`.
* **One lead per person:** `ingestLeadSubmission` (`identity.service.ts:102-116`, engine `src/lib/metaLeads/identityEngine.ts`). A repeat submission is found by `leadgen_id`/`touchpoints.refs` (noop) or by `phoneKey` (attached as a touchpoint: `$push` new channel or bump count), **never a second lead** (`identity.service.ts:46-94`). Profile gaps are filled only when empty (`fillEmpty`, `:86-93`).
* After insert: `distributeNewLeads` (round-robin `meta_lead_counters`, rules, caps; `distribution.service.ts:225-335`), `adoptOwnerSafely` cross-source cascade (`:317-318`), in-app notifications (`meta_lead_notifications`), audit (`meta_lead_audit`).
* Checkpoint: **in the sheet** (Apps Script DocumentProperties `lastSyncedRow:<sheetId>`, `metaLeadAppsScript.ts:28,72,101`). The CRM keeps only `lead_sources.lastSyncAt`.

**F3b Ad sheets** (`/api/leads/ingest`):
* Auth `LEADS_INGEST_KEY` (`route.ts:26-31`). **No enable/disable gate at all.** `ad_sources.archived` only hides tabs (`AdSource.ts:32-33`).
* Row identity `(adId, sourceRowKey)` (**unique partial index**, `MetaLead.ts:203`); `leadgen_id = "ad:<adId>:<rowKey>"` (`ingest.service.ts:34`).
* Duplicates: unchanged row → skipped; changed row → updates **sheet-derived fields only** (name, phone, email, city, customFields, searchText; `:91-105,189-211`); new row → identity engine (same as F3a). **New ad-sheet leads are NOT auto-distributed** (stay in the unassigned pool, `:23`).
* Checkpoint: **in the sheet** (`CRM sync status` column = `synced`/`error: …`, `ad-sheet-script.gs:124,148`). Rows that got a non-2xx are retried on the next trigger or with the menu "Sync rows not yet synced".
* Security note (pre-existing): the ad-sheet script keeps `INGEST_KEY` in the script source (`ad-sheet-script.gs:19`), visible to every sheet editor.

### F4 — "FCL → sales CRM DB"

There is **no write** from FCL to `onestock_sales_crm`. FCL opens a second connection with `SALES_DB_URI` and only runs `find` on `payments` and `webhookevents` (`freecourselink.com/lib/sales-db.ts:3-27`, `lib/partner-revenue.ts:99-107`). Data in the CRM that originates from FCL's database arrives only through **F1** (the CRM pulling `leads_capture`). Open Question 1 is handled in `00-summary.md` and `06-three-modes-spec.md`.

## 5. Things the brief listed that differ from the code

* "50crclub DB polling" is an **HTTP API** poll, not a Mongo connection (K2).
* `MONGO_URI_*` names from the brief do not exist in any `.env`. Equivalents: `DATABASE_URL`/`SALES_DB_URI` (sales CRM), `LEADS_CAPTURE_DATABASE_URL`/FCL `MONGODB_URI` (leads_capture), `SOCIAL_LEADS_DB_URI`/lead.onestock `MONGODB_URI` (ads_leads), 50cr `MONGODB_URI` (fiftycr). `MONGO_URI_50CRCLUB` and `MONGO_URI_BACKUP` are **missing** (BLOCKER for backup sizing).
* "Meta ads leads sheets" is **two** ingest endpoints (F3a + F3b) writing one collection.
* An undeclared third origin lives in `extracted_leads`: the **Old CRM import** (K3).
