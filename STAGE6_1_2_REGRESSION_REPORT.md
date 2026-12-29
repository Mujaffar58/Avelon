# AVELON — Stage 6.1.2 Regression Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Date**: 2026-12-29

---

## Automated Test Suite Results (10 / 10 Passing)

| # | Suite | Result | Summary |
| --- | --- | --- | --- |
| 1 | `server/tests/stage6-1-2-remediation.test.ts` | `PASS` | `8/8 passed, 0 failed` |
| 2 | `server/tests/stage6-1-1-remediation.test.ts` | `PASS` | `13/13 passed, 0 failed` |
| 3 | `server/tests/stage6-1-remediation.test.ts` | `PASS` | `15/15 passed, 0 failed` |
| 4 | `server/tests/stage6-e2e-validation.test.ts` | `PASS` | `26/26 passed, 0 failed` |
| 5 | `server/tests/stage5-2-1-webhook-integrity.test.ts` | `PASS` | `10 passed, 0 failed` |
| 6 | `server/tests/stage5-2-payment-integrity.test.ts` | `PASS` | `7 passed, 0 failed` |
| 7 | `server/tests/stage5-1-integrity.test.ts` | `PASS` | `8 passed, 0 failed` |
| 8 | `server/tests/stage5-remediation.test.ts` | `PASS` | `15/15 passed, 0 failed` |
| 9 | `server/tests/stage3-security.test.ts` | `PASS` | `16/16 primary assertions passed (plus subprocess restart checks)` |
| 10 | `server/tests/stage3-1-persistence.test.ts` | `PASS` | `13/13 passed` (`localJournalPassed: 3`, `contractDriverPassed: 10`; live cloud/emulator flags `false`) |

---

## Static Checks & Build Verification

| Check | Command / Tool | Result | Notes |
| --- | --- | --- | --- |
| Firestore Rules Lint | `npx eslint firestore.rules` | `PASS` | Exit `0`, zero warnings/errors. |
| TypeScript Check | `lint_applet` (`tsc --noEmit`) | `PASS` | Exit `0`, zero errors. |
| Production Build | `compile_applet` (Vite build) | `PASS` | `Build succeeded - the applet is compiled`. |
| Firestore Emulator Rules Test | `which java` | `BLOCKED` | `NO_JAVA` — emulator unavailable in sandbox. |

---

## Functional Regression Summary by Domain

- **Authentication**: Password login, registration, admin passcode login, rate limiting (including anti-spoof XFF), session revocation, `passwordChangedAtMs` cutoff, account deletion restrictions, and non-enumerating atomic password reset all `PASS`.
- **Consent & Contact Privacy**: Owner-only grant/withdrawal, `403` for admin/staff/partner/other customer, immutable `contactConsentHistory`, encrypted phone omission from serializers, `no-store` audited reveal, and consent-withdrawal wipe all `PASS`. Direct Firestore client rule enforcement is `PASS` statically and `BLOCKED` in emulator.
- **Customer Workflows**: Submission, fee calculation (`pay_now` vs `consult_first`), resubmission guards, notifications, and tracking all `PASS` (`stage6-e2e`, `stage5-1`, `stage5`).
- **Admin Operations**: Backend-only queue enforcement, analytics, commission bounds, broadcast isolation, audit logging, and persistence diagnostics all `PASS`.
- **Partner Operations**: Approved-partner assignment enforcement, Partner Desk isolation, payout transitions, and totals all `PASS`.
- **Smart Vault**: AES-256-GCM encryption/decryption, wrong-key auth-tag rejection, upload/delete/tombstone, and object-storage contract tests all `PASS`.
- **Payments & Webhooks**: Order binding, explicit INR currency, pre-dedupe validation, duplicate conflict detection, failure/refund webhook validation, and replay protection all `PASS` (live Razorpay intentionally `NOT TESTED`).
- **Support Tickets**: Multi-message threads, internal-note stripping into `tickets/{ticketId}/internalNotes`, strictly backend-only rules, Closed-ticket guards, and deprecated client helper fail-closed errors all `PASS`.
- **Catalogue Integrity**: Verified strictly against `.active === true` in both `stage6-1-2` and `stage6-1-1` (plus `stage5-1` and `stage6-e2e`):
  - Categories: **31 / 31 active**
  - Services: **31 / 31 active**
  - Service Options: **157 / 157 active**
- **Mobile / PWA**: No layout, manifest, or service-worker files were modified; frontend Vite production build passed (`PASS`). Manual device/browser PWA install test was `NOT TESTED` in this turn.
