import { getServerEnv, parseServerEnv, type ServerEnv } from "@/lib/env";
import { KS } from "./config";

export type MongoTarget = { hosts: string[]; db: string; srv: boolean };

/** Parse a Mongo URI into its host set and database name. Never returns credentials. */
export function parseMongoTarget(uri: string): MongoTarget {
  const m = uri.trim().match(/^(mongodb(?:\+srv)?):\/\/(?:[^@/]*@)?([^/?]+)(?:\/([^?]*))?/i);
  if (!m) throw new Error("invalid MongoDB URI");
  const srv = m[1].toLowerCase() === "mongodb+srv";
  const hosts = m[2]
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .map((h) => (h.includes(":") || srv ? h : `${h}:27017`))
    .sort();
  const db = decodeURIComponent(m[3] || "") || "test";
  return { hosts, db, srv };
}

/** True when two URIs point at the same cluster (any shared host). */
export function sameCluster(a: string, b: string): boolean {
  const ta = parseMongoTarget(a);
  const tb = parseMongoTarget(b);
  return ta.hosts.some((h) => tb.hosts.includes(h));
}

/**
 * The backup must live on a different cluster than the sales CRM DB, and can
 * never be the same database. Throws with a message that contains no secrets.
 */
export function assertBackupSeparate(crmUri: string, backupUri: string): void {
  const crm = parseMongoTarget(crmUri);
  if (crm.db === KS.BACKUP_DB_NAME) {
    throw new Error("SALES_CRM_MONGODB_URI points at the backup database name; refusing");
  }
  if (sameCluster(crmUri, backupUri)) {
    throw new Error(
      "BACKUP_MONGODB_URI resolves to the same cluster as SALES_CRM_MONGODB_URI; refusing (a backup must survive the CRM cluster)"
    );
  }
}

export type KillSwitchEnv = {
  env: ServerEnv;
  crmDbName: string;
  allowDestructive: boolean;
  backupSeparateError: string | null;
};

/**
 * Fail-fast startup validation. Throws when env is invalid. A same-cluster
 * backup does not stop the app (the UI must still load to show the problem),
 * but every destructive job refuses to start (see guards.ts).
 */
export function validateKillSwitchEnv(source?: NodeJS.ProcessEnv): KillSwitchEnv {
  const env = source ? parseServerEnv(source) : getServerEnv();
  let backupSeparateError: string | null = null;
  try {
    assertBackupSeparate(env.SALES_CRM_MONGODB_URI, env.BACKUP_MONGODB_URI);
  } catch (e) {
    backupSeparateError = (e as Error).message;
  }
  return {
    env,
    crmDbName: parseMongoTarget(env.SALES_CRM_MONGODB_URI).db,
    allowDestructive: env.KILLSWITCH_ALLOW_DESTRUCTIVE,
    backupSeparateError,
  };
}
