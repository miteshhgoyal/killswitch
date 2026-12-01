# Apps Script handoff (Google Sheets → CRM)

Two scripts push Meta leads into the CRM. Neither lives in this repo. With the CRM gates applied (`crm-gates.md` G7/G8), a paused link answers **HTTP 503 + `Retry-After: 600`, body `{ok:false, code:'PAUSED'}`**. The scripts must treat that as "try again later" and keep their place. Function and file names below come from the investigation (`01-data-flow-map.md` §F3, `04-unlink-points.md` G13/G14). Adapt them to the live script.

## 1. Meta export script (link `crm.meta_export_sheets`)

Source: served by the CRM at `GET /api/meta-leads/apps-script` from `src/config/metaLeadAppsScript.ts`. Time trigger every 5 min. Cursor in DocumentProperties `lastSyncedRow:<sheetId>`.

Today: any non-2xx is retried `MAX_RETRIES` times, then the run throws **without moving the cursor** (`metaLeadAppsScript.ts:99-101,108-131`). So a 503 already keeps the rows. Backfill after Restore is automatic on the next 5-min trigger. Required change: none. Recommended (G14, less noise while paused):

```js
// inside the send loop, after UrlFetchApp.fetch(...) with muteHttpExceptions: true
var code = res.getResponseCode();
if (code === 503) {
  var body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) {}
  if (body.code === 'PAUSED') {
    console.log('CRM link paused; will retry on the next trigger. Cursor kept at row ' + startRow);
    return; // do NOT advance lastSyncedRow, do NOT retry now
  }
}
if (code < 200 || code >= 300) { /* existing retry / throw path, cursor unchanged */ }
// only on 2xx: props.setProperty('lastSyncedRow:' + sheetId, String(lastRowSent));
```

Do not use the menu "reset and resync" while a Mode 3 kill is active: tombstones skip the deleted rows, but the run re-sends the whole sheet for nothing.

## 2. Ad-sheet script (link `crm.meta_ad_sheets`)

Source: `docs/ad-sheet-script.gs` in the CRM repo. Triggers: `onFormSubmit` + `onChange`. Per-row status column `CRM sync status` (`synced` / `error: …`). Rows that got a non-2xx are re-sent by the next trigger (`syncRows_(false)` re-sends every non-`synced` row).

Problem: **no time trigger**, so an idle sheet never re-sends rows that got 503 while paused (R4). Required changes (G13):

```js
// 1) In setupTriggers(): add a time-driven trigger so idle sheets re-send after a relink.
ScriptApp.newTrigger('syncPendingRows').timeBased().everyMinutes(10).create();

// 2) New function (re-sends every row whose status is not 'synced').
function syncPendingRows() {
  syncRows_(false);
}

// 3) Treat 503 PAUSED as pending, not as a hard error (keep the row for the next run):
//    in the per-row send, when code === 503 write 'pending: paused' (not 'synced'),
//    so syncRows_(false) picks it up again.

// 4) Secret hygiene (R14): stop keeping the key in code.
var INGEST_KEY = PropertiesService.getScriptProperties().getProperty('INGEST_KEY');
```

Then rotate `LEADS_INGEST_KEY` in the CRM and set the new value in each sheet's Script Properties.

## 3. After a Restore

* Kill Switch Restore sets the sheet links `active` and shows **"waiting for sheet re-send"** with the last ingest time.
* Export sheets: rows held during the pause arrive on the next 5-min trigger.
* Ad sheets: rows marked `error: HTTP 503` / `pending: paused` arrive on the next 10-min trigger (after change §2), or the next form submit, or the menu "Sync rows not yet synced".
* Nothing to do in the Kill Switch: the CRM ingest is idempotent (`leadgen_id` unique, `(adId, sourceRowKey)` unique partial).

## 4. Checks after applying

1. Pause `crm.meta_export_sheets` in the Kill Switch (Mode 1), add a test row to a sheet, wait one trigger: the execution log says "paused", the cursor property did not move, the CRM has no new row.
2. Restore: within 5 min the row appears in `meta_leads`.
3. Same for one ad sheet with the 10-min trigger.
