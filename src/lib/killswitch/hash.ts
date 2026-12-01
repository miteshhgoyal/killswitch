import { createHash } from "node:crypto";
import mongoose from "mongoose";
import type { Doc } from "./context";

const { BSON } = mongoose.mongo;

/** sha256 of the document's BSON bytes. Read docs with RAW_READ so types are not promoted. */
export function docHash(doc: Doc): Buffer {
  return createHash("sha256").update(BSON.serialize(doc)).digest();
}

export function bsonSize(doc: Doc): number {
  return BSON.calculateObjectSize(doc);
}

/** Order-independent checksum: XOR of per-document hashes, plus count and bytes. */
export class Checksum {
  private acc = Buffer.alloc(32);
  count = 0;
  bytes = 0;
  add(doc: Doc): void {
    const h = docHash(doc);
    for (let i = 0; i < 32; i++) this.acc[i] ^= h[i];
    this.count++;
    this.bytes += bsonSize(doc);
  }
  get hex(): string {
    return this.acc.toString("hex");
  }
  toJSON() {
    return { count: this.count, bytes: this.bytes, checksum: this.hex };
  }
}

/** Stable string key for an _id of any BSON type. */
export function idKey(id: unknown): string {
  if (id && typeof id === "object" && typeof (id as { toHexString?: () => string }).toHexString === "function") {
    return `oid:${(id as { toHexString: () => string }).toHexString()}`;
  }
  if (id instanceof Date) return `date:${id.toISOString()}`;
  if (typeof id === "string") return `s:${id}`;
  if (typeof id === "number") return `n:${id}`;
  return `j:${JSON.stringify(id)}`;
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
