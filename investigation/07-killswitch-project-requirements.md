# 07 — Requirements for the new Next.js "Kill Switch" project

## 1. Database connections and privileges

| Connection (env var) | DB | Privileges (create dedicated users; never reuse the CRM app's URI) | Used for |
|---|---|---|---|
| `KS_CRM_READ_URI` | `onestock_sales_crm` | `read` | dry runs, counts, hashing, verification reader |
| `KS_CRM_WRITE_URI` | `onestock_sales_crm` | custom role: `find, insert, update, remove` on the **target and child collections only** (`extracted_leads`, `social_leads`, `meta_leads`, `calllogs`, `call_attempts`, `raw_queries`, `telegramidentities`, `telegrammessages`, `telegramroutingaudits`, `meta_lead_audit`, `meta_lead_notifications`, `social_lead_audits`) + `find, insert, update` on `kill_switch_links`, `kill_switch_runs_live`. **No** `dropCollection`, `createIndex`, or access to members/payments | delete, detach, restore, registry writes |
| `KS_BACKUP_URI` (= brief's `MONGO_URI_BACKUP`) | `crm_killswitch_backup` | `readWrite` on that DB only | backup runs, manifests, tombstones |
| `KS_LEADS_CAPTURE_READ_URI`, `KS_ADS_LEADS_READ_URI` (optional) | source DBs | `read` | dry-run provenance checks (`sourceLeadId` / `externalId` still exist), backfill estimates |

All connections: raw `mongodb` driver (or mongoose with `autoIndex:false, autoCreate:false`). The app must never build indexes in the CRM DB (`CLAUDE.md` index rules; `smartflo-ivr/models/define.ts` precedent).

## 2. How the other codebases read link status

**Recommended: shared registry collection `kill_switch_links` in the sales CRM DB**, read by the CRM through `linkGate(id)` with a 10 s cache (04). Reasons: every gate point is inside the CRM, which already has a DB connection and the same pattern (`src/ingest/dataSource.ts`); no network hop or new secret; it keeps working if the Kill Switch app is down.
* FCL (only for the optional G12): read the same doc over `SALES_DB_URI` (it is allowed to `find`), or call `GET /api/links/:id` on the Kill Switch app with a shared secret. Prefer the DB read, since FCL already has the connection.
* The Apps Scripts never read the registry. They react to the CRM's 503.
* Health: each CRM instance exposes `GET /api/killswitch/health` → `{ gitSha, gates: { leads_capture_extraction: true, … }, cacheAgeMs }` (auth: shared secret). The Kill job refuses to start until all known instances report the gate code (R2).

Registry document: see 04 §0. Writes only by the Kill Switch app, with optimistic concurrency (`version`).

## 3. Job runner

Long operations (copy, verify, delete, restore) run as **resumable jobs**. Recommended: a small worker process in the Kill Switch repo (Node, same codebase) polling `ks_jobs`. A Vercel-style request/response alone cannot run 10+ minute jobs.

* `ks_jobs` (backup DB): `{ _id, runId, link, kind: 'KILL'|'RESTORE'|'DRYRUN', state, step, cursor: { collection, batchIndex }, progress: { done, total }, lockedBy, lockedUntil, heartbeatAt, attempts, error }`.
* **Lock per link:** `kill_switch_links` has `activeRunId`; a job can start only with a conditional update `{_id: link, activeRunId: null}` → `{activeRunId: runId}`. One operation per link at a time; different links can run in parallel only if they touch disjoint collections (F1, F2 and F3 all write `calllogs`/`raw_queries`, so serialize them: one global job at a time).
* **Lease:** `lockedUntil = now + 60 s`, renewed by heartbeat every 15 s. A crashed worker's job is taken over after expiry and resumes at `cursor`.
* **Idempotency:** every step is re-runnable. Copy skips existing `_id`, delete no-ops on missing ids, restore compares hashes, detach compare-and-sets.
* **Progress:** `progress` + per-collection counters, streamed to the UI by polling (2 s) or SSE.
* **Cancel:** allowed before `DELETING`. During `DELETING`, "cancel" means "stop after this batch and go to RESTORE".

## 4. Admin auth, roles, confirmations

* Separate login (own users collection, bcrypt like the CRM, `jose` sessions), or SSO with the CRM's `users` (read-only) limited to `role:'ADMIN'` and `realRole != 'SUBADMIN'` (`src/lib/oldCrmDelete.ts:59` `isFullAdmin` precedent).
* Roles: `VIEWER` (dry runs, reports), `OPERATOR` (Mode 1/2 and Restore), `OWNER` (Mode 3, permanent kill, cascade option).
* Confirmation for Mode 3 (precedent `confirmationError`, `src/lib/oldCrmDelete.ts:51-56`): the admin types the exact phrase `KILL <LINK ID>` **and** the exact number of documents the dry run will delete. The run is refused if the number changed since the dry run. Optional second approver (`approvedBy`) for permanent kills.
* 2FA (TOTP) recommended for OWNER.

## 5. Audit log

`ks_audit` (backup DB, append-only; app user has no `remove` on it): `{ at, actor, action, link, runId, fromState, toState, counts, ip, userAgent, details }` for every click, state transition, job step, failure and verification result. Also mirror one summary line into the CRM's `meta_lead_audit`/admin notifications so CRM admins can see that a kill happened.

## 6. Dry-run mode (default for every action)

`POST /api/links/:id/dry-run { mode, options }` → read-only report:
* parents to delete/hide, by origin (e.g. F1 vs old CRM vs seed), with `includeWorked` split;
* children per collection and action (delete/detach/keep);
* phones also present in `members` and how many of those have SUCCESS payments (R1);
* shared Meta leads (touchpoints from both F3a and F3b) when only one path is killed;
* conflicts expected on restore (none on a first run);
* estimated bytes and time; backup free space check;
* gate health of every CRM instance;
* a `dryRunHash` (hash of the `_id` lists). The real run must present the same hash, otherwise the counts changed and the admin re-confirms.

## 7. One-click flows as state machines

### Link state (one per link)

```
LINKED ──Kill(mode1)──▶ UNLINKING ──freeze ok──▶ UNLINKED
LINKED ──Kill(mode2)──▶ UNLINKING ──freeze ok──▶ MASKED
LINKED ──Kill(mode3)──▶ UNLINKING ─▶ BACKING_UP ─▶ VERIFYING ─▶ DELETING ─▶ KILLED
                                         │             │            │
                                         └──fail──▶ ERROR ◀─────────┘   (gate stays closed in ERROR)
UNLINKED ──Restore──▶ RELINKING ─▶ BACKFILLING ─▶ LINKED
MASKED   ──Restore──▶ UNMASKING ─▶ RELINKING ─▶ BACKFILLING ─▶ LINKED
KILLED   ──Restore──▶ RESTORING ─▶ VERIFYING_RESTORE ─▶ RELINKING ─▶ BACKFILLING ─▶ LINKED
KILLED   ──Relink without restore (OWNER, permanent)──▶ RELINKING(tombstones on) ─▶ LINKED
ERROR    ──Retry──▶ (state of the failed step)   |   ERROR ──Restore──▶ RESTORING
```

Gate fields per state:

| State | `ingestAllowed` | `visible` | Notes |
|---|---|---|---|
| LINKED, BACKFILLING | true | true | BACKFILLING ends when the source is caught up: F2 cursor ≈ source max `updatedAt`; F3 no 503 answered for 15 min and sheets report synced; F1 immediately |
| UNLINKING, UNLINKED | false | true | |
| MASKED, UNMASKING | false | false (true at the end of UNMASKING) | |
| BACKING_UP … KILLED | false | false | data hidden during the run so users never see half-deleted leads |
| RESTORING, VERIFYING_RESTORE | false | false | |
| RELINKING | false → true | true | |
| ERROR | false | unchanged | never auto-opens |

### Kill (Mode 3) run steps
`PLANNED → FROZEN → COPYING → COPIED → VERIFIED → DELETING → DELETED` (manifest `state`, 05). Each step is a job step with a resume cursor.

### Restore run steps
`RESTORING(support) → RESTORING(parents) → RESTORING(children) → RESTORING(before-images) → VERIFYING_RESTORE → RELINKING → BACKFILLING → LINKED`, plus an ownership report and a backfill monitor.

## 8. API (Kill Switch app)

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/links` | VIEWER | all links with state, last run, gate health |
| GET | `/api/links/:id` | VIEWER (or FCL secret) | one link (for G12) |
| POST | `/api/links/:id/dry-run` | VIEWER | report (§6) |
| POST | `/api/links/:id/kill` `{mode, options, dryRunHash, phrase, count}` | OPERATOR (mode 1/2), OWNER (mode 3) | start Kill |
| POST | `/api/links/:id/restore` `{runId?, conflictPolicy}` | OPERATOR | start Restore |
| POST | `/api/runs/:runId/cancel` | OPERATOR | cancel (rules §3) |
| GET | `/api/runs/:runId` | VIEWER | manifest + progress |
| GET | `/api/runs/:runId/report.csv` | VIEWER | conflicts, ownership review (masked phones) |
| GET | `/api/audit` | VIEWER | audit trail |

## 9. Data model (new collections)

* CRM DB: `kill_switch_links` (registry, 04), `kill_switch_tombstones` (only if permanent kills are allowed; read by the CRM gates; could also live in the backup DB, but the CRM must then get a read connection to it, so keeping it in the CRM DB is simpler).
* Backup DB: `runs` (manifests, 05 §2), `run_<id>__<coll>`, `run_<id>__ids`, `run_<id>__beforeimages`, `run_<id>__conflicts`, `ks_jobs`, `ks_audit`, `ks_users` (if own auth).

## 10. Changes needed in existing repos (for the build plan, not done here)

* **onestock_sales_crm:** `src/lib/killSwitch.ts` (`linkGate`, `maskClause`, tombstone check); gates G1, G2, G4, G7, G8, G9; mask clauses in the three filter builders + `crossAssignment` + `call.service` history + exports + Telegram + pages registry; `/api/killswitch/health`; tests (gate on every entry point; mask allow-list test).
* **Apps Scripts:** G13 (time trigger + key in properties), optional G14.
* **freecourselink.com:** optional G12.
* lead.onestockacademy.com, 50cr: none. Optional: ask the lead.onestockacademy owner to add `{updatedAt:1}` on `leads` (R11).
