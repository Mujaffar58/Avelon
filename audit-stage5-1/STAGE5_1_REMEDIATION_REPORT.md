# AVELON — Stage 5.1 Remediation Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Date**: 2026-12-28  
**Scope**: Targeted remediation of five independent Stage 5 audit findings (`5.1-A` through `5.1-E`). No rebuild, no redesign, no database reset, no live payments, no production deployment.

---

## A. Executive Summary

All five Stage 5.1 audit findings have been remediated with minimal, surgical changes preserving all existing customer, partner, staff, and administrator workflows, the Service Studio, the approved Option 1 Home `LiveTrackingBanner`, and the full baseline catalogue (31 categories, 31 services, 157 active options).

- **5.1-A (Consult First Financial Integrity)**: `FIXED AND VERIFIED`
- **5.1-B (Razorpay Order Binding)**: `FIXED AND VERIFIED` (automated mock-gateway + webhook contract tests; live Razorpay TEST API check remains `BLOCKED BY ENVIRONMENT`)
- **5.1-C (Duplicate Payment Verification)**: `FIXED AND VERIFIED`
- **5.1-D (Strict Broadcast Audience Validation)**: `FIXED AND VERIFIED`
- **5.1-E (Canonical Application Data Source)**: `FIXED AND VERIFIED` (code + backend sync + canonical merge logic verified; live browser offline Firestore mirror check remains `BLOCKED BY ENVIRONMENT`)

**Final Verdict**: **Stage 5.1 Accepted for Development/Testing** (not approved for live production launch until blocked live Cloud Firestore/Storage and live Razorpay TEST-mode checks are executed).

---

## B. Pre-Remediation Baseline

Inspected baseline before edits:
- `server/types/index.ts` — lacked `RequestMode`, `standardBaseFee`, `selectedBaseFee`, `currency`, `feeCalculationVersion`, `calculatedAtIso`, and `payment_conflict` audit action.
- `server/repositories/catalogueRepo.ts` — `resolveServiceFee` accepted no `requestMode` parameter and always computed Pay Now fees regardless of `consultFirstEnabled` / `consultationFee`.
- `server/services/applicationService.ts` — `submitApplication` and `syncApplicationsBatch` did not validate or persist `requestMode` or full financial snapshots; `syncApplicationsBatch` mutated `updatedAt` and `notes` on existing records.
- `server/services/paymentService.ts` — `createRazorpayOrder` did not validate bound application `serviceId`, `serviceOption`, `requestMode`, terminal/ineligible statuses, duplicate active orders, or bind `app.razorpayOrderId`; `verifyRazorpayPayment` lacked concurrency locking, cross-transaction `paymentId` uniqueness, full binding checks, and strict duplicate verification matching; `processRazorpayWebhook` scanned applications linearly, skipped currency and untracked-order checks, and risked overwriting verified `paymentId`.
- `server/controllers/adminController.ts` — `handleAdminBroadcast` silently fell back any unknown or missing `audience` to `'all'`.
- `src/components/ServiceRequestPage.tsx` — silently swallowed secondary Firestore mirror failures via `.catch(() => undefined)` without surfacing a sync notice, and overwrote returned backend fields with client-derived objects.
- `src/App.tsx` — inline `mergeApplications` lacked explicit pinning of canonical backend fields.

---

## C. Finding-by-Finding Results

