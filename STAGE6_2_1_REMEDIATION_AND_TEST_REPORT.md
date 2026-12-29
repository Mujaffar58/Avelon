# AVELON — Stage 6.2.1 Remediation and Test Report

## What Was Inspected & Changed

| # | Priority | Defect / Gap | Remediation | Files Changed |
|---|---|---|---|---|
| 1 | **P1** | No backend-authoritative profile persistence | Added `GET/PATCH /api/auth/profile` with allowlist, protected-field rejection (`400`), masked phone storage, audit logging (`profile_updated`), and rollback-safe persistence (`503` on write error). Wired `ProfileView.tsx` + `App.tsx` to update state only on confirmed server success and made email `readOnly`. | `server/types/index.ts`, `server/services/authService.ts`, `server/controllers/authController.ts`, `server/routes/index.ts`, `src/types/avelon.ts`, `src/utils/authApi.ts`, `src/components/ProfileView.tsx`, `src/App.tsx` |
| 2 | **P2** | Logged-out support contact discoverability | Added `GET /api/support/config` reading validated optional `SUPPORT_*` env vars (no fabricated contacts, filters `example.com` / invalid phones) + public **How to Reach Avelon Services** card in `HelpCenterView.tsx`. | `server/config/env.ts`, `.env.example`, `server/controllers/authController.ts`, `server/routes/index.ts`, `src/utils/authApi.ts`, `src/components/HelpCenterView.tsx` |
| 3 | **P2** | Missing global React ErrorBoundary | Created safe `ErrorBoundary.tsx` (Retry + Reload, no stack trace/PII) and wrapped app root in `src/main.tsx`. | `src/components/ErrorBoundary.tsx`, `src/main.tsx` |
| 4 | **P2/P3** | Mobile UX polish (320px Android safety) | Added `html, body { overflow-x: clip; max-width: 100vw; }`, stacked ticket reply input/button on mobile (`flex-col sm:flex-row`), and added FAQ Clear Search empty state. | `src/index.css`, `src/components/HelpCenterView.tsx` |

## Tests Actually Executed

| Suite / Check | Result | Notes |
|---|---|---|
| `server/tests/stage6-2-1-validation.test.ts` | **PASS (8/8)** | New Stage 6.2.1 suite incl. real `chmod 0o555` EACCES rollback |
| `server/tests/stage6-2-validation.test.ts` | **PASS (9/9)** | Stage 6.2 vault/MIME/partner/consent/payout fixes |
| `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts` | **PASS (8/8)** | Sentinel durability |
| `server/tests/stage6-1-2-1-1-missing-journal.test.ts` | **PASS (8/8)** | Missing-journal fail-closed auth |
| `server/tests/stage6-1-2-1-global-revocation.test.ts` | **PASS (10/10)** | Cross-instance revocation |
| `server/tests/stage6-1-2-remediation.test.ts` | **PASS (8/8)** | Consent & password recovery |
| `server/tests/stage6-1-1-remediation.test.ts` | **PASS (13/13)** | Security/privacy/lifecycle |
| `server/tests/stage6-1-remediation.test.ts` | **PASS (15/15)** | Stage 6.1 remediation |
| `server/tests/stage6-e2e-validation.test.ts` | **PASS (26/26)** | Stage 6 E2E workflows |
| `server/tests/stage5-2-1-webhook-integrity.test.ts` | **PASS (10/10)** | Webhook integrity |
| `server/tests/stage5-2-payment-integrity.test.ts` | **PASS (7/7)** | Payment integrity |
| `server/tests/stage5-1-integrity.test.ts` | **PASS (8/8)** | Stage 5.1 integrity |
| `server/tests/stage5-remediation.test.ts` | **PASS (15/15)** | Stage 5 remediation |
| `server/tests/stage3-security.test.ts` | **PASS (16/16 + restarts)** | Core security & restart checks |
| `server/tests/stage3-1-persistence.test.ts` | **PASS (13/13)** | Journal & contract driver |
| `tsc --noEmit` (`lint_applet`) | **PASS (exit 0)** | Zero TypeScript errors |
| Production build (`compile_applet`) | **PASS** | Vite bundle generated cleanly |
| `npx eslint firestore.rules` | **PASS (exit 0)** | Zero Firestore rules lint errors |

**Total Automated Test Suites:** **15/15 passed (174 assertions), 0 failed.**

## Blocked / Not Executed
- Git commit/push: **Not available in this container** (no `.git` directory present in workspace; user can sync changes to GitHub via AI Studio's GitHub panel).
- Firestore Emulator (`NO_JAVA`), live Cloud Firestore/Storage IAM checks, `identitytoolkit.googleapis.com` (disabled), `RESEND_API_KEY` / `EMAIL_FROM` (unconfigured), live Razorpay (intentionally disabled), and interactive real-device browser/screenshot testing.

## Remaining Risks & Evidence
- See `STAGE6_2_1_FINAL_READINESS_REPORT.md` for pilot-readiness conditions.
- Evidence: Exact runtime output from all 15 suites, `tsc --noEmit`, Vite build, and ESLint.
