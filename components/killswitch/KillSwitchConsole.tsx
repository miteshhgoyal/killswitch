"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Download, RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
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
  { id: "UNLINK_ONLY", label: "1. Unlink only", help: "Stop all 4 inbound flows. Keep all data. Save checkpoints so Restore can backfill." },
  {
    id: "UNLINK_MASK",
    label: "2. Unlink + hide",
    help: "Stop all 4 flows and hide leads + their calls/messages/children with ksHidden (except member-shared calls/messages, old-CRM, and seeds).",
  },
  {
    id: "UNLINK_BACKUP_DELETE",
    label: "3. Unlink + backup + delete",
    help: "Stop all 4 flows, verify a backup in the separate backup DB, delete leads + children (except member-shared, old-CRM, seeds), and write tombstones.",
  },
] as const;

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
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("UNLINK_ONLY");
  const [killPreview, setKillPreview] = useState<{ mode: string; dryRun: any } | null>(null);
  const [restorePreview, setRestorePreview] = useState<{ sourceRunId: string; restoreDryRun: any } | null>(null);
  const [busy, setBusy] = useState(false);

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
      const s = await api("/api/admin/killswitch/status");
      setStatus(s);
      setLoadError(null);
    } catch (e) {
      if (redirectIfUnauthorized(e)) return;
      setLoadError((e as Error).message);
    }
  }, [redirectIfUnauthorized]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  const activeRun = useMemo(() => status?.runs.find((r) => !TERMINAL_STATES.has(r.state)) ?? null, [status]);
  const hasActiveRun = Boolean(activeRun) || Boolean(status?.links.some((l) => l.lock != null));
  const selected = useMemo(
    () => status?.runs.find((r) => r.id === selectedId) ?? activeRun ?? null,
    [status, selectedId, activeRun]
  );

  const lastUnrestoredKill = useMemo(() => {
    const latestFinishedKill = status?.runs.find(
      (r) => r.type === "KILL" && r.pausedAt && ["DONE", "CANCELLED"].includes(r.state)
    );
    if (!latestFinishedKill || latestFinishedKill.restoredBy) return null;
    return latestFinishedKill;
  }, [status]);

  const destructive = mode === "UNLINK_BACKUP_DELETE";

  const killDisabledReason = useMemo(() => {
    if (hasActiveRun) return "Apply disabled: a run is currently active.";
    if (destructive && status && !status.allowDestructive) return "Apply disabled: KILLSWITCH_ALLOW_DESTRUCTIVE is not true.";
    if (destructive && status?.backupSeparateError) return `Apply disabled: ${status.backupSeparateError}`;
    return null;
  }, [hasActiveRun, destructive, status]);

  const restoreDisabledReason = useMemo(() => {
    if (hasActiveRun) return "Apply disabled: a run is currently active.";
    if (status && !status.allowDestructive) return "Apply disabled: KILLSWITCH_ALLOW_DESTRUCTIVE is not true.";
    if (status?.backupSeparateError) return `Apply disabled: ${status.backupSeparateError}`;
    return null;
  }, [hasActiveRun, status]);

  async function act(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try {
      const r = await fn();
      if (r?.run?.id) setSelectedId(r.run.id);
      if (ok) showToast(ok, "success");
      await refresh();
      return r;
    } catch (e: any) {
      if (redirectIfUnauthorized(e)) return null;
      if (e?.body?.run?.id) setSelectedId(e.body.run.id);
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
    if (r?.run) setKillPreview(null);
  };

  const previewRestore = async () => {
    if (!lastUnrestoredKill) return;
    const r = await act(
      () => api("/api/admin/killswitch/restore", { method: "POST", body: JSON.stringify({ sourceRunId: lastUnrestoredKill.id, apply: false }) }),
      "Restore preview ready"
    );
    if (r?.restoreDryRun) setRestorePreview({ sourceRunId: lastUnrestoredKill.id, restoreDryRun: r.restoreDryRun });
  };

  const applyRestoreNow = async () => {
    if (!lastUnrestoredKill) return;
    const r = await act(
      () => api("/api/admin/killswitch/restore", { method: "POST", body: JSON.stringify({ sourceRunId: lastUnrestoredKill.id, apply: true }) }),
      "Restore started"
    );
    if (r?.run) setRestorePreview(null);
  };

  const shownKillDryRun = killPreview?.mode === mode ? killPreview.dryRun : null;
  const shownRestoreDryRun = lastUnrestoredKill && restorePreview?.sourceRunId === lastUnrestoredKill.id ? restorePreview.restoreDryRun : null;

  return (
    <div className="space-y-6">
      <PageHeader title="Integration Kill Switch" description="Pause all 4 inbound CRM links, hide or back up and delete their data, and restore in one flow.">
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
          {MODES.map((m) => (
            <label
              key={m.id}
              className={`cursor-pointer rounded-lg border p-3 text-xs ${mode === m.id ? "border-primary bg-primary/5" : "border-slate-200 dark:border-white/10"}`}
            >
              <input
                type="radio"
                name="mode"
                className="mr-2"
                checked={mode === m.id}
                onChange={() => {
                  setMode(m.id);
                  setKillPreview(null);
                }}
              />
              <strong>{m.label}</strong>
              <span className="mt-1 block text-slate-500">{m.help}</span>
            </label>
          ))}
        </div>
        {destructive && (
          <div className="flex gap-2 rounded-lg border border-red-500 bg-red-600 p-3 text-xs font-semibold text-white">
            <AlertTriangle className="size-4 shrink-0" />
            Destructive mode: target data is backed up to the separate backup DB, verified, then DELETED from the CRM. Restore brings it back from that backup.
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={previewKill} loading={busy} disabled={busy}>
            Preview
          </Button>
          <Button variant={destructive ? "danger" : "primary"} onClick={applyKillNow} loading={busy} disabled={busy || Boolean(killDisabledReason)}>
            Apply
          </Button>
        </div>
        {killDisabledReason && <p className="text-xs text-red-600 dark:text-red-400">{killDisabledReason}</p>}

        {shownKillDryRun && (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <DryRunSummary dr={shownKillDryRun} mode={mode} />
          </div>
        )}
      </Card>

      {lastUnrestoredKill && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RotateCcw className="size-4 text-primary" />
              <h2 className="text-sm font-bold">Restore last kill</h2>
            </div>
            <span className="text-xs text-slate-500">
              Kill <span className="font-mono">{lastUnrestoredKill.code}</span> · {lastUnrestoredKill.mode} · {when(lastUnrestoredKill.createdAt)}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Restores any backed-up leads and children, clears tombstones, re-enables all 4 links, backfills missed ads leads, and removes ksHidden flags.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" onClick={previewRestore} loading={busy} disabled={busy}>
              Preview
            </Button>
            <Button variant="primary" onClick={applyRestoreNow} loading={busy} disabled={busy || Boolean(restoreDisabledReason)}>
              Apply
            </Button>
          </div>
          {restoreDisabledReason && <p className="text-xs text-red-600 dark:text-red-400">{restoreDisabledReason}</p>}
          {shownRestoreDryRun && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.03]">
              <RestoreDryRunSummary rd={shownRestoreDryRun} />
            </div>
          )}
        </Card>
      )}

      {selected && <RunPanel run={selected} busy={busy} act={act} />}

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
                className={`cursor-pointer border-b border-slate-100 dark:border-white/5 ${r.id === selected?.id ? "bg-primary/5" : ""}`}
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
  const destructive = run.type === "RESTORE" || run.mode === "UNLINK_BACKUP_DELETE";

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
          <Badge variant="warning">Backup not verified yet: delete not allowed</Badge>
        ) : null}
      </div>
      {destructive && run.type === "KILL" && (
        <div className="rounded-lg bg-red-600 p-2 text-xs font-semibold text-white">Destructive run: data is deleted only after a verified backup.</div>
      )}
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
