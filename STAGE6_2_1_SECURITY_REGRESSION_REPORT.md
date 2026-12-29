# AVELON — Stage 6.2.1 Security Regression Report

## What Was Inspected
- New backend profile endpoint (`GET/PATCH /api/auth/profile`), new public support config endpoint (`GET /api/support/config`), global `ErrorBoundary`, and full regression suite covering Stages 3 through 6.2.

## Safeguards Verified
- **Profile Mass-Assignment Protection:** Explicit allowlist (`fullName`, `phone`, `city`, `state`, `language`); protected fields (`role`, `isAdmin`, `status`, `email`, `id`, `userId`, `passwordHash`, `mpinHash`, `authSecurityVersion`, `consent`, `partnerDetails`) and unknown keys return HTTP `400`.
- **Masked Phone Storage:** Profile phone updates are masked via `maskPhone()` before persisting; raw digits never appear in API responses or audit logs (`profile_updated`).
- **Fail-Closed Persistence Rollback:** Real POSIX read-only directory failure (`chmod 0o555` → `EACCES`) on `PATCH /api/auth/profile` returns HTTP `503` and cleanly rolls back in-memory state.
- **Public Support Config Safety:** Returns only validated, non-placeholder `SUPPORT_*` env values; never leaks secrets or invents contact details.
- **ErrorBoundary Safety:** Logs only `error.name`; displays zero stack traces, internal paths, or PII.
- **Prior Stage Regressions:** All 14 prior suites (global revocation, sentinel durability, missing-journal fail-closed auth, payment/webhook/refund integrity, vault encryption/linking/deletion, RBAC, consent/reveal audit, and Firestore rules ESLint) passed with 0 failures.

## Files Changed
- `server/types/index.ts`, `server/config/env.ts`, `server/services/authService.ts`, `server/controllers/authController.ts`, `server/routes/index.ts`, `src/components/ErrorBoundary.tsx`.

## Tests Performed / Passed / Failed / Blocked
- Passed: **15/15 automated suites (174 assertions)**, `tsc --noEmit` (exit 0), `compile_applet`, `npx eslint firestore.rules` (exit 0).
- Failed: 0.
- Blocked: Firestore Emulator (`NO_JAVA`), live Cloud Firestore / Firebase Storage IAM policy checks, `identitytoolkit.googleapis.com` (disabled on Cloud project `1032735340555`), outbound email provider (`RESEND_API_KEY` unconfigured), live Razorpay (intentionally disabled).

## Remaining Risks & Evidence
- Infrastructure-dependent cloud checks are explicitly marked **BLOCKED** (never passed).
- Evidence: Sequential execution logs across all 15 suites + `eslint firestore.rules`.
