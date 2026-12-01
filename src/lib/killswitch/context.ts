/* Minimal structural types so the engine runs on the real MongoDB driver
 * (via mongoose.mongo) and on the in-memory test double alike. */
export type Doc = Record<string, any>;

export interface KsCursor<T = Doc> {
  sort(spec: Doc): KsCursor<T>;
  limit(n: number): KsCursor<T>;
  project(spec: Doc): KsCursor<T>;
  toArray(): Promise<T[]>;
}

export interface KsCollection {
  find(filter?: Doc, options?: Doc): KsCursor;
  findOne(filter?: Doc, options?: Doc): Promise<Doc | null>;
  countDocuments(filter?: Doc, options?: Doc): Promise<number>;
  insertOne(doc: Doc, options?: Doc): Promise<any>;
  insertMany(docs: Doc[], options?: Doc): Promise<any>;
  updateOne(filter: Doc, update: Doc, options?: Doc): Promise<any>;
  updateMany(filter: Doc, update: Doc, options?: Doc): Promise<any>;
  replaceOne(filter: Doc, doc: Doc, options?: Doc): Promise<any>;
  deleteMany(filter: Doc, options?: Doc): Promise<any>;
  findOneAndUpdate(filter: Doc, update: Doc, options?: Doc): Promise<any>;
  createIndex(keys: Doc, options?: Doc): Promise<any>;
}

export interface KsDb {
  databaseName: string;
  collection(name: string): KsCollection;
  command(cmd: Doc): Promise<Doc>;
}

export interface FaultInjector {
  /** Throws a simulated crash when the named point is armed. */
  hit(point: string): void;
}

export interface KsContext {
  crm: KsDb;
  backup: KsDb;
  leadsCapture: KsDb | null;
  socialLeads: KsDb | null;
  allowDestructive: boolean;
  /** Non-null when the backup DB is not separate from the CRM DB. */
  backupSeparateError: string | null;
  now(): Date;
  workerId: string;
  faults?: FaultInjector;
}

/** Read options that keep every BSON type exactly as stored (lossless round trip). */
export const RAW_READ = {
  promoteLongs: false,
  promoteValues: false,
  promoteBuffers: false,
  bsonRegExp: true,
} as const;

export function fault(ctx: KsContext, point: string): void {
  ctx.faults?.hit(point);
}

export class KsError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400
  ) {
    super(message);
  }
}
