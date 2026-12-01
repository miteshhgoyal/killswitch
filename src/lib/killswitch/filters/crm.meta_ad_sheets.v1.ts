import { metaCheckpoints, metaChildren, metaPrimary } from "./meta-common";
import type { LinkFilter } from "./types";

/**
 * F3b: ad sheets -> POST /api/leads/ingest -> meta_leads.
 * Rows: sourceKey / leadgen_id start with "ad:" ; identity (adId, sourceRowKey).
 * Real data: 0 rows today (results-latest.md meta_by_path has only meta_export).
 */
export const filter: LinkFilter = {
  linkId: "crm.meta_ad_sheets",
  version: "crm.meta_ad_sheets.v1",
  primary: metaPrimary("crm.meta_ad_sheets", "crm.meta_export_sheets", true),
  children: metaChildren,
  checkpoints: metaCheckpoints.filter((c) => c.collection !== "lead_sources"),
  notes: [
    "0 rows today: a kill only pauses the flow.",
    "Tombstone key = leadgen_id ('ad:<adId>:<rowKey>') plus touchpoint refs.",
  ],
};
