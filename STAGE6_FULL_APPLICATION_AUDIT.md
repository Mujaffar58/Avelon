# AVELON — Stage 6 Full Application Audit

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Stage:** 6 — End-to-End Application & Business Workflow Validation  
**Date:** 2026-12-28  
**Scope:** Full-stack audit, targeted safe remediation, and automated validation (no rebuild, no redesign, 31/31/157 catalogue preserved, zero live Razorpay keys enabled, zero WhatsApp API added).

---

## Evidence Classification Legend
- **[Code Inspection]** — Direct static inspection of source code, rules, and configuration.
- **[Automated Test]** — Executed Node/TSX suite in an isolated temp directory with synthetic data.
- **[Local Integration Test]** — Express HTTP API + persistence/crypto/backup round-trip executed locally against `local_journal`.
- **[Build / Static Analysis]** — `tsc --noEmit`, Vite production build (`dist/`), and `npx eslint firestore.rules`.
- **[Not Executed — Blocker]** — Emulator, live Cloud Firestore/Storage, live Razorpay checkout/webhook, or manual browser UI walkthrough not executed in this environment.

---

## Phase A — Complete System Inventory
- **Backend (`server.ts`, `server/`):** Express API mounted under `/api` with routes for health/readiness, auth/admin bootstrap/MPIN, sessions & DPDP privacy, catalogue & Service Studio versioning, applications & messaging, admin/partner operations, analytics & payouts, support tickets, broadcasts, AES-256-GCM encrypted Smart Vault, and Razorpay TEST-mode payments/webhooks.
- **Persistence (`server/repositories/persistence.ts`, `vaultRepo.ts`, `catalogueRepo.ts`):** Dual-mode architecture supporting `local_journal` (checksummed atomic JSON + encrypted vault blobs) and `firestore` (Cloud Firestore + Firebase Storage). Disaster recovery CLI in `server/scripts/backup-restore.ts`.
- **Catalogue Integrity (`[Automated Test]`):** Exact **31 categories, 31 services, 157 active options**, with all 31 services supporting both **Pay Now** and **Consult First** (31 free ₹0 callback defaults, 0 paid consult defaults).
- **Frontend (`src/`):** React + Vite + Tailwind + Framer Motion SPA with `ServiceRequestPage`, `ApplicationsView`, `SmartVaultManager`, `VaultScanPreviewModal`, `AdminQueueView`, `AdminAnalyticsPanel`, `AdminSupportPanel`, `PartnerDeskView`, `CaseInspectorDrawer`, `PrintableReceiptModal`, `CaseThreadPanel`, and `HelpCenterView`.
- **Security Rules:** `firestore.rules` (linted with 0 errors) and `storage.rules`.

---

## Phase B — Customer Journey Audit
1. **Discovery & Submission (`[Code Inspection]`, `[Automated Test]`):**
   - Customers browse/search 31 services, select active options, complete dynamic Studio fields, attach docs now or defer upload, and pick **Pay Now** or **Consult First**.
   - Server ignores client-submitted fees (`serviceFee`, `totalAmount`), recomputes authoritative pricing + 18% GST on service fee only, generates CSPRNG `AVL-YYYY-XXXXXXXX` IDs, strips forbidden sensitive keys (`otp`, `aadhaarNumber`, `password`), and handles duplicate `applicationId` idempotently (`200 duplicate: true`).
2. **Payment Initiation & Verification (`[Code Inspection]`, `[Automated Test]`):**
   - **Defect Found & Fixed (HIGH):** `ServiceRequestPage.tsx` omitted `firebaseIdToken` when calling `createRazorpayOrder` and `verifyRazorpayPayment`, causing `401 Unauthorized` for Google/Firebase-only customers without an Express session cookie.
   - **Defect Found & Fixed (HIGH):** `AdminQueueView.tsx`, `CaseInspectorDrawer.tsx`, and `PrintableReceiptModal.tsx` displayed green `"Sandbox OK"` / `"Sandbox Confirmed"` labels for `pending`, `failed`, `cancelled`, `refund_initiated`, and `refund_completed` payment states.
   - Live Razorpay TEST checkout UI inside a real browser remains **[Not Executed — Blocker]**.
