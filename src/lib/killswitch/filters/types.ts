import type { LinkId } from "../config";
import type { Doc } from "../context";

/**
 * Rows that are never in scope for any link: old-CRM import and seeds.
 * Every primary and child filter includes this.
 */
export const NEVER_TOUCH = { fromOldCrm: { $ne: true }, isSeed: { $ne: true } } as const;

export type ChildRole =
  /** Human sales work: follows the run's callsPolicy (KEEP_HIDDEN or DELETE_WITH_LEADS). */
  | "calls"
  /** Technical children owned by the lead (audit, notifications): backed up and deleted with it. */
  | "owned";

export type ChildSpec = {
  collection: string;
  role: ChildRole;
  /** Children of these parent _ids. Must include NEVER_TOUCH. */
  filter(parentIds: unknown[]): Doc;
  /** Extra JS check, e.g. "every leadId of this audit row is in the set". */
  keep?(doc: Doc, parentKeys: Set<string>): boolean;
};

export type CheckpointSpec = {
  label: string;
  collection: string;
  filter: Doc;
  sort?: Doc;
  limit?: number;
};

export type Classification =
  | { kind: "target" }
  /** No usable provenance: NEVER deleted, listed as skipped. */
  | { kind: "skipped"; reason: string }
  /** Also belongs to another link that is not part of this run. */
  | { kind: "shared"; reason: string };

export type PrimarySpec = {
  collection: string;
  /** Provenance filter (includes NEVER_TOUCH). */
  filter: Doc;
  classify(doc: Doc, runLinks: ReadonlySet<LinkId>): Classification;
  isHumanTouched(doc: Doc): boolean;
  /** Source keys used for tombstones (first one is the main key). */
  sourceKeys(doc: Doc): string[];
};

export type LinkFilter = {
  linkId: LinkId;
  version: string; // e.g. "crm.ads_leads_pull.v1"
  primary: PrimarySpec;
  children: ChildSpec[];
  checkpoints: CheckpointSpec[];
  /** Human-readable notes shown in the dry run. */
  notes: string[];
};

export function nonEmpty(v: unknown): boolean {
  if (v == null) return false;
  if (typeof v === "string") return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

export function num(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  const n = Number((v as { valueOf(): unknown }).valueOf());
  return Number.isFinite(n) ? n : 0;
}

export function str(v: unknown): string | null {
  if (v == null) return null;
  const s = typeof v === "string" ? v : String(v);
  return s.trim() ? s : null;
}

export function allIn(ids: unknown, set: Set<string>, key: (v: unknown) => string): boolean {
  if (!Array.isArray(ids) || ids.length === 0) return false;
  return ids.every((i) => set.has(key(i)));
}
