# AVELON — Stage 6.3 Performance & Mobile UX Report

**Stage:** 6.3 — Build Artifact, Caching, Scalability & Mobile UX Audit

---

## 1. Bundle Size & Build Artifact Breakdown (`dist/assets/`)

Measured directly from production `vite build` output (`6.1 MB` total assets):

| Asset Chunk | Size | Notes |
|---|---|---|
| `firebase-vendor-BVOym8wK.js` | **1.4 MB** | Firebase client SDK vendor bundle |
| `AdminAnalyticsPanel-31eKAOC9.js` | **1.1 MB** | Lazy-loaded Recharts analytics panel |
| `index-Y8uIXQ2X.js` | **714 KB** | Main application shell |
| `jspdf.es.min-Czp5liRE.js` | **619 KB** | Receipt PDF generator |
| `react-vendor-Cf7jxKrC.js` | **550 KB** | React 19 + ReactDOM |
| `ui-motion-DsOfXcPp.js` | **519 KB** | Framer Motion + Lucide icons |
| `index.es-CmcNxJlF.js` | **340 KB** | Auxiliary ES bundle |
| `html2canvas-D6mdnNQm.js` | **325 KB** | DOM-to-canvas dependency of PDF export |
| `AdminCatalogueManager-C579hieQ.js` | **180 KB** | Lazy-loaded catalogue manager |
| `index-BMv29lng.css` | **137 KB** | Tailwind CSS output |
| `PartnerDeskView-D7BjN3sr.js` | **93 KB** | Lazy-loaded Partner Desk |
| `catalogue-data-CGCeh-jw.js` | **81 KB** | Static 31/31/157 catalogue seed |
| `AdminQueueView-CVqUGCsJ.js` | **70 KB** | Lazy-loaded Admin Queue |
| `CaseInspectorDrawer-CzxONtrG.js` | **61 KB** | Case inspector drawer |
| `AdminWorkflowManager-BjyQlRjH.js` | **39 KB** | Admin workflow editor |
| `ColorStudioView-COVMUCwf.js` | **15 KB** | Theme studio (dev/non-prod only or lazy) |
| Other small runtime chunks | **<25 KB** | `rolldown-runtime`, `workbox-window`, etc. |

---

## 2. PWA & Caching Assessment (`vite.config.ts`)

- **API Privacy (`PASS`):** `/api/.*` uses **`NetworkOnly`** — private customer documents, receipts, profiles, and admin records are NEVER cached by the Service Worker.
- **Navigation Fallback (`PASS`):** Excludes `/^\/api\//` and `/^\/admin(\/|$)/`.
- **Fonts (`PASS`):** Google Fonts use `CacheFirst` with bounded entries and 1-year expiration.
- **Finding `PERF-01` (Medium, Fixed: N):** `workbox.maximumFileSizeToCacheInBytes` is set to **3 MB**, and `globPatterns` precaches `**/*.{js,css,...}`, meaning the Service Worker precaches admin-only bundles (`AdminAnalyticsPanel`, `AdminCatalogueManager`) and PDF export libraries (`jspdf`, `html2canvas`) on every customer's first mobile visit (~6.1 MB raw). Excluding admin-only and on-demand PDF chunks from precache (using `StaleWhileRevalidate` runtime caching on demand instead) would substantially speed up first-load install on 3G/4G Indian mobile connections.

---

## 3. Scalability & Runtime Packaging Findings

- **`SCALE-01` (Medium, Fixed: N):** `GET /api/admin/applications`, `GET /api/partner/applications`, `GET /api/applications/mine`, and `GET /api/partner/payouts` return unpaginated arrays. Add offset/cursor pagination before scaling past ~1,000 records.
- **`OPS-04` (Low, Fixed: N):** `package.json` uses `"start": "NODE_ENV=production tsx server.ts"`, running TypeScript via `tsx` at runtime instead of precompiled JavaScript (`esbuild`/`tsc`). Acceptable for development/pilot hosting, recommended to compile server JS before public production scale.

---

## 4. Mobile UX & Accessibility Assessment

- **Important Honesty Notice:** Interactive real-browser / physical-device viewport testing at **`320px`, `360px`, `390px`, and tablet** could **NOT** be executed inside this automated container (classified **BLOCKED — Manual Device QA Required**).
- **Source-Level Observations:**
  - Core views (`ServiceRequestPage`, `ApplicationsView`, `HelpCenterView`, `ProfileView`) use responsive Tailwind flex/grid layouts, but only **5** explicit `min-h-[44px]`/`min-w-[44px]`/`overflow-x-` guards were detected via targeted grep across those four files — recommend manual touch-target and `320px` horizontal-overflow audit on real Android/iOS browsers prior to public pilot.
  - Plain-language copy and manual `Avelon Services` support desk wording remain clear and jargon-free across customer-facing components (`HelpCenterView.tsx`, `ServiceRequestPage.tsx`).