3. **Document Upload During Request (`[Code Inspection]`):**
   - **Defect Found & Fixed (CRITICAL):** `ServiceRequestPage.tsx:510` previously gated encrypted vault uploads behind `if (!previewMode && getAuthToken())`. Because `getAuthToken()` holds only in-memory JS state (`src/utils/authApi.ts`), it was `null` for **all Google/Firebase Auth customers** and **all cookie-session customers after a browser refresh** — silently discarding file bytes and submitting metadata only. Fixed to upload whenever `!previewMode` and forward `firebaseIdToken` when signed in with Firebase.

---

## Phase C — Document & Smart Vault Audit
- **Backend Encryption & Validation (`[Automated Test]`):**
  - PDF, JPEG, and PNG magic bytes verified; fake PDF/SVG, empty payloads, and files >5 MB rejected (`400`).
  - AES-256-GCM encryption/decryption verified byte-for-byte; wrong key throws cleanly (GCM auth tag mismatch).
  - Strict RBAC verified: owner (`200`), assigned partner (`200`), admin (`200`), unassigned partner (`403`), other customer (`403`).
- **Defects Found & Fixed:**
  - **HIGH:** `ApplicationsView.tsx` re-upload never uploaded actual file bytes (saved metadata only). Fixed to retain the picked `File`, upload encrypted bytes via `uploadEncryptedVaultFile` (with `firebaseIdToken`), and pass the returned `vaultFileId` to `resubmitApplicationDocument`.
  - **HIGH (Preventive):** `SmartVaultManager.tsx` and `VaultScanPreviewModal.tsx` omitted `firebaseIdToken` on upload/preview/delete; `SmartVaultManager.tsx` also ignored server delete failures. Fixed.
  - **MEDIUM:** `handleDeleteVaultFile` left dangling `vaultFileId` pointers on `app.documents`. Fixed to clear `vaultFileId`/`encrypted` and record `reuploadNote`.
  - **MEDIUM:** `handleLinkVaultFile` lacked terminal status check (`409`), 15-doc cap (`400`), and `logAudit('vault_file_linked')`. Fixed.
  - **MEDIUM:** `handleResubmitDocument` lacked 15-doc cap (`400`). Fixed.

---

## Phase D — Admin Operations Audit
- **Queue & Workflow (`[Code Inspection]`, `[Automated Test]`):**
  - Assign/reassign, status updates, public remarks, internal notes, analytics totals, commission rate bounds, partner approval, broadcast scoping, and persistence diagnostics verified.
  - **HIGH Fixed:** `handleAdminVerifyManualPayment` allowed manual verification on terminal applications or on applications bound to an unverified Razorpay order (`app.razorpayOrderId`). Now blocked with `409` while preserving non-Razorpay manual verification and duplicate idempotency (`CTR-02`).
  - **HIGH Fixed:** `CaseInspectorDrawer.tsx` displayed a misleading `"Mark Pending"` button on already-verified payments that actually called `reject` (`409`). Replaced with read-only `"Verified"` state and a clear reconciliation notice for Razorpay-bound orders.
  - **MEDIUM Fixed:** `CaseInspectorDrawer.tsx` swallowed backend `res.err.error` messages on status and PAN-detail saves. Fixed to display actual backend errors.
  - **MEDIUM Fixed:** `AdminQueueView.tsx` prevented reverting handler dropdown back to `"Unassigned"`. Fixed.
- **Open Operational Gaps (`[Code Inspection]`):**
  - `AdminQueueView.tsx:244` lets Firestore `cloudApps` override backend `serverApps` (opposite of `mergeCanonicalApplications`; dormant during passkey-only admin sessions).
  - Static `INITIAL_PARTNERS` entries remain mixed into the live Assign dropdown alongside approved partners.
  - Passkey-only admin console cannot read Firestore-only customer records created before restart without server-side database IAM access.

---

## Phase E — Partner Operations Audit
- **Isolation & Controls (`[Automated Test]`):**
  - Partner A can access assigned cases and linked vault files; Partner B gets `403` on Partner A cases/vault files and sees empty list.
  - Partner cannot overwrite admin-only fields (`panAckNumber`, `adminRemarks`, `ackDocName`, `finalPanDocName`).
  - Internal notes are never returned to customers (`/api/applications/mine`).
- **Fixed:** `PartnerDeskView.tsx` now displays the awaiting-customer banner for `'Documents Required'` and `'Correction Required'` in addition to `'Action Required'`.

