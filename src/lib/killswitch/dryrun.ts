import { createHash } from "node:crypto";
import { KS, type LinkId, type Mode, type RunOptions } from "./config";
import type { Doc, KsContext } from "./context";
import { getFilter } from "./filters";
import { bsonSize, idKey } from "./hash";
import { resolveScopes, scan, type LinkScope } from "./scope";

export type LinkDryRun = {
  linkId: LinkId;
  filterVersion: string;
  collection: string;
  matched: number;
  humanTouched: number;
  toAct: number;
  detachedHumanTouched: number;
  skipped: number;
  skippedReasons: Record<string, number>;
  shared: number;
  children: { collection: string; role: string; count: number; bytes: number; action: string }[];
  calls: number;
  targetPhonesAlsoMembers: number;
  oldCrmCallsKept: number;
  backupBytes: number;
  notes: string[];
};

export type DryRun = {
  at: Date;
  mode: Mode;
  options: RunOptions;
  links: LinkDryRun[];
  totals: { toAct: number; humanTouched: number; skipped: number; children: number; calls: number; backupBytes: number };
  backupEstimateBytes: number;
  freeSpace: { checked: boolean; freeBytes: number | null; requiredBytes: number; ok: boolean; message: string };
  fingerprint: string;
};

function childAction(mode: Mode, role: string, options: RunOptions): string {
  if (mode === "UNLINK_ONLY") return "keep";
  if (mode === "UNLINK_MASK") return "hide";
  if (role === "calls") return options.callsPolicy === "DELETE_WITH_LEADS" ? "backup+delete" : "keep hidden";
  return "backup+delete";
}

export async function memberPhoneSet(ctx: KsContext): Promise<Set<string>> {
  const set = new Set<string>();
  for await (const batch of scan(ctx, "crm", "members", {}, { projection: { phone: 1 } })) {
    for (const m of batch) {
      const d = String(m.phone ?? "").replace(/\D/g, "");
      if (d.length >= 10) set.add(d.slice(-10));
    }
  }
  return set;
}

async function checkpointBytes(ctx: KsContext, linkId: LinkId): Promise<number> {
  let n = 0;
  for (const cp of getFilter(linkId).checkpoints) {
    let cur = ctx.crm.collection(cp.collection).find(cp.filter);
    if (cp.sort) cur = cur.sort(cp.sort);
    if (cp.limit) cur = cur.limit(cp.limit);
    for (const d of await cur.toArray()) n += bsonSize(d);
  }
  return n;
}

export async function backupFreeSpace(ctx: KsContext): Promise<{ checked: boolean; freeBytes: number | null }> {
  try {
    const s: Doc = await ctx.backup.command({ dbStats: 1 });
    const total = Number(s.fsTotalSize);
    const used = Number(s.fsUsedSize);
    if (Number.isFinite(total) && Number.isFinite(used) && total > 0) return { checked: true, freeBytes: total - used };
    return { checked: false, freeBytes: null };
  } catch {
    return { checked: false, freeBytes: null };
  }
}

export function summarize(mode: Mode, options: RunOptions, scope: LinkScope, members: Set<string>, cpBytes: number): LinkDryRun {
  const f = getFilter(scope.linkId);
  const skippedReasons: Record<string, number> = {};
  for (const s of scope.skipped) skippedReasons[s.reason] = (skippedReasons[s.reason] ?? 0) + 1;
  const callsEntries = scope.children.filter((c) => c.role === "calls");
  const calls = callsEntries.reduce((a, c) => a + c.ids.length, 0);
  const phones = scope.targets.map((t) => t.phone10).filter(Boolean) as string[];
  const memberHits = phones.filter((p) => members.has(p)).length;
  let backupBytes = 0;
  if (mode === "UNLINK_BACKUP_DELETE") {
    backupBytes = scope.primaryBytes + cpBytes;
    for (const c of scope.children) {
      if (c.role === "owned" || options.callsPolicy === "DELETE_WITH_LEADS") backupBytes += c.bytes;
    }
  }
  return {
    linkId: scope.linkId,
    filterVersion: scope.filterVersion,
    collection: scope.collection,
    matched: scope.matched,
    humanTouched: scope.humanTouched,
    toAct: scope.targets.length,
    detachedHumanTouched: scope.detached.length,
    skipped: scope.skipped.length,
    skippedReasons,
    shared: scope.shared.length,
    children: scope.children.map((c) => ({
      collection: c.collection,
      role: c.role,
      count: c.ids.length,
      bytes: c.bytes,
      action: childAction(mode, c.role, options),
    })),
    calls,
    // Leads whose phone is also a member: their calls show on member screens.
    targetPhonesAlsoMembers: memberHits,
    oldCrmCallsKept: scope.oldCrmCallsKept,
    backupBytes,
    notes: f.notes,
  };
}

