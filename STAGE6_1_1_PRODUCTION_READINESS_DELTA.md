# AVELON — Stage 6.1.1 Production Readiness Delta

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Comparison**: Stage 6.1 Baseline → Stage 6.1.1 Remediated State

---

## Readiness Delta Summary

| Area | Stage 6.1 Status | Stage 6.1.1 Status | Delta |
| --- | --- | --- | --- |
| Firebase Account Deletion Enforcement | Bypassable via `synthesizeFirebaseUser()` & detached object mutation | Durable `accountRestrictions` store, cold-instance Firestore authoritative read, fail-closed `503` on read outage, rollback on write failure | **Fixed (Code & Tests)**; upstream `identitytoolkit` refresh-token revocation remains `BLOCKED` |
| Support Ticket Internal Notes Privacy | Exposed via parent `tickets/{ticketId}` `messages[]` & permissive client rules | Stripped into `tickets/{ticketId}/internalNotes` subcollection; strictly backend-only `allow read, write: if false;` on `/tickets`, `/messages`, `/internalNotes`; deprecated client helpers throw | **Fixed (Code & Rules Static Lint)**; emulator runtime test remains `BLOCKED` |
| Customer Contact Consent Governance | Admin bypass allowed; unvalidated `granted`; no history | Strictly owning customer only (`app.ownerId === req.user.id`); strict boolean validation; append-only `contactConsentHistory` (max 100); not client-writable | **Fixed (Code & Tests)** |
| Password Recovery Security & Honesty | In-memory tokens; fake `'queued'` status; unconfigured email-enumeration leak | Durable SHA-256 hashed single-use tokens; real Resend adapter; honest `provider_unavailable` / `delivery_failed` / `sent` statuses; non-enumerating before lookup; `5 req / 15m / IP` rate limit; delivery-failure revocation | **Fixed (Code & Tests)**; live email delivery remains `BLOCKED` pending `RESEND_API_KEY` & `EMAIL_FROM` |
| Admin Queue / Ops Write Authority | Editable Firestore-only fallbacks when `!hasServerAdminSession` | Backend-only enforcement across Admin Queue, Case Inspector, Admin Analytics, Admin Support, and Help Center with clear session-required UI | **Fixed (Code & Tests)** |
| Automated Regression Coverage | 8 suites (pre-6.1.1) | **9/9 suites passing**, `tsc --noEmit` passing, Vite build passing, `eslint firestore.rules` passing | **Improved** |
| Service Catalogue Integrity | 31 categories / 31 services / 157 active options | 31 categories / 31 services / 157 active options (strict `.active === true` check) | **Preserved** |

---

## Remaining Production Blockers (Not Resolved in Sandbox)

1. **Firestore Rules Emulator Verification (`BLOCKED`)**: No Java runtime (`NO_JAVA`) in sandbox. Run `firebase emulators:exec --only firestore` in CI or a developer machine with Java installed before production release.
2. **Live Transactional Email Delivery (`BLOCKED`)**: `RESEND_API_KEY` and `EMAIL_FROM` are not configured in this environment. Must be provisioned in runtime secrets and verified with an end-to-end inbox test before enabling customer password reset in production.
3. **Firebase Refresh-Token Revocation API (`BLOCKED`)**: `identitytoolkit.googleapis.com` is disabled on Cloud project `1032735340555`. While server-side `accountRestrictions` blocks backend API access immediately, enabling the API is required to revoke Firebase ID/refresh tokens directly at the identity provider layer.
4. **Live Cloud Firestore & Cloud Storage IAM Verification (`BLOCKED`)**: Sandbox lacks live IAM credentials to execute end-to-end reads/writes against `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc` and `profound-robot-h5zxv.firebasestorage.app`.
5. **Live Razorpay Production Payments (`NOT TESTED`)**: Intentionally disabled per scope boundaries.

---

## Acceptance Decision

**Decision**: **`ACCEPTED FOR DEVELOPMENT/TESTING` (NOT YET CLEARED FOR PRODUCTION)**

All code-level critical, high, and medium/high findings from the independent Stage 6.1 source audit (6.1.1-A through 6.1.1-E plus the unconfigured email-enumeration leak) are remediated and pass all local automated tests, TypeScript checks, Vite production build, and static rules linting. Production cutover remains gated on clearing the four `BLOCKED` external infrastructure checks listed above and formally approving live Razorpay activation separately.
