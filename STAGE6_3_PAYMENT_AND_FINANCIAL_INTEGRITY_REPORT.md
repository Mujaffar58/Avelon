# AVELON — Stage 6.3 Payment & Financial Integrity Report

**Stage:** 6.3  
**Payment Mode in Audit:** Razorpay Test/Webhook Simulation (`rzp_test_` / HMAC-SHA256 signed payloads). Live Razorpay keys intentionally disabled.

---

## 1. Controls Verified Working

| Financial Control | Status | Evidence |
|---|---|---|
| Server-side fee calculation from active catalogue (`31/31/157`) ignoring client-submitted totals | **PASS** | `stage6-e2e-validation`, `stage6-2-validation`, `stage6-3-business-ops` |
| Immutable `serviceConfigSnapshot` saved per application | **PASS** | `stage6-3-business-ops`, `stage5-2-1-webhook-integrity` |
| Razorpay signature, currency (`INR`), exact paise amount, cross-order binding, replay & duplicate rejection | **PASS** | `stage5-2-payment-integrity` & `stage5-2-1-webhook-integrity` (10/10) |
| Manual `verify-payment` blocked on Razorpay-bound orders (`409`) | **PASS** | `stage6-3-business-ops`, `stage6-e2e-validation` |
| Partial refund webhook tracks cumulative paise, rejects overpayment (`400`), keeps tx `'successful'` with `refundState: 'partial_pending_reconciliation'` | **PASS** | `stage5-2-1-webhook-integrity`, `stage6-3-business-ops` |
| Full refund webhook marks tx `'refund_completed'` AND reconciles linked `app.paymentStatus` + cancels unpaid payout | **PASS** (Fixed **FIN-01**) | `stage6-3-business-ops` (`FIN-01`, `FIN-01b`), `stage5-2-1-webhook-integrity` |
| Payout settlement blocked on unpaid (`409`), full refund (`409`), and pending partial refund (`409`) | **PASS** (Fixed **FIN-01**) | `stage6-3-business-ops` |
| Full refund after settled payout preserves history and emits clawback warning audit + admin notification | **PASS** (Fixed **FIN-01**) | `stage6-3-business-ops` (`FIN-01b`) |
| `getVerifiedReceipt()` blocks receipt issuance on `refund_completed` | **PASS** | Source audit (`server/services/paymentService.ts:1604-1618`) |
| Analytics separates realized verified revenue from pending, refunded, and cancelled/rejected orders | **PASS** (Fixed **FIN-02**) | `stage6-3-business-ops` (`FIN-02`) |
| Voided/failed/refunded assigned apps produce `partnerShare = 0` & `payoutStatus = 'not_applicable'` | **PASS** (Fixed **OPS-01**) | `stage6-3-business-ops`, `stage6-2-validation` |

---

## 2. Financial Integrity Findings

### FIN-01 — Refund Webhook Missing Application/Payout Reconciliation (**FIXED: Y**)
- **Severity:** High
- **Files:** `server/services/paymentService.ts`, `server/controllers/adminController.ts`
- **Root Cause:** `refund.processed` updated `paymentTransactionsStore` only, leaving `app.paymentStatus` as `'verified'` and allowing `handleSettlePayout` to settle payouts on refunded orders.
- **Fix Verified:** Full and partial refunds now reconcile `boundApp`, persist dirty flags, emit timeline/notifications (including clawback warning when already settled), and enforce payout settlement `409` guards.

### FIN-02 — Analytics Inflated by Unpaid/Voided/Refunded Orders (**FIXED: Y**)
- **Severity:** High
- **Files:** `server/services/adminOpsService.ts`
- **Root Cause:** `computeAdminAnalytics()` aggregated `govtFee`, `serviceFee`, and `gstAmount` across all rows unconditionally.
- **Fix Verified:** Only verified, non-voided, non-refunded rows contribute to realized revenue and category revenue; `pendingPaymentApplications`, `pendingOrderValue`, `refundedApplications`, and `cancelledOrRejectedApplications` are surfaced separately.

### FIN-03 — No Admin-Initiated Refund or Payment Ledger API (**FIXED: N — Gap**)
- **Severity:** High (Operational Gap)
- **Affected Files:** `server/routes/index.ts`, `server/services/paymentService.ts`
- **Reproduction Steps:** Inspect mounted routes under `/api/admin/*` and `/api/payments/*`.
- **Actual Impact:** Staff/admins cannot list all gateway payment transactions (`GET /api/admin/payments`) or trigger full/partial refunds through AVELON — refunds must currently be issued inside the Razorpay Dashboard and reconciled back via signed `refund.processed` webhook.
- **Root Cause:** Outbound Razorpay Refunds API integration and admin payments table were not built in prior stages.
- **Recommended Correction:** Add `GET /api/admin/payments` (paginated, filterable by status/refundState) and a gated `POST /api/admin/payments/:orderId/refund` endpoint calling Razorpay's official Refunds API with idempotency keys, reason, and RBAC (admin-only).
- **Fixed:** N (requires live/test gateway contract and must not fabricate refund success).
- **Test Evidence:** Source audit of `server/routes/index.ts`.
- **Remaining Limitation:** Refunds must be triggered directly in the Razorpay Dashboard until built; inbound webhooks now reconcile them cleanly.
