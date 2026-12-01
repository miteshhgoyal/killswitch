import { BK_COLL, KS_COLL } from "./config";
import type { KsContext } from "./context";
import { ensureLinks } from "./links";

/**
 * Idempotent: creates only the Kill Switch's own indexes, on its own ks_*
 * collections (and bk_manifests in the backup DB). Never touches CRM data
 * collection indexes.
 */
export async function ensureKillSwitchIndexes(ctx: KsContext): Promise<void> {
  const c = (n: string) => ctx.crm.collection(n);
  await c(KS_COLL.links).createIndex({ linkId: 1 }, { unique: true, name: "ks_linkId_unique" });
  await c(KS_COLL.runs).createIndex({ createdAt: -1 }, { name: "ks_runs_createdAt" });
  await c(KS_COLL.runs).createIndex({ links: 1, state: 1 }, { name: "ks_runs_links_state" });
  await c(KS_COLL.runItems).createIndex({ runId: 1, collection: 1, role: 1 }, { name: "ks_items_run" });
  await c(KS_COLL.tombstones).createIndex(
    { linkId: 1, collection: 1, sourceKey: 1 },
    { unique: true, name: "ks_tombstone_unique" }
  );
  await c(KS_COLL.tombstones).createIndex({ runId: 1 }, { name: "ks_tombstone_run" });
  await c(KS_COLL.audit).createIndex({ at: -1 }, { name: "ks_audit_at" });
  await c(KS_COLL.audit).createIndex({ runId: 1, at: 1 }, { name: "ks_audit_run" });
  await c(KS_COLL.jobs).createIndex({ state: 1, nextRunAt: 1 }, { name: "ks_jobs_due" });
  await ctx.backup.collection(BK_COLL.manifests).createIndex({ createdAt: -1 }, { name: "bk_manifests_createdAt" });
  await ensureLinks(ctx);
}
