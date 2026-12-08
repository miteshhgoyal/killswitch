import { idKey } from "../hash";
import { allIn, NEVER_TOUCH, nonEmpty, num, str, type LinkFilter } from "./types";

/**
 * F5: official website MySQL (Hostinger, `online_offline_leads`) -> website_leads (CRM server timer, cron route
 * /api/cron/website-leads, admin "Sync now"). Same document shape as social_leads (shared schema in the CRM).
 * The CRM re-reads the whole source table on every sync and upserts by lead_id (= externalId), skipping tombstones
 * (ks_tombstones, collection "website_leads") and leads deleted in the CRM (social_lead_deletions).
 */
export const filter: LinkFilter = {
  linkId: "crm.website_leads_pull",
  version: "crm.website_leads_pull.v1",
  primary: {
    collection: "website_leads",
    filter: { ...NEVER_TOUCH },
    classify(doc) {
      if (!str(doc.externalId)) return { kind: "skipped", reason: "no externalId (no provenance)" };
      return { kind: "target" };
    },
    isHumanTouched(doc) {
      return (
        (doc.status != null && doc.status !== "new") ||
        num(doc.callCount) > 0 ||
        nonEmpty(doc.crmNotes) ||
        doc.assignedBy != null ||
        doc.nextFollowUpAt != null ||
        doc.ourBroker != null
      );
    },
    sourceKeys(doc) {
      const keys = [str(doc.externalId), ...(Array.isArray(doc.duplicateExternalIds) ? doc.duplicateExternalIds.map(str) : [])];
      return [...new Set(keys.filter(Boolean) as string[])];
    },
  },
  children: [
    {
      // Website leads log calls with the same leadSource as Instagram leads; leadId keeps them apart.
      collection: "calllogs",
      role: "calls",
      filter: (ids) => ({ ...NEVER_TOUCH, leadSource: { $in: ["social_media", "social_ads_lead"] }, leadId: { $in: ids } }),
    },
    {
      collection: "social_lead_audits",
      role: "owned",
      filter: (ids) => ({ ...NEVER_TOUCH, leadIds: { $in: ids } }),
      keep: (doc, set) => allIn(doc.leadIds, set, idKey),
    },
    {
      collection: "raw_queries",
      role: "owned",
      filter: (ids) => ({ ...NEVER_TOUCH, matchedSource: "social", matchedLeadId: { $in: ids } }),
    },
  ],
  checkpoints: [
    { label: "last website sync", collection: "lead_feed_syncs", filter: { feed: "website" }, limit: 1 },
    { label: "lead pull interval", collection: "settings", filter: { key: "lead_pull_interval_minutes" } },
    { label: "routing settings (shared with Instagram)", collection: "settings", filter: { key: "social_leads_settings" } },
  ],
  notes: [
    "The source is MySQL, read by the CRM only (the Kill Switch never connects to it).",
    "Restore = the CRM's next sync re-reads the full table; tombstoned lead_ids are never re-created.",
    "Routing settings are shared with the Instagram link (backed up, never deleted).",
  ],
};
