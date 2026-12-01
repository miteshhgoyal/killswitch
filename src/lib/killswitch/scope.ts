import { KS, type LinkId, type RunOptions } from "./config";
import type { Doc, KsContext } from "./context";
import { getFilter, type ChildRole } from "./filters";
import { bsonSize, chunk, idKey } from "./hash";

/** What one link's run will act on, resolved from the versioned filter. */
export type LinkScope = {
  linkId: LinkId;
  filterVersion: string;
  collection: string;
  /** Primary records the run acts on (after humanTouchedPolicy). */
  targets: { id: unknown; sourceKeys: string[]; humanTouched: boolean; phone10: string | null }[];
  /** Human-touched primaries kept (policy EXCLUDE): kept, detached. */
  detached: { id: unknown }[];
  skipped: { id: unknown; reason: string }[];
  shared: { id: unknown; reason: string }[];
  matched: number;
  humanTouched: number;
  children: { collection: string; role: ChildRole; ids: unknown[]; bytes: number }[];
  primaryBytes: number;
  /** Old-CRM calls attached to target leads: never touched, only reported. */
  oldCrmCallsKept: number;
  /** Calls / messages / identities excluded because their phone belongs to an existing member. */
  memberSharedCallsKept: number;
};

function last10(raw: unknown): string | null {
  if (raw == null) return null;
  const d = String(raw).replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : null;
}

function phone10(doc: Doc): string | null {
  return last10(doc.phoneKey ?? doc.phoneLast10 ?? doc.phone ?? doc.destinationNumber);
}

export async function memberPhoneSet(ctx: KsContext): Promise<Set<string>> {
  const set = new Set<string>();
  for await (const batch of scan(ctx, "crm", "members", {}, { projection: { phone: 1, phoneKey: 1, phoneLast10: 1 } })) {
    for (const m of batch) {
      const p = last10(m.phone ?? m.phoneKey ?? m.phoneLast10);
      if (p) set.add(p);
    }
  }
  return set;
}

function isMemberSharedChild(doc: Doc, targetPhoneById: Map<string, string | null>, memberPhones: Set<string>): boolean {
  if (doc.member != null) return true;
  const p = phone10(doc);
  if (p && memberPhones.has(p)) return true;
  const parentId = doc.leadId ?? doc.lead ?? doc.matchedLeadId;
  if (parentId != null) {
    const parentPhone = targetPhoneById.get(idKey(parentId));
    if (parentPhone && memberPhones.has(parentPhone)) return true;
  }
  return false;
}

/** Page through a collection by _id so huge scans never load everything at once. */
export async function* scan(
  ctx: KsContext,
  db: "crm" | "backup",
  collection: string,
  filter: Doc,
  options: Doc = {}
): AsyncGenerator<Doc[]> {
  const col = (db === "crm" ? ctx.crm : ctx.backup).collection(collection);
  let last: unknown = undefined;
  for (;;) {
    const f = last === undefined ? filter : { $and: [filter, { _id: { $gt: last } }] };
    const batch = await col.find(f, options).sort({ _id: 1 }).limit(KS.BATCH_SIZE).toArray();
    if (!batch.length) return;
    yield batch;
    last = batch[batch.length - 1]._id;
    if (batch.length < KS.BATCH_SIZE) return;
  }
}

export async function resolveLinkScope(
  ctx: KsContext,
  linkId: LinkId,
  options: RunOptions,
  runLinks: ReadonlySet<LinkId>,
  memberPhones?: Set<string>
): Promise<LinkScope> {
  const members = memberPhones ?? (await memberPhoneSet(ctx));
  const f = getFilter(linkId);
  const scope: LinkScope = {
    linkId,
    filterVersion: f.version,
    collection: f.primary.collection,
    targets: [],
    detached: [],
    skipped: [],
    shared: [],
    matched: 0,
    humanTouched: 0,
    children: [],
    primaryBytes: 0,
    oldCrmCallsKept: 0,
    memberSharedCallsKept: 0,
  };

  for await (const batch of scan(ctx, "crm", f.primary.collection, f.primary.filter)) {
    for (const doc of batch) {
      const c = f.primary.classify(doc, runLinks);
      if (c.kind === "skipped") {
        scope.skipped.push({ id: doc._id, reason: c.reason });
        continue;
      }
      if (c.kind === "shared") {
        scope.shared.push({ id: doc._id, reason: c.reason });
        continue;
      }
      scope.matched++;
      const ht = f.primary.isHumanTouched(doc);
      if (ht) scope.humanTouched++;
      if (ht && (options.humanTouchedPolicy as string) === "EXCLUDE") {
        scope.detached.push({ id: doc._id });
        continue;
      }
      scope.targets.push({ id: doc._id, sourceKeys: f.primary.sourceKeys(doc), humanTouched: ht, phone10: phone10(doc) });
      scope.primaryBytes += bsonSize(doc);
    }
  }

  const parentIds = scope.targets.map((t) => t.id);
  const parentKeys = new Set(parentIds.map(idKey));
  const targetPhoneById = new Map(scope.targets.map((t) => [idKey(t.id), t.phone10]));
  for (const child of f.children) {
    const entry = { collection: child.collection, role: child.role, ids: [] as unknown[], bytes: 0 };
    const seen = new Set<string>();
    for (const ids of chunk(parentIds, KS.BATCH_SIZE)) {
      for await (const batch of scan(ctx, "crm", child.collection, child.filter(ids))) {
        for (const doc of batch) {
          if (child.keep && !child.keep(doc, parentKeys)) continue;
          const k = idKey(doc._id);
          if (seen.has(k)) continue;
          seen.add(k);
          if (child.role === "calls" && isMemberSharedChild(doc, targetPhoneById, members)) {
            scope.memberSharedCallsKept++;
            continue;
          }
          entry.ids.push(doc._id);
          entry.bytes += bsonSize(doc);
        }
      }
    }
    scope.children.push(entry);
  }

  // Old-CRM calls on target leads (reported, never touched).
  if (parentIds.length) {
    for (const ids of chunk(parentIds, KS.BATCH_SIZE)) {
      scope.oldCrmCallsKept += await ctx.crm.collection("calllogs").countDocuments({
        fromOldCrm: true,
        $or: [{ leadId: { $in: ids } }, { lead: { $in: ids } }],
      });
    }
  }
  return scope;
}

export async function resolveScopes(ctx: KsContext, links: LinkId[], options: RunOptions, memberPhones?: Set<string>): Promise<LinkScope[]> {
  const runLinks = new Set(links);
  const members = memberPhones ?? (await memberPhoneSet(ctx));
  const out: LinkScope[] = [];
  for (const l of links) out.push(await resolveLinkScope(ctx, l, options, runLinks, members));
  return out;
}
