# AVELON — Stage 6.2 Customer Journey Report

**Personas Evaluated:** First-time customer, registered customer, returning customer, less-tech-savvy customer.  
**Verification Method:** Full source inspection (`src/App.tsx`, `ServiceRequestPage.tsx`, `HelpCenterView.tsx`, `ProfileView.tsx`, `server/services/applicationService.ts`, `server/controllers/vaultController.ts`, `server/controllers/applicationController.ts`) + automated API E2E suite (`stage6-2-validation.test.ts` & existing `stage6-e2e-validation.test.ts`).

## 1. End-to-End Customer Journey Matrix

| Journey Step | Behavior Observed | Status |
|---|---|---|
| Discovery & Search | 31 active categories, 31 active services, 157 active options with descriptions, turnaround, instructions, and URL deep-linking (`?service=<slug>`). | Verified (code + API test) |
| Registration & Login | Requires explicit `consentAccepted: true`; role-scoped HttpOnly cookies isolate customer, partner, and admin tabs; optional MPIN lock overlay & auto-lock. | Verified (code + API test) |
| Service Selection (`Pay Now` vs `Consult First`) | Both enabled on 31/31 services; server authoritatively calculates govt fee, service fee, and 18% GST on service fee only. Client-supplied fees are ignored. | Verified (code + API test) |
| Zero-Fee (`₹0`) Options | 9 options carry `feeAmount: 0` (`aadhaar/eaadhaar-help`, 4 `insurance`, 4 `loans-credit`). `ServiceRequestPage.tsx` checks `persisted.totalAmount > 0` before initiating Razorpay; backend `/api/payments/create-order` returns `400 No online payment is required`. | Verified (code + API test) |
| Duplicate Submit Prevention | Explicit `applicationId` idempotency returns HTTP `200` with `duplicate: true` for the owner and `409` for other accounts. Submit button disables while `submitting === true`. | Verified (code + API test) |
| Smart Vault Upload / Link / Replace | Uploads validate PDF/JPEG/PNG magic bytes and <=5 MB. **Fixed in Stage 6.2:** `linkedAppId` is now validated (`404`/`403`/`409`) BEFORE saving the encrypted blob; replacing a document refreshes metadata, sets `status: 'Replaced'`, clears stale `reuploadNote`, and strips `encryptedContactPhone`. | Fixed & verified (API test) |
| Document Re-upload (`Action Required`) | Only allowed in action-required statuses (`409` otherwise). **Fixed in Stage 6.2:** untrusted `mimeType` values without `vaultFileId` are normalized through `normalizeDocMime()`. | Fixed & verified (API test) |
| Manual Follow-Up Consent (`Avelon Services`) | Explicit `whatsapp_manual` or `phone_manual` opt-in (`Avelon Services` manual desk, zero WhatsApp API integration). **Fixed in Stage 6.2:** granting consent (`granted: true`) without a phone and without an existing `encryptedContactPhone` now returns HTTP `400`. Withdrawal clears `encryptedContactPhone` and blocks future reveal. | Fixed & verified (API test) |
| Support Center & Tickets | Searchable bilingual (EN/HI) FAQ + multi-message support tickets linked to customer's own applications. Internal notes are excluded from customer responses. | Verified (code + API test) |
| Profile & DPDP Privacy | Edit name/email/city/state/avatar, toggle EN/HI and dark mode, export data JSON, request/cancel account deletion. `twoFactorPreview` is explicitly labeled as a preview toggle. | Partially implemented (no `PATCH /api/auth/profile` backend endpoint) |
| Returning Customer Persistence | Scoped local cache cleared on sign-out; server + Firestore merge hydrates applications and vault metadata. | Verified (code; live cloud sync blocked) |

## 2. Friction Points Identified for Non-Technical / First-Time Customers
- `HelpCenterView.tsx` has strong bilingual FAQs and private support tickets, but currently lacks a visible public support email (`mailto:`) or explicit display of the manual WhatsApp Business desk name (`Avelon Services`) for logged-out visitors.
- `ProfileView.tsx` edits persist to local cache / Firestore (when signed in via verified Google Auth) without a backend-authoritative `PATCH /api/auth/profile` route.
- Real interactive browser clicking/visual screenshot walkthrough was **not executed** in this headless validation turn; verification is source-code + HTTP API test backed.
