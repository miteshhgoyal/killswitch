/**
 * In-memory MongoDB test double (subset of the driver API the Kill Switch uses).
 * Used ONLY when mongodb-memory-server is not installed (it could not be
 * installed here: the package registry is blocked). Documents are stored as
 * BSON bytes, so types, field order and hashes behave like a real server.
 */
import mongoose from "mongoose";

const { BSON, ObjectId } = mongoose.mongo;
type Doc = Record<string, any>;

const DEFAULT_READ = { promoteLongs: true, promoteValues: true, promoteBuffers: false, bsonRegExp: false };

function ser(doc: Doc): Buffer {
  return Buffer.from(BSON.serialize(doc));
}
function des(buf: Buffer, opts: Doc = DEFAULT_READ): Doc {
  return BSON.deserialize(buf, {
    promoteLongs: opts.promoteLongs ?? true,
    promoteValues: opts.promoteValues ?? true,
    promoteBuffers: opts.promoteBuffers ?? false,
    bsonRegExp: opts.bsonRegExp ?? false,
  });
}

function isOid(v: any): boolean {
  return v != null && typeof v === "object" && (v._bsontype === "ObjectId" || v._bsontype === "ObjectID");
}
function isPlain(v: any): boolean {
  return v != null && typeof v === "object" && !Array.isArray(v) && !isOid(v) && !(v instanceof Date) && !(v instanceof RegExp) && (v.constructor === Object || v.constructor == null);
}
function idKey(v: any): string {
  if (isOid(v)) return `oid:${v.toHexString()}`;
  if (typeof v === "string") return `s:${v}`;
  if (v instanceof Date) return `d:${v.getTime()}`;
  return `j:${JSON.stringify(v)}`;
}

function typeRank(v: any): number {
  if (v === undefined || v === null) return 1;
  if (typeof v === "number" || typeof v === "bigint") return 2;
  if (typeof v === "string") return 3;
  if (Array.isArray(v)) return 5;
  if (isOid(v)) return 7;
  if (typeof v === "boolean") return 8;
  if (v instanceof Date) return 9;
  if (v instanceof RegExp) return 11;
  return 4;
}
export function cmp(a: any, b: any): number {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 1) return 0;
  if (ra === 2) return Number(a) - Number(b);
  if (ra === 3) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 7) return a.toHexString() < b.toHexString() ? -1 : a.toHexString() > b.toHexString() ? 1 : 0;
  if (ra === 8) return Number(a) - Number(b);
  if (ra === 9) return a.getTime() - b.getTime();
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
function eq(a: any, b: any): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (isOid(a) || isOid(b)) return isOid(a) && isOid(b) && a.equals(b);
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => eq(x, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && eq(a[k], b[k]));
  }
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return false;
}

