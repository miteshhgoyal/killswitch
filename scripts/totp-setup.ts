/**
 * Creates a new Google Authenticator secret for the Kill Switch.
 *   pnpm killswitch:totp-setup                    # new secret
 *   pnpm killswitch:totp-setup you@company.com    # label shown in the app
 * Prints the secret once. Nothing is written anywhere: put it in .env yourself.
 */
import { generateTotpSecret, otpauthUri, totpNow } from "../lib/totp";

const account = process.argv[2] || "admin";
const secret = generateTotpSecret();
const uri = otpauthUri({ secret, account, issuer: "OSA Kill Switch" });
const grouped = secret.match(/.{1,4}/g)!.join(" ");

console.log(`
Google Authenticator setup for the Kill Switch
==============================================

1. Add this line to .env on the server (and to your host's env settings), then restart the app:

   ADMIN_TOTP_SECRET=${secret}

2. In Google Authenticator: tap "+" → "Enter a setup key"
     Account name : OSA Kill Switch (${account})
     Your key     : ${grouped}
     Type of key  : Time based

   (Or paste this into any QR generator you trust, offline, and scan it:
    ${uri} )

3. Check: the app should now show ${totpNow(secret)} (changes every 30 s).

4. Open /admin/killswitch → "Google Authenticator protection" and turn the switches on.

Keep the secret private. Anyone with it can generate codes.
`);
