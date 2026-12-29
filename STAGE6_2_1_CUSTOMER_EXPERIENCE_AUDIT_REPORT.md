# AVELON — Stage 6.2.1 Customer Experience Audit Report

## What Was Inspected
- `src/App.tsx`, `src/main.tsx`, `src/index.css`
- `src/components/ProfileView.tsx`, `src/components/HelpCenterView.tsx`, `src/components/ServiceRequestPage.tsx`, `src/components/ApplicationsView.tsx`
- `server/routes/index.ts`, `server/controllers/authController.ts`, `server/services/authService.ts`, `server/config/env.ts`
- All Stage 6.2 reports (`STAGE6_2_*.md`)

## What Was Already Working
- Simplified 6-step customer service request flow (`Service → Option → Basic details → Documents now or later → Pay Now or Consult First → Submit`).
- Bilingual EN/HI support across core customer UI and Help Center FAQs.
- Role-scoped session isolation, MPIN lock overlay, offline indicator, and clean `₹0` option bypass.
- Manual **Avelon Services** WhatsApp Business / phone opt-in follow-up consent model (zero WhatsApp API integration).

## What Was Defective / Missing
1. **P1 — Profile persistence gap:** Profile edits saved only to local state / client Firestore sync without a backend-authoritative `PATCH /api/auth/profile` endpoint; email was editable in the UI despite being an identity field.
2. **P2 — Logged-out support discoverability:** `HelpCenterView.tsx` had no config-driven contact block explaining how to reach **Avelon Services** or displaying legitimately configured public email/phone/hours without placeholders.
3. **P2 — Global render error recovery:** No React `ErrorBoundary` wrapped the root application tree.
4. **P2 — Mobile FAQ empty state & ticket reply controls:** No clear-search empty state on FAQ filtering; horizontal reply input + button layout could feel cramped at `320px`; root stylesheet lacked explicit `overflow-x: clip`.

## What Was Changed
- Added `GET /api/auth/profile` and `PATCH /api/auth/profile` with strict allowlist, protected-field rejection, validation, masked phone storage, audit logging, and rollback-safe persistence.
- Added `GET /api/support/config` reading validated optional `SUPPORT_*` env vars (never fabricating contact info) and wired a public **How to Reach Avelon Services** card in `HelpCenterView.tsx`.
- Added global `src/components/ErrorBoundary.tsx` wrapping `src/main.tsx`.
- Applied mobile-first `overflow-x: clip`, stacked 320px ticket reply controls, and FAQ empty state with Clear Search.

## Files Changed
- `server/types/index.ts`, `server/config/env.ts`, `server/services/authService.ts`, `server/controllers/authController.ts`, `server/routes/index.ts`, `.env.example`
- `src/types/avelon.ts`, `src/utils/authApi.ts`, `src/components/ErrorBoundary.tsx`, `src/main.tsx`, `src/index.css`, `src/App.tsx`, `src/components/ProfileView.tsx`, `src/components/HelpCenterView.tsx`
- `server/tests/stage6-2-1-validation.test.ts`

## Tests Performed / Passed / Failed / Blocked
- Performed & Passed: `stage6-2-1-validation.test.ts` (8/8), all 14 regression suites (166 assertions), `tsc --noEmit` (exit 0), Vite build (`compile_applet`), `npx eslint firestore.rules` (exit 0).
- Failed: 0.
- Blocked: Live browser click/screenshot QA, Firestore Emulator (`NO_JAVA`), live Cloud IAM/Storage, `identitytoolkit.googleapis.com`, `RESEND_API_KEY` / `EMAIL_FROM`.

## Remaining Risks & Evidence
- Interactive visual verification on real Android devices remains pending prior to pilot launch.
- Evidence: direct source inspection + `stage6-2-1-validation.test.ts` runtime output (8/8 PASS).
