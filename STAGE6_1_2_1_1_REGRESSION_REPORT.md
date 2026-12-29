# AVELON — Stage 6.1.2.1.1 Regression Report

**Date:** 2026-12-29  
**Total Test Suites Executed:** **12 / 12 PASSED**  
**Total Assertions Executed:** **149 / 149 PASSED, 0 FAILED**

---

## 1. Automated Suite Matrix

| Suite File | Result | Notes |
| --- | --- | --- |
| `server/tests/stage6-1-2-1-1-missing-journal.test.ts` | **8 / 8 passed, 0 failed** | New Stage 6.1.2.1.1 strict missing-journal, sentinel, restart, corrupt preservation, backup recovery, Firestore regression, catalogue & log-hygiene suite |
| `server/tests/stage6-1-2-1-global-revocation.test.ts` | **10 / 10 passed, 0 failed** | Cross-instance session revocation, `authSecurityVersion`, Firebase `aud`/`iss`/`auth_time`, disabled+revoked ordering, non-destructive corrupt read |
| `server/tests/stage6-1-2-remediation.test.ts` | **8 / 8 passed, 0 failed** | Consent, ACID single-use password reset, catalogue `31/31/157` |
| `server/tests/stage6-1-1-remediation.test.ts` | **13 / 13 passed, 0 failed** | Hashed single-use tokens, zero direct client Firestore write fallbacks, catalogue `31/31/157` |
| `server/tests/stage6-1-remediation.test.ts` | **15 / 15 passed, 0 failed** | Deletion bypass prevention, support multi-message threading, internal note stripping |
| `server/tests/stage6-e2e-validation.test.ts` | **26 / 26 passed, 0 failed** | End-to-end customer/admin/partner workflows, subprocess reload, backup/verify/restore, corrupt journal, catalogue `31/31/157` |
| `server/tests/stage5-2-1-webhook-integrity.test.ts` | **10 / 10 passed, 0 failed** | Webhook validation, amount mismatch, cross-order replay, late failure conflict |
| `server/tests/stage5-2-payment-integrity.test.ts` | **7 / 7 passed, 0 failed** | Payment failure transitions, account ownership check |
| `server/tests/stage5-1-integrity.test.ts` | **8 / 8 passed, 0 failed** | Order binding, duplicate verify, broadcast isolation, backend precedence |
| `server/tests/stage5-remediation.test.ts` | **15 / 15 passed, 0 failed** | Admin queue, payouts, tickets, broadcast, RBAC, webhooks |
| `server/tests/stage3-security.test.ts` | **16 / 16 passed, 0 failed** | Fail-closed persistence errors, restart durability, encrypted vault blob round-trip |
| `server/tests/stage3-1-persistence.test.ts` | **13 / 13 passed, 0 failed** | `localJournalPassed: 3`, `contractDriverPassed: 10` (schema v1→v2 migration, corrupt quarantine helper, concurrency, liveness/readiness) |

No existing test assertion was weakened, skipped, or removed.

---

## 2. Static Verification & Build Checks

| Check | Command | Exit Status | Result |
| --- | --- | --- | --- |
| TypeScript check | `npm run lint` (`tsc --noEmit`) | `0` | Linting completed successfully |
| Production build | `compile_applet` (Vite build) | `0` | `Build succeeded - the applet is compiled` |
| Firestore rules lint | `npx eslint firestore.rules` | `0` | Clean (no warnings/errors) |

---

## 3. Catalogue Integrity Check

- Active categories: **31** (expected 31)
- Active services: **31** (expected 31)
- Active options: **157** (expected 157)
