import type { Doc, KsCollection } from "./context";

function isDupOnly(e: any): boolean {
  if (!e) return false;
  const we = e.writeErrors ?? e.result?.writeErrors ?? e.errorResponse?.writeErrors;
  const list: any[] = Array.isArray(we) ? we : we ? Object.values(we) : [];
  if (list.length) return list.every((w) => (w?.code ?? w?.err?.code) === 11000);
  return e.code === 11000;
}

/**
 * Unordered, idempotent insertMany: duplicate _id (or unique key) errors are
 * ignored, everything else throws. Returns the number of new documents.
 */
export async function insertManyIgnoreDup(col: KsCollection, docs: Doc[]): Promise<number> {
  if (!docs.length) return 0;
  try {
    const r = await col.insertMany(docs, { ordered: false });
    return r?.insertedCount ?? docs.length;
  } catch (e: any) {
    if (!isDupOnly(e)) throw e;
    return e.insertedCount ?? e.result?.insertedCount ?? e.result?.nInserted ?? 0;
  }
}

export function isDuplicateKeyError(e: any): boolean {
  return isDupOnly(e);
}
