# AVELON — Stage 6.1.2.1 Authentication Audit & Global Revocation Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Firebase Project**: `profound-robot-h5zxv`  
**Named Firestore Database**: `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`  
**Stage**: 6.1.2.1 — Global Session Revocation & Cross-Instance Authentication Integrity  
**Status**: Remediated & Verified (Offline/Sandbox Checks Passed; External Cloud Infra Checks Marked `BLOCKED`)

---

## 1. Original Finding (HIGH)

`lookupSessionByToken()` in `/server/middleware/auth.ts` previously validated opaque session tokens synchronously against process-local in-memory `sessionsStore` and `usersStore` (including `user.passwordChangedAtMs`). In a multi-instance deployment (Server A + Server B), a password reset, logout, account deletion request, MPIN lockout, or account disablement on Server A left Server B holding stale in-memory user/session state and continuing to accept revoked credentials.

Additionally, audit of the full authentication stack identified:
1. No monotonic server-controlled `authSecurityVersion` epoch on `ServerUser` or `ServerSession`.
2. Firebase ID-token verification (`verifyFirebaseIdToken`) fell back to process-local `usersStore.get(decoded.uid)` for role lookup, did not explicitly assert `aud` / `iss`, did not extract `auth_time` / `iat`, and did not enforce AVELON's revocation boundary (`passwordChangedAtMs` / `authRevokedBeforeMs`) or `disabled` / `locked` restriction states.
3. `handleLogout`, `handleListSessions`, `handleRevokeSession`, and `handleRevokeOtherSessions` relied on process-local `sessionsStore` rather than authoritative durable storage.
4. `loginWithPassword` read only process-local `usersByEmailStore` / `usersStore`, preventing Server B from honoring a new password hash immediately after a password reset on Server A.
5. `setupUserMpin` and `verifyUserMpin` mutated passed `req.user` references without ensuring `usersStore` synchronization before `local_journal` flush.

---

## 2. Complete Authentication Inventory (Phase A)

| Credential / Flow | Endpoint(s) | Creation & Storage | Validation Path (Post-Fix) | Revocation Mechanism | Multi-Instance Safe? | Outage Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Opaque Session (Bearer / Scoped HttpOnly Cookie) | `POST /api/auth/register`, `/login`, `/partner-apply`, `/admin/claim`, `/admin/passcode-login`, `/privacy/cancel-deletion` | CSPRNG token; SHA-256 `tokenHash` stored in `serverSessions` (Firestore) or `sessions` (`local_journal`) with `securityVersion = user.authSecurityVersion ?? 0` | `validateSessionTokenAuthoritative()` hashes token, queries `serverSessions` by `tokenHash` + parallel point reads of `users/{uid}` and `accountRestrictions/{uid}` (`local_journal`: strict non-destructive disk read). Checks `revoked`, TTL, user existence, `deletion_requested`/tombstone, **`securityVersion === authSecurityVersion`**, `passwordChangedAtMs`, `authRevokedBeforeMs`, `disabled`. | Explicit `revoked: true` + `revokedAtMs` + `revokedReason`; atomic `authSecurityVersion` increment + `authRevokedBeforeMs` on reset, deletion, MPIN lockout, admin force-logout, disablement | **YES** (Firestore & shared `local_journal`) | **Fail-closed HTTP 503** (zero stale cache fallback, zero DB error leak) |
| Firebase ID Token (`Authorization: Bearer <jwt>`, `x-avelon-auth-type: firebase`) | Any `requireAuth` route; `POST /api/privacy/cancel-deletion` | Issued by Firebase Auth; verified via `firebase-admin` `verifyIdToken()` | `verifyFirebaseIdToken()` validates Google signature, expiry, `aud == projectId`, `iss == https://securetoken.google.com/{projectId}`, extracts `auth_time`/`iat`. `authenticateRequest()` then reads authoritative `users/{uid}` + `accountRestrictions/{uid}`, rejects `deletion_requested`/tombstone (`403`), `disabled` (`403`), `locked` restriction (`403`), and tokens with `auth_time`/`iat < max(passwordChangedAtMs, authRevokedBeforeMs)` (`401`). | Server-side revocation boundary (`authRevokedBeforeMs` / `passwordChangedAtMs`) + `accountRestrictions`. Upstream `revokeRefreshTokens()` remains best-effort due to disabled `identitytoolkit.googleapis.com`. | **YES** on AVELON backend routes | **Fail-closed HTTP 503** (zero stale cache fallback) |
| Password Login | `POST /api/auth/login` | scrypt hash in `users/{uid}` | `loginWithPasswordAuthoritative()` resolves user & restriction from durable storage before verifying password hash and binding session to current `authSecurityVersion`. | Password reset atomically rotates hash, increments `authSecurityVersion`, sets `passwordChangedAtMs` & `authRevokedBeforeMs`, revokes active sessions. | **YES** | **Fail-closed HTTP 503** |
| Password Reset | `POST /api/auth/forgot-password`, `/reset-password` | SHA-256 hashed single-use token in `passwordResetTokens` persisted **before** email send | Atomic ACID transaction (`runFirestoreTransaction` or locked `withLocalJournalTransaction`) validates token/user/restriction, marks token `used`, rotates password hash, increments `authSecurityVersion`, sets `passwordChangedAtMs` & `authRevokedBeforeMs`, revokes up to 390 sessions inline (overflow blocked immediately by version + timestamps), writes `auditLogs`. | Single-use `status: 'used'` + cooldown + `authSecurityVersion` bump | **YES** | **Fail-closed HTTP 503** (zero partial mutation) |
| Logout / Session Revoke | `POST /api/auth/logout`, `GET /api/sessions`, `POST /api/sessions/:id/revoke`, `POST /api/sessions/revoke-others` | Updates `serverSessions` durably | `findActiveSessionAuthoritative()` + `persistSessionRevocationAuthoritative()` (idempotent transaction) + `listActiveSessionsForUserAuthoritative()` | Marks `revoked: true`, `revokedAtMs`, `revokedReason`; duplicate logout is idempotent (`200`). | **YES** | **Fail-closed HTTP 503** |
| Admin Forced Logout / Disable | `POST /api/admin/users/:userId/force-logout` (`requireAuth`, `requireAdmin`) | `revokeAllSessionsAndBumpSecurityVersionGlobal()` | Atomic tx increments `authSecurityVersion`, sets `authRevokedBeforeMs`, optionally sets `status: 'disabled'`, revokes active sessions, logs audit event. | Global version bump + explicit session revocation | **YES** | **Fail-closed HTTP 503** |
| MPIN Setup / Verify | `POST /api/auth/mpin/setup`, `/verify` | scrypt hash in `users/{uid}`; synced to `usersStore` before flush | Protected by `requireAuth`; forced logout after max failures increments `authSecurityVersion`, sets `authRevokedBeforeMs`, marks sessions revoked (`mpin_lockout`). | Global version bump + explicit session revocation | **YES** | **Fail-closed HTTP 503** |
| Account Deletion Request | `POST /api/privacy/delete-request` | Durable `users/{uid}` + `accountRestrictions/{uid}` + `serverSessions` | Bumps `authSecurityVersion`, sets `authRevokedBeforeMs`, sets `status: 'deletion_requested'`, revokes sessions; full rollback on flush error (`503`). | Global version bump + durable restriction | **YES** | **Fail-closed HTTP 503** with rollback |
| Public / Health Endpoints | `GET /api/health`, `/api/ready`, `/api/catalogue`, `/api/payments/config` | Unauthenticated | No session lookup; remain operational (`alive: true`) during auth-lookup DB outages. | N/A | N/A | Degraded readiness reported cleanly |