| ID | Priority | Finding | Status | Summary of Remediation |
| --- | --- | --- | --- | --- |
| **5.1-A** | HIGH | Consult First Financial Integrity | `FIXED AND VERIFIED` | Added strict `normalizeRequestMode` + `resolveServiceFeeDetailed` (`FEE_CALCULATION_VERSION = '5.1.0'`) computing authoritative server-side fees for both `pay_now` and `consult_first`. Rejects invalid/conflicting modes, disabled `consultFirstEnabled`, and invalid `consultationFee`; treats omitted `consultationFee` on enabled services explicitly as `₹0` (never falls back to Pay Now). Persists full financial snapshot while keeping historical records readable unchanged. |
| **5.1-B** | HIGH | Razorpay Order Binding | `FIXED AND VERIFIED` | `createRazorpayOrder` binds immutably to `applicationId`, `ownerId`, `serviceId`, `serviceOptionId`, `requestMode`, `currency: 'INR'`, integer `expectedAmountPaise`, `orderId`, and creation timestamp; blocks terminal/ineligible/paid apps and duplicate active orders; rejects gateway amount/currency mismatches; persists binding + `app.razorpayOrderId` with rollback on persistence failure. `verifyRazorpayPayment` adds in-process concurrency guard (`verifyingOrders`), cross-order `paymentId` uniqueness, and full application binding validation. `processRazorpayWebhook` rejects untracked orders, currency mismatches, amount mismatches, cross-order `paymentId` reuse, conflicting `paymentId` on verified transactions, and performs direct bound-application lookup. Live Razorpay TEST checkout remains `BLOCKED BY ENVIRONMENT`. |
| **5.1-C** | MEDIUM | Duplicate Payment Verification | `FIXED AND VERIFIED` | Returns `{ verified: true, duplicate: true }` ONLY when the transaction is already verified/successful AND `orderId`, `paymentId`, `applicationId`, and caller ownership all match. Any mismatch returns HTTP `409` (or `403` for cross-account), performs zero state mutation, emits zero duplicate notifications, and records a `payment_conflict` audit event. |
| **5.1-D** | MEDIUM | Strict Broadcast Audience Validation | `FIXED AND VERIFIED` | Replaced silent fallback-to-`'all'` with explicit allowlist `ALLOWED_BROADCAST_AUDIENCES = {'all', 'customer', 'partner', 'admin'}`. Missing, empty, non-string, or unknown values return HTTP `400`. Preserved `targetScreen` validation, role isolation, and response contract. |
| **5.1-E** | MEDIUM | Canonical Application Data Source | `FIXED AND VERIFIED` | Extracted pure `mergeCanonicalApplications` and `classifySubmissionOutcome` in `src/utils/applicationMerge.ts`. Backend always wins on status, paymentStatus, fees, requestMode, assignment, Razorpay IDs, documents, timeline, and snapshot. `ServiceRequestPage.tsx` keeps the returned backend record authoritative, awaits the secondary Firestore mirror safely without invalidating backend success, and surfaces a clear `syncNotice` distinguishing (1) backend failed, (2) backend succeeded + mirror failed, and (3) both succeeded. `syncApplicationsBatch` never overwrites existing server-owned fields. |

---

## D. Modified & Created Files

**Backend**
- `server/types/index.ts` — added `RequestMode`, `payment_conflict` audit action, and optional financial snapshot fields (`requestMode`, `standardBaseFee`, `selectedBaseFee`, `currency`, `feeCalculationVersion`, `calculatedAtIso`).
- `server/repositories/catalogueRepo.ts` — added `FEE_CALCULATION_VERSION`, `normalizeRequestMode`, `resolveServiceFeeDetailed`; kept `resolveServiceFee` as backward-compatible wrapper.
- `server/services/applicationService.ts` — strict `requestMode` extraction/conflict detection, authoritative pricing ignoring client fee fields, full snapshot persistence, accurate `paymentMode`, and non-destructive `syncApplicationsBatch`.
- `server/services/paymentService.ts` — immutable order binding, active-order dedup, ineligible-status blocking, gateway mismatch checks, persistence rollback, concurrency lock, cross-tx `paymentId` check, strict duplicate conflict handling, hardened webhook validation.
- `server/controllers/paymentController.ts` — forwarded `requestMode`, exposed `existingOrderId` on 409 duplicate active order, avoided unnecessary flushes on blocked duplicate/conflict outcomes.
- `server/controllers/adminController.ts` — strict `ALLOWED_BROADCAST_AUDIENCES` validation returning HTTP `400` on missing/unknown values.

