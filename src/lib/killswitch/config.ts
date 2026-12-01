/**
 * Kill Switch tunables. Every constant lives here (no extra env vars).
 * Change a value here, never inline in the engine.
 */
export const KS = {
  /** Database name used on BACKUP_MONGODB_URI (the URI's own path is ignored). */
  BACKUP_DB_NAME: "killswitch_backups",
  /** Batch size for every read/copy/mask/delete/restore loop. */
  BATCH_SIZE: 1000,
  /** Max jobs (= links) processed in parallel by one app instance / worker. */
  MAX_PARALLEL_LINKS: 2,
  /** CRM gate helper cache TTL. The pause step waits this long (+ margin) before snapshotting. */
  GATE_CACHE_MS: 10_000,
  /** Extra wait after the gate TTL so in-flight CRM requests finish. */
  DRAIN_MARGIN_MS: 5_000,
  /** A dry run older than this cannot be confirmed. */
  DRY_RUN_MAX_AGE_MS: 30 * 60_000,
  /** Counts may drift this much (fraction) between dry run and confirm. */
  COUNT_DRIFT_MAX: 0.02,
  /** Backup DB free space must be >= this multiple of the backup size estimate. */
  BACKUP_FREE_SPACE_FACTOR: 2,
  /** Backup passes until no record changed after the boundary. */
  BACKUP_MAX_PASSES: 5,
  /** Job lease and heartbeat. */
  JOB_LEASE_MS: 60_000,
  JOB_HEARTBEAT_MS: 15_000,
  /** Retry backoff (ms) by attempt, then dead-letter. */
  JOB_BACKOFF_MS: [5_000, 30_000, 120_000, 600_000],
  JOB_MAX_ATTEMPTS: 5,
  /** In-app runner interval. */
  RUNNER_INTERVAL_MS: 2_000,
  /** Backfill: stop catching up when the source is within this lag of the cursor. */
  BACKFILL_MAX_LAG_MS: 60_000,
  BACKFILL_MAX_LOOPS: 500,
  /** CRM in-flight locks we wait for before snapshotting. */
  CRM_SOCIAL_SYNC_RUNNING_MAX_AGE_MS: 10 * 60_000,
  /** Maximum time the PAUSING step waits for CRM locks before failing. */
  PAUSE_MAX_WAIT_MS: 15 * 60_000,
  /** Report / audit list caps. */
  MAX_CONFLICTS_LOGGED: 5_000,
} as const;

/** Control collections (in SALES_CRM_MONGODB_URI). */
export const KS_COLL = {
  links: "ks_links",
  runs: "ks_runs",
  runItems: "ks_run_items",
  tombstones: "ks_tombstones",
  audit: "ks_audit",
  jobs: "ks_jobs",
} as const;

/** Backup DB collections. Data collections are `bk_<runId>__<collection>`. */
export const BK_COLL = {
  manifests: "bk_manifests",
} as const;

export function backupCollectionName(runId: string, collection: string): string {
  return `bk_${runId}__${collection}`;
}
export function checkpointBackupName(runId: string): string {
  return `bk_${runId}__checkpoints`;
}

export const LINK_IDS = [
  "crm.leads_capture_extraction",
  "crm.ads_leads_pull",
  "crm.meta_export_sheets",
  "crm.meta_ad_sheets",
] as const;
export type LinkId = (typeof LINK_IDS)[number];

export const LINK_LABELS: Record<LinkId, string> = {
  "crm.leads_capture_extraction": "leads_capture → extracted_leads (extraction button, FCL-originated)",
  "crm.ads_leads_pull": "onestock_ads_leads → social_leads (ads poller)",
  "crm.meta_export_sheets": "Meta export sheets → meta_leads (/api/meta-leads/ingest)",
  "crm.meta_ad_sheets": "Ad sheets → meta_leads (/api/leads/ingest)",
};

export const MODES = ["UNLINK_ONLY", "UNLINK_MASK", "UNLINK_BACKUP_DELETE"] as const;
export type Mode = (typeof MODES)[number];

export const CALLS_POLICIES = ["KEEP_HIDDEN", "DELETE_WITH_LEADS"] as const;
export type CallsPolicy = (typeof CALLS_POLICIES)[number];

export const HUMAN_TOUCHED_POLICIES = ["INCLUDE", "EXCLUDE"] as const;
export type HumanTouchedPolicy = (typeof HUMAN_TOUCHED_POLICIES)[number];

export type RunOptions = {
  callsPolicy: CallsPolicy;
  humanTouchedPolicy: HumanTouchedPolicy;
  /** Restore only: bulk-extract leads_capture leads missed while paused. Default off. */
  autoBackfillExtraction?: boolean;
};

export const DEFAULT_OPTIONS: RunOptions = {
  callsPolicy: "KEEP_HIDDEN",
  humanTouchedPolicy: "EXCLUDE",
  autoBackfillExtraction: false,
};

export const KILL_STATES = [
  "REQUESTED",
  "DRY_RUN_DONE",
  "CONFIRMED",
  "PAUSING",
  "SNAPSHOTTING",
  "BACKING_UP",
  "VERIFYING",
  "MASKING",
  "DELETING",
  "TOMBSTONING",
  "DONE",
  "FAILED",
  "ROLLING_BACK",
  "CANCELLED",
] as const;

export const RESTORE_STATES = [
  "REQUESTED",
  "DRY_RUN_DONE",
  "CONFIRMED",
  "RESTORING_DATA",
  "RELINK_CHECK",
  "BACKFILLING",
  "CATCHING_UP",
  "GOING_LIVE",
  "UNHIDING",
  "DONE",
  "FAILED",
  "CANCELLED",
] as const;

export type RunState = (typeof KILL_STATES)[number] | (typeof RESTORE_STATES)[number];
