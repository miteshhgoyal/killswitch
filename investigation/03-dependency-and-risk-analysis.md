# 03 — Shared records, dependencies and risk register

Numbers marked PENDING come from `queries/run-readonly-inventory.cjs` (sections `provenance.*_human`, `overlaps`, `orphans`).

## 1. Target-origin leads that humans have worked on

Every target collection has CRM-owned fields that the sync never overwrites. Any of these means **human work** sits on the lead:

| Collection | Human-work fields (code) | Script key | Count |
|---|---|---|---|
| `extracted_leads` (F1 rows) | `status != 'NEW'`, `crmNotes`, `callCount>0` / `lastCall*`, `nextFollowUpAt`, `profile.*` (lookups), `ourBroker*` + `ourBrokerHistory[]`, `assignedTo` / pull-back fields, `telegramIdentity`, `convertedMemberId` (reserved, never written) (`ExtractedLead.ts:86-144`) | `provenance.extracted_lc_human` | PENDING |
| `social_leads` | `status != 'new'`, `crmNotes`, `callCount`, `assignedBy` (manual assign), `profile`, `ourBroker*` (`SocialLead.ts:58-81`) | `provenance.social_human` | PENDING |
| `meta_leads` | `status`, `notes[]`, `history[]` (assignments, status changes, reassign requests), `tags[]`, `followUpAt`, `visit*`, `courseSold`/`courseSoldAt`, `firstContactedAt`, `callCount`, `profile`, `ourBroker*`, `reassignRequest`, `archived` (`MetaLead.ts:107-173`) | `provenance.meta_human` | PENDING |
| children | `calllogs` (notes, outcome, follow-up, broker relation), `call_attempts` (Smartflo recordings/provider ids), `raw_queries`, `telegrammessages` | `provenance.calls_by_source`, `call_attempts`, `raw_queries`, `tg_*` | PENDING |

Payments are never stored on target leads. Revenue is linked to Meta leads only **at read time** by phone (`src/services/metaLeads/metaPayments.service.ts`; rule in `CLAUDE.md`: member phone → first non-archived Meta lead with that `phoneKey`, payment counts if `paidAt >= lead.created_time`). Deleting Meta leads leaves every `payments` row in place. It does make the "Payments of Meta ad leads" view, the course-price "pending" amounts and revenue-by-RM through Meta lose those rows.

## 2. Same person in several sources: how "merge" is stored

The CRM never merges documents **across collections**. One person can exist as 1 `members` doc + 1 `extracted_leads` doc + 1 `meta_leads` doc + 1 `social_leads` doc. They are tied together only by phone at read time and by the **one RM per person** rule:

* `recordsForPhones` / `findPhoneOwner` (first-assigned active RM across all four collections) — `src/services/leads/crossAssignment.service.ts:45-58,88`.
* `cascadeOwnership(phoneKeys, rm)` after an admin assign on **any** source: `updateMany` on `members`, `extracted_leads`, `meta_leads`, `social_leads` with the same phone (`:115-130`).
* `adoptOwnerForUnassigned` / `adoptOwnerSafely` after F2 inserts and F3a distribution: unassigned records of the same phone in all four collections get the new owner (`:146-191`; called from `socialLeads/sync.service.ts:307`, `metaLeads/distribution.service.ts:317-318`).
* Call history is per person: each lead or member screen shows its own calls plus `otherRecordCalls` (every call on the same `phoneKey` in any source, `src/services/call.service.ts:478`).

**Within** a collection merges are stored like this:
* `social_leads`: one doc per phone; extra source docs live in `duplicateExternalIds[]` + `duplicateCount` (`sync.service.ts:171-205`).
* `meta_leads`: one live lead per phone; extra submissions are `touchpoints[]` (`refs[]` = leadgen ids), cleanup merges set `mergedInto` / `mergedFrom` (`MetaLead.ts:156-163`). F3a and F3b rows for one person end up as **one** lead with touchpoints from both paths. Both are target, so this needs no split.
* `extracted_leads`: no merge. A second extraction of the same phone is skipped (`leadExtraction.service.ts:487`).

