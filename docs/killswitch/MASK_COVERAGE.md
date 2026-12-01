# Mask coverage (Mode 2 and kept-hidden calls)

Mode 2 (`UNLINK_MASK`) and `callsPolicy=KEEP_HIDDEN` set a reversible flag on documents:

```js
ksHidden: { runId: "<kill run id>", at: ISODate(...) }      // hidden by a kill
ksDetached: { runId: "<kill run id>", at: ISODate(...) }    // human-touched, kept (humanTouchedPolicy=EXCLUDE), informational
```

Restore removes the flags (`$unset` where `ksHidden.runId` / `ksDetached.runId` equals the kill run). **The Kill Switch cannot hide anything by itself: the CRM must filter its reads.** Until the CRM ships this, Mode 2 data stays visible (the admin UI banner says so).

## 1. Helper (copy as `src/lib/ksVisibility.ts` in the CRM)

Verbatim from `src/lib/killswitch/visibility.ts`:

```ts
export const KS_HIDDEN_FIELD = "ksHidden";

export function withKsVisibility<T extends Record<string, unknown>>(
  filter: T = {} as T,
  opts: { includeHidden?: boolean } = {}
): T | { $and: [T, { ksHidden: { $exists: false } }] } {
  if (opts.includeHidden) return filter;
  if (!filter || Object.keys(filter).length === 0) {
    return { ksHidden: { $exists: false } } as unknown as T;
  }
  return { $and: [filter, { ksHidden: { $exists: false } }] };
}

/** For aggregation pipelines: put first in the pipeline. */
export function ksVisibilityMatchStage(opts: { includeHidden?: boolean } = {}) {
  return opts.includeHidden ? { $match: {} } : { $match: { ksHidden: { $exists: false } } };
}
```

Apply it **inside the shared filter builders** first (`buildExtractedLeadFilter`, `buildMetaLeadFilter`, `buildSocialLeadFilter`, `buildCallFilter`), the same way the Old CRM switch (`oldCrmFilter` / `withOldCrm`, `src/lib/dataMode.ts:39-55`) is applied today. That covers most list pages at once.

## 2. Read sites that MUST use it

From `investigation/06-three-modes-spec.md` (counts = number of `find/count/aggregate/exists/distinct` sites per file).

| Area | Files (sites) | What leaks if missed |
|---|---|---|
| Pages / nav | `src/config/adminPages.ts:37-39` (`extracted-leads`, `meta-leads`, `social-leads`), RM pages `/rm/extract-leads`, `/rm/meta-leads`, `/rm/social-leads` | whole page (optional: show a "paused by kill switch" banner when a link is not active) |
| Extracted leads (F1) | `services/extractedLead.service.ts` (16), `extractedLeadQuery.ts` (`buildExtractedLeadFilter`), `filterOptions.service.ts` (2), `export.service.ts` (3) | list, KPIs, drilldowns, export |
| Meta leads (F3) | `metaLeads/lead.service.ts` (13), `analytics.service.ts` (8), `requests.service.ts` (5), `distribution.service.ts` (5, read side only), `adLeads/adSource.service.ts` (5), `metaLeads/settings.service.ts` (3), `metaLeads/export.service.ts` (3), `assignment.service.ts` (3), `bulk.service.ts` (2), `metaPayments.service.ts` (1), `adPerformance.service.ts` (1), `sla.service.ts` (1), `query.ts` (`buildMetaLeadFilter`), `/api/meta-leads/badge`, `/api/meta-leads/notifications` | list, ad tabs, analytics, ad performance, payments of Meta leads, reassign requests, badge |
| Social leads (F2) | `socialLeads/socialLead.service.ts` (22, incl. `buildSocialLeadFilter`), `analytics.service.ts` (17), `assign.service.ts` (5), `settings.service.ts` (3) | list, analytics, assignment |
| Cross-source | `leads/crossAssignment.service.ts` (`phonePresence` "Also in" panel, display side of `recordsForPhones`), `call.service.ts` (`otherRecordCalls`, entity calls; 3+5+3), `calling/call.service.ts` (2), `rawQuery.service.ts` (shows `matchedLeadName`) | hidden lead names and calls inside **member** screens |
| Calls & reports | `report.service.ts`, `export.service.ts` (calls datasets), `consistency.service.ts`, `user.service.ts`, `lookup.service.ts`, `socialLeads/analytics`, `metaLeads/adPerformance` | decision: **hide records, keep aggregates** (recommended: past RM reports stay stable) |
| Dashboard | `report.service.ts` cards (`src/config/dashboardCards.ts`); add the registry `version` of the four links to `dashboardCacheKey` | stale numbers for up to 60 s |
| Telegram | `telegram/telegramRealtime.service.ts` (5), `telegramAdmin.service.ts` (5), `telegramOutbound.service.ts`, `telegramConversationSync.service.ts`, `telegramPrivacy.service.ts` | inbox shows F1 lead names/messages |
| Exports | `/api/export/[dataset]`, `/api/meta-leads/export`, `metaLeads/export.service.ts` | CSV leak |
| Children | `meta_lead_audit`, `meta_lead_notifications`, `social_lead_audits`, `call_attempts`, `telegramroutingaudits` reads in the screens above | audit trail of hidden leads |

## 3. Read sites that must NOT use it

Dedupe, ownership and ingest must still see hidden rows, otherwise the CRM creates duplicates or a second owner (same rule as the Old CRM switch, `CLAUDE.md`):

* `leadExtraction.service.ts` skip checks (`:463-490`), `socialLeads/sync.service.ts` match by `externalId`/`phoneKey` (`:171-173`), `metaLeads/identity.service.ts` (`leadgen_id` / `touchpoints.refs` / `phoneKey`), `adLeads/ingest.service.ts` row identity.
* `crossAssignment.service.ts` `findPhoneOwner`, `cascadeOwnership`, `adoptOwnerForUnassigned` (write side).
* `/api/admin/backup` full dump (`dataAdmin.service.ts:184`): full ADMIN only; document that it includes hidden data.

## 4. Test the CRM team should add

A grep test (pattern of `tests/filter-order.test.ts`): list every `ExtractedLead.|SocialLead.|MetaLead.|CallLog.` read call (`find`, `findOne`, `countDocuments`, `aggregate`, `distinct`, `exists`) outside an allow-list of files that either call `withKsVisibility` / `ksVisibilityMatchStage` or are in §3. Fail when a new site appears without the helper. Plus one end-to-end test: set `ksHidden` on one Meta lead, one social lead, one extracted lead and one call, then load the list pages, the member screen with the same phone, the exports and the dashboard: none shows them; `$unset ksHidden` → all show again.
