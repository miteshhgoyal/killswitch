# Integration Kill Switch — overview

## What it does

| Link id | Flow (in the CRM) | Data it owns |
|---|---|---|
| `crm.leads_capture_extraction` | RM "Extract" button pulls `leads_capture.leads` → `extracted_leads` (this is also all FCL-originated CRM data) | `extracted_leads` with `fromOldCrm != true`, `isSeed != true`, `sourceLeadId` set; calls / Telegram messages / routing audits on them |
| `crm.ads_leads_pull` | Poller pulls `onestock_ads_leads.leads` → `social_leads` | `social_leads` with `externalId`; their calls and bulk-assign audits |
| `crm.website_leads_pull` | CRM pulls the website MySQL `online_offline_leads` → `website_leads` (timer / cron / Sync now) | `website_leads` with `externalId` (= `lead_id`); their calls and bulk-assign audits. Restore: the CRM re-pulls the table on its next sync |
| `crm.meta_export_sheets` | Apps Script → `POST /api/meta-leads/ingest` → `meta_leads` | `meta_leads` whose `sourceKey` has no `ad:` prefix; calls, call attempts, audit, notifications |
| `crm.meta_ad_sheets` | Apps Script → `POST /api/leads/ingest` → `meta_leads` | `meta_leads` whose `sourceKey` starts with `ad:` (0 rows on 1 Dec 2026) |

Never touched (tests prove it): AppX webhook and 50crclub polling data (`members`, `payments`, `webhookevents`, `purchaserecords`, their settings), native CRM data, Old CRM rows (`fromOldCrm:true`), seeds (`isSeed:true`), and every source DB (read only).

Real sizes from `investigation/results-latest.md` (1 Dec 2026): 50 FCL extracted leads (the other 45,719 `extracted_leads` are Old CRM imports and are excluded), 370 social leads, 854 Meta leads (all on the export path), about 2,700 child docs in scope (mostly 1,190 Meta audit rows and ~1,430 calls; the ~25,000 Old-CRM calls are excluded). A full Mode 3 backup is a few MB.

## Three modes (picked per run)

1. **UNLINK_ONLY** — pause the flow (`ks_links.desiredState = paused`), save checkpoints, keep all data.
2. **UNLINK_MASK** — Mode 1 + reversible `ksHidden: {runId, at}` on the data. The CRM hides it once it filters reads with `withKsVisibility` (`MASK_COVERAGE.md`).
3. **UNLINK_BACKUP_DELETE** — Mode 1 + backup into the separate backup DB, verify (counts + checksums), delete by `_id` from the verified backup (children first), tombstones so a later sync cannot resurrect the records.

Per-run options: `callsPolicy` (`KEEP_HIDDEN` default / `DELETE_WITH_LEADS`), `humanTouchedPolicy` (`EXCLUDE` default / `INCLUDE`), restore-only `autoBackfillExtraction` (default off).

## Architecture

```
admin UI (/admin/killswitch) ──► /api/admin/killswitch/* (session re-checked on every call)
                                     │ create run + mandatory dry run, typed confirmation
                                     ▼
                       ks_runs / ks_jobs (sales CRM DB) ◄── runner: in-app interval (2 s) or scripts/killswitch-worker.ts
                                     │ lease locks, heartbeats, resumable steps, backoff, dead letter
       ┌─────────────────────────────┼───────────────────────────────┐
       ▼                             ▼                               ▼
ks_links (registry read by     target collections in CRM       killswitch_backups (BACKUP_MONGODB_URI)
CRM gates, 10 s cache,         (hide / delete by _id)          bk_<runId>__<collection>, bk_<runId>__checkpoints,
fail closed)                                                   bk_manifests (counts, bytes, XOR-sha256 checksums, verified)
```

* **Code:** `src/lib/killswitch/` — `config.ts` (all tunables), `env.ts`, `mongo.ts`, `links.ts` (registry + locks), `filters/<linkId>.v1.ts` (provenance), `scope.ts`, `dryrun.ts`, `kill.ts`, `restore.ts`, `backfill.ts`, `runner.ts`, `runs.ts` (API services), `gate.ts` + `visibility.ts` (shipped to the CRM), `report.ts`, `route.ts` (auth wrapper).
* **Control collections (CRM DB):** `ks_links`, `ks_runs`, `ks_run_items` (the exact `_id` snapshot of a run), `ks_tombstones` (unique `linkId+collection+sourceKey`), `ks_audit` (append-only, PII-masked), `ks_jobs`. `ensureKillSwitchIndexes()` is idempotent and only touches `ks_*` / `bk_manifests`.
* **State machines:** kill `REQUESTED → DRY_RUN_DONE → CONFIRMED → PAUSING → SNAPSHOTTING → [BACKING_UP → VERIFYING →] MASKING|DELETING → [TOMBSTONING] → DONE` (FAILED / ROLLING_BACK). Restore `REQUESTED → DRY_RUN_DONE → CONFIRMED → RESTORING_DATA → RELINK_CHECK → BACKFILLING → CATCHING_UP → GOING_LIVE → UNHIDING → DONE`.

## What still has to happen outside this repo

The CRM must read `ks_links` at its entry points (`handoff/crm-gates.md`) and filter hidden data (`MASK_COVERAGE.md`). The ad-sheet Apps Script needs a time trigger (`handoff/leads-apps-scripts.md`). FCL and lead.onestockacademy.com need nothing (`handoff/fcl-and-lead-osa.md`).

## Files

`RUNBOOK.md` · `DECISIONS.md` · `CHANGELOG.md` · `MASK_COVERAGE.md` · `handoff/crm-gates.md` · `handoff/leads-apps-scripts.md` · `handoff/fcl-and-lead-osa.md`
