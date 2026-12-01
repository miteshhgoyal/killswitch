# 06 — Three modes per target source

Links (registry ids, see 04): `leads_capture_extraction` (F1 + F1b), `ads_leads_social` (F2), `meta_sheets` (F3a + F3b; optionally split into `meta_sheets_export` / `meta_sheets_ad`). F4 has no CRM data (see Open Question 1 at the end).

Common rule for every mode: **unlink first, then act on data**. Every mode ends in a state where `ingestAllowed=false` until the matching Relink.

---

## MODE 1 — UNLINK ONLY (stop the flow, keep all data, store checkpoint)

| Link | Steps | Checkpoint stored in the run manifest | Relink | Automatic backfill |
|---|---|---|---|---|
| F1 | `ingestAllowed=false` → G1, G2 (and the UI banner G3) block. Wait 10 s + extraction lock | `settings.lead_extraction.value.{watermarkCreatedAt, watermarkLeadId, cursorFingerprint}` (read only, for reference: it does not move while paused) | `ingestAllowed=true` | On demand: next RM extraction continues from the watermark |
| F2 | `ingestAllowed=false` → G4 returns before creating a sync row. Wait until no `running` sync row < 10 min | last successful `social_lead_syncs.cursor` + its `_id` | `ingestAllowed=true` | Poller ≤ 60 s later, `updatedAt > cursor` |
| F3 | `ingestAllowed=false` → G7/G8 answer **503 + Retry-After**; G9 mutes stale alerts | none in the CRM (cursors live in the sheets). Store `lead_sources.lastSyncAt` / `ad_sources.lastSyncAt` per source for the report | `ingestAllowed=true` | F3a next 5-min trigger; F3b next sheet event / time trigger (G13) |

Data: untouched. Risks: R2 (gate leak), R3 avoided by the 503 design.

---

## MODE 2 — UNLINK + MASK (stop flow, keep data, hide it)

### Recommendation: view-layer rule driven by the registry (no per-document flag)

* Every target collection is either fully one source (`social_leads` F2, `meta_leads` F3 minus seed) or split by flags that already exist (`extracted_leads`: `fromOldCrm`/`isSeed`). The mask can therefore be a **query rule** (`visible=false` on the link → add a clause). No data write, instant on/off, nothing to undo, and no backup needed for Mode 2.
* A per-document `hidden:true` field would need `updateMany` on 100% of the rows, which changes `updatedAt` on social leads (harmless) and on nothing else, but it must be **reverted** on unmask, and every new read path must still check the field. The leak risk is the same, with more writes. Only worth it if a future link is a *subset* that no existing field can express.
* The repo already has two working precedents for "hide a slice everywhere": the **Old CRM switch** (`oldCrmFilter` / `withOldCrm`, `src/lib/dataMode.ts:39-55`, applied in `buildCallFilter`, `buildExtractedLeadFilter`, every call-history read) and **sub-admin product scope** ("Meta leads by channel, Social leads by source", pages vanish via `scopedPages`; `src/lib/productScope.ts`, `src/services/productScope.service.ts`). Build `maskClause(link)` the same way and apply it in the same helpers.

Mask clauses:
* F1: `extracted_leads`: `{ $or: [{ fromOldCrm: true }, { isSeed: true }] }` stays visible; `calllogs`: hide `{leadSource:'extracted_lead', fromOldCrm:{$ne:true}}` **and** legacy `{leadSource:null, lead:{$ne:null}}` rows whose lead is F1. The legacy case needs an `$in` of F1 ids or a one-time backfill of `leadSource` on those calls; PENDING count `calls_by_source` with `hasLegacyLead:true`.
* F2: `social_leads`: everything; `calllogs {leadSource:{$in:['social_media','social_ads_lead']}}`.
* F3: `meta_leads {isSeed:{$ne:true}}`; `calllogs {leadSource:'meta_ads_lead'}`; `call_attempts {leadId:{$ne:null}}`.

### Every read path that must respect the mask (from code; per-file count of `Model.find/count/aggregate/exists/distinct` sites)

