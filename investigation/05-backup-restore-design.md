# 05 — Backup and restore design (separate backup MongoDB)

Target: a separate MongoDB reached through `MONGO_URI_BACKUP`. **BLOCKER:** the variable is not in any `.env`, so its connectivity, server version and free space are unverified. The script tests it once the variable is set (`dbs.backup.server.dbStats.fsUsedSize/fsTotalSize`).

## 1. Volume and time estimate

| Run scope | Collections and exact filter | Docs | Bytes | Source |
|---|---|---|---|---|
| F1 | `extracted_leads {fromOldCrm:{$ne:true}, isSeed:{$ne:true}}` + calls `{$or:[{leadSource:'extracted_lead', leadId:∈ids},{lead:∈ids}]}` + `telegrammessages{lead:∈ids}` + `telegramidentities{lead:∈ids}` (before-image) + `telegramroutingaudits{leadId:∈ids}` + `raw_queries{matchedSource:'extracted', matchedLeadId:∈ids}` (before-image) + `settings{key:'lead_extraction'}` | PENDING `volumes.flow1.*` | PENDING | script |
| F2 | `social_leads {}` + calls `{leadSource:{$in:['social_media','social_ads_lead']}, leadId:∈ids}` + `social_lead_audits{leadIds ⊆ ids}` + `raw_queries{matchedSource:'social'}` (before-image) + `social_lead_syncs` (all, small) + `social_lead_counters` + `settings{key:'social_leads_settings'}` | PENDING `volumes.flow2.*` | PENDING | script |
| F3 | `meta_leads {isSeed:{$ne:true}}` (optionally split F3a `sourceKey !~ /^ad:/` / F3b `^ad:`) + calls `{leadSource:'meta_ads_lead', leadId:∈ids}` + `call_attempts{leadId:∈ids}` + `meta_lead_audit{leadId:∈ids}` + `meta_lead_notifications{leadIds ⊆ ids}` + `raw_queries{matchedSource:'meta'}` (before-image) + `lead_sources`, `ad_sources`, `meta_lead_counters`, `settings{key:'meta_leads'}` | PENDING `volumes.flow3.*` | PENDING | script |
| Always | `members{_id, phone, assignedTo, assignedAt}` for phones present in the run's leads (review aid for R9, never restored automatically) | PENDING | small | — |

Time: read + write at a conservative **2,000 docs/s per collection stream** (single-region, 1 KB average, batches of 1,000, no indexes on the backup side during load). ASSUMPTION, so measure with a dry-run backup. Example: 200k docs ≈ 2 min copy + 2 min verify. The **waiting** steps dominate: the gate cache TTL (10 s) + the longest in-flight run (F2 50 s budget; F1 lock 15 s) ≈ 90 s.

## 2. Backup layout

Backup DB name: `crm_killswitch_backup` (one DB, many runs).

* `runs` — one **manifest** per run (schema below).
* Per run and source collection: `run_<runId>__<collection>` (e.g. `run_20261130T142000Z_k7f3__meta_leads`). Docs are stored **verbatim**: same `_id`, same field order, same BSON types. Use `__` (not `.`) to stay clear of tools that treat dots specially.
* `run_<runId>__beforeimages`: `{ _id: {c:'raw_queries', id:ObjectId}, fields:{matchedLeadId:…}, hash }` for docs the run only *modifies* (detach), not deletes.
* `run_<runId>__ids`: `{ _id: {c, id}, hash }`, the exact delete list with each doc's hash (drives delete, verify and restore).
* `tombstones` (only for a permanent kill, R5): `{ _id: {link, key}, runId }` with the source keys (`sourceLeadId`, `externalId`, `leadgen_id`, `adId|sourceRowKey`) so a re-sync cannot resurrect data. The CRM's ingest gates query this through the link registry (05 §7, 04).

