# Kill Switch runbook (admins)

## 0. Before the first use

1. `.env` has the nine variables (`README.md` at the repo root). `BACKUP_MONGODB_URI` must be a **different cluster** from the CRM: otherwise Mode 3 and Restore are refused and the UI shows a red banner.
2. The CRM gate handoff is deployed (`handoff/crm-gates.md`). Until then the yellow banner is true: pausing here does not stop the CRM.
3. For Mode 2 to hide anything, the CRM must filter with `withKsVisibility` (`MASK_COVERAGE.md`).
4. `KILLSWITCH_ALLOW_DESTRUCTIVE=true` only after a rehearsal (Mode 3 kill + restore) on a copy of production.
5. Smoke test: Mode 1 kill + restore (read-only pause/relink across all 4 links).

## 1. Kill (max 2 clicks)

1. Open **Admin → Kill Switch** (`/admin/killswitch`).
   * The top table is **read-only** and shows all 5 inbound links (`crm.leads_capture_extraction`, `crm.ads_leads_pull`, `crm.meta_export_sheets`, `crm.meta_ad_sheets`, `crm.website_leads_pull`). Every action applies to **all 5 links**.
2. **Click 1 — Choose a mode:**
   * **1. Unlink only**: stop all 4 flows, keep all data, save checkpoints.
   * **2. Unlink + hide**: Mode 1, plus `ksHidden` on leads and their children (except member-shared calls/messages/identities, old-CRM, seeds, and skipped rows).
   * **3. Unlink + backup + delete**: Mode 1, plus verified backup in `killswitch_backups`, delete children then leads by `_id`, and write tombstones.
3. **Click 2 — Preview (optional) or Apply:**
   * **Preview** (read-only): shows the inline dry-run summary per link:
     * *Will act on*: target leads (human-touched included).
     * *Kept (member-shared)*: calls/messages/identities whose phone belongs to an existing member (never hidden or deleted).
     * *Calls / messages affected*: communication records that will be hidden (Mode 2) or backed up and deleted (Mode 3).
     * *Human-touched (info only)*: target leads the sales team has worked on.
     * *Skipped (no provenance)*: records missing provenance keys (never hidden or deleted).
     * Mode 3 also shows the backup size estimate and backup-DB free-space check (needs ≥ 2× the estimate).
   * **Apply** (red button in Mode 3): enforces all engine safety checks (`KILLSWITCH_ALLOW_DESTRUCTIVE`, separate backup cluster, backup health/free space, count drift, locks) and starts the job immediately.
4. Watch the live step progress: `PAUSING` (checkpoints saved, links paused, waits 15 s for CRM gate caches and CRM locks) → `SNAPSHOTTING` → Mode 2 `MASKING` / Mode 3 `BACKING_UP` → `VERIFYING` (badge **Backup verified**) → `DELETING` → `TOMBSTONING` → `DONE`.
5. Download the masked JSON report from the run panel or **Run history**.

## 2. Restore all flows & data (max 2 clicks)

1. When one or more finished, unrestored kill runs exist (even after escalating Mode 1 → Mode 2 → Mode 3 without restoring in between), the **Restore all flows & data** card appears.
2. Click **Preview** (optional, read-only) to inspect backup found/verified status, per-collection restore counts, conflicts, tombstones to clear, records to un-hide, and backfill plan.
3. Click **Apply** to restore everything in one click (`RESTORING_DATA` parents then children across all backed-up runs, insert-only by `_id`, checksum verified, tombstones cleared → `RELINK_CHECK` → `BACKFILLING` from the earliest pre-kill checkpoint → `CATCHING_UP` → `GOING_LIVE` → `UNHIDING` all `ksHidden` flags → `DONE`).
   * **Ads poller**: pulls missed leads from the saved cursor in batches until lag is under 60 s.
   * **Extraction**: re-enables the button (`autoBackfillExtraction` is off; RMs extract on demand).
   * **Sheets**: waits for Apps Scripts to re-send rows that received `503`.

## 3. Fixed data policy (no per-run options)

| Item | Mode 1 (Unlink only) | Mode 2 (Unlink + hide) | Mode 3 (Unlink + backup + delete) |
|---|---|---|---|
| Flow | paused | paused | paused |
| Target leads (human-touched INCLUDED) | kept, visible | kept, `ksHidden` | backed up, verified, deleted, tombstoned |
| Children (`calllogs`, `call_attempts`, `telegrammessages`, `telegramidentities`, `telegramroutingaudits`, `meta_lead_audit`, `meta_lead_notifications`, `social_lead_audits`, `raw_queries`) | kept | `ksHidden` | backed up, verified, deleted (children first) |
| Member-shared calls / messages / identities (phone matches an existing member or `member != null`) | kept | **untouched (never hidden)** | **untouched (never backed up or deleted)** |
| Old-CRM (`fromOldCrm: true`), seeds (`isSeed: true`), skipped (no provenance) | kept | **untouched (never hidden)** | **untouched (never deleted)** |
| Members, payments, AppX, club50 data | untouched | untouched | untouched |
| Needs `KILLSWITCH_ALLOW_DESTRUCTIVE=true` | no | no | yes |
| Restore | relink + backfill | un-hide + relink + backfill | restore leads + children by `_id` + checksum, clear tombstones, relink, backfill, un-hide |

