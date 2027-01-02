# AVELON Stage 6.3.1.1 — Refund Reliability & Strict Webhook Matching Report

**Base commit**: `109149e5859df9715fa60ea0597ee11b795b9e5a`  
**Status**: **Implemented & Tested (fault-injected transport; live Razorpay refund API blocked/unconfigured)**

---

## 1. Objective
Eliminate uncertain refund failure ambiguity, remove unsupported provider idempotency header claims, eliminate amount-only webhook matching heuristics, and add explicit admin manual reconciliation for `unknown_outcome` refund requests.

## 2. Changes Implemented
- **Refund State Machine (`server/services/paymentService.ts`)**:
  - States tracked in `RefundRequestRecord.status` with append-only `statusHistory`: `created` -> `submitting` -> `pending` | `processed` | `failed` | `unknown_outcome` | `reconciliation_required`.
  - Removed unsupported `'X-Payout-Idempotency'` header claim on Razorpay refund requests. Refund safety now relies honestly on durable internal reservation + `receipt: reqRecord.id` correlation + webhook/manual reconciliation.
  - Added 15-second `AbortController` timeout on outbound refund calls.
  - **Uncertain outcomes fail locked**: timeouts, aborts, network errors (`ETIMEDOUT`, socket hang up), `408`/`429`/`5xx`, invalid JSON, missing `providerRefundId`, or thrown transport errors transition to `unknown_outcome` (NOT `failed`). Reserved refundable balance remains **locked**, and any new refund request on the same transaction is blocked with `409 { code: 'reconciliation_required' }` until reconciled.
  - **Confirmed rejections only release balance**: only explicit provider rejections (`400`/`401`/`403`/`404`/`422` JSON response, `providerStatus === 'failed'`, or `transportOutcome === 'confirmed_rejected'`) transition to `failed` and release reserved balance.
  - Added `reconcileAdminRefundRequest()` (`POST /api/admin/payments/:orderId/refunds/:requestId/reconcile`) requiring `outcome: 'processed' | 'failed'`, verification note (`>= 8` chars), and `providerRefundId` when resolving to `'processed'`. Marks matching `unmatchedRefundEvents` resolved.
  - Fixed `handleAdminInitiateRefund` (`server/controllers/paymentController.ts`) to forward machine-readable `code` (`unknown_outcome`, `reconciliation_required`, `unmatched_webhook_pending`, `provider_rejected`) on error responses. *(Bug caught by Stage 6.3.1.1 test suite.)*
- **Strict Webhook Matching (`server/services/paymentService.ts`)**:
  - Removed **all** amount-only fallback matching (`r.status === 'pending' && r.amountPaise === refundAmountPaise`) from both `refund.processed` and `refund.failed`.
  - When `tx.refundRequests` is non-empty, webhooks match **strictly by `providerRefundId`** and validate `paymentId`, `orderId`, `amountPaise`, and `currency`.
  - Any `no_matching_request_id`, `ambiguous_match`, `order_mismatch`, or `amount_mismatch` event is appended to `tx.unmatchedRefundEvents`, marks `tx.reconciliationStatus = 'reconciliation_required'`, emits `payment_refund_webhook_unmatched`, and notifies admins — with **zero mutation** to `refundedTotalPaise`, `refundRequests`, or `refundState`.
  - Preserved legacy dashboard-originated webhook handling when `tx.refundRequests` is empty/undefined (verified by Stage 5.2.1 & 6.3 suites).
  - **Bug fix caught by Stage 6.3.1.1 fault injection**: When a synchronous refund (`providerStatus: 'processed'`) already recorded an entry in `tx.refundEvents`, a later delayed `refund.processed` webhook with the exact matching `refundId`, `paymentId`, and `amountPaise` previously returned `409 Conflict`. Updated `handleRazorpayWebhook` to record the webhook idempotency key and return `200 { duplicate: true }`, rejecting `409` only on conflicting payload values.
- **Firestore Rules (`firestore.rules`)**:
  - Added deny-all client rules (`allow read, write: if false;`) for `unmatchedRefundEvents/{eventId}`.

## 3. Fault-Injection Verification (`REF-01` & `WH-01`)
| Scenario | Result |
|---|---|
| Timeout / `AbortError` after send -> `unknown_outcome`, balance locked, blocks new refund (`409 reconciliation_required`) | **PASS** |
| Pre-connect `ETIMEDOUT` -> `unknown_outcome` | **PASS** |
| Socket hang up / lost response -> `unknown_outcome` | **PASS** |
| HTTP `500` upstream error -> `unknown_outcome` | **PASS** |
| Duplicate admin submission (same `idempotencyKey`) -> `200 { duplicate: true }`, transport called once | **PASS** |
| Concurrent over-refund (`Promise.all`) -> exact `[201, 409]` | **PASS** |
| Confirmed rejection (`400`) -> `failed`, releases reserved balance | **PASS** |
| Partial + partial + full-after-partial + over-refund blocked (`409`) | **PASS** |
| Delayed + duplicate webhook after synchronous `processed` refund -> `200` ack, zero double counting | **PASS** |
| Manual reconciliation `unknown_outcome -> failed` (releases lock) and `unknown_outcome -> processed` (requires `providerRefundId`, updates totals) | **PASS** |
| Two identical-amount pending refunds + unknown `rfnd_*` ID -> logged to `unmatchedRefundEvents`, zero mutation to totals/requests | **PASS** |
| Known `providerRefundId` + mismatched amount -> logged as `amount_mismatch`, zero mutation | **PASS** |
| `refund.failed` with unknown `rfnd_*` ID -> logged as unmatched, zero mutation | **PASS** |

## 4. Honest Limitations & Remaining Blockers
- Live Razorpay TEST/LIVE API calls are not configured in this sandbox; all refund HTTP transport scenarios used the injected `setRazorpayRefundTransportForTest` harness.
- Because Razorpay's standard `/v1/payments/:id/refund` API does not guarantee an arbitrary idempotency header contract like payouts, operators must still reconcile `unknown_outcome` records against the Razorpay Dashboard before retrying.
