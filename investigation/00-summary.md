# 00 — Executive summary: Kill Switch / Restore investigation

Date: 30 Nov 2026. Scope: freecourselink.com (FCL), lead.onestockacademy.com, onestock_sales_crm, 50cr. **Code-only:** the read-only database pass could not run from this session (see Blockers), so every count is PENDING. Run `queries/run-readonly-inventory.cjs` to fill them in.

## What the flows really are

| Brief row | What the code does | Lands in (sales CRM DB) |
|---|---|---|
| leads_capture pull ("extraction button") | RM clicks **Extract**; CRM reads `leads_capture.leads` directly and copies leads (`leadExtraction.service.ts:230-606`). Telegram also looks up unknown numbers there | `extracted_leads` (mixed with **Old CRM import** + seed rows) |
| onestock_ads_leads pull | In-process poller every 60 s + cron + admin button, cursor on source `updatedAt` (`socialLeads/sync.service.ts`) | `social_leads` (whole collection) |
| Meta ads leads sheets | **Two** push endpoints from Google Apps Script: Meta export sheets `/api/meta-leads/ingest` and ad sheets `/api/leads/ingest` | `meta_leads` (whole collection minus seed) |
| FCL → sales CRM DB | **FCL writes nothing to the CRM DB.** It only *reads* CRM `payments`/`webhookevents` for partner revenue (`freecourselink.com/lib/sales-db.ts:3-5`). FCL-originated CRM data = the extraction rows above | — |
| AppX webhook / 50crclub polling (KEEP) | AppX inactive by mode; 50crclub is an **HTTP** poll (not a DB) gated by `member_data_source` | `members`, `payments`, … (untouched) |

## Safe to delete (after backup + verify), per target

* **F2 `social_leads`** entirely, and **F3 `meta_leads` where `isSeed != true`**. Single-writer collections with reliable provenance (`externalId`; `leadgen_id`/`sourceKey`).
* **F1 `extracted_leads` where `fromOldCrm != true AND isSeed != true`**. Required `sourceLeadId` → leads_capture.
* Their technical children: `call_attempts` (Meta), `meta_lead_audit` (leadId), `meta_lead_notifications`, `social_lead_audits`, `telegramroutingaudits`.

## Not safe to delete blindly

* **Calls (`calllogs`) and Telegram messages on target leads.** They are the sales team's work. They show on paying **members'** screens (same phone) and drive historical RM reports. Default recommendation: **detach and keep** (Open Question 3 → option B). Cascade only when the reason is privacy.
* **Old CRM rows** in `extracted_leads` (`fromOldCrm:true`). Not a brief source; excluded from F1.
* **Support data**: `lead_sources`, `ad_sources`, `social_lead_syncs` (F2 checkpoint), counters, `settings` keys. Back up, never delete; Relink needs them.
* **`members.assignedTo`** values the target flows set through the one-RM-per-person cascade (`crossAssignment.service.ts:115-191`). Not attributable; leave them, and include a review list in the run report.
* Unknown collections (`leads_rebuilt`, `importskippedrows`, anything the script finds): keep.

## Key findings that shape the design

1. **No current one-click stop exists for F2 or F3b**, and F3a's existing switch (`lead_sources.enabled=false`) answers HTTP 200. The sheet script then advances its cursor and **rows are silently lost**. The kill switch must answer **503** so the sheets keep their cursor or row status and backfill by themselves (04 G7/G8).
2. All four target flows end inside the CRM, so one **registry collection + `linkGate()`** (same pattern as the existing `member_data_source` gate, `src/ingest/dataSource.ts`) covers every entry point without redeploys.
3. Backfill is automatic for F1 (pull), F2 (cursor) and F3a (sheet cursor). F3b needs one Apps Script change (time trigger) so idle sheets re-send.
4. Restore must happen **before** relink, and a permanent delete needs **tombstones**. Otherwise any re-sync (sheet "resync all", cursor reset) re-creates deleted people as fresh, unassigned leads with no history.
5. The CRM already ships the right precedents: the Old CRM delete (typed phrase + exact count, keep worked leads; `src/lib/oldCrmDelete.ts`) and the Old CRM / product-scope **view-layer masks**. Mode 2 should reuse them (rule-based mask, no per-doc writes).

## Blockers

