# 02 — Sales CRM (`onestock_sales_crm`) data inventory and provenance

> **Numbers are PENDING.** The live database could not be queried from this session (a permission guard blocked the read-only connection; see `00-summary.md` > Blockers). Everything below is from the models and writers in code. Doc counts, sizes, live indexes and per-origin counts come from `queries/run-readonly-inventory.cjs`, which writes `queries/results-<timestamp>.md`. Paste the tables from that file into the `Docs` / `Size` / `Count` columns below.
>
> Indexes listed here are the ones **declared in code** (Mongoose `autoIndex` creates them on boot unless disabled). The live set can differ; the script lists the real ones (unique / TTL / partial flagged).

## 1. Collections table

Classification: **T** = target-origin (whole collection belongs to a TARGET flow), **K** = keep (native), **M** = mixed (target-origin and native rows in one collection), **S** = support/config of a target flow (registry, checkpoint, counter; keep and back up), **U** = unknown origin.

| Collection | Model file | Purpose | Written by (flows) | Indexes declared in code (U = unique, TTL, P = partial) | Class | Docs / Size |
|---|---|---|---|---|---|---|
| `extracted_leads` | `src/models/ExtractedLead.ts` | Leads RMs extracted from leads_capture; also the Old CRM import | F1 (`leadExtraction.service.ts:556`), K3 `seed:old-crm` (`fromOldCrm:true`), seed (`isSeed:true`); edited by RMs/admins | `sourceLeadId` U; `extractionBatchId`, `extractedBy`, `extractedAt`, `assignedTo`, `inPool`, `phoneLast10`, `capitalTier`, `partnerSlug`, `sourceCreatedAt`, `status`, `callCount`, `nextFollowUpAt`; compound `(assignedTo,extractedAt)`, `(assignedTo,status,nextFollowUpAt)`, `(assignedTo,lastTelegramMessageAt)`, `telegramIdentity`, `(partnerSlug,extractedAt)`, `(extractedBy,extractedAt)`, `(status,nextFollowUpAt)`, `nameLower`, `searchText`, `isSeed` (`:36-162`) | **M** | PENDING |
| `social_leads` | `src/models/SocialLead.ts` | Leads copied from onestock_ads_leads | F2 only (`sync.service.ts:205,221`); CRM edits (assign, calls, status) | `externalId` U; `originalSource`; `(assignedTo,registeredAt)`, `registeredAt`, `phoneLast10`, `phoneKey`, `(phoneKey,assignedTo)`, `status`, `attribution.utm_source`, `attribution.utm_medium`, `isTest` (`:22,42,93-103`). Planned unique partial `phoneKey` is commented out (`:98-99`) | **T** (F2) | PENDING |
| `social_lead_syncs` | `SocialLeadSync.ts` | Poll run log **and the F2 checkpoint** (`cursor`) | F2 | `createdAt` (`:22`) | **S** (F2) | PENDING |
| `social_lead_counters` | `SocialLeadCounter.ts` | Round-robin position per social source | F2 | `_id` | **S** (F2) | PENDING |
| `social_lead_audits` | `SocialLeadAudit.ts` | Bulk assign/unassign audit on social leads (`leadIds[]`) | admin actions on F2 data | `performedAt` | **T-child** (F2) | PENDING |
| `meta_leads` | `src/models/MetaLead.ts` | Meta ads leads from both sheet paths | F3a, F3b; seed (`isSeed:true`); CRM edits (status, notes[], history[], tags, calls, visit, courseSold) | `leadgen_id` U; `(adId,sourceRowKey)` U P; `(adSourceId,created_time)`, `(sourceKey,created_time)`, `campaign_id`, `(assignedTo,status)`, `(assignedTo,assignedAt)`, `created_time`, `phone`, `phoneKey`, `(phoneKey,assignedTo)`, `emailKey`, `followUpAt`, `(visitStatus,visitDate)`, `(firstContactedAt,assignedAt)`, `reassignRequest.status` P, `tags`, `isSeed`, `(adType,created_time)`, `(leadChannel,created_time)`, `(leadChannel,adId)`, `(courseSold,created_time)`, `touchpoints.refs`, `mergedInto` sparse (`:178-203`). A unique **live-phone** index is created only by `scripts/migrations/002-meta-leads-unique-identity-index.ts` (PENDING: present?) | **T** (F3) except seed | PENDING |
| `lead_sources` | `LeadSource.ts` | Registry of Meta export sheet tabs (enabled, token hash, rmPool, rules, strategy) | F3a auto-register + admin | `key` U (`LeadSource.ts:10`), `(enabled,lastSyncAt)`, `isSeed` | **S** (F3a) | PENDING |
| `ad_sources` | `AdSource.ts` | Registry of ad sheets and their dynamic fields | F3a + F3b | `adId` U; `(channel,archived,createdAt)` | **S** (F3) | PENDING |
| `meta_lead_audit` | `MetaLeadAudit.ts` | Assignment/audit trail (`leadId`, `entity` lead/source/settings/request) | F3 + admin actions | `at`, `(action,at)`, `(leadId,at)`, `isSeed` | **T-child** (rows with `leadId`) / **S** (others) | PENDING |
| `meta_lead_notifications` | `MetaLeadNotification.ts` | In-app notifications (`leadIds[]`) | F3 ingest/distribution, SLA, requests | `(userId,readAt,createdAt)`; **TTL 30 days** on `createdAt` | **T-child** (ephemeral) | PENDING |
| `meta_lead_counters` | `MetaLeadCounter.ts` | Round-robin counters for Meta distribution | F3 distribution | `_id` | **S** (F3) | PENDING |
| `meta_lead_presets` | `MetaLeadPreset.ts` | Per-user saved filters on the Meta page | users | — | **K** | PENDING |
| `calllogs` | `src/models/CallLog.ts` | Every logged call: members, extracted, Meta, social; old-CRM calls; seed | RMs (all sources), K3 import, Smartflo | `(rm,calledAt)`, `(phoneKey,calledAt)`, `(member,calledAt)`, `(lead,calledAt)`, `(leadSource,leadId,calledAt)`, `(leadSource,calledAt)`, `(targetType,calledAt)`, `outcome`, `calledAt`, `(callMode,calledAt)`, `isSeed` (`:41-61`) | **M** | PENDING |
| `call_attempts` | `CallAttempt.ts` | Smartflo click-to-call attempts; `leadId` → **MetaLead** only (`:13`; `services/calling/call.service.ts:97-115`) | RMs via Smartflo | `(rm,createdAt)`, `(leadId,createdAt)`, `(rm,leadId)`, `(destinationNumber,createdAt)`, `providerCallId` U P, `rm` U P (`active:true`) | **M** (rows with `leadId` = F3 child) | PENDING |
| `raw_queries` | `RawQuery.ts` | WhatsApp/Telegram queries logged by RMs, routed to the phone owner (`matchedSource` member/extracted/meta/social, `matchedLeadId`) | RMs | `phoneKey`, `submittedBy`, `owner`, `status`, `(owner,status,createdAt)`, `createdAt` | **M** | PENDING |
| `telegramidentities` | `TelegramIdentity.ts` | Telegram user ↔ CRM record (`member` or `lead` → ExtractedLead); resolution incl. `PARTNER_LEADS_CAPTURE` | Telegram webhook, admin | `chatId`, `member`, `lead`, `assignedRm`, `partnerSlug`, `lastMessageAt`, `optedOut`, `(status,lastMessageAt)`, `(partnerSlug,lastMessageAt)`, `expiresAt` **TTL 0** | **M** | PENDING |
| `telegrammessages` | `TelegramMessage.ts` | Chat messages (`member` / `lead`) | Telegram | `(chatId,telegramMessageId)` U, … `(lead,sentAt)` | **M** | PENDING |
| `telegramroutingaudits` | `TelegramRoutingAudit.ts` | Routing decisions (`leadId`) | Telegram | **TTL 90 days** on `timestamp` | **M** (ephemeral) | PENDING |
| `telegramholdingmessages`, `telegramshareprompts`, `telegrambusinessconnections` | Telegram models | Telegram plumbing | Telegram | holding: **TTL** `expiresAt` | **K** | PENDING |
| `members` | `Member.ts` | Paying/known members (AppX, 50crclub, imports) | K1, K2, imports, admins. **Also touched by target flows:** `adoptOwnerForUnassigned` sets `assignedTo/assignedAt` on unassigned members with the same phone (`crossAssignment.service.ts:176`) and `cascadeOwnership` reassigns members after an admin assigns a target lead (`:127`) | `phone` U, `(source,assignedTo)`, … | **K** (assignment possibly influenced by target flows, not attributable; see 03) | PENDING |
| `payments`, `purchaserecords`, `webhookevents`, `ingestlogs`, `importbatches`, `stagesnapshots` | Payment, PurchaseRecord, WebhookEvent (**TTL 180 d**), IngestLog (**TTL 90 d**), ImportBatch, StageSnapshot | 50 Cr money and member import plumbing | K1, K2, imports, daily scripts | Payment: `transactionId` U P, … | **K** | PENDING |
| `users`, `lookups`, `settings`, `savedviews`, `funnelsteps`, `products`, `brokerpartnerships` | — | App config / staff | admins | Lookup `(type,key)` U | **K**. `settings` holds 3 **S** keys: `lead_extraction` (F1 checkpoint + enabled), `lead_extraction_lock`, `meta_leads` (F3 settings), `social_leads_settings` (F2 routing) | PENDING |
| `smartflo_*` (16 collections: `smartflo_config`, `_numbers`, `_webhooks`, `_webhook_logs`, `_ivr_options`, `_ivr_leads`, `_ivr_lead_events`, `_calls`, `_campaigns`, `_suppression_list`, `_whatsapp_messages`, `_email_*` ×4, `_audit_log`), `smartflo_agents`, `smartflo_calling_config` | `src/modules/smartflo-ivr/models/*`, `SmartfloAgent.ts`, `SmartfloCallingConfig.ts` | IVR / messaging. `smartflo_ivr_leads.leadId` → **Member** only (`modules/smartflo-ivr/models/ivr.ts:32`) | Smartflo | autoIndex OFF (`define.ts:3-7`) | **K** | PENDING |
| `leads_rebuilt`, `importskippedrows` | no model in the CRM code (listed in FCL's comment `freecourselink.com/lib/sales-db.ts:24-26`) | unknown (leftovers from earlier rebuilds?) | none found | — | **U** | PENDING |

The script's `listCollections` will show any collection missing from this table. Each one must be added and classified before a Mode 3 run (DONE criterion).

## 2. Provenance: how to tell where a document came from

| Collection | Origin | Field(s) that prove it | Reliability | Rows with no usable provenance |
|---|---|---|---|---|
| `extracted_leads` | leads_capture (F1) | `fromOldCrm != true` AND `isSeed != true`. Also `extractionSource = 'New CRM'` (`leadExtraction.service.ts:497`) and `sourceLeadId` resolvable in `leads_capture.leads._id` | **High**. F1 is the only writer of non-flagged rows (grep: no other insert into `extracted_leads` outside `seed-heavy`/`seed-old-crm`). Pooled/pulled-back rows keep `sourceLeadId`. Script check: % of sampled `sourceLeadId` found in leads_capture | PENDING. Expect ~0% (required field `sourceLeadId`, `:36`). Leads deleted in FCL's DB after extraction still show F1 provenance through the flags |
| `extracted_leads` | Old CRM import (K3) | `fromOldCrm: true`, `partnerSlug: 'old-crm'`, `extractionSource: 'Old CRM'` (`seed-old-crm/lib.ts:173-174,274-310`); `sourceLeadId` = old CRM `_id` | **High** for "came from old CRM". **Unknown** whether the old CRM itself got them from leads_capture. Script checks whether those `sourceLeadId`s exist in `leads_capture.leads` (if they do, the old CRM was also fed by leads_capture) | — |
| `extracted_leads` | seed / demo | `isSeed: true` | High | — |
| `social_leads` | onestock_ads_leads (F2) | whole collection; `externalId` (+ `duplicateExternalIds`) → `onestock_ads_leads.leads._id`; `leadSource: 'social_media'` | **High** (single writer `sync.service.ts`). Some `externalId`s may no longer exist in the source (admin deletes there); provenance still holds | PENDING (expected 0) |
| `meta_leads` | Meta export sheets (F3a) | `sourceKey` matches `^<spreadsheetId>:<sheetId>$` (no `ad:` prefix), `adSourceId` set, `leadgen_id` = Meta lead id | High | — |
| `meta_leads` | Ad sheets (F3b) | `sourceKey` / `leadgen_id` start with `ad:`; `adId` + `sourceRowKey` | High | — |
| `meta_leads` | seed | `isSeed: true` | High | — |
| `meta_leads` | legacy rows from before ad sheets/touchpoints | `adId: null`, empty `touchpoints` (backfilled by `scripts/migrations/001`, `003`) | Still F3a (sheet sync was the only writer). Medium: the "Legacy" tab | PENDING |
| `calllogs` | per parent | `leadSource` = `extracted_lead` / `meta_ads_lead` / `social_media` / `social_ads_lead` / `member`; legacy rows: `leadSource:null` + `lead` set → extracted (`call.service.ts:51-55`); `fromOldCrm`; `isSeed` | High for the parent's source. Parent-provenance needed for extracted calls (F1 vs old CRM): join `leadId`/`lead` → `extracted_leads.fromOldCrm` | rows with `leadSource:null`, `lead:null`, `member:null`: PENDING |
| `call_attempts` | F3 | `leadId != null` (always a MetaLead) | High | direct dials (`leadId:null`) are not lead data |
| `raw_queries` | per matched record | `matchedSource` ∈ member/extracted/meta/social + `matchedLeadId` | Medium. Routing snapshot at submit time; the query itself is RM-created | rows with `matchedSource:null` (no owner) |
| `telegram*` | F1 (only extracted leads can be linked) | `lead != null` (ExtractedLead) / `leadId`; `resolution = 'PARTNER_LEADS_CAPTURE'` (F1b, no CRM lead) | High | — |
| `members` | native | `source` ∈ IMPORT, APPX_EXPORT, APPX_WEBHOOK, PHONE_LIST, MANUAL, CLUB50 (`src/types/member.ts:3`) | High for the doc. **No provenance for `assignedTo` changes made by target-flow cascades** (no history field) | assignment provenance: 100% unknown |

## 3. Counts per origin per collection (fill from the script)

| Collection | leads_capture (F1) | ads_leads (F2) | Meta export (F3a) | Ad sheets (F3b) | Old CRM (K3) | Seed | AppX/50crclub/native | No provenance |
|---|---|---|---|---|---|---|---|---|
| extracted_leads | `provenance.extracted_by_origin` | — | — | — | idem | idem | — | PENDING |
| social_leads | — | `social_human.total` | — | — | — | — | — | PENDING |
| meta_leads | — | — | `meta_by_path` (meta_export) | `meta_by_path` (ad_sheet) | — | idem | — | — |
| calllogs | `calls_by_source` extracted_lead (minus fromOldCrm) | social_media + social_ads_lead | meta_ads_lead (split by parent path if needed) | idem | fromOldCrm | isSeed | member | leadSource null & no parent |
| call_attempts | — | — | `call_attempts.hasLead` (all F3) | idem | — | — | direct dials | — |
| raw_queries | matchedSource=extracted | social | meta | meta | — | — | member | null |
| telegramidentities / messages | lead != null | — | — | — | (old-CRM leads can also be linked) | — | member | — |
| meta_lead_audit / notifications | — | — | leadId set | leadId set | — | isSeed | — | entity != lead |

Script keys are under `dbs.sales_crm.provenance` in the JSON output.

## 4. Classification summary (DONE criterion)

* **Target-origin, whole collection:** `social_leads` (F2), `meta_leads` minus `isSeed` (F3).
* **Mixed (needs a row filter):** `extracted_leads` (F1 vs old CRM vs seed), `calllogs`, `call_attempts`, `raw_queries`, `telegramidentities`, `telegrammessages`, `telegramroutingaudits`, `meta_lead_audit`, `social_lead_audits`, `meta_lead_notifications`.
* **Support of a target flow (back up, do not delete, needed for Restore):** `social_lead_syncs`, `social_lead_counters`, `lead_sources`, `ad_sources`, `meta_lead_counters`, `settings` keys `lead_extraction`, `meta_leads`, `social_leads_settings`.
* **Keep:** everything else (members, payments, purchaserecords, webhookevents, ingestlogs, importbatches, stagesnapshots, users, lookups, savedviews, funnelsteps, products, brokerpartnerships, smartflo_*, telegram plumbing, meta_lead_presets).
* **Unknown:** `leads_rebuilt`, `importskippedrows`, plus any collection the script finds that is not in this table. Recommendation: keep untouched and out of scope until an owner is identified. They have no writer in current code.
