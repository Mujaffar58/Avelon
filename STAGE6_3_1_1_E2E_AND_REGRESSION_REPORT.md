# AVELON Stage 6.3.1.1 — E2E & Full Regression Report

**Base commit**: `109149e5859df9715fa60ea0597ee11b795b9e5a`  
**Status**: **20 / 20 Backend/Integration Suites PASS; Build, TypeCheck, Server Syntax, Firestore Rules Lint, Catalogue Integrity & PWA Exclusion ALL PASS**

---

## 1. Automated Verification Summary
| Check | Command / Evidence | Result |
|---|---|---|
| TypeScript (`tsc --noEmit`) | `lint_applet` | **PASS** (0 errors) |
| Production Frontend & Server Build | `compile_applet` (`vite build` + `esbuild`) | **PASS** |
| Compiled Server Syntax | `node --check dist-server/server.js` | **PASS** (`SERVER_SYNTAX_OK`) |
| Firestore Rules Lint | `npx eslint firestore.rules` | **PASS** (`FIRESTORE_RULES_ESLINT_OK`) |
| Service Catalogue Integrity | `DEFAULT_CATALOGUE_V2` count check | **PASS** (`31` active categories / `31` active services / `157` active options) |
| Customer PWA Precache Exclusion | `grep -c 'AdminPaymentReconciliationPanel' dist/sw.js` | **PASS** (`0` matches) |
| Full Test Suite Run (`server/tests/*.test.ts`) | Sequential `npx tsx` execution | **PASS** (`20 passed, 0 failed`) |

## 2. All 20 Test Suites Executed
| # | Suite File | Status |
|---|---|---|
| 1 | `server/tests/stage3-1-persistence.test.ts` | **PASS** |
| 2 | `server/tests/stage3-security.test.ts` | **PASS** |
| 3 | `server/tests/stage5-1-integrity.test.ts` | **PASS** |
| 4 | `server/tests/stage5-2-1-webhook-integrity.test.ts` | **PASS** |
| 5 | `server/tests/stage5-2-payment-integrity.test.ts` | **PASS** |
| 6 | `server/tests/stage5-remediation.test.ts` | **PASS** |
| 7 | `server/tests/stage6-1-1-remediation.test.ts` | **PASS** |
| 8 | `server/tests/stage6-1-2-1-1-missing-journal.test.ts` | **PASS** |
| 9 | `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts` | **PASS** |
| 10 | `server/tests/stage6-1-2-1-global-revocation.test.ts` | **PASS** |
| 11 | `server/tests/stage6-1-2-remediation.test.ts` | **PASS** |
| 12 | `server/tests/stage6-1-remediation.test.ts` | **PASS** |
| 13 | `server/tests/stage6-2-1-1-1-account-switch.test.ts` | **PASS** |
| 14 | `server/tests/stage6-2-1-1-profile-sot.test.ts` | **PASS** |
| 15 | `server/tests/stage6-2-1-validation.test.ts` | **PASS** |
| 16 | `server/tests/stage6-2-validation.test.ts` | **PASS** |
| 17 | `server/tests/stage6-3-1-1-gap-closure.test.ts` *(NEW: 8/8 cases)* | **PASS** |
| 18 | `server/tests/stage6-3-1-remediation.test.ts` *(updated `OPS-03` prod rule)* | **PASS** |
| 19 | `server/tests/stage6-3-business-ops.test.ts` | **PASS** |
| 20 | `server/tests/stage6-e2e-validation.test.ts` | **PASS** |

## 3. Real Bugs Caught & Fixed During Stage 6.3.1.1 Testing
1. **`handleAdminInitiateRefund` dropped `code` on errors** (`server/controllers/paymentController.ts`): Now forwards `unknown_outcome`, `reconciliation_required`, `unmatched_webhook_pending`, and `provider_rejected`.
2. **Delayed `refund.processed` webhook returned `409` after synchronous refund** (`server/services/paymentService.ts`): Now acknowledges exact matching already-recorded events idempotently (`200 { duplicate: true }`) and reserves `409` for conflicting payloads only.
3. **Router-level `requirePersistenceReady` permanently bricked server after a single transient write failure** (`server/routes/index.ts`): Changed guard from `!health.ready` to `!health.hydrated` so startup hydration failures, corrupt/missing journals, and sentinel failures fail closed (`503`), while transient single-mutation failures roll back their own write and return `503` without locking out unrelated requests or preventing recovery.
4. **TypeScript narrowing & undefined identifier fixes**: Defined `requirePersistenceReady` cleanly in `server/routes/index.ts` and fixed TS2367 narrowing on `tx.refundState` / `tx.reconciliationStatus` in `server/services/paymentService.ts`.

## 4. Test Hygiene Note
- During initial development of `stage6-3-1-1-gap-closure.test.ts`, a misnamed env var (`AVELON_JOURNAL_FILE` instead of `AVELON_STATE_PATH`) briefly wrote synthetic test data to `.avelon-data/`. `.avelon-data/` was deleted immediately and the test suite now isolates strictly under `os.tmpdir()` using `AVELON_TEST_MODE=1`, `AVELON_STATE_PATH`, and `AVELON_VAULT_DIR`.

## 5. Honest Gaps / Not Tested
- Full interactive browser E2E click-through of new Admin UI screens (`AdminPaymentReconciliationPanel`, manual payment modal, partner suspend modal) was not executed in this sandbox.
- Live Firestore multi-instance transactions, Firebase Auth (`identitytoolkit.googleapis.com` disabled), live Razorpay API, and `RESEND_API_KEY` email delivery remain untested/blocked by sandbox environment constraints.
