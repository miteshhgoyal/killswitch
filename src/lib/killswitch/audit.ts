import { KS_COLL } from "./config";
import type { Doc, KsContext } from "./context";
import { maskDeep } from "./pii";

/**
 * Append-only audit. The app only ever inserts here (no update/delete code path
 * exists for ks_audit). Details are PII-masked before they are stored.
 */
export async function audit(
  ctx: KsContext,
  entry: { actor: string; action: string; runId?: string | null; linkIds?: string[]; details?: Doc }
): Promise<void> {
  try {
    await ctx.crm.collection(KS_COLL.audit).insertOne({
      at: ctx.now(),
      actor: entry.actor,
      action: entry.action,
      runId: entry.runId ?? null,
      linkIds: entry.linkIds ?? [],
      details: maskDeep(entry.details ?? {}),
      worker: ctx.workerId,
    });
  } catch (e) {
    // Audit must never break a run; the run doc keeps its own step log.
    console.error("[killswitch] audit insert failed:", (e as Error).message);
  }
}
