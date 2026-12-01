import { KS } from "./config";
import { validateKillSwitchEnv } from "./env";
import { ensureKillSwitchIndexes } from "./indexes";
import { getKsContext } from "./mongo";
import { safeError } from "./pii";
import { tick } from "./runner";

const g = globalThis as unknown as { _ksRunner?: NodeJS.Timeout; _ksBusy?: number };

/**
 * Called from instrumentation.ts at server start (Node runtime only).
 * Validates env (fail fast), creates ks_* indexes, starts the in-app runner.
 */
export async function startKillSwitch(): Promise<void> {
  const ksEnv = validateKillSwitchEnv(); // throws -> server refuses to start
  if (ksEnv.backupSeparateError) {
    console.warn(`[killswitch] WARNING: ${ksEnv.backupSeparateError}. Destructive jobs will be refused.`);
  }
  if (!ksEnv.allowDestructive) console.warn("[killswitch] KILLSWITCH_ALLOW_DESTRUCTIVE is not true: delete/restore jobs are refused.");
  try {
    const ctx = await getKsContext();
    await ensureKillSwitchIndexes(ctx);
    await warnIfSourcesWritable(ctx);
  } catch (e) {
    // DB down at boot: the UI still loads and shows the error; the runner retries.
    console.error("[killswitch] startup DB check failed:", safeError(e));
  }
  if (g._ksRunner) return;
  g._ksBusy = 0;
  g._ksRunner = setInterval(async () => {
    if ((g._ksBusy ?? 0) >= KS.MAX_PARALLEL_LINKS) return;
    g._ksBusy = (g._ksBusy ?? 0) + 1;
    try {
      const ctx = await getKsContext();
      await tick(ctx);
    } catch (e) {
      console.error("[killswitch] runner tick failed:", safeError(e));
    } finally {
      g._ksBusy = (g._ksBusy ?? 1) - 1;
    }
  }, KS.RUNNER_INTERVAL_MS);
  g._ksRunner.unref?.();
}

async function warnIfSourcesWritable(ctx: Awaited<ReturnType<typeof getKsContext>>): Promise<void> {
  for (const [name, db] of [
    ["LEADS_CAPTURE_MONGODB_URI", ctx.leadsCapture],
    ["SOCIAL_LEADS_MONGODB_URI", ctx.socialLeads],
  ] as const) {
    try {
      const s = await db!.command({ connectionStatus: 1, showPrivileges: true });
      const privs: { actions?: string[] }[] = s?.authInfo?.authenticatedUserPrivileges ?? [];
      const writes = privs.some((p) => (p.actions ?? []).some((a) => ["insert", "update", "remove"].includes(a)));
      if (writes) console.warn(`[killswitch] WARNING: the ${name} user can write. Use a read-only user (the app only reads it).`);
    } catch {
      console.warn(`[killswitch] could not check privileges for ${name}`);
    }
  }
}
