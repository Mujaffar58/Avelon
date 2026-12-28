# AVELON — Stage 5.2.1 Webhook Integrity Hardening Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Date**: 2026-12-28  
**Scope**: Limited webhook-integrity remediation for findings `5.2.1-A`, `5.2.1-B`, and `5.2.1-C`. No rebuild, no redesign, no catalogue changes, no live payments, no deployment.

---

## A. Executive Summary

- **Overall Verdict**: **ACCEPTED FOR DEVELOPMENT/TESTING**
- **5.2.1-A — Validate Before Duplicate Acknowledgement**: **FIXED AND VERIFIED**
- **5.2.1-B — Refund Webhook Integrity (`refund.processed`)**: **FIXED AND VERIFIED**
- **5.2.1-C — Payment Failure Amount Validation (`payment.failed`)**: **FIXED AND VERIFIED**

All 69 executable assertions across the Stage 5.2.1, 5.2, 5.1, 5, 3, and 3.1 test suites passed (plus Stage 3 subprocess restart checks). Production readiness must be assessed separately after resolving the environment-blocked limitations in Section G.

---

## B. Technical Remediation

### 5.2.1-A — Validate Before Duplicate Acknowledgement
- **Root Cause**: `processRazorpayWebhook()` checked `processedWebhookPayments.has(idempotencyKey)` before validating event type, payload structure, tracked transaction existence, order/payment bindings, explicit `INR` currency, integer paise amount, and allowed state transition. A previously processed event could receive `{ received: true, duplicate: true }` even if replayed with missing/wrong currency, wrong amount, or mismatched bindings.
- **Implementation**:
  - Reordered `processRazorpayWebhook()` to enforce the strict pipeline:
    1. Raw-body HMAC-SHA256 verification (`401`).
    2. Envelope, event identifier pattern (`/^[a-z][a-z0-9_.]{1,63}$/i`), and `payload` object validation (`400`).
    3. Per-event required wrapper/entity validation (`400`).
    4. Tracked transaction resolution (`400`).
    5. Cross-order `paymentId`, failed `paymentId`, `refundId`, and bound-application ownership/fee/mode/order/payment binding validation (`400`/`404`/`409`).
    6. Explicit exact uppercase `INR` currency (`validateWebhookCurrency`) and strict positive integer paise amount (`validatePositiveIntegerPaise`) validation (`400`).
    7. Allowed state-transition validation (`409` on cancelled/conflicting states).
    8. Idempotency check (`processedWebhookPayments.has(idempotencyKey)`) — only after all steps 1–7 succeed.
  - Added cross-validation of optional `payload.order.entity` (`id`, `currency`, `amount`) on `order.paid` events.
  - Unsupported well-formed event types (e.g., `payment.authorized`) are logged as warnings and acknowledged without mutating transactions, applications, or `processedWebhookPayments`.
  - `handlePaymentWebhook()` skips unnecessary persistence flushes for duplicate and ignored events.
- **Files Changed**: `server/services/paymentService.ts`, `server/controllers/paymentController.ts`, `server/tests/stage5-2-1-webhook-integrity.test.ts` *(new)*.
- **Relevant Functions**: `processRazorpayWebhook()`, `validateWebhookCurrency()`, `validatePositiveIntegerPaise()`, `validateWebhookBoundApplication()`, `rejectWebhook()`, `handlePaymentWebhook()`.

