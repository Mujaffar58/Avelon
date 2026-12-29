# AVELON — Stage 6.3 Business Operations Report

**Stage:** 6.3 — Admin Queue, Partner Desk, Payouts & Support Operations

---

## 1. Admin Operations Assessment

| Capability | Endpoint / File | Status | Notes / Evidence |
|---|---|---|---|
| **Queue listing** | `GET /api/admin/applications` | **PASS** (Scalability gap `SCALE-01`) | Returns all applications + active approved partners only; lacks pagination |
| **Partner assignment eligibility** | `POST /api/admin/applications/:id/assign` | **PASS** | Enforces `role === 'partner'`, `status === 'active'`, `partnerDetails.status === 'approved'`; blocks terminal apps (`409`); writes `assignmentHistory` |
| **Manual payment verification** | `POST /api/admin/applications/:id/verify-payment` | **PASS** (Gap `OPS-03`) | Blocks Razorpay-bound orders (`409`) and terminal apps (`409`), blocks reject-after-verify (`409`); **gap:** does not require UTR/reference text on non-Razorpay verify |
| **Workflow status & remarks** | `POST /api/admin/applications/:id/status`, `/remarks`, `/internal-notes` | **PASS** (Fixed **OPS-01**) | Admin-only fields blocked for partners; completion promotes `payoutStatus = 'pending'` only if payment is verified/successful |
| **Audited contact reveal** | `POST /api/applications/:id/reveal-contact` | **PASS** | Requires owner-granted consent + active assignment/admin + ≥4-char reason; never logs raw phone number; sets `no-store` |
| **Partner payout controls** | `POST /api/admin/payouts/:id/settle` | **PASS** (Fixed **FIN-01**) | Strict transition map; blocks unsettled/unpaid (`409`), full refund (`409`), and pending partial refund reconciliation (`409`) |
| **Admin analytics** | `GET /api/admin/analytics` | **PASS** (Fixed **FIN-02**) | Separates realized verified revenue from pending, refunded, and cancelled/rejected orders |
| **Support tickets & internal notes** | `/api/admin/tickets/*` | **PASS** | Staff/admin RBAC enforced; internal notes never trigger customer notifications and are stripped from customer views |
| **Broadcast notifications** | `POST /api/admin/broadcast` | **PASS** | Validates explicit audience (`all|customer|partner|admin`), properly scoped |
| **Audit log pagination** | `GET /api/admin/audit` | **PASS** | Paginated (`limit`, `offset`) and secret-free |
| **Partner onboarding (approve/reject)** | `POST /api/admin/partners/:userId/decision` | **PASS** (Gap **OPS-02**) | Strict `'approve' | 'reject'` validation; **no `suspend` / `reactivate` action** |
| **Admin refund initiation / payments ledger** | Missing routes | **GAP** (**FIN-03**) | No `GET /admin/payments` or `POST /admin/payments/:orderId/refund` endpoint exists |

---

## 2. Partner Operations Assessment

| Capability | Endpoint / File | Status | Notes |
|---|---|---|---|
| **Assigned-case visibility** | `GET /api/partner/applications` | **PASS** (Gap `SCALE-01`) | Strictly scoped by `isPartnerAssignedToApplication()`; no pagination |
| **Restricted status updates** | `POST /api/partner/applications/:id/status` | **PASS** | Uses `ALLOWED_PARTNER_STATUSES`; blocks payment/refund/rejection/cancellation transitions and terminal records (`409`) |
| **Document access** | `GET /api/vault/files/:fileId` | **PASS** (Fixed **SEC-01**) | Strictly owner, admin, or assigned partner of linked app; now audited via `vault_file_accessed` |
| **Partner payout visibility** | `GET /api/partner/payouts` | **PASS** (Fixed **OPS-01**) | Scoped strictly to own assigned apps; voided/failed/refunded cases yield `partnerShare = 0` & `not_applicable` |
| **Partner suspension / reassignment** | `decidePartnerApplicant` | **GAP** (**OPS-02**) | Rejecting an approved partner demotes role to `'customer'` (revoking access on next request), but there is no dedicated reversible `suspend`/`reactivate` status or automatic reassignment warning for open cases |

---

## 3. Open Operational Findings

### OPS-02 — Missing Partner Suspension / Reactivation Lifecycle
- **Severity:** Medium
- **Affected Files:** `server/controllers/adminController.ts:124`, `server/services/authService.ts:1039`
- **Reproduction Steps:** Attempt to temporarily suspend an approved partner without permanently rejecting them.
- **Actual Impact:** Only `'approve' | 'reject'` exist. Rejecting demotes the partner to `'customer'` and requires manual handling of already-assigned open applications.
- **Root Cause:** `PartnerDetails.status` only models `'pending' | 'approved' | 'rejected'`.
- **Recommended Correction:** Add `'suspended'` state and admin `suspend`/`reactivate` actions with optional open-case reassignment prompt.
- **Fixed:** N (documented gap; out of scope for minimal remediation).
- **Test Evidence:** Source audit of `adminController.ts` and `authService.ts`.
- **Remaining Limitation:** Use `reject` or admin account disablement for emergency partner revocation today.

### OPS-03 — Manual Payment Verification Lacks Mandatory Reference Note
- **Severity:** Medium
- **Affected Files:** `server/controllers/applicationController.ts:349-429`
- **Reproduction Steps:** Call `POST /api/admin/applications/:id/verify-payment` with `{ decision: "verify" }` on a non-Razorpay pending request.
- **Actual Impact:** Admins can mark a manual/UPI payment verified without recording a bank/UTR reference number or reconciliation note in the audit trail.
- **Root Cause:** `handleAdminVerifyManualPayment` does not require a `reference` / `note` field.
- **Recommended Correction:** Require a non-empty masked reference/reconciliation note on manual verify (with UI input in `AdminQueueView`) while preserving Razorpay-order blocking.
- **Fixed:** N (deferred to avoid breaking existing API contract without coordinated UI/test update).
- **Test Evidence:** Source audit + `stage6-3-business-ops.test.ts` confirms Razorpay-bound orders return `409`.
- **Remaining Limitation:** Operational SOP must require bank/UPI statement verification before manual approval.

### SCALE-01 — Unpaginated Operational List Endpoints
- **Severity:** Medium
- **Affected Files:** `server/controllers/applicationController.ts` (`handleAdminListApplications`, `handlePartnerListApplications`, `handleMyApplications`), `server/controllers/adminController.ts` (`handlePartnerPayouts`)
- **Reproduction Steps:** Inspect handler implementations returning `Array.from(...values())` without `limit`/`offset` or cursor pagination.
- **Actual Impact:** At thousands of applications/payout rows, memory, response latency, and bandwidth degrade.
- **Root Cause:** Only `handleAdminAudit` and `handleListNotifications` currently use `paginateRecords`.
- **Recommended Correction:** Add cursor/offset pagination with sensible default caps (`limit <= 100`) and search filters.
- **Fixed:** N.
- **Test Evidence:** Source audit.
- **Remaining Limitation:** Suitable for initial pilot volumes (<500–1,000 active applications).