/** All values reachable at a dotted path ([] when missing). */
function getValues(doc: any, path: string): any[] {
  const parts = path.split(".");
  let cur: any[] = [doc];
  for (const p of parts) {
    const next: any[] = [];
    for (const c of cur) {
      if (c == null) continue;
      if (Array.isArray(c)) {
        if (/^\d+$/.test(p)) {
          if (Number(p) < c.length) next.push(c[Number(p)]);
        } else for (const el of c) if (el && typeof el === "object" && p in el) next.push(el[p]);
      } else if (typeof c === "object" && p in c) next.push(c[p]);
    }
    cur = next;
  }
  return cur;
}
function expand(values: any[]): any[] {
  return values.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
}
function regexOf(r: any, opts?: string): RegExp {
  if (r instanceof RegExp) return r;
  if (r && r._bsontype === "BSONRegExp") return new RegExp(r.pattern, r.options);
  return new RegExp(String(r), opts);
}
function eqMatch(values: any[], target: any): boolean {
  if (target instanceof RegExp || target?._bsontype === "BSONRegExp") {
    const re = regexOf(target);
    return expand(values).some((v) => typeof v === "string" && re.test(v));
  }
  if (target === null) return values.length === 0 || expand(values).some((v) => v === null);
  return expand(values).some((v) => eq(v, target));
}
function hasOps(o: any): boolean {
  return isPlain(o) && Object.keys(o).length > 0 && Object.keys(o).every((k) => k.startsWith("$"));
}
function matchCond(values: any[], cond: any): boolean {
  if (!hasOps(cond)) return eqMatch(values, cond);
  for (const [op, arg] of Object.entries(cond)) {
    switch (op) {
      case "$eq":
        if (!eqMatch(values, arg)) return false;
        break;
      case "$ne":
        if (eqMatch(values, arg)) return false;
        break;
      case "$in":
        if (!(arg as any[]).some((a) => eqMatch(values, a))) return false;
        break;
      case "$nin":
        if ((arg as any[]).some((a) => eqMatch(values, a))) return false;
        break;
      case "$exists":
        if ((values.length > 0) !== Boolean(arg)) return false;
        break;
      case "$gt":
      case "$gte":
      case "$lt":
      case "$lte": {
        const ok = expand(values).some((v) => {
          if (v == null || typeRank(v) !== typeRank(arg)) return false;
          const c = cmp(v, arg);
          return op === "$gt" ? c > 0 : op === "$gte" ? c >= 0 : op === "$lt" ? c < 0 : c <= 0;
        });
        if (!ok) return false;
        break;
      }
      case "$regex": {
        const re = regexOf(arg, cond.$options);
        if (!expand(values).some((v) => typeof v === "string" && re.test(v))) return false;
        break;
      }
      case "$options":
        break;
      case "$not":
        if (matchCond(values, arg)) return false;
        break;
      case "$size":
        if (!values.some((v) => Array.isArray(v) && v.length === arg)) return false;
        break;
      case "$elemMatch":
        if (!values.some((v) => Array.isArray(v) && v.some((el) => (hasOps(arg) ? matchCond([el], arg) : matches(el, arg as Doc))))) return false;
        break;
      default:
        throw new Error(`fake-mongo: unsupported operator ${op}`);
    }
  }
  return true;
}
export function matches(doc: Doc, filter: Doc = {}): boolean {
  for (const [k, v] of Object.entries(filter ?? {})) {
    if (k === "$and") {
      if (!(v as Doc[]).every((f) => matches(doc, f))) return false;
    } else if (k === "$or") {
      if (!(v as Doc[]).some((f) => matches(doc, f))) return false;
    } else if (k === "$nor") {
      if ((v as Doc[]).some((f) => matches(doc, f))) return false;
    } else if (k.startsWith("$")) throw new Error(`fake-mongo: unsupported top-level ${k}`);
    else if (!matchCond(getValues(doc, k), v)) return false;
  }
  return true;
}

function setPath(doc: Doc, path: string, value: any): void {
  const parts = path.split(".");
  let cur = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] == null || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}
function unsetPath(doc: Doc, path: string): void {
  const parts = path.split(".");
  let cur = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur?.[parts[i]];
    if (cur == null) return;
  }
  delete cur[parts[parts.length - 1]];
}
function applyUpdate(doc: Doc, update: Doc, inserting: boolean): void {
  if (!Object.keys(update).every((k) => k.startsWith("$"))) throw new Error("fake-mongo: replacement passed to update");
  for (const [op, fields] of Object.entries(update)) {
    for (const [path, val] of Object.entries(fields as Doc)) {
      switch (op) {
        case "$set":
          setPath(doc, path, val);
          break;
        case "$setOnInsert":
          if (inserting) setPath(doc, path, val);
          break;
        case "$unset":
          unsetPath(doc, path);
          break;
        case "$inc": {
          const cur = getValues(doc, path)[0];
          setPath(doc, path, Number(cur ?? 0) + Number(val));
          break;
        }
        case "$addToSet": {
          const cur = getValues(doc, path)[0];
          const arr = Array.isArray(cur) ? [...cur] : [];
          const items = val && val.$each ? val.$each : [val];
          for (const it of items) if (!arr.some((x) => eq(x, it))) arr.push(it);
          setPath(doc, path, arr);
          break;
        }
        case "$push": {
          const cur = getValues(doc, path)[0];
          const arr = Array.isArray(cur) ? [...cur] : [];
          const items = val && val.$each ? val.$each : [val];
          arr.push(...items);
          setPath(doc, path, arr);
          break;
        }
        default:
          throw new Error(`fake-mongo: unsupported update ${op}`);
      }
    }
  }
}
function project(doc: Doc, proj?: Doc): Doc {
  if (!proj || !Object.keys(proj).length) return doc;
  const incl = Object.entries(proj).filter(([, v]) => v);
  const out: Doc = {};
  if (proj._id !== 0 && "_id" in doc) out._id = doc._id;
  for (const [k] of incl) {
    if (k === "_id") continue;
    const v = getValues(doc, k);
    if (v.length) setPath(out, k, v[0]);
  }
  return out;
}

