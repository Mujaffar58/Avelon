# AVELON — Stage 6.3.1 Financial Integrity Report

- **Base Commit Reference**: `2e44dc5bbee0325a346ff6922954ab4a128fa711` (`NO_DOT_GIT` inside build container; no new local commit SHA can be generated in-container)
- **Scope**: `FIN-01`, `FIN-02`, `FIN-03`, `OPS-01`
- **Live Transactions**: Strictly disabled (TEST mode only; unconfigured gateway returns HTTP `503`)
- **Catalogue Baseline**: Preserved untouched (31 categories / 31 services / 157 active options)

---

## FIN-01 — Partial Refund Revenue Calculation

- **Severity**: HIGH
- **Root Cause**: `computeAdminAnalytics()` previously treated partially refunded verified applications as 100% realized revenue (`totalServiceRevenue`, `totalGovtFees`, `totalGst`, and `byCategory`), did not deduplicate `refundEvents` by `refundId`, and did not expose reconciled `grossCaptured`, `refunded`, `netRealized`, and `pendingReconciliation` figures linked to `paymentTransactionsStore`.
- **Implementation**:
  - Updated `server/services/adminOpsService.ts`:
    - Added `getDeduplicatedRefundedPaise(tx)` to deduplicate `refundEvents` by `refundId` and bound cumulative refunds to `expectedAmountPaise`.
    - Computed exact gateway and manual verified totals: `grossCapturedAmountPaise`, `refundedAmountPaise`, `netRealizedAmountPaise`, `pendingReconciliationAmountPaise` (plus rupee fields and `ledgerReconciled: boolean` invariant check).
    - Proportionally excluded refunded portions from `totalGovtFees`, `totalServiceRevenue`, `totalGst`, and `byCategory` for applications linked to `partial_pending_reconciliation` transactions.
    - Excluded full refunds (`refund_completed` / `full_refunded`) from realized revenue while preserving historical payment records.
- **Test Evidence (Executed)**:
  - `server/tests/stage6-3-1-remediation.test.ts` — `[FIN-01] Partial refund excludes refunded portion from net realized revenue and reconciles ledger`: **PASS** (`grossCaptured=150000`, `refunded=40000`, `netRealized=110000`, `pendingReconciliation=60000`, `totalServiceRevenue=820`, `ledgerReconciled=true`).
  - `server/tests/stage6-3-1-remediation.test.ts` — `[FIN-01] Full refund zeros realized revenue for that payment and preserves gross captured history`: **PASS** (`grossCaptured=150000`, `refunded=90000`, `netRealized=60000`, `totalServiceRevenue=420`, `refundedApplications=1`, `ledgerReconciled=true`).
- **Remaining Limitations**: Proportional integer rounding (`Math.round`) across `govtFee`/`serviceFee`/`gstAmount` can differ by up to ±₹1 from paise-exact net figures; exact paise totals are always authoritative in `reconciliation`.

---

## FIN-02 — Admin Payment Reconciliation Ledger

- **Severity**: MEDIUM–HIGH
- **Root Cause**: No backend-authoritative admin endpoint existed to inspect individual payment transactions, refund state, remaining refundable balance, linked customer/application records, reconciliation status, and audit history.
- **Implementation**:
  - Added `listAdminPaymentLedger()` in `server/services/paymentService.ts` and `handleAdminListPayments()` in `server/controllers/paymentController.ts`.
  - Mounted `GET /api/admin/payments` protected by `requireAuth, requireAdmin` in `server/routes/index.ts`.
  - Supports search (`applicationId`, `orderId`, `paymentId`, `receipt`, customer name/email, service title), `paymentStatus` filter, `refundStatus` filter, and validated pagination (`limit` 1–200, `offset`).
  - Returns original, captured, refunded, pending-reserved, and remaining refundable amounts (paise & INR), customer summary, linked application summary, `refundEvents`, `refundRequests`, `reconciliationStatus`, scoped `auditHistory`, and reconciled filtered summary.
  - Zero gateway keys or webhook secrets are exposed.
- **Test Evidence (Executed)**:
  - `server/tests/stage6-3-1-remediation.test.ts` — `[SCALE-01] ... payment ledger`: **PASS** (exact search match, `refundedAmountPaise=60000`, `remainingRefundablePaise=40000`, verified webhook secret absent from response text).
- **Remaining Limitations**: Admin ledger API is implemented and verified; no new standalone frontend modal/tab redesign was added in this targeted remediation stage to keep existing UI layout untouched.

---

