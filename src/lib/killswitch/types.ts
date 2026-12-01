import type { LinkId, Mode, RunOptions, RunState } from "./config";
import type { Doc } from "./context";
import type { DryRun } from "./dryrun";

export type StepRec = {
  name: RunState;
  state: "pending" | "running" | "done" | "failed" | "skipped";
  startedAt: Date | null;
  endedAt: Date | null;
  counts: Doc;
  error: string | null;
};

export type RunType = "KILL" | "RESTORE";

export type Run = {
  _id: string;
  code: string;
  type: RunType;
  mode: Mode;
  links: LinkId[];
  options: RunOptions;
  state: RunState;
  steps: StepRec[];
  dryRun: DryRun | null;
  restoreDryRun: Doc | null;
  confirmation: { at: Date; by: string; ackHumanTouched: boolean } | null;
  requestedBy: string;
  createdAt: Date;
  updatedAt: Date;
  sourceRunId: string | null;
  /** Restore: all kill run ids being restored together (oldest -> newest). */
  sourceRunIds?: string[];
  pausedAt: Date | null;
  failedAtState: RunState | null;
  error: string | null;
  /** Kill: compact checkpoints per link, saved before any data step. */
  checkpoints: Record<string, Doc> | null;
  /** Kill: collections the run touched (for unhide/restore). */
  collections: string[];
  /** Per-step progress cursors (resumable). */
  progress: Doc;
  conflicts: Doc[];
  restoredBy: string | null;
  verifiedAt: Date | null;
  /** Set once the end-of-run work (link states, lock release) completed. */
  finalizedAt?: Date | null;
};

export const KILL_STEPS: Record<Mode, RunState[]> = {
  UNLINK_ONLY: ["PAUSING", "SNAPSHOTTING"],
  UNLINK_MASK: ["PAUSING", "SNAPSHOTTING", "MASKING"],
  UNLINK_BACKUP_DELETE: ["PAUSING", "SNAPSHOTTING", "BACKING_UP", "VERIFYING", "DELETING", "TOMBSTONING"],
};

export const RESTORE_STEPS: RunState[] = [
  "RESTORING_DATA",
  "RELINK_CHECK",
  "BACKFILLING",
  "CATCHING_UP",
  "GOING_LIVE",
  "UNHIDING",
];

export const TERMINAL: RunState[] = ["DONE", "FAILED", "CANCELLED", "ROLLING_BACK"];

/** Kill states where Cancel is still allowed (nothing hidden or deleted yet). */
export const CANCELLABLE: RunState[] = [
  "REQUESTED",
  "DRY_RUN_DONE",
  "CONFIRMED",
  "PAUSING",
  "SNAPSHOTTING",
  "BACKING_UP",
  "VERIFYING",
];

export type RunItem = {
  _id: string;
  runId: string;
  linkId: LinkId;
  collection: string;
  role: "primary" | "calls" | "owned" | "detached";
  docId: unknown;
  sourceKeys?: string[];
  vanished?: boolean;
};