**Can deleting source-A data damage a record that also belongs to AppX / 50crclub / native?**
* The `members` documents are not touched by a delete scoped to target collections. ✔
* **Indirect damage 1 — calls:** calls logged on a target lead appear in the member's call history (same phone). Deleting them removes real sales history from a paying member's screen. This is **the main reason for Open Question 3**.
* **Indirect damage 2 — ownership:** `members.assignedTo` may have been **set by** a target-flow cascade. That write left no trace, so it cannot be reverted or attributed (0% provenance). Deleting target leads does **not** change `members.assignedTo`, but `findPhoneOwner` then answers differently. That affects the "Also in" panel, extraction dedupe and raw-query routing.
* **Indirect damage 3 — reports:** Calls/Reports count by `CallLog.rm` and `calledAt` (`CLAUDE.md` > Products, ownership, roles). Deleting target calls rewrites **historical** RM performance numbers (past periods change).
* **Indirect damage 4 — Meta revenue attribution** (see §1).
* Overlap size (how many target phones are also members / paying): `overlaps.*.inMembers`, `successPaymentsOnThosePhones`, PENDING.

## 3. Child / related collections and foreign-key-like references

| Child | Reference to target parent | Other refs | Delete impact if the parent is deleted | Recommended handling |
|---|---|---|---|---|
| `calllogs` | `lead` (ExtractedLead, legacy) or `(leadSource='extracted_lead', leadId)`; `(leadSource='meta_ads_lead', leadId)`; `(leadSource in social_media/social_ads_lead, leadId)` | `rm`, `outcome` (Lookup), `phoneKey` | Orphans. Lead screen gone, but the call stays in the Calls page, Reports and the member's history | Mode 3: back up and delete **with** the parent (cascade), or keep and detach (Open Question 3) |
| `call_attempts` | `leadId` → MetaLead | `rm`, `providerCallId` (Smartflo; recording stays at the provider) | Orphans. "Call number N" for the lead resets on restore if not restored | Cascade (backup + delete) |
| `raw_queries` | `matchedSource` + `matchedLeadId` | `owner`, `submittedBy` | Orphan link (name kept as `matchedLeadName`) | Keep the query (RM-created). Back up and unset `matchedLeadId` (Mode 3), restore resets it |
| `telegramidentities` | `lead` → ExtractedLead; `resolutionDetails.sourceLeadId` → leads_capture | `assignedRm`, `member` | Inbox loses the link; next message re-resolves | Back up and set `lead:null`, `status:'NEEDS_ADMIN'` (Mode 3 F1), restore puts the old values back |
| `telegrammessages` | `lead` → ExtractedLead | `member` | Message history orphaned | Cascade with F1 (back up + delete) or detach. Human conversation → same decision as calls |
| `telegramroutingaudits` | `leadId` | — | TTL 90 d anyway | Back up, delete with parent |
| `meta_lead_audit` | `leadId` (entity `lead`) | `by/from/to` users | Audit trail of deleted leads | Back up, delete rows with `leadId ∈ set`. Keep `entity != lead` |
| `meta_lead_notifications` | `leadIds[]` | `userId` | Clicking opens a 404. TTL 30 d | Back up, delete rows whose `leadIds ⊆ set` |
| `social_lead_audits` | `leadIds[]` | `performedBy` | Audit trail | Back up, delete rows whose `leadIds ⊆ set` |
| `extracted_leads` (old CRM rows) | — | — | Old-CRM **calls** may be attached to F1/Meta/Social leads (dedupe put them on the existing record, `seed-old-crm.ts:21-23`) | Treat like other calls on the parent; keep `fromOldCrm` flag in the backup |
| `members` | none (no FK to leads) | — | none | none |
| `lookups` | `profile.*` on leads → Lookup | — | Inline lookups (city, occupation, broker) created from target leads stay | Keep (global, harmless) |
| `ad_sources` / `lead_sources` | parent of leads (`adSourceId`, `adId`) | — | `leadCount` stays stale (already "kept by ingest"; tabs show the live count, `AdSource.ts:36`) | Keep (needed for Relink). Back up |

## 4. Counters, state, caches, automation: what breaks or double-fires