export function fingerprintOf(scopes: LinkScope[]): string {
  const h = createHash("sha256");
  for (const s of scopes) {
    h.update(s.linkId);
    for (const k of s.targets.map((t) => idKey(t.id)).sort()) h.update(k);
  }
  return h.digest("hex").slice(0, 16);
}

export async function computeDryRun(ctx: KsContext, links: LinkId[], mode: Mode, options: RunOptions): Promise<DryRun> {
  const scopes = await resolveScopes(ctx, links, options);
  const members = await memberPhoneSet(ctx);
  const perLink: LinkDryRun[] = [];
  for (const s of scopes) perLink.push(summarize(mode, options, s, members, await checkpointBytes(ctx, s.linkId)));
  const totals = {
    toAct: perLink.reduce((a, l) => a + l.toAct, 0),
    humanTouched: perLink.reduce((a, l) => a + l.humanTouched, 0),
    skipped: perLink.reduce((a, l) => a + l.skipped, 0),
    children: perLink.reduce((a, l) => a + l.children.reduce((b, c) => b + c.count, 0), 0),
    calls: perLink.reduce((a, l) => a + l.calls, 0),
    backupBytes: perLink.reduce((a, l) => a + l.backupBytes, 0),
  };
  const requiredBytes = totals.backupBytes * KS.BACKUP_FREE_SPACE_FACTOR;
  let freeSpace: DryRun["freeSpace"];
  if (mode !== "UNLINK_BACKUP_DELETE") {
    freeSpace = { checked: false, freeBytes: null, requiredBytes: 0, ok: true, message: "no backup in this mode" };
  } else {
    const fs = await backupFreeSpace(ctx);
    const ok = fs.checked && (fs.freeBytes ?? 0) >= requiredBytes;
    freeSpace = {
      ...fs,
      requiredBytes,
      ok,
      message: !fs.checked
        ? "backup DB free space unknown (dbStats has no fs sizes): destructive run blocked"
        : ok
          ? "enough free space"
          : `backup DB needs ${requiredBytes} bytes free (2x estimate), has ${fs.freeBytes}`,
    };
  }
  return {
    at: ctx.now(),
    mode,
    options,
    links: perLink,
    totals,
    backupEstimateBytes: totals.backupBytes,
    freeSpace,
    fingerprint: fingerprintOf(scopes),
  };
}

/** Drift between two dry runs: max relative change of the per-link counts that matter. */
export function countDrift(a: DryRun, b: DryRun): number {
  let worst = 0;
  for (const la of a.links) {
    const lb = b.links.find((x) => x.linkId === la.linkId);
    if (!lb) return 1;
    const pairs: [number, number][] = [
      [la.toAct, lb.toAct],
      [la.humanTouched, lb.humanTouched],
      ...la.children.map((c): [number, number] => [c.count, lb.children.find((x) => x.collection === c.collection && x.role === c.role)?.count ?? 0]),
    ];
    for (const [x, y] of pairs) {
      const d = x === y ? 0 : Math.abs(x - y) / Math.max(x, y, 1);
      if (d > worst) worst = d;
    }
  }
  return worst;
}
