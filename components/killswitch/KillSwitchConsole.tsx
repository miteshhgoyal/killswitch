"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Download, RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
import { Badge, Button, Card, PageHeader } from "@/components/admin/AdminPrimitives";
import { useToast } from "@/components/admin/Toast";

/* Types mirror src/lib/killswitch/report.ts (statusSnapshot / publicRun). */
type LinkRow = {
  linkId: string;
  label: string;
  desiredState: string;
  actualState: string;
  mode: string | null;
  lock: { runId: string } | null;
  lastError: string | null;
  lastSyncAt: string | null;
  lagMs: number | null;
  checkpointAgeMs: number | null;
  waitingForResend: { since: string; lastIngestAt: string | null } | null;
};
type Step = { name: string; state: string; counts: Record<string, any>; error: string | null; startedAt: string | null; endedAt: string | null };
type RunView = {
  id: string;
  code: string;
  type: "KILL" | "RESTORE";
  mode: string;
  links: string[];
  state: string;
  steps: Step[];
  dryRun: any;
  restoreDryRun: any;
  createdAt: string;
  sourceRunId: string | null;
  sourceRunIds?: string[];
  pausedAt: string | null;
  failedAtState: string | null;
  error: string | null;
  verifiedAt: string | null;
  restoredBy: string | null;
  conflictCount: number;
  requestedBy: string;
};
type Status = { allowDestructive: boolean; backupSeparateError: string | null; links: LinkRow[]; runs: RunView[] };

const MODES = [
  {
    id: "UNLINK_ONLY",
    level: 1,
    label: "1. Unlink only",
    help: "Stop all 4 inbound flows. Keep all data. Save checkpoints so Restore can backfill.",
  },
  {
    id: "UNLINK_MASK",
    level: 2,
    label: "2. Unlink + hide",
    help: "Stop all 4 flows and hide leads + their calls/messages/children with ksHidden (except member-shared calls/messages, old-CRM, and seeds).",
  },
  {
    id: "UNLINK_BACKUP_DELETE",
    level: 3,
    label: "3. Unlink + backup + delete",
    help: "Stop all 4 flows, verify a backup in the separate backup DB, delete leads + children (except member-shared, old-CRM, seeds), and write tombstones.",
  },
] as const;

type ModeId = (typeof MODES)[number]["id"];
const MODE_LEVEL: Record<string, number> = { UNLINK_ONLY: 1, UNLINK_MASK: 2, UNLINK_BACKUP_DELETE: 3 };
const MODE_LABEL: Record<string, string> = {
  UNLINK_ONLY: "1. Unlink only",
  UNLINK_MASK: "2. Unlink + hide",
  UNLINK_BACKUP_DELETE: "3. Unlink + backup + delete",
};
const TERMINAL_STATES = new Set(["DONE", "FAILED", "CANCELLED", "ROLLING_BACK"]);

function ago(ms: number | null): string {
  if (ms == null) return "—";
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 172800) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
function when(d: string | null): string {
  return d ? new Date(d).toLocaleString() : "—";
}
function bytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}
function stateVariant(s: string): "success" | "danger" | "warning" | "neutral" | "primary" {
  if (["active", "DONE", "done"].includes(s)) return "success";
  if (["error", "FAILED", "failed"].includes(s)) return "danger";
  if (["paused", "masked", "deleted", "pausing", "waiting_resend", "running"].includes(s)) return "warning";
  return "neutral";
}

// Throws on any non-2xx. A 401 is handled by the component (router.push), not here.
async function api(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.message || body.error || `HTTP ${res.status}`), { body, status: res.status });
  return body;
}

