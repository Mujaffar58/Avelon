# AVELON — Stage 6 End-to-End Test Matrix

**Date:** 2026-12-28  
**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Environment:** Isolated temp directories (`os.tmpdir()`), synthetic users only, `local_journal` persistence, stubbed outbound `api.razorpay.com` for order creation. Zero live customer data or live Razorpay keys touched.

---

## Executed Automated Verification Summary

| Suite | Command | Result | Evidence Level |
|---|---|---|---|
| **Stage 6 E2E Validation** | `npx tsx server/tests/stage6-e2e-validation.test.ts` | **26 / 26 PASS** | Automated / Local Integration |
| **Stage 5.2.1 Webhook Integrity** | `npx tsx server/tests/stage5-2-1-webhook-integrity.test.ts` | **10 / 10 PASS** | Automated / Local Integration |
| **Stage 5.2 Payment Integrity** | `npx tsx server/tests/stage5-2-payment-integrity.test.ts` | **7 / 7 PASS** | Automated / Local Integration |
| **Stage 5.1 Integrity** | `npx tsx server/tests/stage5-1-integrity.test.ts` | **8 / 8 PASS** | Automated / Local Integration |
| **Stage 5 Remediation** | `npx tsx server/tests/stage5-remediation.test.ts` | **15 / 15 PASS** | Automated / Local Integration |
| **Stage 3 Security** | `npx tsx server/tests/stage3-security.test.ts` | **16 / 16 PASS** (+ subprocess restart) | Automated / Local Integration |
| **Stage 3.1 Persistence** | `npx tsx server/tests/stage3-1-persistence.test.ts` | **Exit 0** (`contractDriverPassed: 10`; live/emulator: `false`) | Automated / Contract Driver |
| **Firestore Security Rules** | `npx eslint firestore.rules` | **0 errors** | Static Analysis |
| **TypeScript Type Check** | `lint_applet` (`tsc --noEmit`) | **0 errors** | Static Analysis |
| **Production Build** | `compile_applet` (Vite + PWA) | **Build succeeded** (`dist/` 9.1 MB) | Build Verification |

**Total Automated Suite Assertions Executed & Passed:** **92+ primary checks across 7 test suites** (`26 + 10 + 7 + 8 + 15 + 16 + 10` contract driver checks) with **0 failures**.

---

## Detailed Stage 6 E2E Test Matrix (`server/tests/stage6-e2e-validation.test.ts`)

