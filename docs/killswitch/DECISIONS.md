# Decisions log

Taken without pausing, per the brief. Each line: decision — why.

## Inputs and conflicts between sources

* **D-01 Real results win.** `investigation/results-latest.md` (1 Dec 2026) replaced the PENDING numbers in the reports. Differences noted: (a) `extracted_leads` is 45,769 rows but only **50** are FCL extractions; 45,719 are Old CRM (`fromOldCrm:true`), so the F1 filter is tiny; (b) `meta_leads` has **0** ad-sheet rows (all 854 on the export path) and export rows carry `adId = sourceKey` (not `null` as 02 suggested), so the path split uses the `ad:` prefix of `sourceKey`; (c) the investigation's `queries/results-*.md` lives at `investigation/results-latest.md` (no `queries/` folder in this repo); (d) source DB users are `readWriteAnyDatabase` (not read-only) → startup warning; (e) the DB is **not** a replica set → no transactions anywhere, consistency comes from pause + `_id` snapshot + checksums.
* **D-02 Link ids** are the brief's (`crm.*`), not the investigation's `kill_switch_links` ids; the registry collection is `ks_links` (brief).

## Scope

* **D-03 FCL scope = the extraction pull and its data** (brief default, investigation OQ1 option A). FCL writes nothing to the CRM.
* **D-04 Children.** Calls (`calllogs`), `call_attempts` and `telegrammessages` follow `callsPolicy` ("calls" role). `telegramroutingaudits`, `meta_lead_audit`, `meta_lead_notifications`, `social_lead_audits` are owned children (backed up and deleted in Mode 3; hidden in Mode 2). Rows of `meta_lead_notifications` / `social_lead_audits` are in scope only when **every** lead id in them is in scope.
* **D-05 Refs are not detached in v1.** `telegramidentities.lead` and `raw_queries.matchedLeadId` keep pointing at deleted leads (0 such rows today). Restore re-uses the same `_id`s, so the links come back by themselves. Listed in the dry-run notes.
* **D-06 Old-CRM and seed rows are excluded from every filter**, including calls on target leads that came from the Old CRM import (6 on Meta leads today). They stay attached to a deleted lead in Mode 3 (orphaned, as before the import).
* **D-07 Shared Meta leads** (touchpoints from both Meta paths) are skipped as "shared" unless both Meta links are in the same run.
* **D-08 Human-touched.** Definitions per collection from investigation 03 §1 (status changed, calls, notes, follow-up, broker, Telegram, manual assignment, visits, course sold, tags). `EXCLUDE` = keep the record visible and set `ksDetached:{runId,at}` (reversible); its children stay too. Default `EXCLUDE` (safer); the UI requires an acknowledgement whenever human-touched records are in scope (Modes 2/3).
* **D-09 Default `callsPolicy = KEEP_HIDDEN`** (investigation OQ3 option B). In Mode 2 both policies hide calls (Mode 2 never deletes).
* **D-10 Records with no provenance** (no `sourceLeadId` / `externalId` / `leadgen_id`+`sourceKey`) are skipped and listed.

## Safety

