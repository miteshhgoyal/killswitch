import { KS_COLL, type LinkId } from "./config";
import type { KsContext } from "./context";
import { insertManyIgnoreDup } from "./dbutil";

/** Record source keys of deleted primaries so a later sync cannot resurrect them. Idempotent. */
export async function addTombstones(
  ctx: KsContext,
  runId: string,
  linkId: LinkId,
  collection: string,
  sourceKeys: string[]
): Promise<number> {
  if (!sourceKeys.length) return 0;
  const col = ctx.crm.collection(KS_COLL.tombstones);
  const at = ctx.now();
  const n = await insertManyIgnoreDup(
    col,
    sourceKeys.map((sourceKey) => ({ linkId, collection, sourceKey, runId, at }))
  );
  // Keys tombstoned by an older, never-restored run now belong to this run.
  await col.updateMany({ linkId, collection, sourceKey: { $in: sourceKeys }, runId: { $ne: runId } }, { $set: { runId, at } });
  return n;
}

/** Only after a VERIFIED restore. Scoped to the run's own control rows. */
export async function clearTombstones(ctx: KsContext, runId: string): Promise<number> {
  if (!runId) throw new Error("clearTombstones needs a runId");
  const r = await ctx.crm.collection(KS_COLL.tombstones).deleteMany({ runId });
  return r?.deletedCount ?? 0;
}

export async function tombstonedKeys(
  ctx: KsContext,
  linkId: LinkId,
  collection: string,
  sourceKeys: string[]
): Promise<Set<string>> {
  if (!sourceKeys.length) return new Set();
  const rows = await ctx.crm
    .collection(KS_COLL.tombstones)
    .find({ linkId, collection, sourceKey: { $in: sourceKeys } }, { projection: { sourceKey: 1 } })
    .toArray();
  return new Set(rows.map((r) => String(r.sourceKey)));
}
