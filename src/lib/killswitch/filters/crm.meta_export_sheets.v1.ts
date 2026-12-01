import { metaCheckpoints, metaChildren, metaPrimary } from "./meta-common";
import type { LinkFilter } from "./types";

/**
 * F3a: Meta export sheets -> POST /api/meta-leads/ingest -> meta_leads.
 * Rows: sourceKey "<spreadsheetId>:<sheetId>" (no "ad:" prefix).
 * Real data: all 854 meta_leads are on this path (850 live + 4 merged/archived),
 * 740 with human work, 951 calls (6 of them old-CRM calls, never touched).
 */
export const filter: LinkFilter = {
  linkId: "crm.meta_export_sheets",
  version: "crm.meta_export_sheets.v1",
  primary: metaPrimary("crm.meta_export_sheets", "crm.meta_ad_sheets", false),
  children: metaChildren,
  checkpoints: metaCheckpoints,
  notes: [
    "Seeds (isSeed:true) never matched.",
    "Leads with touchpoints from ad sheets too are 'shared' unless crm.meta_ad_sheets is in the same run.",
    "Sheet cursors live in the Apps Scripts; the CRM gate answers 503 so they keep their place.",
  ],
};