* **D-11 Backup separation is strict:** refused when the backup URI shares any host with the CRM URI (same cluster), or when the CRM DB is named `killswitch_backups`. The brief says "same cluster/DB"; a backup on the CRM cluster would die with it. Effect: Mode 3 and Restore refused (UI banner); Modes 1/2 still work. If only one cluster exists, this is a blocker by design.
* **D-12 "Destructive" = Mode 3 kills and every Restore** (matches `.env.example`: "Must be true for any delete or restore job"). Checked at confirm and again by the runner before every destructive step. Mode 2 writes only a reversible flag and is allowed with the flag off.
* **D-13 Delete only by `_id` read from the verified backup collection**, children first, with a per-batch hash check (a live record that changed after verification stops the delete). No `deleteMany({})` exists; the in-memory test double throws on it.
* **D-14 Backup passes.** Pass 1 copies; each later pass compares live vs backup hashes and re-runs the filter for new records; done when a pass finds no change (max 5, else FAILED). The boundary is the start time of the final pass (stored in the manifest).
* **D-15 Checksums** are an XOR of per-document SHA-256 over the BSON bytes read with no type promotion (Long, Decimal128, Binary round-trip exactly). Order-independent, plus count and bytes.
* **D-16 Restore never overwrites.** Insert-only by `_id`; a live record that differs (edited or re-created) is kept and logged as a conflict; restore verification excludes conflicts. Tombstones are cleared only after that verification.
* **D-17 Gate fails closed** also when the `ks_links` row is missing. Deploy order in `crm-gates.md` (Kill Switch first, it creates all rows `active`).
* **D-18 Checkpoints** are saved at the start of `PAUSING` (before anything changes) and again in `SNAPSHOTTING` after the drain (authoritative values). The pause waits gate TTL (10 s) + 5 s drain margin, then the CRM extraction lock and running social polls (max 15 min, else FAILED).
* **D-19 Free-space check:** if the backup DB's `dbStats` has no filesystem sizes (e.g. some hosted tiers), Mode 3 is refused ("unknown" is not "enough").
* **D-20 PII.** Audit details are deep-masked; run docs hold only counts, ids and step states; reports are JSON with masked conflicts; errors are redacted of credentials.

## Architecture

