/**
 * Shows the Google Authenticator QR code for the ADMIN_TOTP_SECRET already in .env
 * (re-add the same key on a phone; does NOT create a new secret).
 *   pnpm killswitch:totp-qr
 *   pnpm killswitch:totp-qr you@company.com    # label shown in the app
 */
import { qrToTerminal } from "../lib/qr";
import { isValidTotpSecret, normalizeTotpSecret, otpauthUri, totpNow } from "../lib/totp";

const raw = process.env.ADMIN_TOTP_SECRET?.trim();
if (!raw || !isValidTotpSecret(raw)) {
  console.error("ADMIN_TOTP_SECRET is missing or invalid in .env (create one with pnpm killswitch:totp-setup)");
  process.exit(1);
}
const secret = normalizeTotpSecret(raw);
const account = process.argv[2] || "admin";
console.log("\nGoogle Authenticator → \"+\" → \"Scan a QR code\" (delete any old \"OSA Kill Switch\" entry first):\n");
console.log(qrToTerminal(otpauthUri({ secret, account, issuer: "OSA Kill Switch" })));
console.log(`\nAfter scanning, the app should show ${totpNow(secret)} right now (changes every 30 s).\n`);
