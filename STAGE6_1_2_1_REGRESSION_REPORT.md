# AVELON — Stage 6.1.2.1 Regression Verification Report

**Date**: 2026-12-29  
**Catalogue Integrity**: **31** active categories, **31** active services, **157** active options (preserved verbatim)

---

## 1. Automated Test Suite Results (11/11 Suites Passing)

| Test Suite | Passed | Failed | Exit Code | Notes |
| :--- | :---: | :---: | :---: | :--- |
| `stage6-1-2-1-global-revocation.test.ts` | **10** | 0 | `0` | New Stage 6.1.2.1 multi-instance, Firebase, outage, rules, cost & 2-process suite |
| `stage6-1-2-remediation.test.ts` | **8** | 0 | `0` | Consent rules lockdown, non-enumerating reset, persist-before-send, ACID reset |
| `stage6-1-1-remediation.test.ts` | **13** | 0 | `0` | Deletion lifecycle, segregated notes, owner-only consent, reset durability |
| `stage6-1-remediation.test.ts` | **15** | 0 | `0` | Canonical Admin Queue, partner assignment, contact reveal, cold-start, tickets |
| `stage6-e2e-validation.test.ts` | **26** | 0 | `0` | Full customer/admin/partner/vault/payment/recovery E2E flows |
| `stage5-2-1-webhook-integrity.test.ts` | **10** | 0 | `0` | Webhook validation ordering, refund & failure amount/currency checks |
| `stage5-2-payment-integrity.test.ts` | **7** | 0 | `0` | Payment integrity & cross-account ownership checks |
| `stage5-1-integrity.test.ts` | **8** | 0 | `0` | Stage 5.1 financial & backend-authority checks |
| `stage5-remediation.test.ts` | **15** | 0 | `0` | RBAC, vault crypto, catalogue validator, contracts, payment webhooks |
| `stage3-security.test.ts` | **16** | 0 | `0` | Security foundation (+ subprocess restart verification checks) |
| `stage3-1-persistence.test.ts` | **13** | 0 | `0` | `localJournalPassed: 3`, `contractDriverPassed: 10` |
| **Total** | **141** | **0** | **`0`** | **All executable suites green** |

---

## 2. Static Validation & Build Checks

| Check | Command / Tool | Result |
| :--- | :--- | :--- |
| Firestore Rules ESLint | `npx eslint firestore.rules` | **PASS** (exit `0`, 0 errors) |
| TypeScript Type Check | `lint_applet` (`tsc --noEmit`) | **PASS** (exit `0`, 0 errors) |
| Production Vite Build | `compile_applet` | **PASS** (`Build succeeded - the applet is compiled`) |

---

## 3. Production Bug & Test-Fixture Adjustments Discovered During Regression

1. **Production Bug Fixed (`setupUserMpin` / `verifyUserMpin`)**: Because `validateSessionTokenAuthoritative()` returns a fresh authoritative `req.user` object (not a shared pointer into `usersStore`), `setupUserMpin` and `verifyUserMpin` mutated `req.user` without calling `usersStore.set(user.id, user)` before `flushOperationalState()` in `local_journal` mode. Fixed cleanly in `/server/services/authService.ts` (caught by `stage6-e2e-validation.test.ts`).
2. **Security Ordering Hardening (`validateSessionTokenAuthoritative`)**: Moved the `403 disabled` account check to *after* `securityVersion`, `passwordChangedAtMs`, and `authRevokedBeforeMs` checks so revoked/stale tokens receive `401` and cannot probe account disabled state.
3. **Test Fixtures Updated to Match Authoritative Persistence**: Existing tests (`stage6-1-2`, `stage6-1-1`, `stage6-e2e`, `stage5-remediation`, `stage3-security`) previously mutated `usersStore` or `sessionsStore` purely in memory (without flushing to disk or seeding the mock Firestore driver). Those fixtures were updated to persist their setup records cleanly — confirming that unpersisted in-memory role elevations and stale sessions are no longer accepted by AVELON's authentication middleware.