* **D-21 Code lives in `src/lib/killswitch/`** (brief path) although the repo's other libs are in `lib/`; the `@/*` alias covers both.
* **D-22 Raw MongoDB driver via `mongoose.mongo`** (no new dependency, never auto-creates indexes or collections in the CRM). `lib/db.ts` was migrated to `SALES_CRM_MONGODB_URI` with `autoIndex:false, autoCreate:false`.
* **D-23 Extra control collection `ks_run_items`** (not in the brief's list): the exact `_id` snapshot per run; keeps run docs small and makes every step resumable.
* **D-24 Job runner:** `ks_jobs` with `_id = runId` (a second confirm cannot create a second job), lease 60 s, heartbeat after each batch/step, backoff 5 s/30 s/2 min/10 min, dead letter after 5 attempts, global cap 2 running jobs (= 2 parallel links), in-app 2 s interval started from `instrumentation.ts`, tick endpoint `POST /api/admin/killswitch/tick`, standalone `scripts/killswitch-worker.ts`. Locks: one active run per link (`ks_links.lock`, CAS). A failed run keeps its locks; Resume / Roll back take them over.
* **D-25 Restore backfill writes the CRM's own checkpoint** (`social_lead_syncs` row `status:'success'`, `triggeredBy:'killswitch_backfill'`) after each successful batch, so the CRM poller continues from there. The upsert mirrors the CRM's mapping (investigation 01 §F2) but does not auto-assign or notify (those stay with the CRM poller for new leads after go-live).
* **D-26 Bulk extraction backfill** (option off by default) inserts leads captured since the kill's pause time into the unassigned pool (`inPool:true`), skipping existing `sourceLeadId`/phone and tombstoned keys.
* **D-27 Restore of a run that failed before a verified backup**: missing records are not re-inserted from an unverified backup (the step fails and asks for manual review); present records are just un-hidden.
* **D-28 Cancel** is allowed until `VERIFYING`; it leaves the links paused (Restore on the cancelled run relinks).
* **D-29 No server actions.** All mutations go through route handlers wrapped by `adminRoute()` (session re-checked, same-origin for POST). The page re-checks the session server-side too; `proxy.ts` and the admin layout already did.

## Repo changes

* **D-30 The old lead-capture app is retired, not deleted** (files cannot be deleted here and deletion was not asked): public `POST /api/leads` and the lead admin APIs answer 410 (admin ones after the 401 check), `/`, `/admin`, `/admin/leads` redirect to `/admin/killswitch`, the demo seed / migration / old verify scripts exit with a message. Reason: with the app's DB now being the CRM DB they would create a `leads` collection there, or would need a source DB (never written).
* **D-31 Legacy env name removed** from code and docs. `investigation/` is excluded from the check: it is read-only evidence that quotes other repos' env names. Your local `.env` already uses the new names (checked by name only, values never read).
* **D-32 `.env.example` unchanged** (brief).

## Blockers hit (worked around)

* **B-01 Package registry blocked** on both machines, so `mongodb-memory-server` and its MongoDB binary could not be installed. Tests run on an in-memory MongoDB double (`tests/killswitch/support/fake-mongo.ts`, BSON-backed, unique indexes, atomic `findOneAndUpdate`) and switch to `mongodb-memory-server` automatically once it is installed. Not added to `package.json` because the lockfile could not be updated offline.
* **B-02 `node_modules` are Windows junctions** that the Linux shell cannot follow, and ESLint's plugin tree could not be assembled, so `pnpm lint` was not run here. Typecheck (`tsc --noEmit`) and the full test suite were run on a Linux copy with the same package versions.

## Simplified 2-click flow & fixed policy

* **D-33 2-click UI and single-call server actions.** Per-run options (`links`, `callsPolicy`, `humanTouchedPolicy`, `autoBackfillExtraction`), typed confirmation phrase, acknowledgement checkbox, "New dry run", and bulk-extract checkbox are removed from the UI and API (`POST /api/admin/killswitch/runs` accepts `{ mode, apply? }`; `POST /api/admin/killswitch/restore` accepts `{ sourceRunId, apply? }`; removed fields are rejected with HTTP 400). Every kill acts on all four links with fixed config constants. `applyKill` and `applyRestore` in `src/lib/killswitch/runs.ts` run the dry run internally, enforce all engine guards (`KILLSWITCH_ALLOW_DESTRUCTIVE`, separate backup cluster, backup DB health/free space, count drift, link locks), supply the internal confirmation phrase/ack to `confirmRun`, and refuse cleanly without changing state if any check fails.
* **D-34 Calls / Telegram fixed policy (`DELETE_WITH_LEADS_EXCEPT_MEMBER_SHARED`) & rationale.** Fixed policy: `humanTouched = INCLUDE`, `callsPolicy = DELETE_WITH_LEADS_EXCEPT_MEMBER_SHARED`, `autoBackfillExtraction = false`. In Mode 2, leads and their non-member-shared children are flagged with `ksHidden`; in Mode 3, they are backed up (verified) and deleted children-first so no orphaned personal data (phones, call notes, Telegram conversations) remains in the CRM. Because every deleted record is backed up and checksum-verified before delete, Mode 3 is fully reversible by `_id` + checksum. Any `calllogs`, `call_attempts`, `telegrammessages`, or `telegramidentities` document whose phone belongs to an existing member (on the doc or via its parent lead, or with `member != null`), along with `fromOldCrm: true`, `isSeed: true`, and skipped (no-provenance) rows, is never hidden and never deleted, protecting paying members' history.
* **D-35 Child coverage (`telegramidentities`, `raw_queries`) & `members` untouched.** `telegramidentities` (with member-phone exclusion) and `raw_queries` (matched by `matchedSource` + `matchedLeadId`) are included in the link filters so all child collections follow the leads and restore identically. `members` has no foreign key pointing to lead ids (`extracted_leads.convertedMemberId` points from leads to members, and `members.assignedTo` / `telegramIdentity` are left untouched); `members`, `payments`, AppX, and club50 collections are never modified.
* **D-36 Escalating kills & one-click Restore all.** Admins may escalate kill levels without restoring in between (e.g., Mode 1 → Mode 2 → Mode 3). One-click Restore (`POST /api/admin/killswitch/restore` / `applyRestore` without `sourceRunId`) gathers all unrestored kill runs (`sourceRunIds`, oldest → newest), restores all backed-up collections, clears all tombstones, unsets `ksHidden` across all unrestored `runId`s (including `ksHidden` flags baked into a later Mode 3 backup), backfills from the earliest pre-kill checkpoint, and marks every restored kill run with `restoredBy`.
