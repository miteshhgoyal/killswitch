# Kill Switch runbook (admins)

## 0. Before the first use

1. `.env` has the nine variables (`README.md` at the repo root). `BACKUP_MONGODB_URI` must be a **different cluster** from the CRM: otherwise Mode 3 and Restore are refused and the UI shows a red banner.
2. The CRM gate handoff is deployed (`handoff/crm-gates.md`). Until then the yellow banner is true: pausing here does not stop the CRM.
3. For Mode 2 to hide anything, the CRM must filter with `withKsVisibility` (`MASK_COVERAGE.md`).
4. `KILLSWITCH_ALLOW_DESTRUCTIVE=true` only after a rehearsal (Mode 3 kill + restore) on a copy of production.
5. Smoke test: Mode 1 kill + restore of `crm.meta_ad_sheets` (0 rows today).

## 1. Kill (one click after the preview)

1. Open **Admin → Kill Switch** (`/admin/killswitch`).
2. Tick the links in the status table.
3. Pick the mode and the two options (§3, §4).
4. **Preview (dry run)**. Nothing changes yet. Read:
   * *Will act on*: primary records, after the human-touched policy.
   * *Human-touched*: records the sales team worked on (status, calls, notes, follow-ups, broker, Telegram, manual assignment).
   * *Skipped (no provenance)*: never deleted; listed only.
   * *Shared*: Meta leads that also came through the other Meta path; kept unless both Meta links are in the run.
   * *Calls*, *Leads that are members*, *Old-CRM calls kept*, children per collection and their action.
   * Mode 3: backup size estimate and the backup-DB free-space check (needs ≥ 2× the estimate).
5. Type the confirmation exactly as shown (`KILL <CODE>`). Tick the acknowledgement when human-touched records are in scope. **Confirm**.
   * Refused if the dry run is older than 30 min, or counts moved by more than 2% (a new dry run is stored: review and confirm again).
6. Watch the steps: `PAUSING` (checkpoints saved, links paused, waits 15 s for CRM gate caches and CRM locks) → `SNAPSHOTTING` → Mode 2 `MASKING` / Mode 3 `BACKING_UP` → `VERIFYING` (badge **Backup verified**) → `DELETING` → `TOMBSTONING` → `DONE`.
7. Download the masked report from the run panel or the history.

**Cancel** works until `VERIFYING` (before anything is hidden or deleted). The links stay paused; run Restore on the cancelled run to relink.

## 2. Restore (one click after the preview)

1. Select the kill run in **Run history** (that is the backup to restore) → **Restore from this run**. A restore dry run appears: backup found/verified, records to restore, conflicts, tombstones to clear, records to un-hide, backfill plan per link.
2. Type `RESTORE <CODE>` → **Confirm restore**. Clicking twice is safe.
3. Steps: `RESTORING_DATA` (parents, then children, insert-only by `_id`; a live record is never overwritten — differences are logged as conflicts; then a checksum verify; tombstones cleared only after it passes) → `RELINK_CHECK` (read-only ping of the source DBs) → `BACKFILLING` → `CATCHING_UP` → `GOING_LIVE` (links active) → `UNHIDING` → `DONE`.
4. Backfill per link:
   * Ads poller: the Kill Switch pulls from the saved cursor in batches, upserts by `externalId`, writes the CRM's checkpoint row only after each successful batch, until the lag is under 60 s. The CRM poller continues from there.
   * Extraction: the button works again. Tick *bulk-extract leads captured while paused* before Restore to put those leads into the unassigned pool automatically.
   * Sheets: the link shows **waiting for sheet re-send** with the last ingest time. The Apps Scripts re-send what got 503 (`handoff/leads-apps-scripts.md`).

## 3. What each mode does

| | Mode 1 Unlink only | Mode 2 Unlink + mask | Mode 3 Unlink + backup + delete |
|---|---|---|---|
| Flow | paused | paused | paused |
| Lead records | kept, visible | kept, `ksHidden` | backed up, verified, deleted, tombstoned |
| Human-touched (EXCLUDE) | — | kept visible, `ksDetached` | kept visible, `ksDetached` |
| Calls `KEEP_HIDDEN` | kept | hidden | kept, hidden |
| Calls `DELETE_WITH_LEADS` | kept | hidden | backed up and deleted |
| Owned children (audits, notifications) | kept | hidden | backed up and deleted |
| Needs `KILLSWITCH_ALLOW_DESTRUCTIVE` | no | no | yes |
| Restore | relink + backfill | un-hide + relink + backfill | restore data, clear tombstones, relink, backfill, un-hide |

## 4. Call-history impact (read before choosing `callsPolicy`)

Calls, call attempts and Telegram messages are the sales team's work. The CRM shows every call on the same phone on **member** screens (`otherRecordCalls`), and RM reports count calls by RM and date.

* `KEEP_HIDDEN` (default): calls stay. Members with the same phone keep the history, past RM reports do not change. Lead screens stop showing them once the CRM uses `withKsVisibility`.
* `DELETE_WITH_LEADS`: calls are backed up and deleted with the leads (Mode 3). Members lose those calls from their screen, and **past RM performance numbers change**. Choose it when the reason for the kill is privacy (the calls hold the person's phone and notes). Restore puts them back.
* Calls imported from the Old CRM (`fromOldCrm:true`) are never touched, even on target leads.
* `members.assignedTo` values set by past one-RM-per-person cascades are not attributable and are left as they are.

## 5. Failure recovery

* A failed run **stays paused** and keeps its lock, so nothing else can run on those links.
* **Resume**: continues from the failed step (every step is idempotent). Use it for transient errors (DB timeout, source down during `RELINK_CHECK`).
* **Roll back** (kill runs): prepares a Restore from this run (dry run + typed confirmation). Use it when the kill should not continue.
* `VERIFYING` failed (checksum/count mismatch): **nothing was deleted**. Someone changed data during the window or the backup is damaged. Roll back (it only un-hides / relinks; no data is missing) and start a new kill.
* `DELETING` stopped with "changed after verification": the remaining records were edited after the backup. Roll back restores what was deleted.
* `PAUSING` timed out: the CRM kept an extraction lock or a social poll running for 15 min. Check the CRM, then Resume.
* Jobs retry with backoff (5 s, 30 s, 2 min, 10 min) and are dead-lettered after 5 attempts (run FAILED, error shown).
* The app crashed: the next runner tick (or `pnpm killswitch:worker --once`) takes over the job after its 60 s lease and resumes.
* Restore conflicts: the live record was kept. The report lists collection + id + reason. Decide by hand.

## 6. Where things are

* Backups: database `killswitch_backups` on `BACKUP_MONGODB_URI`: `bk_<runId>__<collection>`, `bk_<runId>__checkpoints`, manifest in `bk_manifests`. **Never deleted automatically**; v1 has no purge action.
* Registry and history: `ks_links`, `ks_runs`, `ks_run_items`, `ks_tombstones`, `ks_audit`, `ks_jobs` in the CRM DB.
* Reports: JSON, PII masked (counts, ids, reasons; no names, phones or emails).
