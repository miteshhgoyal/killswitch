/**
 * Prints the code the server expects right now, from ADMIN_TOTP_SECRET in .env.
 *   pnpm killswitch:totp-check
 * Compare it with Google Authenticator. Different → the phone has a key from
 * another setup run: re-add the key (see RUNBOOK 5b) and restart the app.
 */
import { isValidTotpSecret, totpNow } from "../lib/totp";

const secret = process.env.ADMIN_TOTP_SECRET?.trim();
if (!secret || !isValidTotpSecret(secret)) {
  console.error("ADMIN_TOTP_SECRET is missing or invalid in .env");
  process.exit(1);
}
const now = Date.now();
console.log(`Server time : ${new Date(now).toISOString()}`);
console.log(`Code now    : ${totpNow(secret, now)}   (valid ~${30 - (Math.floor(now / 1000) % 30)} s more)`);
console.log("Must match Google Authenticator. If not: delete the entry in the app and add the key again (Enter a setup key → the ADMIN_TOTP_SECRET value, Time based).");
