# AVELON — Stage 6.3.1 Performance, Pagination & Production Startup Report

- **Base Commit Reference**: `2e44dc5bbee0325a346ff6922954ab4a128fa711` (`NO_DOT_GIT` inside build container)
- **Scope**: `SCALE-01`, `PERF-01`, `OPS-03`

---

## SCALE-01 — Server-Side Pagination

- **Severity**: MEDIUM–HIGH
- **Root Cause**: Operational listing endpoints (`handleAdminListApplications`, `handlePartnerListApplications`, `handleMyApplications`, `handlePartnerPayouts`, `handleAdminListTickets`) returned unbounded arrays without validated pagination metadata or consistent tie-breaking sort order.
- **Implementation**:
  - Reused existing `paginateRecords()` (`server/repositories/persistence.ts`, default `limit=50`, bounded `1..200`, `offset >= 0`) with deterministic descending tie-breaking (`createdAtMs DESC, id DESC` or `updatedAtMs DESC, id DESC`).
  - Preserved all existing top-level response keys (`applications`, `rows`, `tickets`, `counts`, `payments`) and added `pagination: { total, limit, offset, hasMore, nextOffset }` plus top-level `total`, `hasMore`, and `nextOffset`.
  - Added optional server-side filters (`status`, `paymentStatus`, `payoutStatus`, `refundStatus`, `search`) across admin/partner/payout/ticket/payment ledger routes.
- **Test Evidence (Executed)**:
  - `server/tests/stage6-3-1-remediation.test.ts` — `[SCALE-01] Server-side pagination returns exact slices with no duplicates/missing rows across apps, payouts, tickets, and payment ledger`: **PASS**.
- **Remaining Limitations**: Pagination currently operates over the hydrated in-memory store in `local_journal` mode; for multi-million-row Firestore production scale, cursor-based Firestore queries with composite indexes will be needed in a future scaling phase.

---

## PERF-01 — PWA Caching Optimization

- **Severity**: MEDIUM
- **Root Cause**: Workbox `globPatterns` precached admin-only route chunks (`AdminAnalyticsPanel`, `AdminCatalogueManager`, `AdminQueueView`, `AdminWorkflowManager`) and heavy PDF/canvas/report bundles (`jspdf`, `html2canvas`, `purify`, `recharts`) into every customer's mobile install.
- **Implementation**:
  - Expanded `workbox.globIgnores` in `vite.config.ts` to exclude:
    - `**/AdminAnalyticsPanel-*.js`
    - `**/AdminCatalogueManager-*.js`
    - `**/AdminQueueView-*.js`
    - `**/AdminWorkflowManager-*.js`
    - `**/CaseInspectorDrawer-*.js`
    - `**/ColorStudioView-*.js`
    - `**/jspdf*.js`
    - `**/html2canvas*.js`
    - `**/purify*.js`
    - `**/recharts*.js`
  - Preserved `registerType: 'autoUpdate'`, `/api/.*` as `NetworkOnly`, `navigateFallbackDenylist: [/^\/api\//, /^\/admin(\/|$)/]`, and public offline-safe icons/fonts.
- **Build Artifact Evidence (Executed)**:
  - Inspected generated `dist/sw.js` (2.5 KB) after `npm run build`.
  - Confirmed **NONE** of the excluded admin/PDF/canvas/purify chunks appear in `precacheAndRoute(...)`.
  - Measured excluded chunk sizes in `dist/assets`:
    - `AdminAnalyticsPanel-DYB42lVS.js` (415 KB)
    - `jspdf.es.min-CSyhSlzc.js` (389 KB)
    - `html2canvas-DmgZqJYl.js` (194 KB)
    - `AdminCatalogueManager-HIPkfJo6.js` (106 KB)
    - `AdminQueueView-CARygbMl.js` (40 KB)
    - `purify.es-tjoRqKlB.js` (32 KB)
    - `AdminWorkflowManager-DAyLGikI.js` (24 KB)
    - **Total removed from customer precache: ~1,200 KB (~1.2 MB)**.
  - Verified `/api/.*` remains `NetworkOnly`.
- **Remaining Limitations**: `PartnerDeskView-BDwmp8rd.js` (12 KB) remains precached for mobile partners; no real-device Lighthouse/throttled-4G mobile browser harness is available inside this container.

---

## OPS-03 — Production Build & Startup Preparation

- **Severity**: MEDIUM
- **Root Cause**: `package.json` previously ran `"start": "NODE_ENV=production tsx server.ts"` using the dev TypeScript runner in production, and startup validated only `VAULT_ENCRYPTION_KEY` without checking `PORT`, `PERSISTENCE_BACKEND`, or mismatched/live Razorpay credentials.
- **Implementation**:
  - Added `validateStartupEnvironment()` in `server/config/env.ts` and invoked it at boot inside `startServer()` in `server.ts`.
  - Validates `PORT` (integer 1–65535), `PERSISTENCE_BACKEND` (`local_journal` | `firestore`), blocks `rzp_live_*` unless `RAZORPAY_ALLOW_LIVE=true`, rejects half-configured Razorpay keys, requires `VAULT_ENCRYPTION_KEY` (>=16 chars, recommends 32+) in production, and logs non-fatal warnings when `APP_URL` or Razorpay TEST creds are absent.
  - Updated `package.json`:
    - `"build:server": "esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-server/server.js"`
    - `"build": "vite build && npm run build:server"`
    - `"start": "NODE_ENV=production node dist-server/server.js"`
    - Preserved `"dev": "tsx server.ts"` untouched.
- **Documented Build / Start Commands**:
  - Development: `npm run dev`
  - Full production build: `npm run build`
  - Server-only build: `npm run build:server`
  - Production start: `npm start` (requires `VAULT_ENCRYPTION_KEY` >= 16 chars; 32+ recommended)
- **Test Evidence (Executed)**:
  - `npm run build` (`compile_applet`): **PASS** (`dist-server/server.js` 519 KB, `dist/sw.js` 2.5 KB).
  - `node --check dist-server/server.js`: **PASS** (exit `0`).
  - `NODE_ENV=production node dist-server/server.js` (missing `VAULT_ENCRYPTION_KEY`): safely logged Razorpay warning and exited with descriptive `Startup aborted due to invalid configuration` error.
  - `server/tests/stage6-3-1-remediation.test.ts` — `[OPS-03]`: **PASS**.
- **Remaining Limitations**: Production deployment was intentionally NOT executed. External production secrets (`VAULT_ENCRYPTION_KEY`, `APP_URL`, Razorpay TEST keys, Firestore/Storage service IAM, `RESEND_API_KEY`) must be configured before live staging deployment.
