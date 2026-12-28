# AVELON — Stage 6.1.1 Implementation Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Firebase Project**: `profound-robot-h5zxv`
**Named Firestore Database**: `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`
**Storage Bucket**: `profound-robot-h5zxv.firebasestorage.app`
**Baseline**: Stage 6.1
**Scope**: Targeted remediation of 5 findings from the independent Stage 6.1 source audit (not a rebuild).

---

## Executive Summary

All five Stage 6.1.1 findings (**6.1.1-A** through **6.1.1-E**), plus one additional email-enumeration leak uncovered while running the Stage 6.1 regression suite against the updated password-reset adapter, have been remediated in code and verified against the local test suite, TypeScript compiler (`tsc --noEmit`), Vite production build, and `firestore.rules` ESLint check.

Preservation requirements were upheld: **31 active categories, 31 active services, and 157 active options** remain intact; no UI redesign, no WhatsApp integration, no live Razorpay activation, no production deployment, and no Stage 7 work were performed.

---

## Remediation Details by Finding

### 6.1.1-A (CRITICAL) — Firebase Account Deletion Restriction Bypass

**Root Cause**
- `synthesizeFirebaseUser()` created temporary active user records when a Firebase-authenticated user lacked a local user entry.
- Deletion requests mutated detached objects without writing a durable restriction record, enabling bypass on cold instances or after restarts.
- Read failures did not fail closed for authoritative account restriction checks.

**Changes Implemented**
- `/server/types/index.ts`: Added `AccountRestrictionRecord`.
- `/server/repositories/persistence.ts`: Added `accountRestrictions` to `PersistedStateSnapshot`, local journal migration/save, and Firestore hydration/batch commit (`collectionReads` now 13).
- `/server/repositories/store.ts`: Added `accountRestrictionsStore`, `markAccountRestrictionDirty()`, `deleteAccountRestrictionDirty()`, `isUserDeletionRestricted()`, and `resolveAuthoritativeUserRecord(uid)`. In `firestore` mode, `resolveAuthoritativeUserRecord(uid)` reads both `users/{uid}` and `accountRestrictions/{uid}` and returns `{ ok: false }` on read outage so callers fail closed.
- `/server/middleware/auth.ts`: Extended `AuthFailure.status` to include `503`. The Firebase auth path now awaits `resolveAuthoritativeUserRecord(verified.uid)` — returning HTTP `503` on read failure, revoking sessions and returning HTTP `403` when `deletedTombstone`, `restriction?.status === 'deletion_requested'`, or `user?.status === 'deletion_requested'`. `lookupSessionByToken()` checks `isUserDeletionRestricted(s.userId)`. `synthesizeFirebaseUser()` accepts an optional pre-resolved `existing` record.
- `/server/controllers/authController.ts`: `handlePrivacyDeleteRequest()` materializes Firebase-only users into `usersStore`, `usersByEmailStore`, and `accountRestrictionsStore`, flushes **before** returning success, rolls back all in-memory user/email/restriction/session mutations on persistence failure (HTTP `503`), and runs best-effort `revokeFirebaseRefreshTokensIfSupported()`. `handlePrivacyCancelDeletion()` performs an authoritative lookup, clears `accountRestrictions`, and flushes with rollback on failure (HTTP `503`).
- `/server/services/authService.ts`: Enforces `isUserDeletionRestricted()` in `loginWithPassword()` and `confirmPasswordReset()`. `cancelDeletionWithPassword()` checks and clears `accountRestrictionsStore`.
- `/firestore.rules`: Added backend-only `match /accountRestrictions/{uid} { allow read, write: if false; }`.

**External Caveat**: `identitytoolkit.googleapis.com` is disabled on Cloud project `1032735340555`, so Firebase refresh-token revocation API calls return unavailable (`firebase_refresh_revoke_unavailable`). Server-side durable `accountRestrictions` enforcement blocks restricted UIDs on every authenticated backend request regardless.

---

### 6.1.1-B (CRITICAL) — Internal Support Notes Exposed Through Firestore

