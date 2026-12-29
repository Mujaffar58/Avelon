# AVELON — Stage 6.3 Regression Test Report

**Stage:** 6.3  
**Environment:** Sandbox (`PERSISTENCE_BACKEND=local_journal`, isolated temp dirs, zero real PII, zero live Razorpay keys)

---

## 1. Automated Suites Executed Sequentially

| # | Test Suite | Status | Classification |
|---|---|---|---|
| 1 | `server/tests/stage3-1-persistence.test.ts` | **PASS** | Integration (`local_journal`) |
| 2 | `server/tests/stage3-security.test.ts` | **PASS** | Integration / Security |
| 3 | `server/tests/stage5-1-integrity.test.ts` | **PASS** | Integration |
| 4 | `server/tests/stage5-2-1-webhook-integrity.test.ts` | **PASS** (10/10) | Integration (Updated for Stage 6.3 **FIN-01**) |
| 5 | `server/tests/stage5-2-payment-integrity.test.ts` | **PASS** | Integration |
| 6 | `server/tests/stage5-remediation.test.ts` | **PASS** | Integration |
| 7 | `server/tests/stage6-1-1-remediation.test.ts` | **PASS** | Integration / Security |
| 8 | `server/tests/stage6-1-2-1-1-missing-journal.test.ts` | **PASS** | Integration / Persistence |
| 9 | `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts` | **PASS** | Integration / Persistence |
| 10 | `server/tests/stage6-1-2-1-global-revocation.test.ts` | **PASS** | Integration / Security |
| 11 | `server/tests/stage6-1-2-remediation.test.ts` | **PASS** | Integration / Security |
| 12 | `server/tests/stage6-1-remediation.test.ts` | **PASS** | Integration / Security |
| 13 | `server/tests/stage6-2-1-1-1-account-switch.test.ts` | **PASS** | Unit / State Isolation (Scenarios A–H) |
| 14 | `server/tests/stage6-2-1-1-profile-sot.test.ts` | **PASS** | Integration + Unit |
| 15 | `server/tests/stage6-2-1-validation.test.ts` | **PASS** | Integration |
| 16 | `server/tests/stage6-2-validation.test.ts` | **PASS** | Integration |
| 17 | `server/tests/stage6-3-business-ops.test.ts` | **PASS** (8/8) | Integration (New Stage 6.3 suite) |
| 18 | `server/tests/stage6-e2e-validation.test.ts` | **PASS** | Integration (End-to-End API) |

**Total Automated Suites:** **18 passed, 0 failed**

---

## 2. Build, Type Check & Rules Static Verification

| Check | Command / Tool | Status |
|---|---|---|
| Production Frontend Build | `vite build` (`compile_applet`) | **PASS** (`6.1 MB` `dist/assets/`) |
| TypeScript Strict Check | `tsc --noEmit` (`lint_applet`) | **PASS** (re-verified after Stage 6.3 test literal fix) |
| Firestore Rules ESLint | `npx eslint firestore.rules` | **PASS** (exit 0) |

---

## 3. Blocked & Not-Executed Tests (Honesty Register)

| Test Category | Status | Exact Reason |
|---|---|---|
| Firestore Security Rules Emulator Runtime | **BLOCKED** | `NO_JAVA` available in container |
| Live Cloud Firestore Persistence & Multi-Instance Tests | **BLOCKED** | Live IAM / service account credentials absent |
| Live Firebase Storage Upload/Download Tests | **BLOCKED** | Live IAM / bucket credentials absent |
| Live Firebase Auth Sign-In / Token Revocation | **BLOCKED** | `identitytoolkit.googleapis.com` disabled on Cloud project `1032735340555` |
| Transactional Email Delivery (Password Reset) | **BLOCKED** | `RESEND_API_KEY` / `EMAIL_FROM` unconfigured |
| Live Razorpay Checkout, Webhook & Refund API | **BLOCKED** | Live keys intentionally disabled; sandbox HMAC tests only |
| Real-Browser / Physical-Device E2E & Mobile UX (`320px`, `360px`, `390px`, tablet) | **BLOCKED** | No interactive browser harness in container |
| Git Commit SHA / Push | **BLOCKED** | `.git` directory absent inside build container |