**Frontend**
- `src/types/avelon.ts` — aligned optional Stage 5.1 financial snapshot fields on `ApplicationRecord`.
- `src/utils/workflowApi.ts` — added optional `requestMode` on submission and order API payloads; aligned `'admin'` in broadcast audience typing.
- `src/utils/applicationMerge.ts` *(new)* — shared pure `mergeCanonicalApplications` and `classifySubmissionOutcome` helpers.
- `src/components/ServiceRequestPage.tsx` — sent explicit `requestMode`, preserved canonical backend record, awaited secondary Firestore mirror safely, rendered `syncNotice` on confirmation screen.
- `src/App.tsx` — switched `mergeApplications` to shared `mergeCanonicalApplications`.

**Tests & Report**
- `server/tests/stage5-1-integrity.test.ts` *(new)* — comprehensive 8-group automated suite for Findings `5.1-A` through `5.1-E`.
- `server/tests/stage3-security.test.ts` — aligned stale hardcoded `10700` webhook fixture amount to `Math.round(appA.totalAmount * 100)` + `currency: 'INR'` (no production check weakened).
- `server/tests/stage3-1-persistence.test.ts` — registered bound `PaymentTransaction` for `order_dr_001` before posting DR webhook fixture (no production check weakened).
- `audit-stage5-1/STAGE5_1_REMEDIATION_REPORT.md` *(new)* — this report.

---

## E. Financial Integrity — Worked Examples (Synthetic, Verified)

Using baseline service `pan-card` (first active option standard fee: `₹199`, 18% GST: `₹36`, total: `₹235`):

| Scenario | `requestMode` | `standardBaseFee` | `selectedBaseFee` | `serviceFee` | `gstAmount` | `totalAmount` | Client Tamper Sent | Server Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Pay Now | `pay_now` | ₹199 | ₹199 | ₹199 | ₹36 | **₹235** | `totalAmount: 1`, `discount: 999` | Ignored tamper; persisted **₹235** (`INR`, `v5.1.0`) |
| Consult First (Free) | `consult_first` | ₹199 | ₹0 | ₹0 | ₹0 | **₹0** | `totalAmount: 99999` | Ignored tamper; persisted **₹0** (`INR`, `v5.1.0`) |
| Consult First (Paid — catalogue v2 `consultationFee: 150`) | `consult_first` | ₹199 | ₹150 | ₹150 | ₹27 | **₹177** | `serviceFee: 5`, `gstAmount: 0` | Ignored tamper; persisted **₹177** (`INR`, `v5.1.0`) |
| Consult First (Disabled service) | `consult_first` | — | — | — | — | — | — | Rejected **HTTP 400** (no fallback to Pay Now) |
| Invalid / Conflicting mode | `'bypass_free'` / mismatch | — | — | — | — | — | — | Rejected **HTTP 400** |

**Historical Snapshot Preservation**: Earlier Pay Now application remained `₹235` in both top-level fields and `serviceConfigSnapshot` after catalogue v2 changed `pan-card` consultation pricing.

---

## F. Payment Integrity Summary

Verified against isolated synthetic `local_journal` state and mocked Razorpay order HTTP endpoint:
- Order creation blocks cross-customer (`403`), wrong `serviceId` (`400`), wrong `serviceOption` (`400`), wrong `requestMode` (`400`), `₹0` consult-first orders (`400`), terminal/cancelled apps (`409`), gateway currency/amount mismatch (`502`), and duplicate active orders (`409`).
- Order binding persists `transactionId`, `orderId`, `applicationId`, `ownerId`, `serviceId`, `serviceOptionId`, `requestMode`, `currency: 'INR'`, integer `expectedAmountPaise`, `createdAtIso`, and updates `app.razorpayOrderId` before returning success, rolling back if persistence fails.
- Duplicate verification returns `200 { duplicate: true }` with zero extra notifications ONLY when `orderId`, `paymentId`, `applicationId`, and caller ownership all match; mismatches (`paymentId`, wrong `applicationId`, missing `applicationId`) return `409`, cross-customer returns `403`, cross-order `paymentId` reuse returns `409`, and all conflicts emit `payment_conflict` audit events.
- Webhook validates HMAC (`401`), untracked `orderId` (`400`), currency (`400`), integer paise amount (`400`), cross-order `paymentId` (`409`), conflicting `paymentId` on already-verified orders (`409`), bound application ownership/service/option/mode/amount, and idempotent exact replay (`200 { duplicate: true }`).

