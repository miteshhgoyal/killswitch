/**
 * CRM gate helper. This exact file is shipped to the CRM repo
 * (docs/killswitch/handoff/crm-gates.md). It has no imports beyond types so it
 * can be copied as is.
 *
 * - Reads ks_links from the SAME database as the CRM (sales CRM DB).
 * - 10 s in-process cache.
 * - FAILS CLOSED: if the registry cannot be read, or the link row is missing,
 *   the flow is treated as paused.
 */
type GateDb = {
  collection(name: string): { findOne(filter: Record<string, unknown>, options?: Record<string, unknown>): Promise<any> };
};

export type GateResult = { allowed: boolean; reason: "active" | "paused" | "registry_unreadable" | "link_missing" };

export const GATE_CACHE_MS = 10_000;
const cache = new Map<string, { at: number; result: GateResult }>();

export async function linkGate(db: GateDb, linkId: string, now: () => number = Date.now): Promise<GateResult> {
  const hit = cache.get(linkId);
  if (hit && now() - hit.at < GATE_CACHE_MS) return hit.result;
  let result: GateResult;
  try {
    const row = await db.collection("ks_links").findOne({ _id: linkId }, { projection: { desiredState: 1 } });
    if (!row) result = { allowed: false, reason: "link_missing" };
    else if (row.desiredState === "active") result = { allowed: true, reason: "active" };
    else result = { allowed: false, reason: "paused" };
  } catch {
    result = { allowed: false, reason: "registry_unreadable" };
  }
  // Fail-closed results are cached too, so a registry outage does not hammer Mongo.
  cache.set(linkId, { at: now(), result });
  return result;
}

/**
 * Tombstone check for ingest/sync paths (Mode 3 permanent deletes).
 * Throws when the registry is unreadable: callers must abort the batch WITHOUT
 * advancing any cursor (fail closed).
 */
export async function isTombstoned(
  db: GateDb,
  linkId: string,
  collection: string,
  sourceKey: string
): Promise<boolean> {
  const row = await db.collection("ks_tombstones").findOne({ linkId, collection, sourceKey }, { projection: { _id: 1 } });
  return row != null;
}

/** Test hook. */
export function resetLinkGateCache(): void {
  cache.clear();
}