class DupKeyError extends Error {
  code = 11000;
  constructor(msg: string) {
    super(`E11000 duplicate key error ${msg}`);
    this.name = "MongoServerError";
  }
}

type IndexSpec = { name: string; keys: string[]; unique: boolean; partial?: Doc };

export class FakeServer {
  dbs = new Map<string, FakeDb>();
  writes = 0;
  down = false;
  fs = { fsTotalSize: 100 * 1024 ** 3, fsUsedSize: 10 * 1024 ** 3 } as Doc | null;
  privileges: Doc[] = [];
  constructor(public label: string) {}
  db(name: string): FakeDb {
    if (!this.dbs.has(name)) this.dbs.set(name, new FakeDb(this, name));
    return this.dbs.get(name)!;
  }
}

export class FakeDb {
  cols = new Map<string, FakeCollection>();
  constructor(
    public server: FakeServer,
    public databaseName: string
  ) {}
  collection(name: string): FakeCollection {
    if (!this.cols.has(name)) this.cols.set(name, new FakeCollection(this, name));
    return this.cols.get(name)!;
  }
  async command(cmd: Doc): Promise<Doc> {
    await Promise.resolve();
    if (this.server.down) throw new Error("server down");
    if (cmd.ping) return { ok: 1 };
    if (cmd.dbStats) return { db: this.databaseName, ...(this.server.fs ?? {}) };
    if (cmd.connectionStatus) return { authInfo: { authenticatedUserPrivileges: this.server.privileges } };
    throw new Error(`fake-mongo: unsupported command ${Object.keys(cmd)[0]}`);
  }
  listCollectionNames(): string[] {
    return [...this.cols.keys()].filter((n) => this.cols.get(n)!.size() > 0);
  }
}

class FakeCursor {
  private _sort?: Doc;
  private _limit = 0;
  private _proj?: Doc;
  constructor(
    private col: FakeCollection,
    private filter: Doc,
    private opts: Doc
  ) {
    this._proj = opts?.projection;
    if (opts?.sort) this._sort = opts.sort;
    if (opts?.limit) this._limit = opts.limit;
  }
  sort(s: Doc) {
    this._sort = s;
    return this;
  }
  limit(n: number) {
    this._limit = n;
    return this;
  }
  project(p: Doc) {
    this._proj = p;
    return this;
  }
  async toArray(): Promise<Doc[]> {
    await Promise.resolve();
    this.col.checkUp();
    let rows = this.col.rows().filter((r) => matches(r.doc, this.filter));
    if (this._sort) {
      const keys = Object.entries(this._sort);
      rows.sort((a, b) => {
        for (const [k, dir] of keys) {
          const c = cmp(getValues(a.doc, k)[0], getValues(b.doc, k)[0]);
          if (c) return c * (Number(dir) < 0 ? -1 : 1);
        }
        return 0;
      });
    }
    if (this._limit) rows = rows.slice(0, this._limit);
    return rows.map((r) => project(des(r.buf, this.opts), this._proj));
  }
}

