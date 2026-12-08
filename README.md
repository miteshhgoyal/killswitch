# Integration Kill Switch (sales CRM)

Admin app that, in one click, **unlinks** selected inbound data flows of the sales CRM (`onestock_sales_crm`), **backs up** the data that came from them into a separate MongoDB, and **hides or deletes** it. One more click **restores**: data back, relink, automatic backfill.

Built on the existing Next.js 16 / React 19 / TypeScript / Tailwind v4 / Mongoose stack of this repo (the earlier lead-capture landing page and lead admin are retired; see `lib/retired.ts`).

* Admin UI: `/admin/killswitch` (existing email + password login).
* Docs: `docs/killswitch/` — start with `README.md` and `RUNBOOK.md`.
* CRM, Apps Script and FCL changes needed outside this repo: `docs/killswitch/handoff/`.

## Environment variables

These are the only variables the app reads (validated at startup, fail fast, values never printed). Template: `.env.example`.

| Variable | Required | Purpose |
| :--- | :--- | :--- |
| `SALES_CRM_MONGODB_URI` | Yes | Sales CRM DB (`onestock_sales_crm`). The app's own `ks_*` control collections live here too. |
| `LEADS_CAPTURE_MONGODB_URI` | Yes | `leads_capture` source DB. Read only (restore health check, optional extraction backfill). |
| `SOCIAL_LEADS_MONGODB_URI` | Yes | `onestock_ads_leads` source DB. Read only (restore backfill). |
| `BACKUP_MONGODB_URI` | Yes | Separate backup cluster. Data goes to database `killswitch_backups`. Must not be the CRM cluster (destructive jobs refuse otherwise). |
| `ADMIN_EMAIL` | Yes | Admin login email |
| `ADMIN_PASSWORD` | Yes | Admin login password |
| `SESSION_SECRET` | Yes | 32+ characters, signs the session cookie |
| `NEXT_PUBLIC_SITE_URL` | Yes | Canonical URL (same-origin checks) |
| `KILLSWITCH_ALLOW_DESTRUCTIVE` | Yes | `true` allows Mode 3 kills and restores. Keep `false` until tested. |
| `ADMIN_TOTP_SECRET` | No | Google Authenticator secret (base32). Enables the two authenticator switches (Kill / Restore) in the UI. Generate with `pnpm killswitch:totp-setup`. |

## Commands

```bash
pnpm install
pnpm dev                    # app + in-app job runner
pnpm test:killswitch        # the Kill Switch test suite (10 areas)
pnpm typecheck && pnpm lint
pnpm killswitch:worker      # standalone worker for hosts without a long-running process (--once for cron)
pnpm killswitch:totp-setup  # new Google Authenticator secret + QR code in the terminal
pnpm killswitch:totp-qr     # QR code for the secret already in .env
pnpm killswitch:totp-check  # code the server expects right now
pnpm killswitch:otp-reset   # emergency: turn both authenticator switches off (phone lost)
```

Tests run on `mongodb-memory-server` when it is installed (`pnpm add -D mongodb-memory-server`), otherwise on the in-memory MongoDB double in `tests/killswitch/support/fake-mongo.ts`. They never touch a real database (all test DB names end with `_killswitch_test`).