---

## Phase F — Support & WhatsApp Business Human-Assisted Operations
- **Codebase Reality (`[Code Inspection]`):** Zero WhatsApp API, `wa.me`, or automated messaging code exists in the repo (as required — no automation was built).
- **Intended Human-Assisted Model:** **"Avelon Services"** support desk operates manually via WhatsApp Business / phone follow-up.
- **Critical Business Operations Gap (HIGH — Requires Policy Decision):** Customer mobile numbers are masked immediately on registration and application submission (`+91 •••••• 1234`), so human support staff cannot see a phone number to call or message customers on **"Avelon Services"** unless the customer manually writes it in notes/email. Solving this requires an explicit DPDP-compliant design decision (role-scoped reveal with mandatory audit log OR explicit opt-in WhatsApp contact field).
- **Support Ticket Gaps (MEDIUM):** Support tickets support only create + single `adminReply` string + status update (`Open`/`In Progress`/`Resolved`). Missing: customer reply thread, reopen/close workflow, ticket assignment, and internal staff notes.
- **Fixed:** `ApplicationsView.tsx` now hides the `Escalate` button on terminal statuses (`Completed`, `Rejected`, `Cancelled`, `Refunded`, `PAN Allotted`, `Approved / Issued / Updated`).

---

## Phase G — Backend & Data Integrity Audit
- **Persistence & Recovery (`[Local Integration Test]`, `[Automated Test]`):**
  - Subprocess restart reloads persisted state (`applications`, assignments, statuses) verbatim from `avelon-state-v1.json`.
  - Backup, verify (including AES-256-GCM decrypt check), and restore round-trip succeeded.
  - Corrupt local journal fails closed without silent overwrite.
- **Architectural Scalability & Drift Gaps (`[Code Inspection]`):**
  - `server/repositories/persistence.ts` performs sequential N+1 message reads on cold start and holds collections in memory; `auditLogs.slice(0, 500)` and `notifications.slice(0, 200)` lack `.orderBy('timestamp', 'desc')`, risking truncation of newer records in Firestore mode under load.
  - `firestore.rules` omits several newer server-side mirror fields (`requestMode`, `standardBaseFee`, `selectedBaseFee`, `currency`, `feeCalculationVersion`, `calculatedAtIso`, `docVersion`, `updatedAtMs`, `catalogueVersion`, `serviceConfigSnapshot`, `razorpayOrderId`, `razorpayPaymentId`). Current client mirror writes omit these fields, so rules still match today, but parity should be kept aligned.
  - Inline refund accounting lives inside `tx.refundEvents` rather than a dedicated immutable ledger collection.

---

## Phase H — Security & Privacy Regression Audit
- **Static Scan (`[Code Inspection]`):**
  - `0` `dangerouslySetInnerHTML`, `0` `eval(`, `0` `new Function`, `0` `window.open`, `0` `window.alert`, `0` `TODO`/`FIXME`.
  - Only `innerHTML` usage is `src/context/FirebaseProvider.tsx:233` (safe empty clear `= ''`).
  - `bun audit`: 3 moderate transitive dev/build advisories (`glob`, `minimatch` via `eslint` / `vite-plugin-pwa`); **0 high/critical runtime CVEs**.
- **Runtime Verification (`[Automated Test]`):**
  - RBAC blocks customer/partner from `/api/admin/*` (`403`).
  - Invalid Bearer token never falls back to valid HttpOnly cookie (`401`).
  - Forbidden sensitive fields stripped from `serviceDetails`.
  - Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `x-powered-by` stripped) verified.
  - Audit log contains no raw passwords, Razorpay secrets, MPINs, or full 12-digit Aadhaar numbers.
- **Remaining Security Gaps (`[Code Inspection]`):**
  - CSP in `server.ts` allows `script-src 'self' 'unsafe-inline'`.
  - In-memory rate limits and idempotency/processing locks (`verifyingOrders`, `processedWebhookPayments`) are single-instance only.
  - DPDP deletion request (`authController.ts:191`) marks `deletion_requested` without revoking active sessions or blocking login; no automated purge job exists.
  - No customer self-service password reset / account recovery endpoint exists.

---

