# AVELON — Stage 6.1 Security & Privacy Report

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Scope:** Access Control, PII Protection, DPDP Lifecycle, Password Recovery & Rules Parity  
**Date:** 2026-12-28

---

## 1. Secure Manual Contact Access & Consent (Workstream C)

- **No Automated Messaging / No WhatsApp API:** Manual follow-up operates strictly under the business desk display name **"Avelon Services"** (`whatsapp_manual` or `phone_manual`). No WhatsApp Business API, webhook automation, or third-party messaging SDK was added.
- **Unbundled Consent:** Consent checkbox in `ServiceRequestPage.tsx` defaults to unchecked (`false`) and is completely decoupled from core service fulfillment consent.
- **Encryption at Rest:** When opted in, the raw contact number is encrypted server-side with AES-256-GCM (`encryptedContactPhone`: `iv`, `authTag`, `ciphertext`, `updatedAtIso`).
- **List Serialization Protection:** Both `sanitizeForCustomer` and `sanitizeForTeam` unconditionally remove `encryptedContactPhone` and expose only a boolean `hasRevealableContact`.
- **RBAC Reveal Endpoint (`POST /api/applications/:id/reveal-contact`):**
  - Requires active authenticated Admin OR the **assigned, active, approved** Partner account.
  - Requires active `contactConsent.status === 'granted'` and a documented operational `purpose` (min 4 characters).
  - Returns `Cache-Control: no-store, private` and `Pragma: no-cache`.
  - Records `contact_revealed` or `contact_reveal_denied` in `auditLogStore` **without storing phone digits**.
  - Frontend (`CaseInspectorDrawer.tsx`) holds revealed numbers strictly in React component state and clears them on close or application change — never persisted to `localStorage`, `sessionStorage`, or URL parameters.
- **Clean Withdrawal:** Calling `POST /api/applications/:id/contact-consent` with `{ granted: false }` removes `encryptedContactPhone` immediately and blocks all subsequent reveal attempts (`403`).

---

## 2. Account Deletion Lifecycle & Session Revocation (Workstream D)

- **Auth-Path Enforcement:** Accounts with `status === 'deletion_requested'` are blocked on every authentication path:
  - Password login (`403`)
  - Session cookie (`401`/`403`)
  - Opaque Bearer token (`401`/`403`)
  - Firebase JWT verification (`403`)
- **Immediate Session Revocation:** `POST /api/privacy/delete-request` calls `revokeAllSessionsForUser(userId)`, clears scoped cookies, and calls best-effort `revokeFirebaseRefreshTokensIfSupported(uid)`.
  - **Observed IAM / API Dependency:** During automated testing against Cloud project `1032735340555`, Firebase refresh-token revocation logged `firebase_refresh_revoke_unavailable` because `identitytoolkit.googleapis.com` is not enabled on that project. The backend catches this cleanly without crashing while still revoking all Express sessions and blocking `deletion_requested` users on the Firebase JWT middleware path.
- **Reversible Cancellation Requiring Fresh Credentials:** `POST /api/privacy/cancel-deletion` no longer trusts an existing (revoked) session. It requires fresh email + password re-verification OR a newly verified Firebase ID token, logs `deletion_cancelled`, and issues a fresh session.
- **Lifecycle States & Purge Safeguard:** Lifecycle transitions use `pending_retention` (30-day window) with a mapped `dataRetentionSummary`. Irreversible deletion remains disabled (`irreversiblePurgeEnabled: false`) pending formal legal/business retention approval.

---

## 3. Customer Password Recovery Security (Workstream G)

- **Non-Enumerating Response:** `POST /api/auth/forgot-password` returns the exact same `200` message regardless of whether the email exists, is invalid, or is in `deletion_requested` state.
- **Hashed Single-Use Expiring Tokens:** Tokens are generated with `crypto.randomBytes(32).toString('base64url')`, stored strictly by SHA-256 hash (`passwordResetTokensStore`) with a 30-minute TTL, invalidated on use or reissue, and **never written to logs or audit summaries**.
- **Session Revocation on Reset:** Completing `POST /api/auth/reset-password` revokes all prior sessions for that account.
- **Deletion Bypass Guard:** Accounts in `deletion_requested` state cannot generate or consume password reset tokens.
- **Email Provider Status:** No SMTP or Resend credentials are configured in this environment (`deliveryStatus: 'provider_not_configured'`). Live password-reset email delivery is therefore marked **BLOCKED**. Firebase Auth accounts continue to use Firebase's built-in `sendPasswordResetEmail`.

---

## 4. Support Ticket Internal-Note Isolation (Workstream H)

- Customers receive `sanitizeTicketForCustomer(ticket)`, which strictly removes all messages with `visibility === 'internal'`.
- Customers attempting to submit `visibility: 'internal'` receive `403`.
- Internal admin notes **never** dispatch customer notifications (`notificationSent: false`).
- `firestore.rules` enforces matching isolation on `/tickets/{ticketId}/messages/{messageId}`: customers can read/create only `visibility == 'public'`, and only Admins can read/create `visibility == 'internal'`.

---

## 5. Firestore & Storage Security Rules Audit (Workstream F)

- `npx eslint firestore.rules` — **PASS (0 errors)**
- **Backend-Only Deny-All Collections Confirmed:** `catalogueDrafts`, `catalogueVersions`, `vaultMeta`, `deletionTombstones`, `webhookEvents`, `systemConfig`, `sessions`, `serverSessions`, `serverNotifications`, `passwordResetTokens` all declare `allow read, write: if false;` (Admin SDK bypasses rules).
- **Sensitive Application Field Block:** `firestore.rules` explicitly denies `encryptedContactPhone` on client application reads/writes via `!('encryptedContactPhone' in data)`.
- **Storage Rules Preserved:** `storage.rules` denies all client access to `/encrypted-vault/**` and restricts user vault and application documents to owner or verified Admin.
- **Emulator Execution:** **BLOCKED** — `java` runtime is not installed in this container.
