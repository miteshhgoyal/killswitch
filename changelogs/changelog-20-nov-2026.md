# Simple Admin — Lead Capture Conversion Changelog
**Date**: 20 November 2026  
**Status**: Completed & Verified  

---

## 1. Executive Summary
The legacy multi-partner course landing page system was completely transformed into a single-purpose, high-converting Lead Capture application for **Simple Admin** (`simpleadmin.com`).

All legacy partner models, page-builders, dynamic multi-tenant routes, and dead dependencies were permanently removed. The database was purged and locked to **strictly one collection: `leads`**.

---

## 2. Phase 1 & 2: Audit and Cleanup

### Deleted Dead Dependencies:
- `cloudinary`

### Retained & Modernized Core Dependencies:
- `next` (16.4.3 Turbopack)
- `react` / `react-dom` (19.3.0)
- `mongoose` (9.11.3)
- `zod` (4.6.7)
- `jose` (6.2.13)
- `lucide-react`
- `tailwindcss` (v4)

### Added Targeted Production Dependencies:
- `exceljs` (^4.4.0) — for high-performance Excel XLSX binary exports.
- `libphonenumber-js` (^1.13.17) — for strict E.164 phone validation and normalization (+91 10-digit check starting 6-9).
- `recharts` (^3.11.0) — for interactive admin analytics visualizations.

### Deleted Files & Folders:
- **Models**: `lib/models/AdminUser.ts`, `Partner.ts`, `RateLimit.ts`, `SiteSettings.ts`
- **Validation**: `lib/validation/partner.ts`, `settings.ts`, `defaults.ts`, `automations.ts`, `upload.ts`, `brand.ts`
- **Page Builder**: `lib/page-builder/`
- **Components**: `components/landing/sections/`, `motion/`, `dev/`, `LandingPage.tsx`, `registry.tsx`, `TradingVisuals.tsx`, `page-context.ts`, `components/admin/FormField.tsx`, `DataTable.tsx`, `components/ui/icons.tsx`
- **Routes**: `app/[slug]/`, `app/dev/`, `app/admin/partners/`, `app/admin/performance/`, `app/admin/settings/`, `app/api/admin/partners/`, `app/api/admin/performance/`, `app/api/admin/settings/`, `app/api/admin/upload/`, `app/api/admin/change-password/`
- **Docs & Assets**: `docs/`, `changelogs/` (legacy), `assets/`, `public/assets/`, `public/tp-logo-*.png`
- **Legacy MongoDB Collections**: Dropped `sitesettings`, `partners`, and any leftover tables.

---

## 3. Phase 3: Build Implementation

### 3.1 Design System & Typography
- Defined tokens in `app/globals.css` with `@theme`:
  - Primary Royal Blue: `#2350E0`
  - Dark Cinematic Canvas: `#090D15`
  - Clean Light Trust Strip: `#FFFFFF`
  - Font Heading: Manrope / Plus Jakarta Sans
  - Font Body: DM Sans
- British spelling applied across all copy ("programme", "customised").
- Created SVG vector and fallback logo in `public/brand/` and `components/brand/Logo.tsx`.

### 3.2 Single-Collection MongoDB Database (`leads`)
- Created `lib/models/Lead.ts` with compound indexes:
  - `{ phone: 1, createdAt: -1 }`
  - `{ email: 1, createdAt: -1 }`
  - `{ "meta.eventId": 1 }`
  - `{ source: 1, createdAt: -1 }`
  - `{ status: 1, createdAt: -1 }`
- Captures full demographic, geographic, attribution, and CAPI metadata.

### 3.3 Public High-Converting Landing Page (`/`)
- Single-page conversion funnel with dark cinematic hero + sticky desktop lead capture form.
- Shared Zod schema (`lib/validation/lead.ts`) enforcing:
  - Age: locked integer **16 to 80**.
  - Phone: `libphonenumber-js` E.164 normalization (+91 Indian numbers must be 10 digits starting with 6, 7, 8, or 9).
  - Central enums for Occupation, Capital, and Experience.
- Automatic query parsing (`?online`, `?offline`, `?bootcamp`, case-insensitive, key-only or alias) persisted in `sessionStorage`.
- Honeypot anti-bot trap (`website` field) returning fake success without database write or Meta dispatch.
- Client-side deduplication prevention with immediate visual feedback.