### 5.2.1-B — Refund Webhook Integrity (`refund.processed`)
- **Root Cause**: The previous `refund.processed` branch ignored `payload.refund.entity`, used `paymentId` instead of `refundId` for idempotency (breaking multiple partial refunds), did not require a tracked transaction, omitted currency/amount/binding validation, and blindly set `tx.status = 'refund_completed'` even on partial refunds.
- **Implementation**:
  - Extended `PaymentTransaction` with optional, backwards-compatible fields in `server/types/index.ts`: `refundedTotalPaise`, `refundEvents` (`RecordedRefundEvent[]`), and `refundState` (`'none' | 'partial_pending_reconciliation' | 'full_refunded'`).
  - Validated `payload.refund.entity` (`id`, `payment_id`, exact `INR` currency, positive integer paise `amount`, optional `status === 'processed'`).
  - Cross-validated optional `payload.payment.entity` (`id === refundEntity.payment_id`, non-empty `order_id`, explicit `INR` currency, positive integer `amount === tx.expectedAmountPaise`, non-negative integer `amount_refunded <= tx.expectedAmountPaise`).
  - Resolved tracked `tx` by `order_id` and/or `tx.paymentId`, rejected unknown transactions (`400`), cross-order mismatches (`409`), uncaptured/ineligible statuses (`409`), cross-transaction `refundId` replay (`409`), and bound-application mismatches (`400`/`404`/`409`).
  - Enforced refund-ID idempotency (`refund.processed:${refundId}`) **after** full validation, and rejected mutated replays of an already-processed `refundId` (`409`).
  - Enforced single-refund and cumulative-refund caps against `tx.expectedAmountPaise` (`400`), and consistency against provider `amount_refunded` when present (`400`).
  - **Refund state safety**:
    - Partial refunds preserve `tx.status` as `'successful'`/`'verified'` and leave `app.paymentStatus` / `app.status` unchanged while recording the event in `tx.refundEvents`, updating `tx.refundedTotalPaise`, setting `tx.refundState = 'partial_pending_reconciliation'`, and logging `payment_refund_initiated` (`warning`).
    - Full refunds (when cumulative verified refunds equal `tx.expectedAmountPaise`) set `tx.refundState = 'full_refunded'`, `tx.status = 'refund_completed'`, and log `payment_refund_completed` (`success`).
- **Files Changed**: `server/types/index.ts`, `server/services/paymentService.ts`, `server/tests/stage5-2-1-webhook-integrity.test.ts` *(new)*.
- **Relevant Functions**: `processRazorpayWebhook()`, `findTxByPaymentId()`, `isRefundIdBoundToOtherOrder()`, `getCumulativeRefundedPaise()`, `validatePositiveIntegerPaise()`, `validateNonNegativeIntegerPaise()`, `validateWebhookBoundApplication()`.

### 5.2.1-C — Payment Failure Amount Validation (`payment.failed`)
- **Root Cause**: The `payment.failed` branch did not validate `payload.payment.entity.amount` against `tx.expectedAmountPaise`, and numeric coercion in the shared extraction path (`Number(entity?.amount || 0)`) could silently coerce missing/string/null values.
- **Implementation**:
  - Replaced `Number(entity?.amount || 0)` with strict `validatePositiveIntegerPaise()` rejecting `undefined`, `null`, non-numbers, `NaN`, floats, zero, and negative values with HTTP `400`.
  - Required exact equality `amountPaise === tx.expectedAmountPaise` before recording any failure (never substituting `tx.expectedAmountPaise` for a missing provider amount).
  - Enforced cross-order binding via `isPaymentIdBoundToOtherOrder()` and new optional `tx.failedPaymentIds` tracking (`isFailedPaymentIdBoundToOtherOrder()`).
  - Enforced bound-application validation, blocked `cancelled -> failed` transitions (`409`), and preserved finalized transactions (`successful`, `verified`, `refund_initiated`, `refund_completed`) by acknowledging valid out-of-order delayed declines without mutating `tx` or `app` (logging a `payment_conflict` warning).
  - Checked `processedWebhookPayments.has(idempotencyKey)` strictly **after** all validations.
- **Files Changed**: `server/types/index.ts`, `server/services/paymentService.ts`, `server/tests/stage5-2-1-webhook-integrity.test.ts` *(new)*.
- **Relevant Functions**: `processRazorpayWebhook()`, `validatePositiveIntegerPaise()`, `isFailedPaymentIdBoundToOtherOrder()`, `validateWebhookBoundApplication()`.

---

