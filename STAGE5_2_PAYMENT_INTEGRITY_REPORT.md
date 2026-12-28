# AVELON — Stage 5.2 Final Payment Integrity Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Date**: 2026-12-28  
**Scope**: Narrowly scoped remediation of two remaining payment-integrity findings (`5.2-A` and `5.2-B`). No rebuild, no redesign, no catalogue changes, no live payments, no deployment.

---

## A. Executive Summary

- **Overall Result**: **PASS** (all mandatory Stage 5.2 and regression checks passed).
- **Finding 5.2-A (Require Explicit INR Currency in Webhooks)**: **FIXED AND VERIFIED**.
- **Finding 5.2-B (Invalid Payment Signature Must Not Poison Transaction State)**: **FIXED AND VERIFIED**.
- **Development/Testing Readiness Verdict**: **ACCEPTED FOR DEVELOPMENT/TESTING**.

Production readiness must be assessed separately after completing the environment-blocked live checks listed in Section F.

---

## B. Finding-by-Finding Remediation

### 5.2-A — Require Explicit INR Currency in Webhooks
- **Original Issue**: `processRazorpayWebhook()` used `if (currencyRaw && currencyRaw !== tx.currency)`, allowing authenticated webhook payloads with a missing/empty currency field to pass currency validation.
- **Root Cause**: Optional truthiness guard combined with pre-normalization (`trim().toUpperCase()`), which implicitly allowed absent or malformed values through.
- **Exact Fix**: Added `SUPPORTED_PAYMENT_CURRENCY = 'INR'`, `describeCurrencyForAudit()`, and `validateWebhookCurrency(rawCurrency, expectedTxCurrency)` in `server/services/paymentService.ts`:
  - Requires `rawCurrency` to be a non-empty string.
  - Rejects leading/trailing whitespace, lowercase, numeric, null, undefined, or non-ISO-3-uppercase strings.
  - Requires stored `tx.currency === 'INR'` and exact equality `rawCurrency === tx.currency`.
  - Runs strictly **before** adding idempotency keys or mutating any payment or application state.
  - Applied to `payment.captured`, `order.paid`, and `payment.failed` webhooks.
  - Logs safe `webhook_rejected` audit events without exposing secrets, signatures, or sensitive payment data.
- **Files Modified**: `server/services/paymentService.ts`, `server/controllers/paymentController.ts` (avoid unnecessary flush on rejected/duplicate webhooks), `server/tests/stage5-2-payment-integrity.test.ts` (new), `server/tests/stage5-remediation.test.ts` (fixture alignment with explicit `currency: 'INR'`), `server/tests/stage3-security.test.ts` (amount-mismatch fixture includes explicit `currency: 'INR'`).

### 5.2-B — Invalid Payment Signature Must Not Poison Transaction State
- **Original Issue**: On invalid HMAC in `verifyRazorpayPayment()`, the server mutated `tx.status = 'failed'`, `tx.failureReason = 'Invalid payment signature'`, `tx.updatedAtIso`, marked the transaction dirty, and flushed state.
- **Root Cause**: Client-submitted invalid verification attempts were treated as authoritative gateway transaction failures.
- **Exact Fix**:
  - Removed all transaction/application mutation (`tx.status`, `tx.failureReason`, `tx.updatedAtIso`, `markPaymentDirty`, `flushOperationalState`) from the invalid-HMAC branch of `verifyRazorpayPayment()`.
  - Returns HTTP `400` and logs a safe blocked `payment_conflict` audit event (`${orderId} rejected (invalid client signature; state unchanged)`) without leaking full signatures, secrets, or sensitive data.
  - Updated `handleVerifyPayment()` in `server/controllers/paymentController.ts` to flush state only when `result.ok && !result.data.duplicate`.
  - Preserved genuine gateway failure handling in `processRazorpayWebhook()` for authenticated `payment.failed` events (now also enforcing explicit `INR` currency and tracked order binding, and refusing to overwrite `successful` / `verified` transactions).
  - Preserved exact-matching duplicate verification (`200 { duplicate: true }`) and strict conflict rejection (`409`) for mismatched duplicate attempts.
- **Files Modified**: `server/services/paymentService.ts`, `server/controllers/paymentController.ts`, `server/tests/stage5-2-payment-integrity.test.ts` (new).

---

## C. Test Evidence (`server/tests/stage5-2-payment-integrity.test.ts`)