## Phase I — Mobile, Accessibility & UX Audit
- **Responsive Layout (`[Code Inspection]`):** Only 3 wide tables (`AdminQueueView` `min-w-[820px]`, `PartnerDeskView` `min-w-[680px]`, `AdminAnalyticsPanel` `min-w-[780px]`), all wrapped inside `overflow-x-auto` containers.
- **Viewport Verification (`[Not Executed — Blocker]`):** Live interactive visual checks at `360px`, `375px`, `390px`, `412px`, tablet, and desktop in a real browser were not executed in this headless verification turn.

---

## Phase J — Performance & Reliability Audit
- **Production Build Metrics (`[Build / Static Analysis]`):**
  - Total `dist/`: **9.1 MB** (`dist/assets/`: **6.1 MB** uncompressed).
  - Largest JS chunks: `firebase-vendor` (**1.4 MB**), `AdminQueueView` (**1.2 MB**, lazy-loaded), `jspdf.es.min` (**619 KB**), `index` (**591 KB**), `react-vendor` (**550 KB**), `ui-motion` (**518 KB**), `index.es` (**340 KB**), `html2canvas` (**325 KB**), `AdminCatalogueManager` (**180 KB**), `index.css` (**135 KB**).
  - PWA artifacts emitted cleanly: `sw.js` (3.0 KB), `workbox-e5929aca.js` (22 KB), `manifest.webmanifest` (1.1 KB), and icons.
- **Optimization Opportunity (LOW/MEDIUM):** Split Recharts/analytics out of `AdminQueueView` (1.2 MB) and review dynamic chunking for PDF export libraries.

---

## Phase K — Business Operations Readiness
- Catalogue (31/31/157), pricing engine, GST isolation (18% on service fee only), receipt generation, SLA states, payout commission ledger, and CSV exports are operational in dev/test mode.
- Gaps blocking commercial rollout: unmasked contact channel for **"Avelon Services"** human desk, live Razorpay merchant activation & reconciliation ledger, customer password reset, multi-turn support tickets, and automated DPDP purge.

---

## Phase L — Failure & Recovery Audit
- **Executed (`[Automated Test]` / `[Local Integration Test]`):** Duplicate `applicationId` idempotency, invalid signature non-poisoning retry, wrong vault encryption key GCM failure, subprocess restart state reload, corrupt local journal fail-closed check, and `backup-restore.ts` backup/verify/restore round-trip.
- **Carried Over (`[Not Executed — Blocker]`):** Firebase Emulator suite (no `java` installed in container), live Cloud Firestore/Storage failover drills, and live Razorpay TEST webhook delivery.

---

## Summary of Findings by Severity
- **CRITICAL (1 — Fixed):** Skipped encrypted file uploads in `ServiceRequestPage.tsx` for Firebase/refreshed cookie sessions.
- **HIGH (6 — 5 Fixed, 1 Open Policy Blocker):**
  - Fixed: Re-upload metadata-only bug in `ApplicationsView.tsx`.
  - Fixed: Missing `firebaseIdToken` on Razorpay/Vault/Preview/Delete calls.
  - Fixed: Misleading `"Sandbox OK"` / `"Sandbox Confirmed"` payment labels.
  - Fixed: Misleading `"Mark Pending"` button calling `reject` on verified payments.
  - Fixed: Manual payment verification guards on terminal and Razorpay-bound applications.
  - **Open:** Masked customer phone numbers block human-assisted **"Avelon Services"** outreach until a DPDP-compliant reveal/opt-in policy is implemented.
- **MEDIUM (10 — 5 Fixed, 5 Documented Open):**
  - Fixed: Dangling `vaultFileId` cleanup on delete; `link-vault-file` terminal/15-doc/audit guards; `resubmit` 15-doc cap; `CaseInspectorDrawer` error surfacing; `AdminQueueView` unassign dropdown; `PartnerDeskView` doc/correction banners; `ApplicationsView` terminal Escalate hide.
  - Open: Firestore cold-start N+1 & unordered audit/notification slices; `AdminQueueView` merge precedence & static `INITIAL_PARTNERS`; single-reply support tickets; DPDP deletion session revocation/purge; missing password reset & `firestore.rules` mirror field parity.
- **LOW / Infra:** CSP `'unsafe-inline'`, 3 moderate dev/build `bun audit` advisories, large `AdminQueueView` (1.2 MB) chunk, single-instance rate limiters/locks, and unexecuted live/emulator/browser tests.
