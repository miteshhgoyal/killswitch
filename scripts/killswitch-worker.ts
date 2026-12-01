/**
 * Standalone Kill Switch worker for hosts without a long-running Next.js process.
 *   pnpm killswitch:worker            # loop forever
 *   pnpm killswitch:worker --once     # drain the queue once and exit (cron)
 * Uses the same env vars as the app (fail-fast validation).
 */
import { KS } from "../src/lib/killswitch/config";
import { validateKillSwitchEnv } from "../src/lib/killswitch/env";
import { ensureKillSwitchIndexes } from "../src/lib/killswitch/indexes";
import { closeClients, getKsContext } from "../src/lib/killswitch/mongo";
import { safeError } from "../src/lib/killswitch/pii";
import { tick } from "../src/lib/killswitch/runner";

async function main() {
  validateKillSwitchEnv();
  const once = process.argv.includes("--once");
  const ctx = await getKsContext(`worker-${process.pid}`);
  await ensureKillSwitchIndexes(ctx);
  let stop = false;
  process.on("SIGINT", () => (stop = true));
  process.on("SIGTERM", () => (stop = true));
  for (;;) {
    let claimed = false;
    try {
      const r = await tick(ctx);
      claimed = Boolean(r.claimed);
      if (r.claimed) console.log(`[killswitch-worker] ${r.claimed}: ${r.result}`);
    } catch (e) {
      console.error("[killswitch-worker] tick failed:", safeError(e));
    }
    if (stop || (once && !claimed)) break;
    if (!claimed) await new Promise((res) => setTimeout(res, KS.RUNNER_INTERVAL_MS));
  }
  await closeClients();
}

main().catch((e) => {
  console.error("[killswitch-worker] fatal:", safeError(e));
  process.exit(1);
});