**Root Cause**
- Parent `tickets/{ticketId}` documents persisted all `messages[]`, including `visibility: 'internal'` staff notes.
- `firestore.rules` allowed client read/write access on `/tickets/{ticketId}` and `/messages/{messageId}`, exposing internal notes directly to clients.
- Frontend components called direct Firestore ticket helpers.

**Changes Implemented**
- `/firestore.rules`: Replaced `/tickets/{ticketId}` and `/messages/{messageId}` client rules with strictly backend-only `allow read, write: if false;` and added `match /internalNotes/{noteId} { allow read, write: if false; }`.
- `/server/repositories/store.ts`: `markTicketDirty()` strips `visibility === 'internal'` messages from parent Firestore ticket documents and queues them separately under `tickets/{ticket.id}/internalNotes/{note.id}`.
- `/server/repositories/persistence.ts`: `persistStateToFirestoreBatch()` strips internal notes from parent ticket writes into the `internalNotes` subcollection; `loadPersistedStateFromFirestore()` hydrates `tickets/{ticketId}/internalNotes` with bounded concurrency.
- `/src/services/firestoreSync.ts`: Deprecated direct ticket helpers (`syncSupportTicketToFirestore`, `loadMyFirestoreTickets`, `loadAllTicketsFromFirestore`, `updateTicketInFirestore`) now throw immediately (fail closed).
- `/src/utils/workflowApi.ts`: Added optional `{ firebaseIdToken?: string }` auth support to `fetchTickets`, `createSupportTicket`, and `postCustomerTicketMessage`.
- `/src/components/HelpCenterView.tsx`: Removed `loadMyFirestoreTickets` and `syncSupportTicketToFirestore`; passes Firebase ID token to backend `/api/tickets` endpoints.
- `/src/components/AdminSupportPanel.tsx`: Removed all direct Firestore ticket/user/notification calls; requires `hasServerAdminSession` and displays a clear session-required banner when missing.

---

### 6.1.1-C (HIGH) — Admin Could Grant Customer Contact Consent

**Root Cause**
- `POST /api/applications/:id/contact-consent` permitted `req.user.role === 'admin'`, lacked strict boolean validation on `granted`, and had no append-only consent history.

**Changes Implemented**
- `/server/types/index.ts` & `/src/types/avelon.ts`: Added `ContactConsentHistoryEntry` and optional `customerId` / `consentVersion` on `ContactFollowUpConsent` and `contactConsentHistory?` on application records.
- `/server/controllers/applicationController.ts`: Removed the `req.user!.role !== 'admin'` bypass so strictly `app.ownerId === req.user!.id` may grant or withdraw consent (others trigger `rbac_denied` audit log and HTTP `403`). Enforced `typeof req.body?.granted === 'boolean'` (HTTP `400`). Records `customerId`, `consentVersion`, and appends immutable `'granted' | 'withdrawn'` entries to `app.contactConsentHistory` (capped at 100 entries).
- `/server/services/applicationService.ts`: `submitApplication()` sets `customerId`, `consentVersion: '2026.1-followup'`, and appends an initial immutable `ContactConsentHistoryEntry` only when `body.contactFollowUpConsent === true`.
- `/firestore.rules`: Added `'contactConsentHistory'` to `isValidAppOptionals()` allowlist (list size `<= 100`; excluded from `canCreateApplication` and customer/partner update allowlists).

---

### 6.1.1-D (MEDIUM/HIGH) — Incomplete Password Recovery & Email Enumeration

**Root Cause**
- `passwordResetTokensStore` was in-memory only and lost tokens across restarts.
- `requestPasswordReset()` returned a fake `'queued'` status without sending email.
- During Stage 6.1 regression verification, an email-enumeration leak was discovered: when no email provider was configured, unknown emails returned `'If an eligible account...'` while known emails returned `'Backend password reset email delivery is currently unavailable...'`.

