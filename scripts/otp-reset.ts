/**
 * Emergency: turns BOTH Google Authenticator switches off (e.g. phone lost).
 *   pnpm killswitch:otp-reset
 * Needs the server's .env (DB access), so it is only usable by someone who
 * already controls the server. Writes an audit entry.
 */
import { validateKillSwitchEnv } from "../src/lib/killswitch/env";
import { closeClients, getKsContext } from "../src/lib/killswitch/mongo";
import { resetOtpSettings } from "../src/lib/killswitch/otp";

async function main() {
  validateKillSwitchEnv();
  const ctx = await getKsContext(`otp-reset-${process.pid}`);
  const s = await resetOtpSettings(ctx, "server:otp-reset");
  console.log(`Google Authenticator switches: kill=${s.requireForKill ? "ON" : "OFF"}, restore=${s.requireForRestore ? "ON" : "OFF"}`);
  await closeClients();
}

main().catch(async (e) => {
  console.error("otp-reset failed:", (e as Error).message);
  await closeClients().catch(() => {});
  process.exit(1);
});