| Area | Files (sites) | Leak if not masked |
|---|---|---|
| **Pages / nav** | `src/config/adminPages.ts:37-39` (keys `extracted-leads`, `meta-leads`, `social-leads`, each with its `apis` and `exports`), RM pages `/rm/extract-leads`, `/rm/meta-leads`, `/rm/social-leads` | Whole page visible → **hide pages first** (cheapest, biggest cut) |
| Extracted leads (F1) | `services/extractedLead.service.ts` (16), `extractedLeadQuery.ts` (`buildExtractedLeadFilter`), `filterOptions.service.ts` (2), `export.service.ts` (3) | list, KPIs, drilldowns, export |
| Meta leads (F3) | `metaLeads/lead.service.ts` (13), `analytics.service.ts` (8), `requests.service.ts` (5), `distribution.service.ts` (5), `adLeads/adSource.service.ts` (5), `metaLeads/settings.service.ts` (3), `metaLeads/export.service.ts` (3), `assignment.service.ts` (3), `bulk.service.ts` (2), `metaPayments.service.ts` (1), `adPerformance.service.ts` (1), `sla.service.ts` (1), `query.ts` (`buildMetaLeadFilter`), `/api/meta-leads/badge`, `/notifications` | list, ad tabs, analytics, ad performance, payments of Meta leads, reassign requests, notification badge |
| Social leads (F2) | `socialLeads/socialLead.service.ts` (22, incl. `buildSocialLeadFilter`), `analytics.service.ts` (17), `assign.service.ts` (5), `settings.service.ts` (3) | list, analytics, assignment |
| **Cross-source** | `leads/crossAssignment.service.ts` (`recordsForPhones`, `phonePresence` "Also in" panel, `findPhoneOwner`), `call.service.ts` (`otherRecordCalls`, entity calls; 3+5+3 sites), `calling/call.service.ts` (2, click-to-call on Meta leads), `rawQuery.service.ts` (owner routing shows `matchedLeadName`) | Masked lead names/calls appear inside **member** screens and raw queries. Highest leak risk |
| Calls & reports | `report.service.ts`, `export.service.ts` (`calls` datasets), `consistency.service.ts`, `user.service.ts` (RM stats), `lookup.service.ts` (outcome usage counts), `socialLeads/analytics`, `metaLeads/adPerformance` | Call counts/conversions per RM include masked sources; decide: **mask = hide records, keep aggregate history** (recommended; reports stay stable) or hide from aggregates too |
| Dashboard | `report.service.ts` dashboard cards (`src/config/dashboardCards.ts`), cache key `dashboardCacheKey` must include the mask version | stale/mixed numbers |
| Telegram | `telegram/telegramRealtime.service.ts` (5), `telegramAdmin.service.ts` (5), `telegramOutbound.service.ts`, `telegramConversationSync.service.ts`, `telegramPrivacy.service.ts` | inbox shows lead names/messages of F1 leads |
| Extraction & sync internals | `leadExtraction.service.ts` (dedupe reads must **not** be masked), `socialLeads/sync.service.ts` | Do **not** mask: dedupe/ownership must see hidden rows or duplicates get created (same rule as old-CRM: "Never apply it to ownership, extraction dedupe…", `CLAUDE.md`) |
| Exports | `/api/export/[dataset]`, `/api/meta-leads/export`, `metaLeads/export.service.ts` | CSV leak |
| Search | `searchText` queries inside the list services above | covered by the builders |
| Raw admin tools | `/api/admin/backup` (full DB NDJSON, `dataAdmin.service.ts:184`), `/api/admin/data/*` | full dump includes masked data → acceptable for full ADMIN only; document it |

Risk of leaks: **medium**. ~40 query sites; the cross-source ones are easy to miss. Mitigations: pages hidden by registry; mask applied inside the 3 filter builders + `crossAssignment` + `call.service` history; a unit test (like `tests/filter-order.test.ts`) that greps for `MetaLead.|SocialLead.|ExtractedLead.` read sites outside an allow-list of files that apply `maskClause`.

