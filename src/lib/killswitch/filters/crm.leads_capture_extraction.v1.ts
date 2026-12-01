import { NEVER_TOUCH, nonEmpty, num, str, type LinkFilter } from "./types";

/**
 * F1: leads_capture -> extracted_leads (RM "Extract" button). Also the only
 * FCL-originated data in the CRM.
 * Real data (results-latest.md, 2026-12-01): 45,769 rows, of which 45,719 are
 * `fromOldCrm:true` (Old CRM import, excluded) and 50 are New CRM extractions
 * (100% of sampled sourceLeadIds found in leads_capture). Human work on 1.
 */
export const filter: LinkFilter = {
  linkId: "crm.leads_capture_extraction",
  version: "crm.leads_capture_extraction.v1",
  primary: {
    collection: "extracted_leads",
    filter: { ...NEVER_TOUCH },
    classify(doc) {
      if (!str(doc.sourceLeadId)) return { kind: "skipped", reason: "no sourceLeadId (no provenance)" };
      if (doc.extractionSource != null && doc.extractionSource !== "New CRM") {
        return { kind: "skipped", reason: `extractionSource=${String(doc.extractionSource)}` };
      }
      if (str(doc.partnerSlug) === "old-crm") return { kind: "skipped", reason: "partnerSlug old-crm" };
      return { kind: "target" };
    },
    isHumanTouched(doc) {
      return (
        (doc.status != null && doc.status !== "NEW") ||
        num(doc.callCount) > 0 ||
        nonEmpty(doc.crmNotes) ||
        doc.nextFollowUpAt != null ||
        doc.ourBroker != null ||
        doc.telegramIdentity != null ||
        doc.convertedMemberId != null
      );
    },
    sourceKeys(doc) {
      const k = str(doc.sourceLeadId);
      return k ? [k] : [];
    },
  },
  children: [
    {
      collection: "calllogs",
      role: "calls",
      filter: (ids) => ({
        ...NEVER_TOUCH,
        $or: [{ leadSource: "extracted_lead", leadId: { $in: ids } }, { lead: { $in: ids } }],
      }),
    },
    { collection: "telegrammessages", role: "calls", filter: (ids) => ({ ...NEVER_TOUCH, lead: { $in: ids } }) },
    { collection: "telegramidentities", role: "calls", filter: (ids) => ({ ...NEVER_TOUCH, lead: { $in: ids } }) },
    { collection: "telegramroutingaudits", role: "owned", filter: (ids) => ({ ...NEVER_TOUCH, leadId: { $in: ids } }) },
    { collection: "raw_queries", role: "owned", filter: (ids) => ({ ...NEVER_TOUCH, matchedSource: "extracted", matchedLeadId: { $in: ids } }) },
  ],
  checkpoints: [{ label: "extraction watermark", collection: "settings", filter: { key: "lead_extraction" } }],
  notes: [
    "Old CRM rows (fromOldCrm:true) and seeds are never matched.",
    "Calls on these leads that came from the Old CRM import keep fromOldCrm:true and are never touched.",
    "Calls, Telegram messages, and Telegram identities whose phone belongs to an existing member are never hidden or deleted.",
  ],
};
