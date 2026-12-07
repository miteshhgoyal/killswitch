# Changelog — Integration Kill Switch (1 Dec 2026)

## Existing files modified

| File | Change |
|---|---|
| `lib/env.ts` | Fail-fast loader for the nine allowed env vars (legacy DB var removed); no values in errors; `resetServerEnvCache()` for tests |
| `lib/db.ts` | Uses `SALES_CRM_MONGODB_URI`; `autoIndex:false`, `autoCreate:false` |
| `instrumentation.ts` | Node runtime: env validation (fail fast), `ks_*` indexes, source privilege warning, in-app job runner |
| `package.json` | Scripts: `test:killswitch`, `killswitch:worker`, `verify` (typecheck + lint + tests); removed `seed:demo`, `seed:purge`. No dependency changes |
| `README.md` | Rewritten for the Kill Switch; env table with the new names |
| `components/admin/AdminShell.tsx` | Nav: "Kill Switch" replaces Dashboard / Leads |
| `app/page.tsx` | Landing page retired → redirect to `/admin/killswitch` |
| `app/admin/page.tsx` | Dashboard retired → session check + redirect |
| `app/admin/leads/page.tsx` | Lead list retired → session check + redirect |
| `app/api/leads/route.ts` | Public lead capture retired → 410 |
| `app/api/admin/leads/route.ts` | Retired → 401 without session, else 410 |
| `app/api/admin/leads/[id]/route.ts` | Retired → 401 / 410 |
| `app/api/admin/leads/export/route.ts` | Retired → 401 / 410 |
| `app/api/admin/stats/route.ts` | Retired → 401 / 410 |
| `scripts/seed-demo-leads.ts` | Retired (exits with a message) |
| `scripts/migrate-remove-source.ts` | Retired (exits with a message) |
| `scripts/verify-all.ts` | Retired (exits with a message; use `pnpm test:killswitch`) |

Not modified: `.env.example` (as required), `.env`, `proxy.ts`, `lib/admin-auth.ts`, `investigation/*`. Legacy files left in place but unused: `lib/models/Lead.ts`, `lib/lead-query.ts`, `components/landing/*`, `lib/rate-limit.ts` (still used by `/api/config`).

## New files

* `src/lib/killswitch/` — engine: `config.ts`, `env.ts`, `context.ts`, `mongo.ts`, `links.ts`, `indexes.ts`, `audit.ts`, `pii.ts`, `hash.ts`, `dbutil.ts`, `filters/` (`types.ts`, `meta-common.ts`, `index.ts`, four `crm.*.v1.ts`), `scope.ts`, `items.ts`, `dryrun.ts`, `kill.ts`, `restore.ts`, `backfill.ts`, `tombstones.ts`, `runner.ts`, `runs.ts`, `types.ts`, `report.ts`, `route.ts`, `background.ts`, `gate.ts`, `visibility.ts`.
* `app/admin/killswitch/page.tsx`, `components/killswitch/KillSwitchConsole.tsx` — admin UI.
* `app/api/admin/killswitch/` — `status`, `runs`, `runs/[id]`, `runs/[id]/[action]` (confirm, dry-run, resume, rollback, cancel, report), `restore`, `tick`.
* `lib/retired.ts` — 410 helpers for the retired endpoints.
* `scripts/killswitch-worker.ts` — standalone worker.
* `tests/killswitch/` — 10 test files + `support/` (harness, fixtures, flows, in-memory MongoDB double).
* `docs/killswitch/` — `README.md`, `RUNBOOK.md`, `DECISIONS.md`, `CHANGELOG.md`, `MASK_COVERAGE.md`, `handoff/crm-gates.md`, `handoff/leads-apps-scripts.md`, `handoff/fcl-and-lead-osa.md`.

---

# Changelog — Google Authenticator protection (7 Dec 2026)

Two optional switches (Kill / Restore) that require a Google Authenticator (TOTP) code for protected actions. Both off by default. Kill / restore engine, runner, filters and CRM data logic are **not modified**; the check sits only at the API entry points.

## New files

| File | Purpose |
|---|---|
| `lib/totp.ts` | RFC 6238 TOTP (SHA1, 6 digits, 30 s), base32, `otpauth://` URI. Node `crypto` only, no new dependency |
| `src/lib/killswitch/otp.ts` | Switches in `ks_security`, code verification (±1 step, single use, 5 fails / 5 min lockout), audit entries, server reset |
| `app/api/admin/killswitch/security/route.ts` | `GET` switch state, `POST` change a switch (needs a code) |
| `scripts/totp-setup.ts` | `pnpm killswitch:totp-setup`: prints a new secret and setup key |
| `scripts/otp-reset.ts` | `pnpm killswitch:otp-reset`: turns both switches off from the server |
| `tests/killswitch/12-otp.test.ts` | RFC vectors, switches, gates, replay, lockout, fail-closed |

## Existing files modified

| File | Change |
|---|---|
| `lib/env.ts` | Optional `ADMIN_TOTP_SECRET` (base32, ≥ 16 chars) |
| `app/api/admin/killswitch/runs/route.ts` | Accepts `otp`; checks it before `applyKill` when the Kill switch is on |
| `app/api/admin/killswitch/restore/route.ts` | Accepts `otp`; checks it before `applyRestore` when the Restore switch is on |
| `app/api/admin/killswitch/runs/[id]/[action]/route.ts` | Accepts `otp` (only field allowed); resume / cancel by run type, rollback = Restore |
| `components/killswitch/KillSwitchConsole.tsx` | Switches card, code dialog before protected actions |
| `package.json` | Scripts `killswitch:totp-setup`, `killswitch:otp-reset`. No dependency changes |
| `.env.example`, `README.md`, `docs/killswitch/RUNBOOK.md` | Documented |