Relink from Mode 2: `visible=true`, `ingestAllowed=true`. Backfill: same as Mode 1.

---

## MODE 3 — UNLINK + BACKUP + DELETE

Pre-req: Mode 1 freeze (05 §3.1), then copy, verify, delete (05 §3-5). Batch size **500 `_id`s**. Order children → parents. Rollback = Restore from the run.

### Exact delete filters (parents resolved once into the `_id` list)

**F1 — leads_capture extraction**
```js
parents   = extracted_leads.find({ fromOldCrm: { $ne: true }, isSeed: { $ne: true } }, { _id: 1, phoneLast10: 1 })
// options.includeWorked=false → also require: callCount: 0, status: 'NEW', crmNotes: { $in: ['', null] }, ourBroker: null, telegramIdentity: null
calls     = calllogs.find({ $or: [ { leadSource: 'extracted_lead', leadId: { $in: P } }, { lead: { $in: P } } ] })   // includes fromOldCrm calls attached to these leads
tgMsgs    = telegrammessages.find({ lead: { $in: P } })                    // delete (cascade) or keep (detach) with calls option
tgIds     = telegramidentities.find({ lead: { $in: P } })                  // DETACH: lead → null, status → 'NEEDS_ADMIN' (before-image)
tgAudit   = telegramroutingaudits.find({ leadId: { $in: P } })             // delete
rawQ      = raw_queries.find({ matchedSource: 'extracted', matchedLeadId: { $in: P } })  // DETACH matchedLeadId
support   = settings.find({ key: { $in: ['lead_extraction'] } })          // backup only
```
Never touches `fromOldCrm: true` or `isSeed: true` rows (R12).

**F2 — ads_leads social**
```js
parents   = social_leads.find({}, { _id: 1, phoneKey: 1 })                // includeWorked=false → callCount: 0, status: 'new', crmNotes empty, assignedBy: null, profile: null
calls     = calllogs.find({ leadSource: { $in: ['social_media', 'social_ads_lead'] }, leadId: { $in: P } })
audits    = social_lead_audits.find({ leadIds: { $not: { $elemMatch: { $nin: P } } }, 'leadIds.0': { $exists: true } })  // only audits whose every leadId is in P
rawQ      = raw_queries.find({ matchedSource: 'social', matchedLeadId: { $in: P } })      // DETACH
support   = social_lead_syncs (all), social_lead_counters (all), settings{key:'social_leads_settings'}  // backup only, keep
```

**F3 — Meta sheets** (optionally restrict with `sourceKey: /^ad:/` for F3b only, or `{ sourceKey: { $not: /^ad:/ } }` for F3a only)
```js
parents   = meta_leads.find({ isSeed: { $ne: true } }, { _id: 1, phoneKey: 1 })   // includes merged losers (mergedInto != null) and archived rows
// includeWorked=false → callCount: 0, notes: { $size: 0 }, tags: { $size: 0 }, courseSold: null, visitStatus: null, followUpAt: null, firstContactedAt: null
calls     = calllogs.find({ leadSource: 'meta_ads_lead', leadId: { $in: P } })
attempts  = call_attempts.find({ leadId: { $in: P } })
audit     = meta_lead_audit.find({ leadId: { $in: P } })
notifs    = meta_lead_notifications.find({ leadIds: { $not: { $elemMatch: { $nin: P } } }, 'leadIds.0': { $exists: true } })
rawQ      = raw_queries.find({ matchedSource: 'meta', matchedLeadId: { $in: P } })  // DETACH
support   = lead_sources, ad_sources, meta_lead_counters, settings{key:'meta_leads'}  // backup only, keep (needed for relink: tokens, rmPool, rules)
```
If only F3a or F3b is killed, a lead with touchpoints from **both** paths is a shared record: exclude it from the delete when its `touchpoints[].sourceKey` contains a key of the other path (report the count).

### Calls and human work — option chosen per run (Open Question 3)

