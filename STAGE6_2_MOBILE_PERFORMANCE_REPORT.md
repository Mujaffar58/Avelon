# AVELON — Stage 6.2 Mobile & Performance Report

## 1. Production Build Bundle Sizes (`dist/assets/`)
**Stage 6.2 Optimization Applied:** Converted `AdminAnalyticsPanel` (which bundles `recharts`) from an eager import to `React.lazy` + `<Suspense>` inside `src/components/AdminQueueView.tsx`.

| Asset | Before Stage 6.2 | After Stage 6.2 | Notes |
|---|---|---|---|
| `AdminQueueView-*.js` | **1.2 MB** | **70 KB** (-94%) | Lazy-loads Analytics, Catalogue, and Workflows |
| `AdminAnalyticsPanel-*.js` | (inlined in AdminQueueView) | **1.1 MB** (lazy chunk) | Loaded only when admin opens Analytics tab |
| `firebase-vendor-*.js` | 1.4 MB | 1.4 MB | External SDK vendor chunk |
| `index-*.js` | 609 KB | 685 KB | Main application shell |
| `jspdf.es.min-*.js` | 619 KB | 619 KB | Receipt PDF generation (on-demand) |
| `react-vendor-*.js` | 550 KB | 550 KB | React 19 + runtime |
| `ui-motion-*.js` | 518 KB | 518 KB | Framer Motion |
| `index.es-*.js` / `html2canvas-*.js` | 340 KB / 325 KB | 340 KB / 325 KB | Receipt export helpers |
| `AdminCatalogueManager-*.js` | 180 KB | 180 KB | Lazy-loaded |
| `index-*.css` | 137 KB | 137 KB | Tailwind CSS compiled bundle |
| `catalogue-data-*.js` | 81 KB | 81 KB | 31 categories / 31 services / 157 options |
| `CaseInspectorDrawer-*.js` | 61 KB | 61 KB | Shared Admin/Partner drawer |
| `AdminWorkflowManager-*.js` | 40 KB | 39 KB | Lazy-loaded |
| `PartnerDeskView-*.js` | 20 KB | 20 KB | Lazy-loaded |
| `ColorStudioView-*.js` | 15 KB | 15 KB | Lazy-loaded |

## 2. Mobile Responsiveness & PWA Assessment
- **Viewport & Meta (`index.html`):** Configured with `width=device-width, initial-scale=1.0, viewport-fit=cover`, `theme-color: #7C0B23`, `mobile-web-app-capable`, `apple-mobile-web-app-capable`, `apple-touch-icon.png` (180×180), `icon.svg`, and `favicon.ico`.
- **PWA Assets (`public/`):** Contains `pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png`, `icon.svg`, `icon-maskable.svg`, `apple-touch-icon.png`, and `favicon.ico`.
- **Service Worker (`src/main.tsx` + `vite.config.ts`):** Uses `virtual:pwa-register` (`immediate: true`, hourly online update checks, non-blocking error handler). Offline indicator (`OfflineIndicator.tsx`) is mounted globally in `src/App.tsx`.
- **Responsive Layout:** Components use Tailwind responsive breakpoints (`sm:`, `lg:`), `min-h-[34px..42px]` touch targets, `overflow-x-auto` table wrappers on Admin/Partner ledgers, and optional mobile preview frame inside `ProfileView.tsx`.
- **Google Fonts:** Loaded with `preconnect` hints in `index.html`.
- **Known Performance Follow-ups (P3):**
  - `firebase-vendor` (1.4 MB) and `AdminAnalyticsPanel` (1.1 MB) remain large individual chunks (expected for Firebase SDK and Recharts, though tree-shaking/splitting could reduce cold loads on slow 3G/4G networks).
  - Real-device mobile/browser viewport testing was **not executed** in this headless validation turn.