| ID | Domain | Test Case | Expected Result | Status | Evidence Tag |
|---|---|---|---|---|---|
| S6-01 | CATALOGUE | Exact catalogue counts & mode flags | 31 categories, 31 services, 157 active options, 31 payNow, 31 consultFirst, 31 free ₹0 consult | PASS | Automated Test |
| S6-02 | AUTH | Register synthetic Customer A/B, Partner A/B, Admin | 201 Created + login 200 OK with token/cookie | PASS | Local Integration Test |
| S6-03 | AUTH | Duplicate email registration | 409 Conflict | PASS | Local Integration Test |
| S6-04 | AUTH | Bad password & repeated-failure lockout | 401/423/429 without breaking active session | PASS | Local Integration Test |
| S6-05 | AUTH | MPIN setup, valid verify, wrong MPIN | Setup 200, valid verify 200, wrong MPIN rejected | PASS | Local Integration Test |
| S6-06 | AUTH | Logout / session revocation | `/api/auth/me` returns 401 immediately after logout | PASS | Local Integration Test |
| S6-07 | AUTH | Invalid Bearer token with valid cookie | Returns 401 (never falls back to cookie) | PASS | Local Integration Test |
| S6-08 | DPDP | Export, delete request, cancel deletion | 200 OK on all three endpoints | PASS | Local Integration Test |
| S6-09 | CUSTOMER | Submit across 11 service families (`pay_now` & `consult_first`, optional docs, tampered fee ignored, sensitive keys stripped) | 201 Created; server computes fee + 18% GST; ₹0 consult; `otp`/`aadhaarNumber`/`password` stripped | PASS | Local Integration Test |
| S6-10 | CUSTOMER | Duplicate `applicationId` idempotency | 2nd call returns 200 with `duplicate: true` and same ID | PASS | Local Integration Test |
| S6-11 | CUSTOMER | Invalid `serviceId` & missing consent | Rejected with 4xx | PASS | Local Integration Test |
| S6-12 | PAYMENTS | Mocked Razorpay TEST order create, Stage 6 manual verify block (409), pre-verify receipt block (400), cross-account verify (403), invalid sig retry (400 then 200), duplicate verify, receipt RBAC | All assertions pass verbatim | PASS | Local Integration Test (Razorpay API stubbed) |
| S6-13 | PAYMENTS | Non-Razorpay manual verify, duplicate idempotency, reject-after-verify 409, Stage 6 terminal guard 409 | Preserves CTR-02 + enforces terminal lock | PASS | Local Integration Test |
| S6-14 | VAULT | Upload PDF/JPEG/PNG + byte-exact AES-256-GCM decrypt | 201 Created; decrypted bytes deep-equal originals | PASS | Local Integration Test |
| S6-15 | VAULT | Reject fake PDF magic bytes, SVG MIME, empty payload, >5 MB | All rejected with 400 | PASS | Local Integration Test |
| S6-16 | VAULT | Link vault file audit (`vault_file_linked`), terminal app 409, 15-doc cap on link & resubmit | 200 happy path, audit event logged, 409 on closed app, 400 on 16th doc | PASS | Local Integration Test |
| S6-17 | VAULT | Delete linked vault file clears dangling `app.documents` refs | `vaultFileId` undefined, `encrypted: false`, `reuploadNote` recorded | PASS | Local Integration Test |
| S6-18 | VAULT | Wrong encryption key decryption | Throws GCM auth tag mismatch | PASS | Automated Test |
| S6-19 | WORKFLOW | Customer submit -> Admin assign Partner A -> Partner A vault/status/internal note -> Partner B blocked -> Customer sees update (no `internalNotes`) -> Unassign back to `Unassigned` | Full RBAC & field isolation verified | PASS | Local Integration Test |
| S6-20 | ADMIN_OPS | Analytics totals, commission bounds (`150%` -> 400), support ticket isolation & reply, broadcast isolation, persistence diagnostics | All assertions pass | PASS | Local Integration Test |
| S6-21 | SECURITY | Vertical RBAC (customer/partner -> `/api/admin/*`) & audit log cleanliness | 403 on all; zero raw passwords/secrets/Aadhaar/MPIN in logs | PASS | Local Integration Test |
| S6-22 | SECURITY | Security headers & `x-powered-by` stripped | `nosniff`, `DENY`, no `x-powered-by` | PASS | Local Integration Test |
| S6-23 | RECOVERY | Subprocess restart reloads persisted state | Fresh `npx tsx` process reads identical app & status | PASS | Local Integration Test |
| S6-24 | RECOVERY | `backup-restore.ts` backup, verify (with decrypt check), and restore | Record counts match; restored journal exists | PASS | Local Integration Test |
| S6-25 | RECOVERY | Corrupt journal JSON fail-closed check | Throws cleanly without silent data wipe | PASS | Automated Test |
| S6-26 | RECOVERY | Catalogue draft read & override reset preserves 31/31/157 | 200 OK; 31 categories / 31 services active | PASS | Local Integration Test |

---

## Explicitly NOT Executed (Environment / Provider Blockers)

| Area | Reason Not Executed | Required Environment |
|---|---|---|
| Firebase Firestore & Storage Emulator tests | `java` runtime unavailable in container | Local/CI machine with Java 17+ & Firebase CLI |
| Live Cloud Firestore & Firebase Storage read/write/failover | Live cloud credentials/IAM not exercised in Stage 6 | Staging Firebase project with service account |
| Live Razorpay TEST Checkout modal & real webhook delivery | Requires real merchant TEST dashboard & public HTTPS webhook URL | Razorpay TEST account + staging URL |
| Interactive Browser Manual UI Walkthrough (360/375/390/412px, tablet, desktop) | No live headless browser driver invoked in this stage | Manual QA / Playwright on staging URL |
| Paid `consult_first` live checkout flow | Default catalogue has 31/31 free ₹0 consult options | Staging override test with non-zero consult fee |
| Load / Stress / Concurrent Multi-Instance Rate-Limit Tests | Single-instance local environment only | Multi-instance Cloud Run staging load test |