Indexes on backup collections: `_id` only during copy (fast); after verify, add `{phoneKey:1}` / `{leadgen_id:1}` on the lead copies for restore lookups. **Do not copy** the source's unique, partial or TTL indexes. A TTL index would expire backups, and unique indexes are not needed because the docs are already unique by `_id`.

### Manifest (`runs` document)

```js
{
  _id: 'run_20261130T142000Z_k7f3',          // runId
  link: 'meta_sheets',                        // registry id (04)
  mode: 'UNLINK_BACKUP_DELETE',               // 'UNLINK' | 'UNLINK_MASK' | 'UNLINK_BACKUP_DELETE'
  options: { childCalls: 'cascade' | 'detach', includeWorked: true, permanent: false },
  sourceSystem: { app: 'onestock_sales_crm', db: 'onestock_sales_crm', serverVersion: '7.0.x', replicaSet: true|false, appGitSha: '…' },
  schemaVersion: 1,                           // manifest format
  modelVersions: { meta_leads: '<git sha of src/models/MetaLead.ts>', … },
  createdAt, createdBy: { userId, email }, approvedBy: { userId, email } | null,
  state: 'PLANNED' | 'FROZEN' | 'COPYING' | 'COPIED' | 'VERIFIED' | 'DELETING' | 'DELETED' | 'RESTORING' | 'RESTORED' | 'FAILED',
  checkpoints: {                              // flow state at freeze time, for backfill
    lead_extraction: { watermarkCreatedAt, watermarkLeadId, cursorFingerprint },
    social_lead_syncs: { lastSuccessCursor, lastSuccessId },
    sheets: { note: 'F3 cursors live in the sheets; nothing to store' }
  },
  collections: [
    { name: 'meta_leads', role: 'parent', action: 'delete', filter: { isSeed: { $ne: true } },   // stored as Extended JSON (canonical)
      countLive: 12345, countCopied: 12345, bytes: 98765432,
      idsHash: 'sha256(concat sorted _id hex)', contentHash: 'sha256(concat docHash in _id order)',
      verifiedAt, deletedCount, restoredCount, conflicts: 0 },
    { name: 'calllogs', role: 'child', parentRef: 'leadId', action: 'delete' | 'detach' | 'keep', … },
    { name: 'raw_queries', role: 'ref', action: 'detach', fields: ['matchedLeadId'], … },
    { name: 'lead_sources', role: 'support', action: 'keep', … }
  ],
  totals: { docs, bytes }, durationsMs: { freeze, copy, verify, delete },
  errors: [], log: [ { at, step, msg } ]       // last 200 steps; full log in the app's audit collection
}
```

## 3. Copy procedure (per run)

1. **Freeze.** Set the link to `UNLINKING` with `ingestAllowed=false`. Wait `gateTTL (10 s) + maxRun` (F1: take `settings.lead_extraction_lock` the same way `acquireExtractionLock` does, `leadExtraction.service.ts:162-177`; F2: wait until no `social_lead_syncs` row is `running` < 10 min; F3: wait 10 s, since requests are short). Record checkpoints in the manifest.
2. **Plan.** Resolve the parent `_id` list with the exact filter (projection `_id` only, sorted). Resolve child lists from the parent ids (batched `$in` of 1,000). Write `run_<id>__ids`. Store counts and `idsHash`.
3. **Copy.** For each collection, stream `find({_id:{$in:batch}})` with **`promoteLongs:false, promoteValues:false, promoteBuffers:false, bsonRegExp:true`** so Int64, Decimal128, Binary and RegExp round-trip unchanged. Then `insertMany(ordered:false)` into the run collection. Duplicate `_id` on a re-run → skip (idempotent resume).
4. **Hash.** Per doc: `sha256(BSON.serialize(doc))` computed on the **raw bytes** (`find(..., {raw:true})` returns Buffers) both on live and on backup. Raw-byte hashing avoids any re-serialisation difference. Store each hash in `__ids`.
5. **Mark** `COPIED`.

