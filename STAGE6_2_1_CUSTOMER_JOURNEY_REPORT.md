# AVELON — Stage 6.2.1 Customer Journey Report

## What Was Inspected
- First-visit landing/discovery, catalogue integrity (`31/31/157`), `Pay Now` vs `Consult First` fee flows, `₹0` options, customer account lifecycle (register/login/logout/session/recovery/deletion), Smart Vault end-to-end document handling, and notifications/receipts.

## What Was Already Working
- **31 active categories, 31 active services, 157 active options**, 0 duplicates, 0 orphan mappings, 31/31 `payNowEnabled` & `consultFirstEnabled`, **9 zero-fee options**.
- `Pay Now` ignores client-tampered fee amounts and calculates authoritative govt fee + service fee + 18% GST on service fee only.
- `Consult First` records `requestMode: 'consult_first'` with authoritative fee and customer-facing status.
- Duplicate submission idempotency returns `200 duplicate: true` for the owner and `409` for other accounts.
- Smart Vault accepts PDF/JPEG/PNG up to 5 MB, encrypts blobs via AES-256-GCM, rejects unsupported MIME & spoofed magic bytes, validates `linkedAppId` before save (`404`/`403`/`409`), refreshes replaced metadata, strips `encryptedContactPhone`, and clears dangling app references upon deletion.
- Account deletion revokes sessions, bumps `authSecurityVersion`, persists restriction, and allows verified cancellation.

## What Was Defective / Changed
- Fixed backend-authoritative profile persistence (`PATCH /api/auth/profile`) and protected read-only email in UI.
- Fixed logged-out support discoverability (`GET /api/support/config` + `How to Reach Avelon Services` card).
- Added global `ErrorBoundary` and mobile FAQ empty-search state.

## Files Changed
- Same targeted files listed in `STAGE6_2_1_REMEDIATION_AND_TEST_REPORT.md`.

## Tests Performed / Passed / Failed / Blocked
- Passed: `stage6-2-1-validation.test.ts` (8/8), `stage6-2-validation.test.ts` (9/9), `stage6-e2e-validation.test.ts` (26/26), `stage6-1-2-remediation.test.ts` (8/8), `stage6-1-1-remediation.test.ts` (13/13), `stage6-1-remediation.test.ts` (15/15).
- Failed: 0.
- Blocked: Live Razorpay (intentionally disabled, `rzp_test_` only), live outbound password-reset emails (`RESEND_API_KEY` unconfigured), live Firebase Auth (`identitytoolkit.googleapis.com` disabled), live browser visual walkthrough.

## Remaining Risks & Evidence
- Real-device interactive walkthrough of the 6-step request form and receipt download remains pending before pilot launch.
- Evidence: Automated API test outputs across all 15 suites (174 assertions, 0 failed).
