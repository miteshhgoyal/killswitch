/**
 * Shared visibility filter for Mode 2 (UNLINK_MASK) and kept-hidden calls.
 * Every CRM read of a target collection must wrap its filter with this.
 * Shipped verbatim to the CRM team (docs/killswitch/handoff/crm-gates.md,
 * docs/killswitch/MASK_COVERAGE.md).
 *
 * Do NOT use it for dedupe/ownership/extraction reads: those must still see
 * hidden rows, or the CRM would create duplicates.
 */
export const KS_HIDDEN_FIELD = "ksHidden";

export type KsHidden = { runId: string; at: Date };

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