| Test Name | Expected Result | Actual Result | Status | Test File |
| --- | --- | --- | --- | --- |
| `5.2-A.1` Catalogue baseline preserved | 31 categories, 31 services, 157 active options | 31 / 31 / 157 | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.2` Missing currency webhook | HTTP 400, zero mutation, audit logged | HTTP 400, tx `initiated`, app `pending`, no notif, `webhook_rejected` logged | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.2` Null / empty / whitespace (`" INR "`) / lowercase (`"inr"`) / malformed (`"INRR"`) / numeric (`356`) currency | HTTP 400 each, zero mutation, idempotency key not polluted | HTTP 400 for all, zero mutation, audit logged safely | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.2` `USD` / `EUR` currency | HTTP 400 each, zero mutation | HTTP 400 for both, zero mutation | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.2` Invalid signature with `INR` | HTTP 401, zero mutation | HTTP 401, tx `initiated`, app `pending` | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.2` Valid signed webhook with `INR` | HTTP 200, tx `successful`, app `verified` / `Admin Verified` | HTTP 200, `{ received: true, duplicate: false }`, verified once | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.3` Stored tx currency mismatch (`USD` vs `INR` payload) | HTTP 400, zero mutation | HTTP 400, tx unchanged | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-A.4` `payment.failed` missing currency | HTTP 400, zero mutation | HTTP 400, tx `initiated`, app `pending` | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-B.1` Invalid signature -> pending stays pending -> valid retry succeeds once -> exact duplicate -> mismatched duplicate | 400 (no mutation, safe audit) -> 200 (1 notif, 1 timeline) -> 200 `duplicate:true` (no extra notif) -> 409 (no mutation) | Exact sequence matched all state, notif, timeline, and audit assertions | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-B.2` Genuine authenticated `payment.failed` webhook & late-failure protection | Marks pending tx `failed` with reason; cannot overwrite `successful` tx | Pending tx marked `failed`; verified tx remained `successful` / `verified` | **PASS** | `stage5-2-payment-integrity.test.ts` |
| `5.2-B.3` Cross-account verify ownership check | HTTP 403, zero mutation | HTTP 403, tx `initiated`, app `pending` | **PASS** | `stage5-2-payment-integrity.test.ts` |

---

## D. State-Integrity Evidence (Synthetic Test Fixtures)

| Scenario | Before (`tx.status` / `tx.paymentId` / `app.paymentStatus` / `app.status`) | Action | After (`tx.status` / `tx.paymentId` / `app.paymentStatus` / `app.status`) | Notifications Delta |
| --- | --- | --- | --- | ---: |
| Invalid client signature | `initiated` / `undefined` / `pending` / `Submitted` | `POST /api/payments/verify` (bad HMAC) → `400` | `initiated` / `undefined` / `pending` / `Submitted` *(unchanged)* | `0` |
| Successful retry after invalid signature | `initiated` / `undefined` / `pending` / `Submitted` | `POST /api/payments/verify` (valid HMAC) → `200` | `successful` / `pay_s52_retry_001` / `verified` / `Admin Verified` | `+1` |
| Missing-currency webhook | `initiated` / `undefined` / `pending` / `Submitted` | Signed `payment.captured` (no `currency`) → `400` | `initiated` / `undefined` / `pending` / `Submitted` *(unchanged)* | `0` |
| Incorrect-currency webhook (`USD`/`EUR`) | `initiated` / `undefined` / `pending` / `Submitted` | Signed `payment.captured` (`currency: "USD"`) → `400` | `initiated` / `undefined` / `pending` / `Submitted` *(unchanged)* | `0` |
| Valid `INR` webhook | `initiated` / `undefined` / `pending` / `Submitted` | Signed `payment.captured` (`currency: "INR"`) → `200` | `successful` / `pay_s52_valid_inr` / `verified` / `Admin Verified` | `+1` |
| Genuine authenticated gateway failure | `initiated` / `undefined` / `pending` / `Submitted` | Signed `payment.failed` (`currency: "INR"`) → `200` | `failed` (`Bank declined transaction`) / `undefined` / `pending` / `Submitted` | `0` |
| Late `payment.failed` on verified tx | `successful` / `pay_s52_keep_ok` / `verified` / `Admin Verified` | Signed `payment.failed` (`currency: "INR"`) → `200` | `successful` / `pay_s52_keep_ok` / `verified` / `Admin Verified` *(unchanged)* | `0` |

---

## E. Regression Results

| Check | Command / Tool | Result |
| --- | --- | --- |
| Stage 5.2 Payment Integrity Suite | `npx tsx server/tests/stage5-2-payment-integrity.test.ts` | **PASS — 7/7** |
| Stage 5.1 Integrity Suite | `npx tsx server/tests/stage5-1-integrity.test.ts` | **PASS — 8/8** |
| Stage 5 Remediation Suite | `npx tsx server/tests/stage5-remediation.test.ts` | **PASS — 15/15** |
| Stage 3 Security & Restart Suite | `npx tsx server/tests/stage3-security.test.ts` | **PASS — 16/16 + subprocess restart checks** *(amount mismatch verified with explicit `INR`)* |
| Stage 3.1 Persistence & DR Suite | `npx tsx server/tests/stage3-1-persistence.test.ts` | **PASS — 13/13** (`localJournalPassed: 3`, `contractDriverPassed: 10`) |
| Firestore Rules Lint | `npx eslint firestore.rules` | **PASS — 0 errors** |
| TypeScript Typecheck | `lint_applet` (`tsc --noEmit`) | **PASS — 0 errors** |
| Production Build | `compile_applet` | **PASS — Build succeeded** |

Catalogue baseline confirmed unchanged: **31 categories, 31 services, 157 active options**.

---

## F. Remaining Limitations

1. **Firebase Local Emulator**: Not verified (`emulatorVerified: false`) — `java` runtime is unavailable in this environment.
2. **Live Cloud Firestore & Cloud Storage**: Not verified (`liveCloudFirestoreVerified: false`, `liveCloudStorageVerified: false`) — contract drivers passed, no live cloud writes executed.
3. **Live Razorpay TEST-Mode Integration**: Not verified against live Razorpay API or dashboard webhook delivery; tests used deterministic synthetic HMAC signatures and mocked order creation responses.
4. **Distributed Payment-Verification Coordination**: `verifyingOrders` is an in-process `Set<string>` guarding concurrent verification within a single Node.js instance only.
5. **Multi-Instance Concurrency Testing**: Not executed; requires distributed locking / transactional verification before multi-instance production deployment.
6. **Production Secrets & IAM Configuration**: Not configured or audited in a live GCP/Razorpay production account.

---

## G. Final Verdict

**ACCEPTED FOR DEVELOPMENT/TESTING**

*(Production readiness must be evaluated separately once the limitations in Section F are resolved and verified.)*
