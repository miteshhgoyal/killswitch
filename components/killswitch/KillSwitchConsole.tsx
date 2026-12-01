"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Download, RefreshCw, ShieldCheck } from "lucide-react";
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
  options: { callsPolicy: string; humanTouchedPolicy: string; autoBackfillExtraction?: boolean };
  state: string;
  steps: Step[];
  dryRun: any;
  restoreDryRun: any;
  phrase: string;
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
  { id: "UNLINK_ONLY", label: "1. Unlink only", help: "Stop the flow. Keep all data. Save checkpoints so Restore can backfill." },
  { id: "UNLINK_MASK", label: "2. Unlink + mask", help: "Mode 1, plus a reversible ksHidden flag on the data (hidden once the CRM uses withKsVisibility)." },
  { id: "UNLINK_BACKUP_DELETE", label: "3. Unlink + backup + delete", help: "Mode 1, plus a verified backup in the separate backup DB, delete by _id, and tombstones." },
];
const CANCELLABLE = ["REQUESTED", "DRY_RUN_DONE", "CONFIRMED", "PAUSING", "SNAPSHOTTING", "BACKING_UP", "VERIFYING"];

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
  const [links, setLinks] = useState<string[]>([]);
  const [mode, setMode] = useState("UNLINK_ONLY");
  const [callsPolicy, setCallsPolicy] = useState("KEEP_HIDDEN");
  const [humanTouchedPolicy, setHumanTouchedPolicy] = useState("EXCLUDE");
  const [autoBackfillExtraction, setAutoBackfillExtraction] = useState(false);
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

  const selected = useMemo(() => status?.runs.find((r) => r.id === selectedId) ?? null, [status, selectedId]);
  const destructive = mode === "UNLINK_BACKUP_DELETE";

  async function act(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try {
      const r = await fn();
      if (r?.run?.id) setSelectedId(r.run.id);
      showToast(ok, "success");
      await refresh();
    } catch (e: any) {
      if (redirectIfUnauthorized(e)) return;
      if (e?.body?.run?.id) setSelectedId(e.body.run.id);
      showToast(e.message, "error");
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const preview = () =>
    act(
      () => api("/api/admin/killswitch/runs", { method: "POST", body: JSON.stringify({ mode, links, options: { callsPolicy, humanTouchedPolicy } }) }),
      "Dry run ready: review it below, then type the confirmation"
    );

  return (
    <div className="space-y-6">
      <PageHeader title="Integration Kill Switch" description="Unlink inbound flows of the sales CRM, back up and remove their data, and restore it in one click.">
        <Button variant="secondary" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={refresh}>
          Refresh
        </Button>
      </PageHeader>

      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
        <strong>Unlink takes effect in the CRM only after the CRM gate handoff is applied.</strong> Until then, a paused link is recorded here but the CRM keeps ingesting. See docs/killswitch/handoff/crm-gates.md.
      </div>
      {status && !status.allowDestructive && (
        <div className="rounded-lg border border-slate-300 bg-slate-100 p-3 text-xs dark:border-white/10 dark:bg-white/5">
          KILLSWITCH_ALLOW_DESTRUCTIVE is not true: Mode 3 kills and every Restore are refused. Modes 1 and 2 work.
        </div>
      )}
      {status?.backupSeparateError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700">{status.backupSeparateError}. Destructive jobs are refused.</div>
      )}
      {loadError && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700">Cannot load status: {loadError}</div>}

      <Card className="overflow-x-auto p-0">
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
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={links.includes(l.linkId)}
                      onChange={(e) => setLinks((cur) => (e.target.checked ? [...cur, l.linkId] : cur.filter((x) => x !== l.linkId)))}
                    />
                    <span>
                      <span className="font-mono font-semibold">{l.linkId}</span>
                      <span className="block text-slate-500">{l.label}</span>
                    </span>
                  </label>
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
        <h2 className="text-sm font-bold">Kill</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {MODES.map((m) => (
            <label key={m.id} className={`cursor-pointer rounded-lg border p-3 text-xs ${mode === m.id ? "border-primary bg-primary/5" : "border-slate-200 dark:border-white/10"}`}>
              <input type="radio" name="mode" className="mr-2" checked={mode === m.id} onChange={() => setMode(m.id)} />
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
        <div className="grid gap-4 sm:grid-cols-2 text-xs">
          <fieldset className="space-y-2">
            <legend className="font-semibold">Calls and Telegram messages on these leads</legend>
            <label className="block">
              <input type="radio" className="mr-2" checked={callsPolicy === "KEEP_HIDDEN"} onChange={() => setCallsPolicy("KEEP_HIDDEN")} />
              <strong>Keep, hidden</strong> (default). Calls stay in the CRM with a ksHidden flag. A paying member with the same phone keeps that call history on their screen, and past RM reports do not change.
            </label>
            <label className="block">
              <input type="radio" className="mr-2" checked={callsPolicy === "DELETE_WITH_LEADS"} onChange={() => setCallsPolicy("DELETE_WITH_LEADS")} />
              <strong>Back up and delete with the leads</strong> (Mode 3; Mode 2 hides them). The calls disappear from members&apos; call history (same phone) and past RM performance reports change. Use when the reason is privacy.
            </label>
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="font-semibold">Records the sales team worked on (human-touched)</legend>
            <label className="block">
              <input type="radio" className="mr-2" checked={humanTouchedPolicy === "EXCLUDE"} onChange={() => setHumanTouchedPolicy("EXCLUDE")} />
              <strong>Exclude</strong> (default): keep them, detach them from the flow (ksDetached flag).
            </label>
            <label className="block">
              <input type="radio" className="mr-2" checked={humanTouchedPolicy === "INCLUDE"} onChange={() => setHumanTouchedPolicy("INCLUDE")} />
              <strong>Include</strong>: back up and remove them with the rest. Needs an acknowledgement.
            </label>
            <p className="text-slate-500">Records with no usable provenance are never deleted; the dry run lists them as skipped.</p>
          </fieldset>
        </div>
        <Button onClick={preview} loading={busy} disabled={!links.length || busy} variant={destructive ? "danger" : "primary"}>
          Preview (dry run)
        </Button>
      </Card>

      {selected && (
        <RunPanel
          run={selected}
          busy={busy}
          allowDestructive={Boolean(status?.allowDestructive)}
          autoBackfillExtraction={autoBackfillExtraction}
          setAutoBackfillExtraction={setAutoBackfillExtraction}
          act={act}
        />
      )}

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
              <tr key={r.id} className={`cursor-pointer border-b border-slate-100 dark:border-white/5 ${r.id === selectedId ? "bg-primary/5" : ""}`} onClick={() => setSelectedId(r.id)}>
                <td className="p-3 font-mono">{r.code}</td>
                <td className="p-3">
                  {r.type} · {r.mode}
                </td>
                <td className="p-3">{r.links.join(", ")}</td>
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

function RunPanel({
  run,
  busy,
  allowDestructive,
  autoBackfillExtraction,
  setAutoBackfillExtraction,
  act,
}: {
  run: RunView;
  busy: boolean;
  allowDestructive: boolean;
  autoBackfillExtraction: boolean;
  setAutoBackfillExtraction: (v: boolean) => void;
  act: (fn: () => Promise<any>, ok: string) => Promise<void>;
}) {
  const [phrase, setPhrase] = useState("");
  const [ack, setAck] = useState(false);
  const base = `/api/admin/killswitch/runs/${run.id}`;
  const post = (action: string, body: object = {}) => api(`${base}/${action}`, { method: "POST", body: JSON.stringify(body) });
  const dr = run.dryRun;
  const destructive = run.type === "RESTORE" || run.mode === "UNLINK_BACKUP_DELETE";
  const needsAck = run.type === "KILL" && run.mode !== "UNLINK_ONLY" && (dr?.totals?.humanTouched ?? 0) > 0;
  const canRestore = run.type === "KILL" && run.pausedAt && ["DONE", "FAILED", "CANCELLED", "ROLLING_BACK"].includes(run.state) && !run.restoredBy;

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-bold">
          {run.type} run <span className="font-mono">{run.code}</span>
        </h2>
        <Badge variant={stateVariant(run.state)}>{run.state}</Badge>
        <span className="text-xs text-slate-500">
          {run.mode} · {run.links.join(", ")} · calls {run.options.callsPolicy} · human-touched {run.options.humanTouchedPolicy}
        </span>
        {run.verifiedAt ? (
          <Badge variant="success">
            <ShieldCheck className="size-3" /> Backup verified
          </Badge>
        ) : run.mode === "UNLINK_BACKUP_DELETE" && run.type === "KILL" ? (
          <Badge variant="warning">Backup not verified yet: delete not allowed</Badge>
        ) : null}
      </div>
      {destructive && run.type === "KILL" && <div className="rounded-lg bg-red-600 p-2 text-xs font-semibold text-white">Destructive run: data will be deleted after a verified backup.</div>}
      {run.error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-700">{run.error}</div>}

      {dr && run.type === "KILL" && (
        <div className="space-y-2 text-xs">
          <h3 className="font-semibold">Dry run ({when(dr.at)})</h3>
          <table className="w-full">
            <thead className="text-[11px] uppercase text-slate-500">
              <tr>
                <th className="text-left">Link</th>
                <th>Matched</th>
                <th>Will act on</th>
                <th>Human-touched</th>
                <th>Detached (kept)</th>
                <th>Skipped (no provenance)</th>
                <th>Shared</th>
                <th>Calls</th>
                <th>Leads that are members</th>
                <th>Old-CRM calls kept</th>
              </tr>
            </thead>
            <tbody>
              {dr.links.map((l: any) => (
                <tr key={l.linkId} className="text-center">
                  <td className="text-left font-mono">{l.linkId}</td>
                  <td>{l.matched}</td>
                  <td className="font-semibold">{l.toAct}</td>
                  <td>{l.humanTouched}</td>
                  <td>{l.detachedHumanTouched}</td>
                  <td>{l.skipped}</td>
                  <td>{l.shared}</td>
                  <td>{l.calls}</td>
                  <td>{l.targetPhonesAlsoMembers}</td>
                  <td>{l.oldCrmCallsKept}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <details>
            <summary className="cursor-pointer">Children per collection</summary>
            <ul className="mt-1 list-disc pl-5">
              {dr.links.flatMap((l: any) =>
                l.children.map((c: any) => (
                  <li key={`${l.linkId}${c.collection}${c.role}`}>
                    {l.linkId}: {c.collection} ({c.role}) {c.count} → {c.action}
                  </li>
                ))
              )}
            </ul>
          </details>
          {run.mode === "UNLINK_BACKUP_DELETE" && (
            <p>
              Backup size estimate {bytes(dr.backupEstimateBytes)} · free space: <span className={dr.freeSpace.ok ? "text-emerald-600" : "text-red-600"}>{dr.freeSpace.message}</span>
            </p>
          )}
        </div>
      )}
      {run.restoreDryRun && run.type === "RESTORE" && (
        <div className="space-y-1 text-xs">
          <h3 className="font-semibold">Restore dry run ({when(run.restoreDryRun.at)})</h3>
          <p>
            Backup found: {String(run.restoreDryRun.backupFound)} · verified: {String(run.restoreDryRun.backupVerified)} · conflicts: {run.restoreDryRun.conflicts} · tombstones to clear: {run.restoreDryRun.tombstonesToClear} · to un-hide: {run.restoreDryRun.toUnhide}
          </p>
          <ul className="list-disc pl-5">
            {Object.entries(run.restoreDryRun.collections ?? {}).map(([c, v]: any) => (
              <li key={c}>
                {c}: backup {v.backup}, to restore {v.toRestore}, already present {v.alreadyPresent}, conflicts {v.conflicts}
              </li>
            ))}
            {Object.entries(run.restoreDryRun.backfill ?? {}).map(([l, v]: any) => (
              <li key={l}>
                {l}: {v.kind} {v.pending != null ? `(pending ${v.pending})` : ""} {v.lastIngestAt ? `(last ingest ${when(v.lastIngestAt)})` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {run.state === "DRY_RUN_DONE" && (
        <div className="space-y-2 rounded-lg border border-slate-200 p-3 text-xs dark:border-white/10">
          {destructive && !allowDestructive && <p className="text-red-600">Refused: KILLSWITCH_ALLOW_DESTRUCTIVE is not true.</p>}
          <p>
            Type <code className="rounded bg-slate-100 px-1 font-mono dark:bg-white/10">{run.phrase}</code> to confirm.
          </p>
          <input className="w-64 rounded border border-slate-300 px-2 py-1 font-mono dark:border-white/20 dark:bg-transparent" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={run.phrase} />
          {needsAck && (
            <label className="block">
              <input type="checkbox" className="mr-2" checked={ack} onChange={(e) => setAck(e.target.checked)} />I understand {dr.totals.humanTouched} records were worked on by the sales team (policy {run.options.humanTouchedPolicy}).
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant={destructive ? "danger" : "primary"} disabled={busy || phrase.trim() !== run.phrase || (needsAck && !ack)} onClick={() => act(() => post("confirm", { phrase, ackHumanTouched: ack }), "Confirmed: the job is running")}>
              Confirm {run.type === "KILL" ? "kill" : "restore"}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => act(() => post("dry-run"), "Dry run refreshed")}>
              New dry run
            </Button>
          </div>
        </div>
      )}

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

      <div className="flex flex-wrap gap-2">
        {CANCELLABLE.includes(run.state) && run.type === "KILL" && (
          <Button variant="secondary" disabled={busy} onClick={() => act(() => post("cancel"), "Cancelled")}>
            Cancel (before delete)
          </Button>
        )}
        {run.state === "FAILED" && (
          <>
            <Button disabled={busy} onClick={() => act(() => post("resume"), "Resumed")}>
              Resume
            </Button>
            {run.type === "KILL" && (
              <Button variant="danger" disabled={busy} onClick={() => act(() => post("rollback"), "Roll back prepared: review its dry run and confirm")}>
                Roll back (restore from this run)
              </Button>
            )}
          </>
        )}
        {canRestore && run.state !== "FAILED" && (
          <>
            {run.links.includes("crm.leads_capture_extraction") && (
              <label className="flex items-center text-xs">
                <input type="checkbox" className="mr-1" checked={autoBackfillExtraction} onChange={(e) => setAutoBackfillExtraction(e.target.checked)} />
                bulk-extract leads captured while paused
              </label>
            )}
            <Button
              disabled={busy}
              onClick={() =>
                act(() => api("/api/admin/killswitch/restore", { method: "POST", body: JSON.stringify({ sourceRunId: run.id, options: { autoBackfillExtraction } }) }), "Restore prepared: review its dry run and confirm")
              }
            >
              Restore from this run
            </Button>
          </>
        )}
        <a className="inline-flex items-center gap-1 text-xs text-primary" href={`${base}/report`}>
          <Download className="size-3" /> Download masked report
        </a>
      </div>
    </Card>
  );
}