**Changes Implemented**
- `/server/services/emailService.ts` (NEW): Real Resend HTTPS API adapter (`RESEND_API_KEY` + `EMAIL_FROM`, 10s `AbortController` timeout), returning honest statuses (`'sent' | 'delivery_failed' | 'provider_unavailable'`). Logs an honest warning if SMTP variables exist without a transport driver. Test injection hook `setEmailSenderForTest()` is gated strictly to `NODE_ENV === 'test' || AVELON_TEST_MODE === '1'`. Zero raw tokens or reset URLs are logged.
- `/.env.example`: Added empty `RESEND_API_KEY=` and `EMAIL_FROM=` placeholders (no secrets).
- `/server/utils/logger.ts`: Added `resettoken`, `resendapikey`, and `apikey` to `REDACTED_KEYS`.
- `/server/middleware/rateLimit.ts` & `/server/routes/index.ts`: Added `passwordResetRateLimit` (5 requests / 15 min per IP) and applied it to `POST /auth/forgot-password` and `POST /auth/reset-password`.
- `/server/repositories/persistence.ts` & `/server/repositories/store.ts`: Persisted `passwordResetTokens` durably in both `local_journal` and Firestore snapshots via `markPasswordResetTokenDirty()`.
- `/server/services/authService.ts` & `/server/controllers/authController.ts`:
  - `requestPasswordReset()` is async and returns the uniform `provider_unavailable` response **before** looking up `usersByEmailStore` when no provider is configured (eliminates email enumeration).
  - When configured, enforces per-email cooldown (`60s`), revokes prior active tokens with explicit `status: 'revoked'` + `revokedAtMs`, stores only SHA-256 token hash, dispatches via `sendPasswordResetEmail()`, immediately revokes the token if delivery fails, and returns non-enumerating auth-provider guidance.
  - `confirmPasswordReset()` validates `status`, `usedAtMs`, `revokedAtMs`, `expiresAtMs`, matching `email`, and `isUserDeletionRestricted()`, then durably marks the token `'used'` and revokes existing sessions.
  - Properly typed `tokenRecord: PasswordResetTokenRecord` to satisfy strict `tsc --noEmit`.
- `/src/components/LoginScreen.tsx`: Surfaces honest `provider_unavailable` / `delivery_failed` feedback and Google Sign-In / Firebase vs local password guidance without enumerating accounts.

---

### 6.1.1-E (HIGH) — Editable Firestore-Only Admin Queue Fallbacks

**Root Cause**
- When `hasServerAdminSession` was false, admin screens fell back to editable Firestore-only reads/writes, bypassing backend authority and audit logging.

**Changes Implemented**
- `/src/components/AdminQueueView.tsx`: Removed editable Firestore-only fallback (`if (!hasServerAdminSession) return [];`), removed `updateApplicationInFirestore` / `createNotificationInFirestore` calls from assignment/status/payment verification handlers, disabled mutating controls when `!hasServerAdminSession`, and added a session-required banner wired to `onOpenAdminLogin`.
- `/src/components/CaseInspectorDrawer.tsx`: Enforced `const canEdit = isServerAuthed;`, removed all `updateApplicationInFirestore` / `createNotificationInFirestore` calls from status, PAN details, and payment handlers, and updates parent state strictly from backend responses.
- `/src/components/AdminAnalyticsPanel.tsx`: Removed `updateApplicationInFirestore` fallback in `handlePayoutChange`; requires `hasServerAdminSession` for commission saves and payout changes.
- `/src/components/AdminSupportPanel.tsx`: Enforced `hasServerAdminSession` with zero direct Firestore fallbacks.

Verified via grep that zero call sites remain for `updateTicketInFirestore`, `loadAllTicketsFromFirestore`, `loadMyFirestoreTickets`, `syncSupportTicketToFirestore`, or `updateApplicationInFirestore` outside their definitions in `src/services/firestoreSync.ts`.

---

## Type-Safety Fixes Caught During Final `lint_applet`

Running `tsc --noEmit` identified three minor typing issues, resolved without changing runtime behavior:
1. `/server/controllers/applicationController.ts`: Narrowed consent history `status` literal via `granted ? ('granted' as const) : ('withdrawn' as const)`.
2. `/server/services/authService.ts`: Imported `PasswordResetTokenRecord` and explicitly typed `tokenRecord`.
3. `/server/tests/stage6-1-1-remediation.test.ts`: Updated catalogue preservation assertions to check the actual `.active === true` schema property (previously `.enabled !== false`).
