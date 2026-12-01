import { KS, KS_COLL, type LinkId } from "./config";
import type { Doc, KsContext } from "./context";
import { insertManyIgnoreDup } from "./dbutil";
import { idKey } from "./hash";
import type { LinkScope } from "./scope";
import type { RunItem } from "./types";

/** Snapshot rows: the exact _id set a run acts on (stored in ks_run_items). */
export function itemId(runId: string, collection: string, docId: unknown): string {
  return `${runId}|${collection}|${idKey(docId)}`;
}

export async function writeItems(ctx: KsContext, runId: string, scopes: LinkScope[]): Promise<number> {
  const rows: RunItem[] = [];
  for (const s of scopes) {
    for (const t of s.targets) {
      rows.push({ _id: itemId(runId, s.collection, t.id), runId, linkId: s.linkId, collection: s.collection, role: "primary", docId: t.id, sourceKeys: t.sourceKeys });
    }
    for (const d of s.detached) {
      rows.push({ _id: itemId(runId, s.collection, d.id), runId, linkId: s.linkId, collection: s.collection, role: "detached", docId: d.id });
    }
    for (const c of s.children) {
      for (const id of c.ids) {
        rows.push({ _id: itemId(runId, c.collection, id), runId, linkId: s.linkId, collection: c.collection, role: c.role, docId: id });
      }
    }
  }
  let n = 0;
  const col = ctx.crm.collection(KS_COLL.runItems);
  for (let i = 0; i < rows.length; i += KS.BATCH_SIZE) n += await insertManyIgnoreDup(col, rows.slice(i, i + KS.BATCH_SIZE));
  return n;
}

/** Page through a run's items in _id order. */
export async function* iterItems(ctx: KsContext, filter: Doc): AsyncGenerator<RunItem[]> {
  const col = ctx.crm.collection(KS_COLL.runItems);
  let last: string | undefined;
  for (;;) {
    const f = last === undefined ? filter : { $and: [filter, { _id: { $gt: last } }] };
    const batch = (await col.find(f).sort({ _id: 1 }).limit(KS.BATCH_SIZE).toArray()) as RunItem[];
    if (!batch.length) return;
    yield batch;
    last = batch[batch.length - 1]._id;
    if (batch.length < KS.BATCH_SIZE) return;
  }
}

export async function itemGroups(ctx: KsContext, runId: string): Promise<{ collection: string; role: RunItem["role"]; linkIds: LinkId[]; count: number }[]> {
  const map = new Map<string, { collection: string; role: RunItem["role"]; linkIds: Set<LinkId>; count: number }>();
  for await (const batch of iterItems(ctx, { runId, vanished: { $ne: true } })) {
    for (const it of batch) {
      const k = `${it.collection}|${it.role}`;
      const g = map.get(k) ?? { collection: it.collection, role: it.role, linkIds: new Set<LinkId>(), count: 0 };
      g.linkIds.add(it.linkId);
      g.count++;
      map.set(k, g);
    }
  }
  return [...map.values()].map((g) => ({ ...g, linkIds: [...g.linkIds] }));
}