| Item | Where | On DELETE | On RESTORE (raw insert by `_id`) | On BACKFILL (relinked flow) |
|---|---|---|---|---|
| F1 watermark `settings.lead_extraction.value.watermark*` | `leadSettings.service.ts:212-241` | Untouched. If not restored, deleted leads are not re-extracted only because the cursor is past them (oldest mode). In newest mode they **would be re-extracted** once `sourceLeadId` is gone | Restore it from the backup if the run changed it | Continues from the watermark. Leads captured while paused get extracted when RMs click. Nothing lost |
| F1 RM gate "call all extracted leads first" | `leadExtraction.service.ts:137-153` | RMs with deleted uncalled leads become able to extract (gate closed anyway while killed) | back to previous | normal |
| F1 lock `settings.lead_extraction_lock` | `:159-194` | — | — | Kill job must wait for / take this lock so no extraction runs mid-delete |
| F2 checkpoint `social_lead_syncs.cursor` | `sync.service.ts:104-105,335-347` | Must be kept. **If the gate is open while data is deleted, any source doc updated later (repeat submission bumps `updatedAt`) is re-created as a fresh unassigned lead without history** | Restore before relink | Resumes from cursor: `updatedAt > cursor`. Upsert by `externalId`/`phoneKey`, so no duplicates and CRM fields untouched |
| F2 overlap lock (`running` row < 10 min) | `:77-101` | Kill job must wait until no `running` row is < 10 min old | — | — |
| Round-robin counters `social_lead_counters`, `meta_lead_counters` | `socialLeads/settings.service.ts:229-230`, `metaLeads/distribution.service.ts:51,88` | no effect | no effect (do not restore old values; it would only skew fairness) | continue |
| F3a sheet cursor (Apps Script DocumentProperties) | `metaLeadAppsScript.ts:72,101` | outside the CRM | — | Advances only on 2xx. With a 503 gate the script retries and the cursor stays put: **automatic backfill**. With today's `enabled=false` (HTTP 200 skipped) rows are **lost** until `resetAndResync` |
| F3b sheet status column | `ad-sheet-script.gs:124,148` | outside the CRM | — | Rows answered non-2xx are marked `error: …` and re-sent by the next `onFormSubmit`/`onChange` or the menu. **No time trigger**: an idle sheet needs one manual "Sync rows not yet synced" or a new submission |
| `lead_sources.leadCount`, `ad_sources.leadCount` | `metaLeads/ingest.service.ts:249`, `adRegistry` | stale (already informational) | stale | increments for new leads only |
| Distribution + in-app notifications + audit | `distribution.service.ts:225-335`, `notify.service.ts` | none | **None fire** if restore writes with the raw driver (bypasses services). ✔ No double-fire | New leads during backfill are distributed and notified normally (desired) |
| Cross-source ownership cascade | `crossAssignment.service.ts:115-191` | none | none (raw insert). **Conflict possible:** a member/lead of the same phone may have been assigned to another RM while killed → two owners for one person | Backfill inserts call `adoptOwnerSafely` (only touches unassigned records). Run `pnpm fix:lead-ownership` (dry run) after restore to list conflicts |
| SLA sweep | `/api/cron/meta-leads` → `sla.service.ts` | none | Restored leads with old `assignedAt` and no first contact may be swept (re-assigned) on the next run if SLA is on | Pause SLA during restore; resume after |
| Stale-source alert | `sla.service.ts checkStaleSources` | **Fires** "sheet stopped syncing" for every killed Meta source | — | stops |
| Dashboard cache (Redis 60 s, `CLAUDE.md` Cache) | `dashboardCacheKey` | up to 60 s of old numbers | idem | — |
| Search | `searchText` field on each doc (no external index) | gone with the doc | restored with the doc | — |
| Files / GridFS / object storage | none in CRM lead models (no GridFS bucket; Cloudinary only in FCL/50cr) | — | — | — |
| Outbound webhooks / emails / WhatsApp on lead creation | none for target leads (only in-app notifications; Smartflo IVR works on Members only, `modules/smartflo-ivr/models/ivr.ts:32`) | — | — | — |
| Unique indexes | `extracted_leads.sourceLeadId`, `social_leads.externalId`, `meta_leads.leadgen_id`, `meta_leads(adId,sourceRowKey)`, (optional) live-phone index | — | **Conflicts** if the same key was re-created while killed (only possible if the gate leaked) → restore must handle E11000 per doc | idempotent by these keys |
| TTL indexes | `meta_lead_notifications` 30 d, `telegramroutingaudits` 90 d, `telegramidentities.expiresAt`, `webhookevents` 180 d, `ingestlogs` 90 d | — | **A restored doc whose TTL date is already past is deleted by Mongo within ~60 s.** Expected for notifications; restore them only if younger than TTL | — |