export function KillSwitchConsole() {
  const { showToast } = useToast();
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<ModeId>("UNLINK_ONLY");
  const [killPreview, setKillPreview] = useState<{ mode: string; dryRun: any } | null>(null);
  const [restorePreview, setRestorePreview] = useState<{ key: string; restoreDryRun: any } | null>(null);
  const [busy, setBusy] = useState(false);
  const lastTickRef = useRef(0);

  const redirectIfUnauthorized = useCallback(
    (e: any) => {
      if (e?.status === 401) {
        router.push("/admin/login?from=/admin/killswitch");
        return true;
      }
      return false;
    },
    [router]
  );

  const refresh = useCallback(async () => {
    try {
      const s: Status = await api("/api/admin/killswitch/status");
      setStatus(s);
      setLoadError(null);
      const running = s.runs.some((r) => !TERMINAL_STATES.has(r.state));
      if (running && Date.now() - lastTickRef.current >= 2000) {
        lastTickRef.current = Date.now();
        api("/api/admin/killswitch/tick", { method: "POST", body: "{}" }).catch(() => {});
      }
    } catch (e) {
      if (redirectIfUnauthorized(e)) return;
      setLoadError((e as Error).message);
    }
  }, [redirectIfUnauthorized]);

  const activeRun = useMemo(() => status?.runs.find((r) => !TERMINAL_STATES.has(r.state)) ?? null, [status]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, activeRun ? 1000 : 3000);
    return () => clearInterval(t);
  }, [refresh, activeRun]);

  const hasActiveRun = Boolean(activeRun) || Boolean(status?.links.some((l) => l.lock != null));

  const unrestoredKills = useMemo(() => {
    const list = (status?.runs ?? []).filter(
      (r) => r.type === "KILL" && r.pausedAt && ["DONE", "CANCELLED"].includes(r.state) && !r.restoredBy
    );
    return [...list].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
  }, [status]);

  const maxKilledLevel = useMemo(
    () => unrestoredKills.reduce((m, r) => Math.max(m, MODE_LEVEL[r.mode] ?? 0), 0),
    [unrestoredKills]
  );

  // Automatically pick the next higher available mode when a lower level has already been applied.
  useEffect(() => {
    if (maxKilledLevel > 0 && maxKilledLevel < 3 && (MODE_LEVEL[mode] ?? 0) <= maxKilledLevel) {
      const next = MODES.find((m) => m.level > maxKilledLevel);
      if (next) {
        setMode(next.id);
        setKillPreview(null);
      }
    }
  }, [maxKilledLevel, mode]);

  const latestFailedRun = useMemo(
    () => (status?.runs[0]?.state === "FAILED" ? status.runs[0] : null),
    [status]
  );

  const inspectedRun = useMemo(() => {
    if (activeRun) return null; // activeRun has its own dedicated card at the top
    if (selectedId) return status?.runs.find((r) => r.id === selectedId) ?? null;
    return latestFailedRun;
  }, [activeRun, selectedId, status, latestFailedRun]);

  const destructive = mode === "UNLINK_BACKUP_DELETE";
  const restoreKey = unrestoredKills.map((k) => k.id).join(",");

  const killBlockReason = useMemo(() => {
    if (hasActiveRun) return null; // active card at top already shows progress
    if (maxKilledLevel >= 3) return "All 3 kill levels are already applied. Use Restore below to restore everything.";
    if ((MODE_LEVEL[mode] ?? 0) <= maxKilledLevel) return `${MODE_LABEL[mode]} is already applied. Choose a higher mode or restore first.`;
    if (destructive && status && !status.allowDestructive) return "Apply disabled: KILLSWITCH_ALLOW_DESTRUCTIVE is not true.";
    if (destructive && status?.backupSeparateError) return `Apply disabled: ${status.backupSeparateError}`;
    return null;
  }, [hasActiveRun, maxKilledLevel, mode, destructive, status]);

  const restoreBlockReason = useMemo(() => {
    if (hasActiveRun) return null;
    if (status && !status.allowDestructive) return "Apply disabled: KILLSWITCH_ALLOW_DESTRUCTIVE is not true.";
    if (status?.backupSeparateError) return `Apply disabled: ${status.backupSeparateError}`;
    return null;
  }, [hasActiveRun, status]);

  async function act(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try {
      const r = await fn();
      if (r?.run?.id) setSelectedId(null);
      if (ok) showToast(ok, "success");
      await refresh();
      return r;
    } catch (e: any) {
      if (redirectIfUnauthorized(e)) return null;
      showToast(e.message, "error");
      await refresh();
      return null;
    } finally {
      setBusy(false);
    }
  }

  const previewKill = async () => {
    const r = await act(() => api("/api/admin/killswitch/runs", { method: "POST", body: JSON.stringify({ mode, apply: false }) }), "Dry-run preview ready");
    if (r?.dryRun) setKillPreview({ mode, dryRun: r.dryRun });
  };

  const applyKillNow = async () => {
    const r = await act(() => api("/api/admin/killswitch/runs", { method: "POST", body: JSON.stringify({ mode, apply: true }) }), "Kill started");
    if (r?.run) {
      setKillPreview(null);
      setRestorePreview(null);
    }
  };

  const previewRestore = async () => {
    const r = await act(() => api("/api/admin/killswitch/restore", { method: "POST", body: JSON.stringify({ apply: false }) }), "Restore preview ready");
    if (r?.restoreDryRun) setRestorePreview({ key: restoreKey, restoreDryRun: r.restoreDryRun });
  };

  const applyRestoreNow = async () => {
    const r = await act(() => api("/api/admin/killswitch/restore", { method: "POST", body: JSON.stringify({ apply: true }) }), "Restore started");
    if (r?.run) {
      setRestorePreview(null);
      setKillPreview(null);
    }
  };

  const shownKillDryRun = killPreview?.mode === mode ? killPreview.dryRun : null;
  const shownRestoreDryRun = restorePreview?.key === restoreKey ? restorePreview.restoreDryRun : null;

  return (
    <div className="space-y-6">
      <PageHeader title="Integration Kill Switch" description="Pause all 4 inbound CRM links, hide or back up and delete their data, and restore everything in one click.">
        <Button variant="secondary" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={refresh}>
          Refresh
        </Button>
      </PageHeader>

      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
        <strong>Unlink takes effect in the CRM only after the CRM gate handoff is applied.</strong> Until then, a paused link is recorded here but the CRM keeps ingesting. See docs/killswitch/handoff/crm-gates.md.
      </div>
      {status && !status.allowDestructive && (
        <div className="rounded-lg border border-slate-300 bg-slate-100 p-3 text-xs dark:border-white/10 dark:bg-white/5">
          KILLSWITCH_ALLOW_DESTRUCTIVE is not true: Mode 3 kills and every Restore are disabled. Modes 1 and 2 work.
        </div>
      )}
      {status?.backupSeparateError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700">{status.backupSeparateError}. Mode 3 and Restore are disabled.</div>
      )}
      {loadError && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700">Cannot load status: {loadError}</div>}

      {activeRun && <ActiveRunBanner run={activeRun} />}

      <Card className="overflow-x-auto p-0">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs text-slate-500 dark:border-white/10">
          Inbound link status (read-only — every action applies to all 4 links)
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10">
            <tr>
              <th className="p-3">Link</th>
              <th className="p-3">State</th>
              <th className="p-3">Mode</th>
              <th className="p-3">Last sync</th>
              <th className="p-3">Checkpoint age</th>
              <th className="p-3">Lag</th>
              <th className="p-3">Last error</th>
            </tr>
          </thead>
          <tbody>
            {status?.links.map((l) => (
              <tr key={l.linkId} className="border-b border-slate-100 align-top dark:border-white/5">
                <td className="p-3">
                  <span className="font-mono font-semibold">{l.linkId}</span>
                  <span className="block text-slate-500">{l.label}</span>
                </td>
                <td className="p-3 space-y-1">
                  <Badge variant={stateVariant(l.actualState)}>{l.actualState}</Badge>
                  <div className="text-slate-500">desired: {l.desiredState}</div>
                  {l.lock && <div className="text-slate-500">locked by {l.lock.runId}</div>}
                  {l.waitingForResend && <div className="text-amber-600">waiting for sheet re-send (last ingest {when(l.waitingForResend.lastIngestAt)})</div>}
                </td>
                <td className="p-3">{l.mode ?? "—"}</td>
                <td className="p-3">{when(l.lastSyncAt)}</td>
                <td className="p-3">{ago(l.checkpointAgeMs)}</td>
                <td className="p-3">{ago(l.lagMs)}</td>
                <td className="p-3 max-w-xs break-words text-red-600">{l.lastError ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold">Kill (all 4 links)</h2>
          <span className="text-xs text-slate-500">Human-touched leads included · member-shared calls/messages, old-CRM &amp; seeds kept</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {MODES.map((m) => {
            const alreadyApplied = m.level <= maxKilledLevel;
            return (
              <label
                key={m.id}
                className={`rounded-lg border p-3 text-xs ${
                  alreadyApplied
                    ? "cursor-not-allowed border-emerald-500/30 bg-emerald-500/5 opacity-75"
                    : mode === m.id
                      ? "cursor-pointer border-primary bg-primary/5"
                      : "cursor-pointer border-slate-200 dark:border-white/10"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span>
                    <input
                      type="radio"
                      name="mode"
                      className="mr-2"
                      checked={mode === m.id}
                      disabled={alreadyApplied || hasActiveRun}
                      onChange={() => {
                        setMode(m.id);
                        setKillPreview(null);
                      }}
                    />
                    <strong>{m.label}</strong>
                  </span>
                  {alreadyApplied && (
                    <Badge variant="success">
                      <CheckCircle2 className="size-3" /> Applied
                    </Badge>
                  )}
                </div>
                <span className="mt-1 block text-slate-500">{m.help}</span>
              </label>
            );
          })}
        </div>
        {destructive && !killBlockReason && (
          <div className="flex gap-2 rounded-lg border border-red-500 bg-red-600 p-3 text-xs font-semibold text-white">
            <AlertTriangle className="size-4 shrink-0" />
            Destructive mode: target data is backed up to the separate backup DB, verified, then DELETED from the CRM. Restore brings it back from that backup.
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={previewKill} loading={busy} disabled={busy || hasActiveRun || maxKilledLevel >= 3}>
            Preview
          </Button>
          <Button variant={destructive ? "danger" : "primary"} onClick={applyKillNow} loading={busy} disabled={busy || hasActiveRun || Boolean(killBlockReason)}>
            Apply
          </Button>
          {hasActiveRun && <span className="text-xs text-slate-500">A job is currently running above — controls unlock when it finishes.</span>}
        </div>
        {killBlockReason && (
          <p className={`text-xs ${maxKilledLevel >= 3 ? "text-slate-500" : "text-red-600 dark:text-red-400"}`}>{killBlockReason}</p>
        )}

        {shownKillDryRun && (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <DryRunSummary dr={shownKillDryRun} mode={mode} />
          </div>
        )}
      </Card>

      {!hasActiveRun && unrestoredKills.length > 0 && (
        <Card className="space-y-4 border-primary/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RotateCcw className="size-4 text-primary" />
              <h2 className="text-sm font-bold">Restore all flows &amp; data</h2>
            </div>
            <span className="text-xs text-slate-500">
              {unrestoredKills.map((k) => `${MODE_LABEL[k.mode] ?? k.mode} (${k.code})`).join(" → ")}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Restores all backed-up leads and children, removes all ksHidden flags, clears tombstones, backfills missed ads leads from before the first kill, and re-enables all 4 links in one click.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" onClick={previewRestore} loading={busy} disabled={busy}>
              Preview
            </Button>
            <Button variant="primary" onClick={applyRestoreNow} loading={busy} disabled={busy || Boolean(restoreBlockReason)}>
              Apply
            </Button>
          </div>
          {restoreBlockReason && <p className="text-xs text-red-600 dark:text-red-400">{restoreBlockReason}</p>}
          {shownRestoreDryRun && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.03]">
              <RestoreDryRunSummary rd={shownRestoreDryRun} />
            </div>
          )}
        </Card>
      )}

      {inspectedRun && <RunPanel run={inspectedRun} busy={busy} act={act} />}

      <Card className="p-0">
        <h2 className="p-4 text-sm font-bold">Run history</h2>
        <table className="w-full text-left text-xs">
          <thead className="border-y border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10">
            <tr>
              <th className="p-3">Run</th>
              <th className="p-3">Type / mode</th>
              <th className="p-3">Links</th>
              <th className="p-3">State</th>
              <th className="p-3">Created</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {status?.runs.map((r) => (
              <tr
                key={r.id}
                className={`cursor-pointer border-b border-slate-100 dark:border-white/5 ${r.id === inspectedRun?.id ? "bg-primary/5" : ""}`}
                onClick={() => setSelectedId(r.id)}
              >
                <td className="p-3 font-mono">{r.code}</td>
                <td className="p-3">
                  {r.type} · {r.mode}
                </td>
                <td className="p-3">{r.links.length === 4 ? "All 4 links" : r.links.join(", ")}</td>
                <td className="p-3">
                  <Badge variant={stateVariant(r.state)}>{r.state}</Badge>
                </td>
                <td className="p-3">{when(r.createdAt)}</td>
                <td className="p-3">
                  <a className="inline-flex items-center gap-1 text-primary" href={`/api/admin/killswitch/runs/${r.id}/report`} onClick={(e) => e.stopPropagation()}>
                    <Download className="size-3" /> report
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function ActiveRunBanner({ run }: { run: RunView }) {
  const currentStep = run.steps.find((s) => s.state === "running") ?? run.steps.find((s) => s.state === "pending");
  return (
    <Card className="space-y-3 border-primary/40 bg-primary/5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RefreshCw className="size-4 animate-spin text-primary" />
          <h2 className="text-sm font-bold">
            {run.type === "KILL" ? "Kill" : "Restore"} in progress (<span className="font-mono">{run.code}</span>)
          </h2>
          <Badge variant="warning">{run.state}</Badge>
        </div>
        <span className="text-xs text-slate-500">{MODE_LABEL[run.mode] ?? run.mode}</span>
      </div>
      {currentStep?.name === "PAUSING" && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Waiting ~15 seconds for CRM gate caches to expire and active CRM sync locks to finish before snapshotting…
        </p>
      )}
      <ol className="flex flex-wrap gap-2 text-xs">
        {run.steps.map((s) => (
          <li key={s.name} className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white/80 px-2 py-1 dark:border-white/10 dark:bg-black/20">
            <Badge variant={stateVariant(s.state)}>{s.state}</Badge>
            <span className="font-mono">{s.name}</span>
          </li>
        ))}
      </ol>
      {run.error && <p className="text-xs text-amber-600">{run.error}</p>}
    </Card>
  );
}

function DryRunSummary({ dr, mode }: { dr: any; mode: string }) {
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Dry-run preview ({when(dr.at)}) — read-only</h3>
        {mode === "UNLINK_ONLY" && <span className="text-slate-500">Mode 1 keeps all records untouched.</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500 dark:border-white/10">
            <tr>
              <th className="py-1.5 text-left">Link</th>
              <th className="py-1.5 text-right">Will act on</th>
              <th className="py-1.5 text-right">Kept (member-shared)</th>
              <th className="py-1.5 text-right">Calls / messages affected</th>
              <th className="py-1.5 text-right">Human-touched (info only)</th>
              <th className="py-1.5 text-right">Skipped (no provenance)</th>
            </tr>
          </thead>
          <tbody>
            {dr.links.map((l: any) => (
              <tr key={l.linkId} className="border-b border-slate-100 dark:border-white/5">
                <td className="py-1.5 text-left font-mono">{l.linkId}</td>
                <td className="py-1.5 text-right font-semibold">{l.toAct}</td>
                <td className="py-1.5 text-right">{l.memberSharedKept ?? 0}</td>
                <td className="py-1.5 text-right">{mode === "UNLINK_ONLY" ? "0 (kept)" : l.calls}</td>
                <td className="py-1.5 text-right">{l.humanTouched}</td>
                <td className="py-1.5 text-right">{l.skipped}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {mode === "UNLINK_BACKUP_DELETE" && (
        <p className="pt-1">
          Estimated backup size: <strong>{bytes(dr.backupEstimateBytes)}</strong> · Free space:{" "}
          <span className={dr.freeSpace?.ok ? "font-semibold text-emerald-600" : "font-semibold text-red-600"}>{dr.freeSpace?.message}</span>
        </p>
      )}
    </div>
  );
}

function RestoreDryRunSummary({ rd }: { rd: any }) {
  return (
    <div className="space-y-1.5 text-xs">
      <h3 className="font-semibold">Restore preview ({when(rd.at)}) — read-only</h3>
      <p>
        Backup found: <strong>{rd.backupFound ? "yes" : "no"}</strong> · verified: <strong>{rd.backupVerified ? "yes" : "no"}</strong> · conflicts:{" "}
        <strong>{rd.conflicts}</strong> · tombstones to clear: <strong>{rd.tombstonesToClear}</strong> · records to un-hide: <strong>{rd.toUnhide}</strong>
      </p>
      <ul className="list-disc pl-5 text-slate-600 dark:text-slate-300">
        {Object.entries(rd.collections ?? {}).map(([c, v]: any) => (
          <li key={c}>
            {c}: {v.toRestore} to restore, {v.alreadyPresent} already present, {v.conflicts} conflicts
          </li>
        ))}
        {Object.entries(rd.backfill ?? {}).map(([l, v]: any) => (
          <li key={l}>
            {l}: {v.kind} {v.pending != null ? `(pending ${v.pending})` : ""} {v.lastIngestAt ? `(last ingest ${when(v.lastIngestAt)})` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RunPanel({ run, busy, act }: { run: RunView; busy: boolean; act: (fn: () => Promise<any>, ok: string) => Promise<any> }) {
  const base = `/api/admin/killswitch/runs/${run.id}`;
  const post = (action: string) => api(`${base}/${action}`, { method: "POST", body: "{}" });

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-bold">
          {run.type} run <span className="font-mono">{run.code}</span>
        </h2>
        <Badge variant={stateVariant(run.state)}>{run.state}</Badge>
        <span className="text-xs text-slate-500">
          {run.mode} · {run.links.length === 4 ? "All 4 links" : run.links.join(", ")}
        </span>
        {run.verifiedAt ? (
          <Badge variant="success">
            <ShieldCheck className="size-3" /> Backup verified
          </Badge>
        ) : run.mode === "UNLINK_BACKUP_DELETE" && run.type === "KILL" ? (
          <Badge variant="warning">Backup not verified yet</Badge>
        ) : null}
      </div>
      {run.error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-700">{run.error}</div>}

      {run.dryRun && run.type === "KILL" && <DryRunSummary dr={run.dryRun} mode={run.mode} />}
      {run.restoreDryRun && run.type === "RESTORE" && <RestoreDryRunSummary rd={run.restoreDryRun} />}

      <ol className="space-y-1 text-xs">
        {run.steps.map((s) => (
          <li key={s.name} className="flex flex-wrap items-center gap-2">
            <Badge variant={stateVariant(s.state)}>{s.state}</Badge>
            <span className="font-mono">{s.name}</span>
            {Object.keys(s.counts ?? {}).length > 0 && <span className="text-slate-500">{JSON.stringify(s.counts).slice(0, 300)}</span>}
            {s.error && <span className="text-red-600">{s.error}</span>}
          </li>
        ))}
      </ol>
      {run.conflictCount > 0 && <p className="text-xs text-amber-600">{run.conflictCount} restore conflicts kept the live record. See the report.</p>}

      <div className="flex flex-wrap items-center gap-2">
        {run.state === "FAILED" && (
          <>
            <Button disabled={busy} onClick={() => act(() => post("resume"), "Resumed")}>
              Resume
            </Button>
            {run.type === "KILL" && (
              <Button variant="danger" disabled={busy} onClick={() => act(() => post("rollback"), "Roll back started")}>
                Roll back
              </Button>
            )}
          </>
        )}
        <a className="inline-flex items-center gap-1 text-xs text-primary" href={`${base}/report`}>
          <Download className="size-3" /> Download masked report
        </a>
      </div>
    </Card>
  );
}