## C. Provider Payload Assumptions (Razorpay)

| Event Type | Wrapper / Entity | Required Fields | Optional Validated Fields | Validation Rules |
| --- | --- | --- | --- | --- |
| `payment.captured` | `payload.payment.entity` | `id`, `order_id`, `amount`, `currency` | — | Non-empty strings; exact uppercase `'INR'`; positive integer paise `=== tx.expectedAmountPaise`; order/payment/app binding |
| `order.paid` | `payload.payment.entity`, optional `payload.order.entity` | `payment.entity.{id, order_id, amount, currency}` | `order.entity.{id, amount, currency}` | Same payment checks; if `order.entity` present, cross-checks `id === order_id`, `'INR'`, and `amount === tx.expectedAmountPaise` |
| `payment.failed` | `payload.payment.entity` | `id`, `order_id`, `amount`, `currency` | `error_description` | Non-empty strings; exact uppercase `'INR'`; positive integer paise `=== tx.expectedAmountPaise`; order/payment/app binding; never overwrites captured/verified/refunded tx |
| `refund.processed` | `payload.refund.entity`, optional `payload.payment.entity` | `refund.entity.{id, payment_id, amount, currency}` | `refund.entity.status`, `payment.entity.{id, order_id, amount, currency, amount_refunded}` | Exact `'INR'`; positive integer paise; `status === 'processed'` if supplied; cross-validates `payment.entity.id === refund.payment_id`, order binding, captured amount, `amount_refunded <= expectedAmountPaise` and `>= cumulative` |

**Unresolved Schema Ambiguity**:
- `refund.processed` normally includes `payload.payment.entity`, but some Razorpay webhook fixtures omit it; the implementation accepts omission only when `refund.entity.payment_id` resolves uniquely to an already-captured tracked transaction (`tx.paymentId === refundPaymentId`) and still enforces all currency, positive-integer-paise, cap, and application-binding checks.
- **Refund-model limitation**: On full refund (`cumulative === tx.expectedAmountPaise`), `tx.status` transitions to `'refund_completed'` while `app.paymentStatus` and `app.status` are left untouched so administrative workflow/dispute handling is not silently reversed without explicit staff review. A dedicated multi-refund reconciliation ledger collection is not yet introduced; refunds are currently tracked inline in `tx.refundEvents`.
- **Idempotency key compatibility**: Existing `payment.captured:${paymentId}`, `order.paid:${paymentId}`, and `payment.failed:${paymentId}` formats are preserved; `refund.processed` now uses `refund.processed:${refundId}` so multiple partial refunds on a single payment do not collide.
- **Out-of-order `payment.failed` on already-captured order**: Matches Razorpay retry semantics and existing Stage 5.2 test `5.2-B.2` — after passing all schema, binding, currency, and amount validations, a delayed failure event returns HTTP `200` with a warning audit and zero mutation to the captured transaction or application.

---

## D. Test Evidence (`server/tests/stage5-2-1-webhook-integrity.test.ts`)