## FIN-03 — Admin-Initiated Razorpay TEST-Mode Refund Workflow

- **Severity**: HIGH
- **Root Cause**: Refunds could only arrive passively via Razorpay webhooks; admins had no backend-authoritative, idempotent, TEST-mode refund initiation workflow with pending/failed/delayed handling.
- **Implementation**:
  - Extended `PaymentTransaction` in `server/types/index.ts` with `refundRequests?: RefundRequestRecord[]` and `reconciliationStatus?: PaymentReconciliationStatus`.
  - Added `initiateAdminRazorpayRefund()` in `server/services/paymentService.ts`, `handleAdminInitiateRefund()` in `server/controllers/paymentController.ts`, and mounted `POST /api/admin/payments/:orderId/refund` (`requireAuth, requireAdmin, paymentRateLimit`).
  - Enforces TEST-mode only (blocks `tx.mode === 'live'` and `rzp_live_*` keys with HTTP `403`).
  - Returns honest HTTP `503` when Razorpay TEST credentials are unconfigured (never fabricates fake refund success).
  - Validates capture eligibility, linked application ownership consistency, `reason` (>=4 chars), `idempotencyKey` (>=6 chars), and remaining refundable balance minus both refunded and pending-reserved amounts.
  - Persists `'pending'` `RefundRequestRecord` before calling the provider API (or `setRazorpayRefundTransportForTest` strictly when `NODE_ENV=test` / `AVELON_TEST_MODE=1`).
  - Handles `processed`, `pending`, and `failed` responses cleanly; updated `processRazorpayWebhook()` to reconcile pending requests on `refund.processed` and handle `refund.failed` events idempotently.
  - Logs `payment_refund_requested`, `payment_refund_initiated`, `payment_refund_completed`, and `payment_refund_failed`.
- **Test Evidence (Executed)**:
  - `[FIN-03] Refund endpoint blocks customer/partner/staff and returns honest 503 when unconfigured`: **PASS** (`403` for customer/partner/staff and live-mode tx; `503` for unconfigured admin).
  - `[FIN-03] Duplicate refund prevention via idempotency key & webhook reconciliation (pending -> processed, failed)`: **PASS** (idempotent retry makes 1 provider call, over-refund blocked `409`, provider failure marked `'failed'`, `refund.processed` webhook settles pending refund, duplicate webhook acked idempotently, `refund.failed` webhook audited).
- **Remaining Limitations**: Live Razorpay TEST API outbound calls were not executed against Razorpay's live sandbox servers because `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` are unconfigured in this environment.

---

## OPS-01 — Manual Payment Verification Evidence & Duplicate Reference Blocking

- **Severity**: MEDIUM–HIGH
- **Root Cause**: `handleAdminVerifyManualPayment()` previously allowed marking non-Razorpay applications verified without requiring a UTR/reference number, verification reason, or cross-application duplicate reference protection.
- **Implementation**:
  - Added `ManualPaymentVerificationRecord` and `paymentVerificationSource?: 'manual' | 'gateway'` to `ServerApplication` in `server/types/index.ts`.
  - Updated `handleAdminVerifyManualPayment()` in `server/controllers/applicationController.ts`:
    - Requires normalized bank/UPI UTR/reference number (6–64 alphanumeric/slash/hyphen/underscore chars) and verification `reason` (>=4 chars).
    - Supports optional `evidenceNote` and `evidenceVaultFileId` (validated against `vaultMetaStore`).
    - Rejects reuse of the same normalized UTR/reference across different applications with HTTP `409` and logs `manual_payment_duplicate_ref_blocked`.
    - Records `verifiedById`, `verifiedByLabel`, `verifiedAtIso`, `method: 'manual'`, masked `upiRefMasked`, and clearly distinguishes `manual` vs `gateway` verification sources.
    - Preserves `409` blocking for Razorpay-bound orders and terminal applications.
  - Updated existing test fixtures in `server/tests/stage5-remediation.test.ts` and `server/tests/stage6-e2e-validation.test.ts` to supply valid test UTR and reason values.
- **Test Evidence (Executed)**:
  - `[OPS-01] Manual payment verification requires UTR & reason, stores metadata, and blocks duplicate reference reuse`: **PASS**.
  - `server/tests/stage5-remediation.test.ts` & `server/tests/stage6-e2e-validation.test.ts`: **PASS**.
- **Remaining Limitations**: Duplicate reference detection currently scans `applicationsStore` in memory (authoritative for single-journal/hydrated runtime); multi-instance Firestore uniqueness transactions should be added prior to high-volume multi-node production.
