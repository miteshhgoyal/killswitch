/**
 * Creates a new Google Authenticator secret for the Kill Switch and shows its QR code.
 *   pnpm killswitch:totp-setup                    # new secret
 *   pnpm killswitch:totp-setup you@company.com    # label shown in the app
 * Prints the secret once. Nothing is written anywhere: put it in .env yourself.
 * Already have a secret in .env? Use `pnpm killswitch:totp-qr` instead (running
 * this again makes a NEW secret that will not match your phone).
 */
import { qrToTerminal } from "../lib/qr";
import { generateTotpSecret, otpauthUri, totpNow } from "../lib/totp";

const account = process.argv[2] || "admin";
const secret = generateTotpSecret();
const uri = otpauthUri({ secret, account, issuer: "OSA Kill Switch" });
const grouped = secret.match(/.{1,4}/g)!.join(" ");

console.log(`
Google Authenticator setup for the Kill Switch
==============================================

1. Add this line to .env on the server (and to your host's env settings), then RESTART the app:

   ADMIN_TOTP_SECRET=${secret}

2. Google Authenticator → "+" → "Scan a QR code", and scan this:
`);
console.log(qrToTerminal(uri));
console.log(`
   Can't scan? "+" → "Enter a setup key"
     Account name : OSA Kill Switch (${account})
     Your key     : ${grouped}
     Type of key  : Time based

3. Check: the app should now show ${totpNow(secret)} (changes every 30 s).
   Later you can run \`pnpm killswitch:totp-check\` to compare.

4. Open /admin/killswitch → "Google Authenticator protection" and turn the switches on.

Keep the secret private. Anyone with it can generate codes.
`);