| Test Name | Expected Result | Actual Result | Status | Test File |
| --- | --- | --- | --- | --- |
| `Baseline` Catalogue unchanged | 31 categories, 31 services, 157 active options | 31 / 31 / 157 | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-A.1` First valid webhook & exact duplicate | First `200 duplicate:false` (+1 notif); replay `200 duplicate:true`, zero extra mutation/notif, `webhook_duplicate` audit | Matched all state, notif, and audit assertions | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-A.2` Already-processed webhook with missing/USD currency, wrong amount, mismatched order/payment binding, missing `order_id`, invalid HMAC | `400`/`409`/`401`, `duplicate !== true`, zero mutation, no `webhook_duplicate` audit, clean blocked audit | All 7 mutated duplicate cases rejected with zero mutation | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-A.3` Malformed event type, missing payload, unsupported well-formed event (`payment.authorized`) | `400`, `400`, `200` (no idempotency pollution) | Exact match; `processedWebhookPayments` unpolluted | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-A.4` `order.paid` cross-validates optional `payload.order.entity` | Order ID mismatch `409`, currency mismatch `400`, valid `200` | Exact match with zero mutation on rejects | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-B.1` Valid full INR refund, exact duplicate, mutated replay | Full refund -> `refund_completed` / `full_refunded`; dup `200 duplicate:true`; mutated replay `409` | Exact match; app snapshot preserved | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-B.2` Partial refunds, cumulative overflow, completion, post-full extra refund | Part 1 keeps `tx.status='successful'` + `partial_pending_reconciliation`; overflow `400`; Part 2 completes `refund_completed`; extra `400` | Exact match across all states and `refundEvents` | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-B.3` Invalid refund matrix (15 cases incl. missing/USD currency, missing `payment_id`, wrong order, unknown tx, 0/negative/float/string/>captured amounts, cross-tx replay, uncaptured tx, payment id mismatch, invalid duplicate missing currency, unrelated application) | `400`/`409` with zero mutation across A, B, and Pending | All 15 cases rejected with deep-equal unchanged state | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-C.1` `payment.failed` invalid matrix (11 cases incl. missing/EUR currency, missing/string/float/0/negative/mismatched amount, unknown order, captured `paymentId` reuse, invalid HMAC) | `400`/`409`/`401` with zero mutation on pending and captured orders | All 11 cases rejected with deep-equal unchanged state | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |
| `5.2.1-C.2` Genuine failure, exact duplicate, invalid duplicate (bad amount), cross-order failed replay, late failure on captured order | `200` records failure; dup `200 duplicate:true`; bad dup `400`; cross-order `409`; late failure `200` without overwriting captured tx | Exact match on tx, `failedPaymentIds`, app, and notifs | **PASS** | `stage5-2-1-webhook-integrity.test.ts` |