| Option | What happens | Pros | Cons |
|---|---|---|---|
| **A. Cascade** (backup + delete leads and all children) | Lead + calls + attempts + messages gone from the CRM, kept in backup | Clean; nothing "from the source" remains; restore is exact | Paying members lose call history from their screen (same phone); historical RM reports change (R1); Telegram conversations disappear |
| **B. Detach** (backup + delete leads, keep calls/messages; mask them) | `calllogs` stay with `leadId` pointing to a deleted lead. They are hidden from lists by the Mode 2 rule for that link, but **still counted in reports** and still visible in a member's history through `phoneKey` | Reports stable; member history intact; restore re-attaches automatically (same `_id`) | Some data "from the source" stays (the human notes of calls); needs the mask rule anyway |
| **C. Keep worked leads** (`includeWorked=false`) | Only untouched leads are deleted; worked leads stay (masked) | Zero loss of human work; matches the existing old-CRM delete rule ("worked leads are kept unless includeWorked", `src/lib/oldCrmDelete.ts:27-45`) | Partial removal; the worked set keeps PII from the source |

**Recommendation:** default **B (detach) + includeWorked=true**, with C available as a checkbox and A available only to full ADMIN with typed confirmation. B removes the source-originated lead records, keeps the work of the sales team, keeps reports stable and makes restore exact. If the business reason for killing is "remove the source's personal data" (privacy/legal), choose **A**. The calls also hold that person's phone and notes, so B is not enough in that case.

### Restore / Relink for Mode 3
Restore (05 §6) **before** Relink, then Relink, then backfill (05 §7). If the kill was permanent and the admin relinks without restoring, the tombstone set must stay active (R5).

---

## Open Question 1 — FCL: "remove all data of sales crm db" vs "keep onestock_sales_crm as is"

Finding: **FCL writes nothing to `onestock_sales_crm`** (`freecourselink.com/lib/sales-db.ts:3-5`: only `find`; the only users are `lib/partner-revenue.ts` and `lib/partner-payments.ts`, which read `payments` and `webhookevents`). What exists in the CRM that "came from FCL" is the F1 data (`extracted_leads` pulled from FCL's `leads_capture`) and its children.

| Option | Scope | Impact |
|---|---|---|
| **A. FCL-originated data only** (= F1 link) | Unlink F1 (+F1b), remove F1 rows of `extracted_leads` and their children per Mode 3. Optionally also cut FCL's read access (G12, link `fcl_sales_db_read`) | Native CRM (members, payments, AppX, 50crclub) untouched, consistent with "onestock_sales_crm: KEEP". FCL partner payout pages keep working unless G12 is also paused |
| B. Whole sales CRM DB | Wipe every collection | Destroys native members, payments, AppX/50crclub history and staff config, which contradicts four KEEP rows of the brief. FCL partner revenue (reads CRM payments) breaks. Not reversible in practice (live business data keeps changing) |

**Recommendation: A.** Treat the FCL line as "the FCL → CRM link = F1". Make the reverse read (G12) a separate, optional toggle on the same screen, because it moves no data into the CRM.

## Open Question 2 — target-origin data with no provenance

From code, every target row is attributable: `social_leads` and non-seed `meta_leads` have a single writer, and F1 rows are identified by the absence of the old-CRM/seed flags plus a required `sourceLeadId`. The **unattributable** parts are:
1. `members.assignedTo` values set by target-flow cascades (03 §2): no trace. **Handle:** leave as is; attach a review list (phones in the run that are also members, with current owner) to the run report.
2. Legacy calls with `leadSource:null` (attributed through `lead` → F1; script counts the rest).
3. Old-CRM rows (`fromOldCrm:true`): attributable to the old CRM, but whether the old CRM sourced them from leads_capture is unknown. The script tests `sourceLeadId ∈ leads_capture.leads`. **Handle:** out of scope for F1 unless the check shows they *are* leads_capture leads and the business wants them included (separate checkbox, separate count in the dry run).
4. Unknown collections (`leads_rebuilt`, `importskippedrows`, anything new the script lists): keep, flag in the dry run, no action.

## Open Question 3 — human work on target leads

See "Calls and human work" above: options A / B / C with trade-offs. Recommendation **B by default**, A when the reason is privacy.
