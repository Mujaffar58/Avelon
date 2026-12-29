# AVELON — Stage 6.2 Security Regression Report

## 1. Summary of Security Verification
All **14 automated test suites** (including the new `stage6-2-validation.test.ts` and all 13 prior Stage 3 through Stage 6.1.2.1.2 suites) passed **100%** with zero regressions, `tsc --noEmit` exited `0`, `compile_applet` succeeded, and `npx eslint firestore.rules` exited `0`.

## 2. Stage 6.2 Security-Relevant Defects Fixed

| ID | Severity | File | Vulnerability / Defect | Fix Applied | Verified By |
|---|---|---|---|---|---|
| S6.2-A | **P1** | `server/controllers/vaultController.ts` | `handleLinkVaultFile()` stripped only `internalNotes` for customers and returned raw `app` for admin/partner — leaking `encryptedContactPhone` payload. | Replaced ad-hoc spread with `sanitizeForCustomer(app)` / `sanitizeForTeam(app)`. | `stage6-2-validation.test.ts` (`vault-link`) |
| S6.2-B | **P1** | `server/controllers/vaultController.ts` | `handleUploadVaultFile()` saved encrypted blob BEFORE validating `linkedAppId`, silently ignoring cross-customer/missing/terminal IDs and leaving orphan blobs. | Validated `linkedAppId` (`404` missing, `403` unauthorized, `409` terminal) strictly before writing the encrypted blob. | `stage6-2-validation.test.ts` (`vault-integrity`) |
| S6.2-C | **P2** | `server/controllers/applicationController.ts` | `handleResubmitDocument()` accepted arbitrary client `mimeType` strings (up to 80 chars) when `vaultFileId` was omitted. | Normalized via `normalizeDocMime(req.body?.mimeType, fileName)`. | `stage6-2-validation.test.ts` (`resubmit-mime`) |
| S6.2-D | **P2** | `server/controllers/adminController.ts` | `handleAdminPartnerDecision()` silently defaulted invalid/missing `decision` values to `'reject'`. | Strict allow-list (`'approve' \| 'reject'`); returns HTTP `400` otherwise. | `stage6-2-validation.test.ts` (`admin-partner`) |
| S6.2-E | **P2** | `server/controllers/applicationController.ts` | `handleUpdateContactConsent()` allowed `granted: true` with no stored or submitted phone number. | Returns HTTP `400` unless a valid phone is supplied or `app.encryptedContactPhone` already exists. | `stage6-2-validation.test.ts` (`privacy-consent`) |

## 3. Regression Controls Verified (Prior Stages)
- **Global session revocation & sentinel durability (Stage 6.1.2.1.2):** 8/8 passed (including real non-root `chmod 0o555` write-failure check).
- **Missing-journal fail-closed auth (Stage 6.1.2.1.1):** 8/8 passed.
- **Cross-instance revocation (Stage 6.1.2.1):** 10/10 passed.
- **Consent & password recovery integrity (Stage 6.1.2):** 8/8 passed.
- **Security/privacy/lifecycle hardening (Stage 6.1.1 & 6.1):** 13/13 and 15/15 passed.
- **Payment & webhook integrity (Stage 5, 5.1, 5.2, 5.2.1):** 15/15, 8/8, 7/7, and 10/10 passed.
- **Core security & persistence (Stage 3 & 3.1):** 16/16 (+ restart checks) and 13/13 passed.
- **Firestore & Storage rules:** `npx eslint firestore.rules` exit `0`; `storage.rules` enforces default deny, server-only `/encrypted-vault/**`, and 5 MB PDF/JPEG/PNG allow-list.

## 4. Security Verification Limits (External Blockers)
- **Firestore Emulator:** `BLOCKED` (`NO_JAVA` in sandbox).
- **Live Cloud Firestore / Firebase Storage IAM policies:** `BLOCKED` (not executed against live cloud project `profound-robot-h5zxv`).
- **Firebase Auth `identitytoolkit.googleapis.com`:** `BLOCKED` (disabled on Cloud project `1032735340555`).
- **Live Razorpay & Email (`RESEND_API_KEY`):** Intentionally disabled / unconfigured in sandbox.