---

## G. Application Data Integrity Summary

- Backend (`POST /api/applications`, `GET /api/applications/mine`, `POST /api/applications/sync`) is the single canonical source of truth.
- `mergeCanonicalApplications` ensures stale Firestore mirror fields (`status`, `paymentStatus`, `totalAmount`, `requestMode`, `assignedTo`, `assignedPartnerUserId`, `razorpayOrderId`, `razorpayPaymentId`, `documents`, `publicTimeline`, `serviceConfigSnapshot`) never overwrite newer backend values.
- `syncApplicationsBatch` refuses to overwrite any existing application's authoritative server-owned fields.
- `ServiceRequestPage.tsx` handles secondary Firestore mirror failure non-destructively and surfaces a clear `role="status"` notice on the confirmation card so backend success is never hidden or falsely rolled back.

---

## H. Regression Verification Results

| Check | Command / Tool | Result |
| --- | --- | --- |
| Stage 5.1 Integrity Suite | `npx tsx server/tests/stage5-1-integrity.test.ts` | **PASS — 8/8** |
| Stage 5 Remediation Suite | `npx tsx server/tests/stage5-remediation.test.ts` | **PASS — 15/15** |
| Stage 3 Security & Restart Suite | `npx tsx server/tests/stage3-security.test.ts` | **PASS — 16/16 + subprocess restart checks** |
| Stage 3.1 Persistence & DR Suite | `npx tsx server/tests/stage3-1-persistence.test.ts` | **PASS — 13/13** (`localJournalPassed: 3`, `contractDriverPassed: 10`) |
| Firestore Rules Lint | `npx eslint firestore.rules` | **PASS — 0 errors** |
| Production Build | `compile_applet` | **PASS — Build succeeded** |
| TypeScript Check | `lint_applet` (`tsc --noEmit`) | **PASS — 0 errors** |
| Catalogue Baseline Check | Automated in `5.1-A.1` | **PASS — 31 categories, 31 services, 157 active options** |

---

## I. Remaining Risks & Environment-Blocked Checks

The following checks could **not** be executed against live infrastructure in this container and remain `BLOCKED BY ENVIRONMENT`:
1. **Live Cloud Firestore & Cloud Storage** (`liveCloudFirestoreVerified: false`, `liveCloudStorageVerified: false`) — contract drivers passed, no live GCP project writes executed.
2. **Firebase Local Emulator** (`emulatorVerified: false`) — `java` runtime is not installed in this container.
3. **Live Razorpay TEST-mode Checkout & Real Webhook Delivery** — order creation/verification/webhook logic was verified using synthetic HMAC signatures and a local mocked HTTP intercept; no live Razorpay API calls or real merchant keys were used.
4. **In-Process Concurrency Lock Scope** — `verifyingOrders` protects concurrent verification within a single Node.js instance; multi-instance horizontal scaling should additionally enforce distributed locking/transactions in Firestore before production launch.

---

## J. Final Verdict

**Stage 5.1 Accepted for Development/Testing.**

All five findings (`5.1-A` through `5.1-E`) are implemented and verified by automated regression tests, TypeScript checks, Firestore rules linting, and a clean production build. The application is **not** declared production-ready pending execution of the environment-blocked live cloud, emulator, multi-instance concurrency, and Razorpay TEST-mode verification checks listed in Section I.