BSON / type pitfalls and how the design handles them:
* `ObjectId`, `Date`, `Decimal128`, `Long`, `Binary`, `Mixed` (`customFields`, `touchpoints.utm/answers`, `providerResponse`): raw copy plus non-promoting options. **Never** go through JSON/EJSON-relaxed. The existing CRM backup endpoint (`src/services/dataAdmin.service.ts:184-210`) writes canonical EJSON NDJSON. That is fine for downloads, but it is not the restore path.
* Field order is preserved by the driver, so equal content gives equal bytes. The hashes depend on that.
* 16 MB limit: docs are copied one by one, never wrapped, so no doc can grow. The largest are `meta_leads` with `history` capped at 200 (`identity.service.ts:111`) plus `notes`. Script check: `avgObjSize`; add a `$bsonSize` max check before the first real run.
* Unique and partial indexes on the live side matter only on restore (§6).
* TTL: copies keep the original dates. Restoring a doc older than its TTL makes Mongo delete it again, which is expected for notifications/routing audits. Skip those on restore when `createdAt + ttl < now`.
* Transactions / replica set: **not required**. Consistency comes from freeze + `_id` list + hashes. If the script shows a replica set, the copy may also use `readConcern:'snapshot'` with `atClusterTime` per collection (optional, nicer).
* `autoIndex`: the Kill Switch app must use the **raw driver** (or `autoIndex:false` connections) so it never builds CRM indexes (`CLAUDE.md` rule; `smartflo-ivr/models/define.ts:3-7` does the same).

## 4. Verification gate (delete is allowed only if all pass)

For every collection with `action ∈ {delete, detach}`:
1. `countLive(filter AND _id ∈ list)` == `countCopied` == list length.
2. Recompute the live raw hash for every `_id` in the list and compare it with the backup's raw hash (equal for 100%). If a live doc changed after the copy (should be impossible while frozen; a leak means R2), **abort**, return to `COPYING` for those ids, and alert.
3. `idsHash` recomputed from the backup equals the manifest.
4. Backup collection `estimatedDocumentCount` equals `countCopied` (no partial writes).
5. A second reader (separate connection, primary read preference) re-reads 1% of the docs at random and compares bytes.
6. The run is `VERIFIED` only if 1-5 pass. The verifier records `verifiedAt` and the verifier connection id. The delete step refuses any run that is not `VERIFIED`, or that was verified more than **15 min** ago (re-verify).

## 5. Delete procedure

* Delete **by the stored `_id` list**, never by re-running the filter (filter drift).
* Order: **children first**, then parents (`calllogs`, `call_attempts`, `telegrammessages`, `telegramroutingaudits`, `meta_lead_audit`, `meta_lead_notifications`, `social_lead_audits`, then `extracted_leads` / `social_leads` / `meta_leads`). A crash then leaves parents without children (harmless), never children without parents.
* Detach (refs kept): one `updateOne({_id, <field>: <old value from the before-image>}, {$set:{<field>: null}})` per doc, sent as a `bulkWrite`. The **compare-and-set** on the old value means a concurrent human edit is not overwritten.
* Batches of 500 `_id`s (`OLD_CRM_DELETE_BATCH` precedent, `src/lib/oldCrmDelete.ts:8`), `deleteMany({_id:{$in:batch}})`. Each batch is recorded in the manifest (`deletedCount` per batch), so a crashed run resumes at the next undone batch. `deleteMany` on already-deleted ids is a no-op.
* After the last batch: `countLive(_id ∈ list) == 0` for every deleted collection, then `state: DELETED`.
* Rollback plan: at any point during or after delete, **Restore** (§6) from the same run. If restore itself fails, the backup run is still intact (never modified, only read). Backups are kept for at least 90 days (policy) and are never auto-expired.

## 6. Restore design

Order: **support → parents → children → before-images → checkpoints**.

