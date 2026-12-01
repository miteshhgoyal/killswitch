# freecourselink.com (FCL) and lead.onestockacademy.com

## FCL — no change needed

* FCL writes nothing to the sales CRM DB. Its only CRM connection (`SALES_DB_URI`) runs `find` on `payments` and `webhookevents` for partner revenue (`freecourselink.com/lib/sales-db.ts:3-5`, `lib/partner-revenue.ts:89-107`, `lib/partner-payments.ts:48`; investigation `01-data-flow-map.md` §F4).
* The FCL-originated data in the CRM is exactly the F1 extraction rows (`extracted_leads` with `fromOldCrm != true`, `isSeed != true`; 50 rows on 1 Dec 2026, 100% of their `sourceLeadId`s found in `leads_capture.leads`). They arrive only because the **CRM pulls** from `leads_capture` (RM "Extract" button). Unlinking happens in the CRM (gate G1, `crm-gates.md`), not in FCL.
* FCL's lead capture (`app/api/leads/route.ts`) writes its own DB `leads_capture` and must keep working: the brief marks every source DB as untouched. The Kill Switch opens `leads_capture` with `LEADS_CAPTURE_MONGODB_URI` and only reads it (restore health ping, optional bulk-extract backfill).
* Default scope (DECISIONS D-03): "FCL" = the extraction pull and its data, not the whole CRM DB. Wiping the CRM DB would destroy native members/payments, AppX and 50crclub history and break FCL's own partner revenue pages.
* Optional, not built (G12): cutting FCL's read access to the CRM `payments`. It moves no data into the CRM, so it is outside the four target links.

## lead.onestockacademy.com — no change needed

* It writes only its own DB `onestock_ads_leads` (`lead.onestockacademy.com/app/api/leads/route.ts:166-212`). The CRM pulls from it (F2 poller, `sync.service.ts`). Unlinking happens in the CRM (gate G4).
* The Kill Switch reads it with `SOCIAL_LEADS_MONGODB_URI` only during Restore backfill (cursor-based, upsert by `externalId` into `social_leads`).

## Recommended (owner decision, not required)

1. **Read-only DB users.** The 1 Dec 2026 inventory shows the source connections use a `readWriteAnyDatabase` user. Give the Kill Switch dedicated read-only users for `leads_capture` and `onestock_ads_leads`. The app warns at startup when a source user can write.
2. **Index** `{updatedAt: 1}` on `onestock_ads_leads.leads` (R11). Today each poll and each backfill batch is a collection scan + sort (374 docs, fine now; slow at scale).