### 3.4 First-Touch Deduplication Engine (24-Hour Window)
- Checks matching phone OR email within 24 hours.
- If duplicate is detected:
  - Does NOT create a duplicate lead.
  - Does NOT dispatch a duplicate Meta Pixel or CAPI event.
  - Increments `duplicateCount` by 1.
  - Sets `lastSubmittedAt: new Date()`.
  - Sets `lastTracking: currentTracking`.
  - Preserves original `source` and profile fields (first touch wins).
  - Returns `{ ok: true, duplicate: true }`.

### 3.5 Meta Conversions API (CAPI) & Pixel Integration
- Deduplication: Shared UUID `event_id` between client `fbq('track', 'Lead')` and server CAPI.
- SHA-256 PII normalizer (`lib/meta/hash.ts`) for `em`, `ph`, `ct`, `fn`.
- `action_source: "website"` and `event_source_url` ensures attribution remains under standard website lead conversion billing.
- First-party cookie capture for `_fbp` and `_fbc`.
- Non-blocking background dispatch using Next.js `after()`.
- Resilient client with 3-attempt exponential backoff and 5-second timeout.

### 3.6 In-Memory Rate Limiting
- `lib/rate-limit.ts`: Sliding-window timestamp store.
- Limits submission attempts to 5 per 10 minutes per IP and per phone/email hash.
- Zero MongoDB overhead (preserves the single-collection rule).

### 3.7 Admin Portal (`/admin` & `/admin/leads`)
- Env-based authentication (`ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`).
- Scrypt constant-time credential verification (`verifyCredentials`) with dummy hash fallback.
- Signed JWT HTTP-only cookie (`osa_admin`) with 12h validity.
- Next.js 16 Edge Proxy (`proxy.ts`) enforcing CSP (allowing Meta Pixel), HSTS, and route guards.
- Server-side paginated leads table with full-text search, multi-select filters, quick status update, CRM notes autosave, and lead detail drawer.
- Manual CAPI resend button (`/api/admin/leads/:id/resend-meta`) reusing original `eventId`.
- High-performance streaming exports:
  - CSV export with UTF-8 BOM (`\uFEFF`) and CSV formula injection prevention.
  - Excel (.xlsx) export via ExcelJS with styled headers and frozen panes.
- Analytics dashboard (`/admin`):
  - Server-side `$facet` aggregation (`/api/admin/stats`).
  - Interactive Recharts daily trends line chart.
  - Breakdown by source, status funnel, age buckets, occupation, experience, and cross-tab tables.

### 3.8 Developer Tooling
- `scripts/hash-password.ts`: Generates scrypt password hashes.
- `scripts/seed-demo-leads.ts`: Generates ~300 realistic leads across 60 days, with `--purge` flag.
- `scripts/verify-all.ts`: Full automated acceptance verification suite.

---

## 4. Phase 4: Acceptance Verification Results
Executed automated test suite (`pnpm verify`) with **65 passed assertions and 0 failures**:

1. **Criterion 1 (Valid Lead)**: HTTP 201, E.164 phone normalization (`+91`), tracking persisted, `meta.eventId` recorded.
2. **Criterion 2 (Validation & Bot Guard)**: Age 15 & 85 rejected (400), invalid phone rejected (400), honeypot trap returns 200 without DB write.
3. **Criterion 3 (Source Query Parser)**: `?online`, `?offline`, `?bootcamp`, case-insensitivity, aliases, and fallbacks all correctly resolved.
4. **Criterion 4 (24h Deduplication)**: Duplicate lead merged into existing doc, `duplicateCount: 1`, `lastTracking` updated, original source preserved, no second Meta event.
5. **Criterion 5 (Rate Limiter)**: 6th request within 10 minutes rejected with HTTP 429 and `retryAfter`.
6. **Criterion 6 (Meta Deduplication & Hashing)**: Email, phone, and city correctly SHA-256 hashed. Shared `eventId` verified.
7. **Criterion 7 (Admin Auth)**: Constant-time scrypt validation, invalid passwords/emails rejected.
8. **Criterion 8 (Admin APIs & Exports)**: Paginated search & filtering, status patch, notes patch, manual CAPI resend, UTF-8 BOM CSV, valid XLSX binary, and `$facet` stats.
9. **Criterion 9 (Single-Collection Constraint)**: Verified MongoDB contains **EXCLUSIVELY ONE** collection: `leads`.
10. **Criterion 10 (Build & Hygiene)**: `pnpm typecheck`, `pnpm lint`, and `pnpm build` passed with zero errors.