1. **Database access from this session was blocked** by a permission guard when I tried a read-only ping (no query ran). All counts, sizes, live indexes, replica-set status and user privileges are PENDING → run `node investigation/queries/run-readonly-inventory.cjs` from the `onestock_sales_crm` folder (read-only, masked output), or allow DB access for a follow-up session.
2. `MONGO_URI_BACKUP` is not set anywhere. Backup connectivity and free space are unknown.
3. `MONGO_URI_50CRCLUB` is not set (and 50crclub is reached over HTTP anyway; not needed for target flows).
4. Brief names `MONGO_URI_*` do not exist. The script maps them to the real names (`DATABASE_URL`, `LEADS_CAPTURE_DATABASE_URL`, `SOCIAL_LEADS_DB_URI`) and accepts the brief names when set.
5. Whether the production URIs are read-only users is unknown (the script reports it). The local `.env` may also differ from production (e.g. `CRON_SECRET` is absent locally, so the cron routes answer 503 there; production may differ).
6. Meta/Google Sheets config: sheet IDs live in `lead_sources` / `ad_sources` (DB, PENDING). Credentials are not in any repo (Apps Scripts run under the sheet owner's Google account). The ad-sheet script keeps `INGEST_KEY` in code (rotate on relink).

## Open questions (answers proposed)

1. **FCL scope** → choose **FCL-originated data only** (= the F1 extraction link + its children). Wiping the whole CRM DB would destroy native members/payments, contradict the KEEP rows and break FCL's own partner revenue pages. Cutting FCL's read access to the CRM is a separate optional toggle (G12). Details: 06.
2. **Target data without provenance**: none found in lead collections from code. The gaps are cascaded `members.assignedTo`, legacy calls with `leadSource:null` (attributable through `lead`), and old-CRM rows of unknown upstream (the script checks if they exist in leads_capture). Handling: 06.
3. **Human work on target leads**: three options (cascade / detach / keep worked). Recommend **detach** by default; cascade for privacy-driven kills. Details: 06.

## Recommended build order

1. Run the read-only inventory script; fill 02/03/05 numbers; confirm the unknown collections and the old-CRM provenance check.
2. CRM: `kill_switch_links` + `linkGate()` + gates G1, G2, G4, G7 (503), G8 (503), G9; `/api/killswitch/health`; tests that every entry point is gated. **This alone delivers Mode 1** (and is useful on its own).
3. Apps Script G13 (ad sheets time trigger, key to properties); rotate `LEADS_INGEST_KEY`.
4. Kill Switch app skeleton: auth/roles, registry UI, dry-run reports, audit log, job runner with leases.
5. Mode 2: `maskClause()` in the CRM builders + cross-source reads + pages registry + leak test.
6. Mode 3: backup DB + manifest + copy/hash/verify, detach/delete by `_id` list, restore with conflict policy, tombstones. Rehearse on a restored copy of production before enabling for OWNER.
7. Optional: FCL G12; source index `{updatedAt:1}` on `onestock_ads_leads.leads`.

## Files

`01-data-flow-map.md` · `02-sales-crm-data-inventory.md` · `03-dependency-and-risk-analysis.md` · `04-unlink-points.md` · `05-backup-restore-design.md` · `06-three-modes-spec.md` · `07-killswitch-project-requirements.md` · `queries/run-readonly-inventory.cjs`

---

## No-writes statement

**No writes were made to any database.** No code in the four repos was changed. The only files created are the ones in this `investigation/` folder. One read-only connection attempt (ping/buildInfo/connectionStatus against `DATABASE_URL`) failed at driver load before connecting. A second attempt was blocked by the environment's permission guard and never ran. So **zero database queries were executed.**

## Appendix — queries and commands run

Database queries: **none executed** (see above).

Commands run on the repos (all read-only): directory listings; `.env` / `.env.example` scans that printed **variable names only** (values redacted to `<redacted>`) and, for URIs, only scheme, masked host (`***.onestockacademy.com:27017`), db name and parameter names; `grep`/`sed`/`cat` reads of source files cited in these reports; `node --check` (syntax only) of the query script.

Queries the script will run (all logged with filter, result and timing into `queries/results-<ts>.json`): `buildInfo`, `hello`, `connectionStatus`, `dbStats`, `listCollections`, `listIndexes`, `$collStats`, `countDocuments`/`estimatedDocumentCount`, `$group`/`$facet` provenance and human-work counts on `extracted_leads`, `social_leads`, `meta_leads`, `calllogs`, `call_attempts`, `raw_queries`, `telegram*`, `meta_lead_audit`, `meta_lead_notifications`, `social_lead_syncs`, `lead_sources`, `ad_sources`, `settings` (keys only), `members` by source; sampled (2,000) phone overlaps and orphan checks; sampled provenance checks of `sourceLeadId` in `leads_capture.leads` and `externalId` in `onestock_ads_leads.leads`; backup DB ping + `dbStats` only. A pipeline allow-list rejects `$out`/`$merge`; every call carries `maxTimeMS: 60000`.