export class FakeCollection {
  private data = new Map<string, Buffer>();
  private order: string[] = [];
  indexes: IndexSpec[] = [];
  constructor(
    private db: FakeDb,
    public collectionName: string
  ) {}
  size() {
    return this.data.size;
  }
  checkUp() {
    if (this.db.server.down) throw new Error("server down");
  }
  rows(): { key: string; buf: Buffer; doc: Doc }[] {
    return this.order.filter((k) => this.data.has(k)).map((k) => ({ key: k, buf: this.data.get(k)!, doc: des(this.data.get(k)!) }));
  }
  private wrote() {
    this.db.server.writes++;
  }
  private uniqueCheck(doc: Doc, selfKey: string | null): void {
    for (const ix of this.indexes) {
      if (!ix.unique) continue;
      if (ix.partial && !matches(doc, ix.partial)) continue;
      const tuple = ix.keys.map((k) => getValues(doc, k)[0] ?? null);
      for (const r of this.rows()) {
        if (r.key === selfKey) continue;
        if (ix.partial && !matches(r.doc, ix.partial)) continue;
        const other = ix.keys.map((k) => getValues(r.doc, k)[0] ?? null);
        if (tuple.every((v, i) => eq(v, other[i]))) throw new DupKeyError(`collection: ${this.collectionName} index: ${ix.name}`);
      }
    }
  }
  private put(doc: Doc, selfKey: string | null): void {
    const k = idKey(doc._id);
    if (selfKey === null && this.data.has(k)) throw new DupKeyError(`collection: ${this.collectionName} index: _id_`);
    this.uniqueCheck(doc, selfKey ?? null);
    if (!this.data.has(k)) this.order.push(k);
    this.data.set(k, ser(doc));
    this.wrote();
  }
  find(filter: Doc = {}, opts: Doc = {}) {
    return new FakeCursor(this, filter, opts);
  }
  async findOne(filter: Doc = {}, opts: Doc = {}) {
    const r = await new FakeCursor(this, filter, opts).limit(1).toArray();
    return r[0] ?? null;
  }
  async countDocuments(filter: Doc = {}) {
    await Promise.resolve();
    this.checkUp();
    return this.rows().filter((r) => matches(r.doc, filter)).length;
  }
  async estimatedDocumentCount() {
    return this.data.size;
  }
  async insertOne(doc: Doc) {
    await Promise.resolve();
    this.checkUp();
    const d = des(ser(doc._id === undefined ? { _id: new ObjectId(), ...doc } : doc), { promoteValues: false, promoteLongs: false, bsonRegExp: true });
    this.put(d, null);
    if (doc._id === undefined) doc._id = d._id;
    return { acknowledged: true, insertedId: d._id };
  }
  async insertMany(docs: Doc[], opts: Doc = {}) {
    await Promise.resolve();
    this.checkUp();
    const ordered = opts.ordered !== false;
    const writeErrors: Doc[] = [];
    let insertedCount = 0;
    for (let i = 0; i < docs.length; i++) {
      try {
        const src = docs[i]._id === undefined ? { _id: new ObjectId(), ...docs[i] } : docs[i];
        this.put(des(ser(src), { promoteValues: false, promoteLongs: false, bsonRegExp: true }), null);
        insertedCount++;
      } catch (e: any) {
        writeErrors.push({ index: i, code: e.code ?? 1, errmsg: e.message });
        if (ordered) break;
      }
    }
    if (writeErrors.length) {
      const err: any = new Error("E11000 duplicate key error (bulk)");
      err.name = "MongoBulkWriteError";
      err.code = writeErrors[0].code;
      err.writeErrors = writeErrors;
      err.insertedCount = insertedCount;
      err.result = { insertedCount };
      throw err;
    }
    return { acknowledged: true, insertedCount };
  }
  private updateInternal(filter: Doc, update: Doc, opts: Doc, many: boolean) {
    this.checkUp();
    const targets = this.rows().filter((r) => matches(r.doc, filter));
    const chosen = many ? targets : targets.slice(0, 1);
    let modified = 0;
    for (const r of chosen) {
      const raw = des(r.buf, { promoteValues: false, promoteLongs: false, bsonRegExp: true });
      const promoted = des(r.buf);
      // apply on the promoted copy for $inc math, then merge into raw for untouched fields
      const before = ser(raw);
      applyUpdate(raw, update, false);
      void promoted;
      const after = ser(raw);
      if (!before.equals(after)) {
        this.put(raw, r.key);
        modified++;
      }
    }
    if (!chosen.length && opts.upsert) {
      const base: Doc = {};
      for (const [k, v] of Object.entries(filter)) if (!k.startsWith("$") && !hasOps(v)) setPath(base, k, v);
      applyUpdate(base, update, true);
      if (base._id === undefined) base._id = new ObjectId();
      const d = des(ser({ _id: base._id, ...base }), { promoteValues: false, promoteLongs: false, bsonRegExp: true });
      this.put(d, null);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: d._id, doc: d };
    }
    return { matchedCount: chosen.length, modifiedCount: modified, upsertedCount: 0, upsertedId: null };
  }
  async updateOne(filter: Doc, update: Doc, opts: Doc = {}) {
    await Promise.resolve();
    const { doc: _d, ...r } = this.updateInternal(filter, update, opts, false) as Doc;
    return r;
  }
  async updateMany(filter: Doc, update: Doc, opts: Doc = {}) {
    await Promise.resolve();
    const { doc: _d, ...r } = this.updateInternal(filter, update, opts, true) as Doc;
    return r;
  }
  async replaceOne(filter: Doc, doc: Doc, opts: Doc = {}) {
    await Promise.resolve();
    this.checkUp();
    const t = this.rows().find((r) => matches(r.doc, filter));
    if (!t) {
      if (opts.upsert) {
        await this.insertOne(doc);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      return { matchedCount: 0, modifiedCount: 0 };
    }
    const d = des(ser({ ...doc, _id: des(t.buf)._id }), { promoteValues: false, promoteLongs: false, bsonRegExp: true });
    this.put(d, t.key);
    return { matchedCount: 1, modifiedCount: 1 };
  }
  async deleteMany(filter: Doc) {
    await Promise.resolve();
    this.checkUp();
    if (!filter || !Object.keys(filter).length) throw new Error("fake-mongo: deleteMany({}) is forbidden");
    let n = 0;
    for (const r of this.rows()) {
      if (matches(r.doc, filter)) {
        this.data.delete(r.key);
        this.order = this.order.filter((k) => k !== r.key);
        n++;
      }
    }
    if (n) this.wrote();
    return { deletedCount: n };
  }
  async findOneAndUpdate(filter: Doc, update: Doc, opts: Doc = {}) {
    await Promise.resolve();
    this.checkUp();
    // Atomic: no await between read and write.
    let rows = this.rows().filter((r) => matches(r.doc, filter));
    if (opts.sort) {
      const keys = Object.entries(opts.sort as Doc);
      rows = rows.sort((a, b) => {
        for (const [k, dir] of keys) {
          const c = cmp(getValues(a.doc, k)[0], getValues(b.doc, k)[0]);
          if (c) return c * (Number(dir) < 0 ? -1 : 1);
        }
        return 0;
      });
    }
    const t = rows[0];
    if (!t) {
      if (!opts.upsert) return null;
      const r = this.updateInternal(filter, update, opts, false) as Doc;
      return opts.returnDocument === "after" ? des(ser(r.doc)) : null;
    }
    const before = des(t.buf);
    this.updateInternal({ _id: before._id }, update, {}, false);
    return opts.returnDocument === "after" ? des(this.data.get(t.key)!) : before;
  }
  async createIndex(keys: Doc, opts: Doc = {}) {
    await Promise.resolve();
    const name = opts.name ?? Object.entries(keys).map(([k, v]) => `${k}_${v}`).join("_");
    if (!this.indexes.some((i) => i.name === name)) {
      this.indexes.push({ name, keys: Object.keys(keys), unique: Boolean(opts.unique), partial: opts.partialFilterExpression });
    }
    return name;
  }
  /** Test helper: raw stored bytes per _id (for "untouched" checks). */
  snapshot(): Map<string, string> {
    const m = new Map<string, string>();
    for (const [k, v] of this.data) m.set(k, v.toString("base64"));
    return m;
  }
}
