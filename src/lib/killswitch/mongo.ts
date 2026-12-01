import mongoose from "mongoose";
import { KS } from "./config";
import type { KsContext, KsDb } from "./context";
import { validateKillSwitchEnv } from "./env";

/**
 * Raw MongoDB driver clients (bundled with mongoose, so no new dependency).
 * The raw driver never builds indexes or collections in the CRM implicitly.
 * Source DBs are opened with readPreference only and are only ever read.
 */
type Clients = {
  crm: mongoose.mongo.MongoClient;
  backup: mongoose.mongo.MongoClient;
  leadsCapture: mongoose.mongo.MongoClient;
  socialLeads: mongoose.mongo.MongoClient;
};

const g = globalThis as unknown as { _ksClients?: Promise<Clients> | null; _ksWorkerId?: string };

function client(uri: string): mongoose.mongo.MongoClient {
  return new mongoose.mongo.MongoClient(uri, {
    appName: "killswitch",
    serverSelectionTimeoutMS: 10_000,
    retryWrites: true,
  });
}

async function connectAll(): Promise<Clients> {
  const { env } = validateKillSwitchEnv();
  const c: Clients = {
    crm: client(env.SALES_CRM_MONGODB_URI),
    backup: client(env.BACKUP_MONGODB_URI),
    leadsCapture: client(env.LEADS_CAPTURE_MONGODB_URI),
    socialLeads: client(env.SOCIAL_LEADS_MONGODB_URI),
  };
  await Promise.all([c.crm.connect(), c.backup.connect()]);
  // Source DBs connect lazily on first use (driver auto-connect); a source outage
  // must not stop the admin UI.
  return c;
}

export async function getClients(): Promise<Clients> {
  g._ksClients ??= connectAll().catch((e) => {
    g._ksClients = null;
    throw e;
  });
  return g._ksClients;
}

function workerId(): string {
  g._ksWorkerId ??= `app-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  return g._ksWorkerId;
}

/** Build the production context. */
export async function getKsContext(id?: string): Promise<KsContext> {
  const ksEnv = validateKillSwitchEnv();
  const c = await getClients();
  return {
    crm: c.crm.db() as unknown as KsDb, // db name from the URI
    backup: c.backup.db(KS.BACKUP_DB_NAME) as unknown as KsDb,
    leadsCapture: c.leadsCapture.db() as unknown as KsDb,
    socialLeads: c.socialLeads.db() as unknown as KsDb,
    allowDestructive: ksEnv.allowDestructive,
    backupSeparateError: ksEnv.backupSeparateError,
    now: () => new Date(),
    workerId: id ?? workerId(),
  };
}

export async function closeClients(): Promise<void> {
  if (!g._ksClients) return;
  const c = await g._ksClients;
  g._ksClients = null;
  await Promise.all([c.crm.close(), c.backup.close(), c.leadsCapture.close(), c.socialLeads.close()]);
}
