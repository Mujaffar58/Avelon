# AVELON — Stage 6.2.1 Profile and Support Report

## What Was Inspected
- Profile flow: `ProfileView.tsx`, `App.tsx`, `src/utils/authApi.ts`, `src/types/avelon.ts`, `server/services/authService.ts`, `server/controllers/authController.ts`, `server/routes/index.ts`.
- Support flow: `HelpCenterView.tsx`, `server/config/env.ts`, `.env.example`, ticket routes and controllers.

## What Was Already Working
- Multi-message customer support tickets (`POST /api/tickets`, `POST /api/tickets/:id/messages`) with strict ownership checks (`403` for other customers) and complete exclusion of admin internal notes (`visibility: 'internal'`).
- Bilingual searchable FAQ items (EN/HI).

## What Was Defective
- No backend-authoritative profile read/update API existed.
- `ProfileView.tsx` showed editable email input and saved immediately to local state without server confirmation or failure handling.
- `HelpCenterView.tsx` had no config-driven public support contact block for logged-out visitors and no empty-search FAQ state.

## What Was Changed
### Backend-Authoritative Profile Management
- Extended `ServerUser` with optional `city`, `state`, `language`, `updatedAt`; added `AuditAction` `'profile_updated'`.
- Added `applyCustomerProfileUpdate()` in `server/services/authService.ts`:
  - Explicit allowlist: `fullName` (2–100 chars), `phone` (optional 10–15 digits, stored masked only via `maskPhone()`), `city` (≤80), `state` (≤80), `language` (`'en' | 'hi'`).
  - Explicitly rejects protected fields (`id`, `userId`, `uid`, `email`, `role`, `isAdmin`, `admin`, `permissions`, `status`, `password`, `passwordHash`, `mpin`, `mpinHash`, `authSecurityVersion`, `authRevokedBeforeMs`, `consent`, `partnerDetails`, etc.) and unknown keys with HTTP `400`.
- Added `GET /api/auth/profile` and `PATCH /api/auth/profile` (`requireAuth`) in `server/controllers/authController.ts`:
  - Captures `hadUser` before materializing Firebase-only users.
  - Awaits `flushOperationalStateAsync()`; on persistence failure, rolls back `usersStore` cleanly and returns HTTP `503` (never false success).
- Updated `ProfileView.tsx` and `App.tsx`:
  - Profile saves call `PATCH /api/auth/profile` first, disable Save/Cancel while saving, show inline `role="alert"` error on failure without showing "Saved", and hydrate `city`, `state`, and `language` from server `AuthUser` on login/session restore.
  - Email input marked `readOnly` (`Email Address (protected)`).

### Config-Driven Public Support Contact
- Added `getPublicSupportConfig()` (`server/config/env.ts`) + public `GET /api/support/config`:
  - Returns `{ deskName, email, phone, hours, whatsappMode: 'manual_desk', hasPublicEmail, hasPublicPhone }`.
  - Rejects invalid emails, `example.com` placeholders, and invalid/all-zero phone numbers.
  - Defaults `deskName` to `'Avelon Services'`; leaves `email`, `phone`, and `hours` `null` when unset (zero fabricated contacts).
- Added empty placeholders (`SUPPORT_DESK_NAME=`, `SUPPORT_EMAIL=`, `SUPPORT_PHONE=`, `SUPPORT_HOURS=`) to `.env.example`.
- Added **How to Reach Avelon Services** card to `HelpCenterView.tsx` visible to both logged-out visitors and signed-in customers, showing `mailto:` / `tel:` links ONLY when legitimately configured.

## Tests Performed / Passed / Failed / Blocked
- `profile-auth`: PASS (401 unauthenticated GET/PATCH)
- `profile-persist`: PASS (allowlisted update, masked phone, no raw phone in response/audit, persists across journal reload)
- `profile-security`: PASS (all 11 forbidden/escalation payloads + invalid values rejected 400; Customer B cannot affect Customer A)
- `profile-failure-rollback`: PASS (real `chmod 0o555` EACCES returns 503 and rolls back in-memory state)
- `support-config`: PASS (unset returns `null`, placeholders filtered, valid config returned)
- `support-tickets`: PASS (create, customer reply, admin public reply, internal note hidden, cross-customer 403)
- Failed: 0. Blocked: outbound email (`RESEND_API_KEY` / `EMAIL_FROM` unconfigured).

## Remaining Risks & Evidence
- Firebase-only Google Auth profile sync still depends on enabling `identitytoolkit.googleapis.com` for live cloud testing.
- Evidence: `server/tests/stage6-2-1-validation.test.ts` (8/8 PASS).
