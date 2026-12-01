import mongoose from "mongoose";
import { getServerEnv } from "./env";

/**
 * Cached mongoose connection to the app's own database: the sales CRM DB
 * (SALES_CRM_MONGODB_URI), where the Kill Switch keeps its ks_* collections.
 *
 * autoIndex/autoCreate are OFF: this app must never build indexes or create
 * collections in the CRM implicitly. The Kill Switch engine itself uses the raw
 * driver (src/lib/killswitch/mongo.ts); this helper remains for legacy code paths.
 */
const g = globalThis as unknown as {
  _mongoose?: { conn: typeof mongoose | null; p: Promise<typeof mongoose> | null };
};
const cache = (g._mongoose ??= { conn: null, p: null });

export async function dbConnect(): Promise<typeof mongoose> {
  if (cache.conn) return cache.conn;
  const uri = getServerEnv().SALES_CRM_MONGODB_URI;
  cache.p ??= mongoose.connect(uri, { bufferCommands: false, autoIndex: false, autoCreate: false });
  try {
    cache.conn = await cache.p;
  } catch (e) {
    cache.p = null; // allow a retry on the next request
    throw e;
  }
  return cache.conn;
}