*(Note: During execution, the initial run hit the production `webhookRateLimit` of 60 req/min on the final test case; `5.2.1-C.1`'s 11-case matrix and the unrelated-application refund check were routed through `invokeWebhookService` directly while keeping `5.2.1-A`, `5.2.1-B.1/2/3`, and `5.2.1-C.2` over HTTP so production rate limits remain completely unchanged.)*

---

## E. State-Integrity Evidence (Synthetic Test Fixtures)

| Scenario | Before (`tx.status` / `tx.paymentId` / `tx.refundState` / `app.paymentStatus`) | Action | After (`tx.status` / `tx.paymentId` / `tx.refundState` / `app.paymentStatus`) | Notifications Delta |
| --- | --- | --- | --- | ---: |
| First valid webhook (`payment.captured`) | `initiated` / `undefined` / `undefined` / `pending` | Signed `payment.captured` (`23500`, `INR`) → `200` | `successful` / `pay_s521_dup_ok_1` / `undefined` / `verified` | `+1` |
| Exact valid duplicate webhook | `successful` / `pay_s521_dup_ok_1` / `undefined` / `verified` | Identical signed `payment.captured` → `200 duplicate:true` | `successful` / `pay_s521_dup_ok_1` / `undefined` / `verified` *(unchanged)* | `0` |
| Invalid duplicate webhook (missing currency / USD / bad amount / wrong order) | `successful` / `pay_s521_duprej_1` / `undefined` / `verified` | Mutated signed `payment.captured` → `400` / `409` | `successful` / `pay_s521_duprej_1` / `undefined` / `verified` *(unchanged)* | `0` |
| Valid partial refund | `successful` / `pay_s521_ref_part` / `undefined` / `verified` | Signed `refund.processed` (`5000`, `INR`) → `200` | `successful` / `pay_s521_ref_part` / `partial_pending_reconciliation` (`5000/23500`) / `verified` | `0` |
| Valid completing / full refund | `successful` / `pay_s521_ref_full` / `undefined` / `verified` | Signed `refund.processed` (`23500`, `INR`) → `200` | `refund_completed` / `pay_s521_ref_full` / `full_refunded` (`23500/23500`) / `verified` | `0` |
| Invalid refund (overflow / USD / wrong order / cross-tx) | `successful` / `pay_s521_ref_a` / `partial_pending_reconciliation` / `verified` | Invalid signed `refund.processed` → `400` / `409` | Identical deep-equal snapshot *(unchanged)* | `0` |
| Valid `payment.failed` | `initiated` / `undefined` / `undefined` / `pending` | Signed `payment.failed` (`23500`, `INR`) → `200` | `failed` (`Card declined by issuer`, `failedPaymentIds: ['pay_s521_real_fail_1']`) / `undefined` / `undefined` / `pending` | `0` |
| Invalid `payment.failed` (missing/bad amount, wrong currency, bad binding) | `initiated` / `undefined` / `undefined` / `pending` | Invalid signed `payment.failed` → `400` / `409` / `401` | `initiated` / `undefined` / `undefined` / `pending` *(unchanged)* | `0` |

---

## F. Regression Results

| Check | Command / Tool | Result |
| --- | --- | --- |
| Stage 5.2.1 Webhook Integrity Suite | `npx tsx server/tests/stage5-2-1-webhook-integrity.test.ts` | **PASS — 10/10** |
| Stage 5.2 Payment Integrity Suite | `npx tsx server/tests/stage5-2-payment-integrity.test.ts` | **PASS — 7/7** |
| Stage 5.1 Integrity Suite | `npx tsx server/tests/stage5-1-integrity.test.ts` | **PASS — 8/8** |
| Stage 5 Remediation Suite | `npx tsx server/tests/stage5-remediation.test.ts` | **PASS — 15/15** |
| Stage 3 Security & Restart Suite | `npx tsx server/tests/stage3-security.test.ts` | **PASS — 16/16 + subprocess restart checks** |
| Stage 3.1 Persistence & DR Suite | `npx tsx server/tests/stage3-1-persistence.test.ts` | **PASS — 13/13** (`localJournalPassed: 3`, `contractDriverPassed: 10`) |
| Firestore Rules Lint | `npx eslint firestore.rules` | **PASS — 0 errors** |
| TypeScript Typecheck | `lint_applet` (`tsc --noEmit`) | **PASS — 0 errors** |
| Production Build | `compile_applet` (`vite build`) | **PASS — Build succeeded** |

Catalogue baseline confirmed unchanged: **31 categories, 31 services, 157 active options**.

---

## G. Remaining Limitations

1. **Firebase Local Emulator**: Not verified (`emulatorVerified: false`) — Java runtime is unavailable in this environment.
2. **Live Cloud Firestore & Cloud Storage**: Not verified (`liveCloudFirestoreVerified: false`, `liveCloudStorageVerified: false`) — contract drivers passed; no live cloud writes executed.
3. **Live Razorpay TEST-Mode Validation**: Not verified against live Razorpay API or dashboard webhook deliveries; tests used deterministic synthetic HMAC signatures and mocked order HTTP responses.
4. **Distributed Transaction Coordination**: `verifyingOrders` and `processedWebhookPayments` rely on single-instance memory coordinated with `flushOperationalStateAsync()` rather than Firestore distributed transactions.
5. **Multi-Instance Concurrency**: Not tested; distributed locking/transactional webhook processing is required before scaling to multiple instances in production.
6. **Production IAM & Secrets**: Not configured or audited in a live GCP/Razorpay production environment.
7. **Refund-Accounting Model**: Partial and multiple refunds are tracked inline in `tx.refundEvents` and `tx.refundedTotalPaise` with `refundState = 'partial_pending_reconciliation'`, without mutating `app.paymentStatus` / `app.status` or maintaining a separate refund-ledger collection / automated admin reconciliation workflow.

---

## H. Final Verdict

**ACCEPTED FOR DEVELOPMENT/TESTING**

*(Production readiness must be assessed separately after resolving the limitations in Section G.)*