1. Gate stays closed (`RESTORING`). If the state was `KILLED`, nothing has re-entered.
2. Support: `lead_sources`, `ad_sources`, `social_lead_syncs`, counters, `settings` keys. Restore only if missing (insert, skip on `_id` duplicate). These were kept in Mode 3 anyway.
3. Parents: `insertMany(ordered:false)` of the backup docs (raw, same `_id`). Per-doc outcomes:
   * inserted → ok;
   * E11000 on `_id` and live raw hash == backup hash → already restored (idempotent) → ok;
   * E11000 on `_id`, hash differs → **conflict: edited since backup**. Keep live and report. This is impossible unless a restore ran twice with edits in between.
   * E11000 on a business unique key (`leadgen_id`, `externalId`, `sourceLeadId`, `(adId,sourceRowKey)`, live-phone index) → **re-created while killed** (a gate leak or a manual action). Policy (admin picks per run, default first): **keep-live** (skip the backup doc, re-point its children to the live doc's `_id`, append the backup doc's `notes`/`history` into the live doc's `history` as `restored_from_backup` entries) | **prefer-backup** (back up the live doc into the run's `__conflicts`, delete it, insert the backup doc).
4. Children: same rules. Children whose parent was skipped are re-pointed (keep-live) or inserted as is.
5. Before-images (detached refs): `updateOne({_id, <field>: null}, {$set:{<field>: old}})`. Compare-and-set, so a value a human set meanwhile wins.
6. TTL docs older than TTL: skipped (counted).
7. Verify: for every restored collection, `count(_id ∈ list)` and raw hash equality for the non-conflict docs. Mark `RESTORED`.
8. **Ownership check:** run the existing `pnpm fix:lead-ownership` logic in dry-run (or its service) and attach the "two RMs for one phone" list to the run report (R6/R9). No automatic reassignment.
9. **Relink:** set `ingestAllowed=true`, `state: BACKFILLING`.

No side effects fire on restore, because restore writes through the raw driver, not the services. No distribution, notifications, `adoptOwner` cascade or audit rows are produced (03 §4). The Kill Switch app writes its own audit entry per run.

## 7. Backfill per source (after relink)

| Flow | What "automatic backfill" means | How duplicates are avoided | How human edits are protected |
|---|---|---|---|
| F1 | Nothing is pushed. The source pool is available to the **Extract** button again. Oldest-first continues from the watermark restored in step 2. Newest-first rescans | `sourceLeadId` unique + skip-existing (`leadExtraction.service.ts:484`), phone checks `:486-490` | Insert-only; existing leads never touched |
| F2 | Next poller tick (≤ 60 s) reads `updatedAt > cursor` (cursor = last success before the kill, preserved because the gate never creates a sync row) and catches up in 50 s slices | Match by `externalId` OR `phoneKey`; unique `externalId`; E11000 handled (`sync.service.ts:254-265`) | Update sets source-owned fields only; CRM fields never overwritten (`:182-205`, `SocialLead.ts:58`) |
| F3a | Next 5-min Apps Script trigger posts every row after its cursor (cursor did not move during the pause thanks to 503) | `leadgen_id` unique + `touchpoints.refs` noop (`identity.service.ts:48`) | Existing leads: identity engine only adds touchpoints / fills empty fields (`:65-93`); `$setOnInsert` semantics |
| F3b | Rows with `error: HTTP 503` are re-sent on the next form submit / change or by the new 10-min time trigger (G13) | `(adId, sourceRowKey)` unique partial; unchanged rows skipped | Changed rows update sheet-derived fields only (`adLeads/ingest.service.ts:91-105`) |

Permanent kill (no restore, `permanent:true`): the gate stays closed (state `KILLED`). If the admin later relinks **without** restoring, the ingest paths must skip any key in `tombstones` for that link. Otherwise a `resetAndResync` / "Sync all rows" / cursor reset re-creates the deleted people as fresh leads (R5). Implement as one extra `exists` check in G1/G4/G7/G8 when `tombstoneRunId` is set.