---

## 3. Architecture Summary (Phases B–H & K)

- **Durable Security Version (`authSecurityVersion`)**: Monotonic integer on `ServerUser` (defaults to `0` for legacy records) and bound onto every `ServerSession.securityVersion` at creation time. Any version mismatch immediately rejects the session (`401`) regardless of clock skew or `revoked` flag state (including overflow sessions beyond Firestore's 390-op inline transaction cap).
- **Defense-in-Depth Revocation Boundaries**: `passwordChangedAtMs` and `authRevokedBeforeMs` are enforced alongside `authSecurityVersion` for opaque sessions and against Firebase `auth_time`/`iat`.
- **Non-Oracle Check Ordering**: `validateSessionTokenAuthoritative()` validates session existence, `revoked`, TTL, `securityVersion`, `passwordChangedAtMs`, and `authRevokedBeforeMs` **before** returning `403` for `disabled` accounts so stale/revoked tokens cannot probe account disabled status.
- **No Write Amplification**: Healthy authenticated requests execute **0 Firestore writes** (`lastActiveAt` is no longer mutated on every request).
- **Firestore Security Rules (`/firestore.rules`)**:
  - `/serverSessions/{sessionId}`, `/sessions/{sessionId}`, `/accountRestrictions/{uid}`, `/passwordResetTokens/{tokenId}`, `/systemConfig/{configId}`, and `/deletionTombstones/{tombstoneId}` remain strictly `allow read, write: if false;`.
  - `/users/{userId}` `allow create` and `allow update` enforce both `isValidUserProfile` allowlisting **and** an explicit server-only deny guard blocking ALL client roles (including `isAdmin()`) from setting/modifying `authSecurityVersion`, `passwordChangedAtMs`, `authRevokedBeforeMs`, `passwordHash`, `mpinHash`, `status`, `failedPasswordAttempts`, `failedMpinAttempts`, `lockedUntil`, `lockoutCount`, and `revokedAtMs`.
  - `npx eslint firestore.rules` exited `0` (0 errors).

---

## 4. Honest Limitations & External Blockers

- **Local Password Reset vs. Firebase Auth Password**: Resetting a local AVELON password does **not** mutate a user's Firebase Auth password (or Google Sign-In credentials). Firebase ID tokens issued *before* `passwordChangedAtMs` / `authRevokedBeforeMs` are rejected by AVELON's backend, while tokens issued via fresh Firebase authentication remain governed by Firebase Auth.
- **`identitytoolkit.googleapis.com` Disabled**: Upstream Firebase refresh-token revocation (`revokeRefreshTokens()`) returns `firebase_refresh_revoke_unavailable` on Cloud project `1032735340555` (`BLOCKED`). Direct Firebase-only services outside AVELON's backend cannot observe AVELON's backend `authSecurityVersion` until upstream revocation/IAM is enabled.
- **Deletion Tombstones on Cold Secondary Instances**: `resolveAuthoritativeUserRecord` and `resolveAuthoritativeSession` read `users/{uid}` and `accountRestrictions/{uid}` authoritatively from Firestore (plus local `deletionTombstonesStore`). Full cross-instance deletion tombstone propagation relies on the authoritative `accountRestrictions/{uid}` and `users/{uid}.status` documents written on deletion.
- **External Infrastructure Checks (`BLOCKED` / `NOT TESTED`)**: Java/Firestore Emulator (`NO_JAVA`), live Cloud Firestore/Storage IAM credentials, and live `RESEND_API_KEY` email delivery remain unavailable in this sandbox.
