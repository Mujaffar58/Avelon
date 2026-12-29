# AVELON — Stage 6.2.1 Mobile UX Report

## What Was Inspected
- `src/index.css` viewport overflow handling, `index.html` viewport & PWA meta tags.
- `src/components/HelpCenterView.tsx`, `src/components/ProfileView.tsx`, `src/components/ErrorBoundary.tsx`.
- Production bundle sizes in `dist/assets/` after Vite build.

## What Was Already Working
- `viewport-fit=cover`, responsive Tailwind breakpoints (`sm:`, `lg:`), `min-h-[34px..42px]` touch targets, `overflow-x-auto` table wrappers for Admin/Partner ledgers, `OfflineIndicator`, and PWA service worker (`virtual:pwa-register`).
- `AdminQueueView` lazy-loads `AdminAnalyticsPanel` (70 KB vs 1.2 MB before Stage 6.2), `AdminCatalogueManager` (180 KB), and `AdminWorkflowManager` (39 KB).
- Simple customer service request model preserved without extra mandatory fields.

## What Was Defective / Changed
- **Root horizontal overflow guard (`src/index.css`):** Added `html, body { overflow-x: clip; max-width: 100vw; }` (preserves sticky positioning while preventing accidental horizontal scroll at 320px–430px Android widths).
- **Ticket reply controls (`src/components/HelpCenterView.tsx`):** Stacked reply input and Reply button vertically on narrow screens (`flex-col sm:flex-row`, `min-w-0`, `min-h-[38px]`) so touch targets remain comfortable at `320px`.
- **FAQ empty state (`src/components/HelpCenterView.tsx`):** Added friendly "No matching FAQ items" state with a Clear Search button and reduced right padding on mobile (`pr-2 sm:pr-6`).
- **Support contact card (`src/components/HelpCenterView.tsx`):** Added `break-all` on configured `mailto:` email links so long emails never push past 320px screen width.
- **Global ErrorBoundary (`src/components/ErrorBoundary.tsx`):** Added mobile-friendly recovery screen with `min-h-[42px]` stacked Retry / Reload buttons.

## Bundle Sizes & Operational Cost Drivers (`dist/assets/`)
- Largest chunks: `firebase-vendor` (1.4 MB), `AdminAnalyticsPanel` (1.1 MB, lazy), `index` (694 KB), `jspdf.es.min` (619 KB), `react-vendor` (550 KB), `ui-motion` (519 KB), `index.es` (340 KB), `html2canvas` (325 KB), `AdminCatalogueManager` (180 KB), `index.css` (137 KB), `catalogue-data` (81 KB), `AdminQueueView` (70 KB), `CaseInspectorDrawer` (61 KB).
- Cost drivers (reported honestly — **not** zero running cost): Cloud Run hosting, Firestore reads/writes/storage, Firebase Storage encrypted vault blobs, outbound transactional email (when `RESEND_API_KEY` is added), and Razorpay transaction fees (once live payments are enabled). No paid Redis/queues/extra DBs were introduced.

## Files Changed
- `src/index.css`, `src/components/HelpCenterView.tsx`, `src/components/ProfileView.tsx`, `src/components/ErrorBoundary.tsx`, `src/main.tsx`.

## Tests Performed / Passed / Failed / Blocked
- Production build (`compile_applet`): PASS.
- TypeScript typecheck (`tsc --noEmit`): PASS.
- Blocked / Not Executed: Physical Android / real-browser viewport screenshot testing at 320px/360px/375px/390px/412px/430px/tablet/desktop (this headless container has no interactive device browser).

## Remaining Risks & Evidence
- Recommend manual visual check on 320px and 360px Android Chrome (especially virtual keyboard scrolling on long request forms) prior to controlled pilot.
- Evidence: CSS/JSX source inspection + Vite build output.
