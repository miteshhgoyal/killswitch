import type { LinkId } from "../config";
import { filter as extraction } from "./crm.leads_capture_extraction.v1";
import { filter as adsLeads } from "./crm.ads_leads_pull.v1";
import { filter as metaExport } from "./crm.meta_export_sheets.v1";
import { filter as metaAd } from "./crm.meta_ad_sheets.v1";
import { filter as websiteLeads } from "./crm.website_leads_pull.v1";
import type { LinkFilter } from "./types";

/** Current filter version per link. Old versions stay importable for old runs. */
export const FILTERS: Record<LinkId, LinkFilter> = {
  "crm.leads_capture_extraction": extraction,
  "crm.ads_leads_pull": adsLeads,
  "crm.meta_export_sheets": metaExport,
  "crm.meta_ad_sheets": metaAd,
  "crm.website_leads_pull": websiteLeads,
};

export function getFilter(linkId: LinkId): LinkFilter {
  return FILTERS[linkId];
}

export * from "./types";