## 4. Calls & Telegram policy rationale

* Calls (`calllogs`, `call_attempts`) and Telegram records (`telegrammessages`, `telegramidentities`) tied to killed leads are hidden in Mode 2 and backed up + deleted in Mode 3 (`DELETE_WITH_LEADS_EXCEPT_MEMBER_SHARED`) so no orphaned personal data (phones, notes, message history) remains behind.
* Every deleted call/message/identity is stored in the verified backup database first, making Mode 3 fully reversible (`_id` + BSON checksum identical after Restore).
* Any call, message, or Telegram identity whose phone belongs to an existing member (or with `member != null`), plus any `fromOldCrm: true` or `isSeed: true` row, is excluded so paying members' call and chat history stays intact.

## 5. Failure recovery

* A failed run **stays paused** and keeps its lock, so nothing else can run on those links.
* **Resume** (shown only on a `FAILED` run): continues from the failed step (every step is idempotent). Use it for transient errors (DB timeout, source down during `RELINK_CHECK`).
* **Roll back** (shown only on a `FAILED` kill run): starts `applyRestore` immediately for that run.
* `VERIFYING` failed (checksum/count mismatch): **nothing was deleted**. Roll back (it only un-hides / relinks) and start a new kill.
* `DELETING` stopped with "changed after verification": the remaining records were edited after the backup. Roll back restores what was deleted.
* `PAUSING` timed out: the CRM kept an extraction lock or a social poll running for 15 min. Check the CRM, then **Resume**.
* Jobs retry with backoff (5 s, 30 s, 2 min, 10 min) and are dead-lettered after 5 attempts (`FAILED`).
* Restore conflicts: live records that changed during the kill are kept and listed in the masked report.

## 5b. Google Authenticator protection (optional, 2 switches)

Card **Google Authenticator protection** on `/admin/killswitch`. Both switches are **off** by default (behaviour unchanged).

| Switch | When ON, a 6-digit code is needed for |
|---|---|
| **Kill** | Apply of any kill mode (unlink, hide, backup + delete); Resume / Cancel of a KILL run |
| **Restore** | Apply of Restore; Roll back of a failed kill; Resume / Cancel of a RESTORE run |

Previews, status, reports and the background runner never need a code.

Setup (once):
1. `pnpm killswitch:totp-setup` on any machine → prints `ADMIN_TOTP_SECRET=…`, a QR code (in the terminal) and a setup key. Run it **once**: every run makes a new secret.
2. Put `ADMIN_TOTP_SECRET` in the server env (`.env` and the hosting provider's env settings) and restart the app.
3. Google Authenticator → **+** → **Scan a QR code** (or **Enter a setup key** → paste the key, *Time based*).
   Re-show the QR for the secret already in `.env`: `pnpm killswitch:totp-qr`. Compare the expected code with the phone: `pnpm killswitch:totp-check`.
4. Open the card (badge **Authenticator set up**) and flip the switches you want. Each flip asks for a current code.

Rules enforced on the server (not only in the UI):
* Turning a switch on **or off** needs a valid code, so a stolen session cookie cannot remove the protection.
* A code works once (replay-protected), ±30 s clock drift is accepted.
* 5 wrong codes → 5 minutes lockout for that admin. Failures and switch changes are written to `ks_audit` (`otp.failed`, `otp.settings_changed`).
* Switch ON but `ADMIN_TOTP_SECRET` missing → protected actions are refused (fail closed, HTTP 503).

Phone lost / secret rotated: on the server run `pnpm killswitch:otp-reset` (turns both switches off, audited as `otp.reset_from_server`), then repeat setup with a new secret.

## 6. Where things are

* Backups: database `killswitch_backups` on `BACKUP_MONGODB_URI`: `bk_<runId>__<collection>`, `bk_<runId>__checkpoints`, manifest in `bk_manifests`. **Never deleted automatically**.
* Registry and history: `ks_links`, `ks_runs`, `ks_run_items`, `ks_tombstones`, `ks_audit`, `ks_jobs` in the CRM DB.
* Authenticator switches: `ks_security` (doc `_id: "otp"`) in the CRM DB. The secret is never stored there.
* Reports: JSON, PII masked (counts, ids, reasons; no names, phones or emails).
