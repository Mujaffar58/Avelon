# AVELON — Stage 6 Targeted Remediation Report

**Date:** 2026-12-28  
**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Scope:** Minimal, surgical fixes for concrete defects found during Stage 6 code inspection. Zero redesign, zero catalogue edits, zero WhatsApp API additions, zero live Razorpay changes.

---

## Fixes Implemented (11 Files Modified)

| Severity | Finding | File(s) Modified | Fix Summary | Verification |
|---|---|---|---|---|
| **CRITICAL** | Encrypted file uploads silently skipped for Firebase Auth and refreshed cookie-session users because `getAuthToken()` is in-memory only | `src/components/ServiceRequestPage.tsx`, `src/utils/workflowApi.ts` | Removed `getAuthToken()` gate; upload now runs whenever `!previewMode` and forwards `firebaseIdToken` when signed in with Firebase (cookies/Bearer handled transparently by server). | `[Code Inspection]`, `[Build / tsc]` |
| **HIGH** | Customer document re-upload never uploaded actual file bytes (saved metadata only) | `src/components/ApplicationsView.tsx`, `src/utils/workflowApi.ts` | Stored picked `File` object in state; `handleSubmitReupload` encrypts & uploads bytes via `uploadEncryptedVaultFile` (with `firebaseIdToken`) before calling `resubmitApplicationDocument`. | `[Code Inspection]`, `[Build / tsc]` |
| **HIGH** | Google/Firebase-only customers received `401` on Razorpay order creation/verify and encrypted Smart Vault upload/preview/delete | `src/utils/workflowApi.ts`, `src/components/ServiceRequestPage.tsx`, `src/components/SmartVaultManager.tsx`, `src/components/VaultScanPreviewModal.tsx` | Added optional `options?: { firebaseIdToken?: string }` to `resubmitApplicationDocument`, `uploadEncryptedVaultFile`, `fetchEncryptedVaultBlob`, `deleteEncryptedVaultFile`, `createRazorpayOrder`, and `verifyRazorpayPayment`, and passed `firebaseIdToken` at every call site. | `[Code Inspection]`, `[Build / tsc]` |
| **HIGH** | Unpaid, failed, cancelled, and refunded applications rendered green `"Sandbox OK"` / `"Sandbox Confirmed"` labels | `src/components/AdminQueueView.tsx`, `src/components/CaseInspectorDrawer.tsx`, `src/components/PrintableReceiptModal.tsx` | Mapped every `PaymentStatus` (`verified`, `successful`, `upi_pending_verify`, `pending`, `initiated`, `failed`, `cancelled`, `refund_initiated`, `refund_completed`, `sandbox_confirmed`) to accurate labels, icons, and color tones. | `[Code Inspection]`, `[Build / tsc]` |
| **HIGH** | `"Mark Pending"` button on verified payments actually sent `decision: 'reject'` (backend returns `409`) | `src/components/CaseInspectorDrawer.tsx` | Removed misleading `"Mark Pending"` button for already-verified payments; displays read-only `"Verified"` indicator and shows reconciliation note for Razorpay-bound unpaid orders. | `[Code Inspection]`, `[Build / tsc]` |
| **HIGH** | Manual payment verification allowed mutating terminal applications and Razorpay-bound unpaid orders | `server/controllers/applicationController.ts` | Added `TERMINAL_APPLICATION_STATUSES` guard (`409`) and blocked manual `verify` when `app.razorpayOrderId` is bound to an unverified order (`409`). Preserved CTR-02 compatibility for non-Razorpay manual verification & idempotent duplicate response. | `[Automated Test]` (S6-12, S6-13, Stage 5 CTR-02) |
| **MEDIUM** | Deleting a Smart Vault file left dangling `vaultFileId` references on application documents | `server/controllers/vaultController.ts` | Cleared `vaultFileId` and `encrypted = false` on matching `app.documents` entries, added `reuploadNote`, and marked applications dirty prior to flush. | `[Automated Test]` (S6-17) |
| **MEDIUM** | `handleLinkVaultFile` lacked terminal status guard, 15-doc cap, and audit log entry; `handleResubmitDocument` lacked 15-doc cap | `server/controllers/vaultController.ts`, `server/controllers/applicationController.ts`, `server/types/index.ts`, `src/types/avelon.ts` | Added terminal `409` guard, 15-doc `400` cap on both endpoints, and `'vault_file_linked'` audit action type & log emission. | `[Automated Test]` (S6-16) |
| **MEDIUM** | Smart Vault UI delete ignored backend errors and silently removed cards | `src/components/SmartVaultManager.tsx` | Awaited `deleteEncryptedVaultFile`; surfaces error and preserves UI row on non-404 failures. | `[Code Inspection]`, `[Build / tsc]` |
| **MEDIUM** | `CaseInspectorDrawer` swallowed `res.err.error` on status and PAN detail saves | `src/components/CaseInspectorDrawer.tsx` | Captured and displayed exact backend error strings on failed saves. | `[Code Inspection]`, `[Build / tsc]` |
| **MEDIUM** | `AdminQueueView` blocked reverting handler dropdown to `"Unassigned"`; `PartnerDeskView` hid re-upload banner for `Documents Required` / `Correction Required`; `ApplicationsView` showed `Escalate` on terminal statuses | `src/components/AdminQueueView.tsx`, `src/components/PartnerDeskView.tsx`, `src/components/ApplicationsView.tsx` | Fixed all three UI guards directly with minimal diffs. | `[Code Inspection]`, `[Automated Test]` (S6-19 unassign), `[Build / tsc]` |

---

## Exact Files Modified
1. `server/controllers/applicationController.ts`
2. `server/controllers/vaultController.ts`
3. `server/types/index.ts`
4. `src/types/avelon.ts`
5. `src/utils/workflowApi.ts`
6. `src/components/ServiceRequestPage.tsx`
7. `src/components/ApplicationsView.tsx`
8. `src/components/SmartVaultManager.tsx`
9. `src/components/VaultScanPreviewModal.tsx`
10. `src/components/AdminQueueView.tsx`
11. `src/components/CaseInspectorDrawer.tsx`
12. `src/components/PrintableReceiptModal.tsx`
13. `src/components/PartnerDeskView.tsx`

## New Files Added (Stage 6 Validation & Deliverables)
1. `server/tests/stage6-e2e-validation.test.ts`
2. `STAGE6_FULL_APPLICATION_AUDIT.md`
3. `STAGE6_E2E_TEST_MATRIX.md`
4. `STAGE6_REMEDIATION_REPORT.md`
5. `STAGE6_BUSINESS_READINESS_REPORT.md`

---

## Intentionally NOT Changed in Stage 6
- **31 categories, 31 services, 157 active options** — untouched.
- **No WhatsApp Business API / automated messaging** — human-assisted **"Avelon Services"** ops model respected.
- **Customer phone masking rules** — deferred pending explicit DPDP policy decision on how staff reveal contact details.
- **Persistence architecture & Firestore N+1 cold-start loader** — documented for post-pilot scaling; not rewritten during validation.
- **Live Razorpay activation / production deployment / Stage 7** — strictly out of scope.
