# AVELON — Stage 6.2 Remediation Report

All Stage 6.2 fixes were minimal, surgical patches preserving Stage 3 through Stage 6.1.2.1.2 architecture, UI/UX, and the exact **31 categories / 31 services / 157 active options** catalogue.

## 1. Defects Remediated

| # | Severity | File Modified | Summary of Fix |
|---|---|---|---|
| 1 | **P1** | `server/controllers/vaultController.ts` | Replaced ad-hoc `{ internalNotes: _hidden, ... }` stripping in `handleLinkVaultFile()` with `sanitizeForCustomer(app)` / `sanitizeForTeam(app)`, closing the `encryptedContactPhone` leak for both customer and team responses. |
| 2 | **P1** | `server/controllers/vaultController.ts` | Updated `handleLinkVaultFile()` replacement branch to refresh `fileName`, `fileSizeBytes`, `mimeType`, `uploadedAt`, set `status: 'Replaced'`, and delete stale `reuploadNote`. |
| 3 | **P1** | `server/controllers/vaultController.ts` | Moved `linkedAppId` existence (`404`), ownership (`403`), and terminal-status (`409`) checks in `handleUploadVaultFile()` **before** `saveEncryptedVaultFileAsync()` to prevent orphan encrypted blobs. |
| 4 | **P2** | `server/controllers/applicationController.ts` | Applied `normalizeDocMime(req.body?.mimeType, fileName)` in `handleResubmitDocument()` when `vaultFileId` is omitted. |
| 5 | **P2** | `server/controllers/applicationController.ts` | Updated `handleUpdateContactConsent()` to return HTTP `400` if `granted === true` with no submitted phone and no existing `app.encryptedContactPhone`. |
| 6 | **P2** | `server/controllers/adminController.ts` | Updated `handleAdminPartnerDecision()` to strictly require `decision === 'approve' \|\| decision === 'reject'`, returning HTTP `400` otherwise instead of silently rejecting the applicant. |
| 7 | **P2** | `server/utils/formatting.ts` | Updated `buildPayoutRow()` so unsettled `Cancelled`, `Rejected`, and `Refunded` applications yield `partnerShare: 0` and `payoutStatus: 'not_applicable'` (preserving settled historical rows and in-progress `'on_hold'` rows). |
| 8 | **P3** | `src/components/AdminQueueView.tsx` | Lazy-loaded `AdminAnalyticsPanel` with `React.lazy` + `<Suspense>`, reducing `AdminQueueView` bundle size from **1.2 MB → 70 KB** (-94%). |

## 2. Automated Verification Test Added
- **`server/tests/stage6-2-validation.test.ts`**: 9/9 passed, 0 failed — covers 31/31/157 catalogue integrity, ₹0 payment bypass, duplicate submit idempotency, strict partner decision validation, contact-consent grant/reveal/withdraw & `400` guard, vault `linkedAppId` pre-save rejection, link/replace sanitization & metadata refresh, resubmit MIME normalization, voided payout zeroing across partner payouts and admin analytics, cross-customer isolation, internal note stripping, and `/api/health` + `/api/ready`.

## 3. Deferred Items (Out of Scope for Minimal Patch)
- `PATCH /api/auth/profile` backend endpoint (P2/P3).
- Global React `ErrorBoundary` in `src/main.tsx` / `src/App.tsx` (P3).
- Public contact email / `Avelon Services` display note on logged-out `HelpCenterView.tsx` (P3).
- Unused `src/components/DesignStudioPicker.tsx` (retained; requires user approval before deletion).