## 5. Risk register

Severity: H/M/L impact if it happens; Likelihood: H/M/L.

| # | Risk | Sev | Like | Mitigation |
|---|---|---|---|---|
| R1 | Deleting target calls removes real sales history from paying members' screens and rewrites past RM performance | H | H | Default Mode 3 = **detach** calls (keep `calllogs`, add `killRunId` marker, hide via mask) or cascade only with explicit admin choice. Dry-run shows "calls on phones that are also members" |
| R2 | Gate leaks: one entry point not gated (e.g. admin "Sync now" button, cron route, Telegram lookup, a second app instance with an old build) → data flows back while deleted, re-created without history | H | M | Single gate function used by **every** entry point in 04; build version check: the kill job refuses to start unless every running instance reports the gate (`/api/killswitch/health`) |
| R3 | F3a disabled with today's `lead_sources.enabled=false` → HTTP 200 → Apps Script cursor advances → rows silently never synced | H | H (if used) | New gate returns **503 + Retry-After** (script retries and keeps its cursor). Never use `enabled=false` for the kill switch |
| R4 | F3b idle sheets never re-send rows marked `error` after relink | M | M | Add a time-driven trigger to `docs/ad-sheet-script.gs` (every 10 min `syncPendingRows`) before go-live; Restore checklist lists idle ad sheets |
| R5 | Re-sync after a permanent delete (no restore) resurrects deleted leads (Meta `resetAndResync`, ad-sheet "Sync all rows", F2 cursor reset, F1 newest-first mode) | H | M | Keep a **tombstone set** per link (source keys of deleted docs) in the registry. Ingest gates skip tombstoned keys while the link is in state `KILLED_PERMANENT` |
| R6 | Restore conflicts: doc re-created or edited since backup, RM deactivated, phone owned by someone else now | M | M | Per-doc upsert by `_id` with `$setOnInsert` only, conflict report, `fix:lead-ownership` dry run after restore |
| R7 | Backup incomplete (filter drift between count and delete, docs written mid-run) | H | L | Gate closed + locks taken before snapshot; delete by **the exact `_id` list stored in the backup**, not by re-evaluating the filter; checksum gate (05) |
| R8 | No replica set → no transactions, no consistent snapshot | M | M | Design does not need transactions: freeze writers (gate + lock), snapshot by `_id` list, idempotent batches, resumable. Script reports `hello.setName` |
| R9 | `members.assignedTo` changed by target cascades cannot be attributed or reverted | M | H | Accept and document. Optional: back up `members{_id,assignedTo,assignedAt}` for phones in the target set (cheap) so a human can review |
| R10 | Mask leaks: one of ~40 read sites ignores the mask (exports, Telegram inbox, raw queries, "Also in" panel) | M | M | Mask = page-level hide + central filter helpers + a test that fails when a new `MetaLead/SocialLead/ExtractedLead.find` site skips the helper (pattern of `tests/filter-order.test.ts`) |
| R11 | F2 long pause → huge backlog with no `updatedAt` index on the source: polls scan the collection repeatedly | L | M | Ask the lead.onestockacademy owner to add `{updatedAt:1}` index (source change, outside this project), or accept slower catch-up (50 s per tick, resumes) |
| R12 | Old CRM rows in `extracted_leads` deleted by an F1 kill by mistake | H | M | F1 filter always includes `fromOldCrm: {$ne: true}`; dry-run shows both numbers |
| R13 | Prod URIs are not read-only users (cannot verify: script reports `readOnly`) | M | ? | Kill Switch app gets **separate** users: read-only for dry-run, scoped write only for its own collections + target collections |
| R14 | Secrets: ad-sheet script stores `INGEST_KEY` in code | M | M | Rotate `LEADS_INGEST_KEY` when relinking; move it to Script properties (pre-existing issue) |
| R15 | Stale-source alerts and SLA sweep fire during kill/restore | L | H | Gate also mutes `checkStaleSources` for killed sources; pause SLA during restore |
