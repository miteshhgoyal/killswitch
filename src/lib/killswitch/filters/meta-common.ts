import type { LinkId } from "../config";
import { idKey } from "../hash";
import { allIn, NEVER_TOUCH, nonEmpty, num, str, type ChildSpec, type CheckpointSpec, type Classification, type PrimarySpec } from "./types";
import type { Doc } from "../context";

export const AD_PREFIX = /^ad:/;

export function isAdKey(k: unknown): boolean {
  return typeof k === "string" && k.startsWith("ad:");
}

/**
 * Shared shape of the two Meta links. Both write `meta_leads`; a lead whose
 * touchpoints came from BOTH paths belongs to both links and is skipped as
 * "shared" unless both links are in the same run.
 */
export function metaPrimary(_own: LinkId, other: LinkId, ownIsAd: boolean): PrimarySpec {
  return {
    collection: "meta_leads",
    filter: { ...NEVER_TOUCH, sourceKey: ownIsAd ? { $regex: "^ad:" } : { $not: AD_PREFIX } },
    classify(doc, runLinks): Classification {
      if (!str(doc.leadgen_id) || !str(doc.sourceKey)) {
        return { kind: "skipped", reason: "no leadgen_id/sourceKey (no provenance)" };
      }
      if (isAdKey(doc.sourceKey) !== ownIsAd) return { kind: "skipped", reason: "sourceKey path mismatch" };
      const tps: Doc[] = Array.isArray(doc.touchpoints) ? doc.touchpoints : [];
      const otherPath = tps.some((t) => t && typeof t.sourceKey === "string" && isAdKey(t.sourceKey) !== ownIsAd);
      if (otherPath && !runLinks.has(other)) {
        return { kind: "shared", reason: `also has touchpoints from ${other}` };
      }
      return { kind: "target" };
    },
    isHumanTouched(doc) {
      return (
        num(doc.callCount) > 0 ||
        (doc.status != null && doc.status !== "new") ||
        nonEmpty(doc.notes) ||
        nonEmpty(doc.tags) ||
        doc.courseSold != null && doc.courseSold !== false ||
        doc.visitStatus != null ||
        doc.followUpAt != null ||
        doc.firstContactedAt != null
      );
    },
    sourceKeys(doc) {
      const refs: string[] = [];
      for (const t of Array.isArray(doc.touchpoints) ? doc.touchpoints : []) {
        for (const r of Array.isArray(t?.refs) ? t.refs : []) if (str(r)) refs.push(String(r));
      }
      return [...new Set([str(doc.leadgen_id), ...refs].filter(Boolean) as string[])];
    },
  };
}

export const metaChildren: ChildSpec[] = [
  { collection: "calllogs", role: "calls", filter: (ids) => ({ ...NEVER_TOUCH, leadSource: "meta_ads_lead", leadId: { $in: ids } }) },
  { collection: "call_attempts", role: "calls", filter: (ids) => ({ ...NEVER_TOUCH, leadId: { $in: ids } }) },
  { collection: "meta_lead_audit", role: "owned", filter: (ids) => ({ ...NEVER_TOUCH, leadId: { $in: ids } }) },
  {
    collection: "meta_lead_notifications",
    role: "owned",
    filter: (ids) => ({ ...NEVER_TOUCH, leadIds: { $in: ids } }),
    keep: (doc, set) => allIn(doc.leadIds, set, idKey),
  },
  {
    collection: "raw_queries",
    role: "owned",
    filter: (ids) => ({ ...NEVER_TOUCH, matchedSource: "meta", matchedLeadId: { $in: ids } }),
  },
];

export const metaCheckpoints: CheckpointSpec[] = [
  { label: "sheet sources", collection: "lead_sources", filter: {} },
  { label: "ad sources", collection: "ad_sources", filter: {} },
  { label: "meta settings", collection: "settings", filter: { key: "meta_leads" } },
  { label: "round-robin counters", collection: "meta_lead_counters", filter: {} },
];
