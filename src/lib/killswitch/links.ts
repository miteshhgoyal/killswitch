import { KS_COLL, LINK_IDS, type LinkId, type Mode } from "./config";
import type { Doc, KsContext } from "./context";

export type DesiredState = "active" | "paused";
export type ActualState =
  | "active"
  | "pausing"
  | "paused"
  | "masked"
  | "deleted"
  | "restoring"
  | "backfilling"
  | "waiting_resend"
  | "error";

export type LinkDoc = {
  _id: LinkId;
  linkId: LinkId;
  desiredState: DesiredState;
  actualState: ActualState;
  mode: Mode | null;
  checkpoint: Doc | null;
  checkpointAt: Date | null;
  lock: { runId: string; at: Date } | null;
  lastError: string | null;
  lastRunId: string | null;
  pausedAt: Date | null;
  version: number;
  updatedAt: Date;
  /** Restore: sheets wait for the Apps Script to re-send. */
  waitingForResend?: { since: Date; lastIngestAt: Date | null } | null;
};

export function isLinkId(v: unknown): v is LinkId {
  return typeof v === "string" && (LINK_IDS as readonly string[]).includes(v);
}

/** Create missing registry rows (active). Idempotent; never changes existing rows. */
export async function ensureLinks(ctx: KsContext): Promise<void> {
  const col = ctx.crm.collection(KS_COLL.links);
  for (const linkId of LINK_IDS) {
    await col.updateOne(
      { _id: linkId },
      {
        $setOnInsert: {
          linkId,
          desiredState: "active",
          actualState: "active",
          mode: null,
          checkpoint: null,
          checkpointAt: null,
          lock: null,
          lastError: null,
          lastRunId: null,
          pausedAt: null,
          version: 1,
          updatedAt: ctx.now(),
        },
      },
      { upsert: true }
    );
  }
}

export async function getLinks(ctx: KsContext): Promise<LinkDoc[]> {
  const rows = (await ctx.crm.collection(KS_COLL.links).find({}).toArray()) as LinkDoc[];
  return LINK_IDS.map((id) => rows.find((r) => r._id === id)).filter(Boolean) as LinkDoc[];
}

export async function getLink(ctx: KsContext, linkId: LinkId): Promise<LinkDoc | null> {
  return (await ctx.crm.collection(KS_COLL.links).findOne({ _id: linkId })) as LinkDoc | null;
}

/** Update registry fields; bumps version (CRM gates read desiredState). */
export async function updateLink(ctx: KsContext, linkId: LinkId, set: Partial<LinkDoc>): Promise<void> {
  await ctx.crm
    .collection(KS_COLL.links)
    .updateOne({ _id: linkId }, { $set: { ...set, updatedAt: ctx.now() }, $inc: { version: 1 } });
}

/**
 * One active run per link. CAS: free, already ours, or taken over from a named
 * run (rollback of a failed kill). Returns false when someone else holds it.
 */
export async function acquireLock(
  ctx: KsContext,
  linkId: LinkId,
  runId: string,
  takeOverFrom?: string | null
): Promise<boolean> {
  const or: Doc[] = [{ lock: null }, { "lock.runId": runId }];
  if (takeOverFrom) or.push({ "lock.runId": takeOverFrom });
  const res = await ctx.crm
    .collection(KS_COLL.links)
    .updateOne(
      { _id: linkId, $or: or },
      { $set: { lock: { runId, at: ctx.now() }, lastRunId: runId, updatedAt: ctx.now() }, $inc: { version: 1 } }
    );
  return (res?.matchedCount ?? 0) === 1;
}

export async function acquireLocks(
  ctx: KsContext,
  links: LinkId[],
  runId: string,
  takeOverFrom?: string | null
): Promise<{ ok: boolean; heldBy?: string; linkId?: LinkId }> {
  const got: LinkId[] = [];
  for (const l of links) {
    if (await acquireLock(ctx, l, runId, takeOverFrom)) got.push(l);
    else {
      for (const g of got) await releaseLock(ctx, g, runId);
      const doc = await getLink(ctx, l);
      return { ok: false, heldBy: doc?.lock?.runId, linkId: l };
    }
  }
  return { ok: true };
}

export async function releaseLock(ctx: KsContext, linkId: LinkId, runId: string): Promise<void> {
  await ctx.crm
    .collection(KS_COLL.links)
    .updateOne({ _id: linkId, "lock.runId": runId }, { $set: { lock: null, updatedAt: ctx.now() }, $inc: { version: 1 } });
}
