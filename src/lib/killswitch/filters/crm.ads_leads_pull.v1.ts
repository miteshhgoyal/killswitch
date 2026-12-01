import { idKey } from "../hash";
import { allIn, NEVER_TOUCH, nonEmpty, num, str, type LinkFilter } from "./types";

/**
 * F2: onestock_ads_leads -> social_leads (in-process poller, cron, admin button).
 * Real data: 370 rows, 100% externalId found in the source, 267 with human work,
 * 484 calls (leadSource social_media / social_ads_lead).
 */
export const filter: LinkFilter = {
  linkId: "crm.ads_leads_pull",
  version: "crm.ads_leads_pull.v1",
  primary: {
    collection: "social_leads",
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
    {
      label: "last successful poll cursor",
      collection: "social_lead_syncs",
      filter: { status: "success" },
      sort: { createdAt: -1 },
      limit: 1,
    },
    { label: "round-robin counters", collection: "social_lead_counters", filter: {} },
    { label: "routing settings", collection: "settings", filter: { key: "social_leads_settings" } },
  ],
  notes: [
    "One social lead can stand for several source docs (duplicateExternalIds); all are tombstoned.",
    "social_lead_audits rows are deleted only when every leadId in them is in scope.",
  ],
};
