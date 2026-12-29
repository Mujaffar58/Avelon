# AVELON — Stage 6.1.2.1 Final Readiness Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Stage**: 6.1.2.1 — Global Session Revocation & Cross-Instance Authentication Integrity  
**Verdict**: **`CONDITIONALLY ACCEPTED`**

---

## 1. Verdict Rationale

The Stage 6.1.2.1 HIGH finding (cross-instance session acceptance via stale process-local `sessionsStore` / `usersStore` caches) is **fully remediated and verified** in application code, Firestore Security Rules, and automated multi-instance tests (both shared transactional Firestore mock with deliberately stale Server B caches and two real independent Node.js Express child processes sharing `local_journal`).

The verdict is **`CONDITIONALLY ACCEPTED`** (rather than unconditionally `ACCEPTED`) strictly because external sandbox infrastructure checks remain `BLOCKED`:
1. Live Cloud Firestore / Storage IAM verification (`BLOCKED` — credentials unavailable in sandbox).
2. Firebase Rules Emulator execution (`BLOCKED` — `NO_JAVA`).
3. Upstream Firebase refresh-token revocation via `identitytoolkit.googleapis.com` (`BLOCKED` — API disabled on project `1032735340555`).
4. Live password-reset email delivery (`BLOCKED` — `RESEND_API_KEY` / `EMAIL_FROM` not configured).

---

## 2. Files Modified / Added

### Modified Production Files
- `/server/types/index.ts` — Added `authSecurityVersion`, `authRevokedBeforeMs`, `'disabled'` account/restriction status, `ServerSession.securityVersion`/`revokedAtMs`/`revokedReason`, and audit actions (`logout`, `admin_forced_logout`, `account_disabled`, `account_restored`, `auth_security_version_incremented`).
- `/server/repositories/persistence.ts` — Added optional indexed `queryByFieldEquals` on `FirestoreDriver` (implemented on `createRealFirestoreDriver()`) and non-destructive `readPersistedStateSnapshotStrict()` for fail-closed `local_journal` auth reads.
- `/server/repositories/store.ts` — Added `getUserAuthSecurityVersion()`, `resolveAuthoritativeSession()`, `resolveAuthoritativeUserByEmail()`, `persistSessionRevocationAuthoritative()`, `listActiveSessionsForUserAuthoritative()`, read-cost instrumentation, and hardened `resolveAuthoritativeUserRecord()`.
- `/server/middleware/auth.ts` — Replaced process-local `lookupSessionByToken()` auth validation with async `validateSessionTokenAuthoritative()` (enforcing `authSecurityVersion`, `passwordChangedAtMs`, `authRevokedBeforeMs`, `disabled`, fail-closed `503`, non-oracle check ordering, 0 writes on valid requests), added `findActiveSessionAuthoritative()`, explicitly verified Firebase `aud`/`iss` and `auth_time`/`iat` revocation boundaries without stale cache lookups, and added test-only `setFirebaseTokenVerifierForTest()` gated on `NODE_ENV=test` / `AVELON_TEST_MODE=1`.
- `/server/services/authService.ts` — Bound `createSessionForUser()` to authoritative `authSecurityVersion` (rejecting restricted/disabled accounts), incremented `authSecurityVersion` + `authRevokedBeforeMs` atomically inside `confirmPasswordReset()` (both `firestore` and `local_journal`), added `loginWithPasswordAuthoritative()`, synced `usersStore` in `setupUserMpin()`/`verifyUserMpin()` + bumped version on MPIN lockout, and added `revokeAllSessionsAndBumpSecurityVersionGlobal()`.
- `/server/controllers/authController.ts` — Updated `handleLogin`, `handleLogout`, `handleListSessions`, `handleRevokeSession`, `handleRevokeOtherSessions`, `handlePrivacyDeleteRequest`, and added `handleAdminForceLogout`.
- `/server/routes/index.ts` — Mounted `POST /api/admin/users/:userId/force-logout` (`requireAuth`, `requireAdmin`).
- `/firestore.rules` — Added explicit defense-in-depth deny guard blocking client writes (including `isAdmin()`) to `authSecurityVersion`, `passwordChangedAtMs`, `authRevokedBeforeMs`, `passwordHash`, `mpinHash`, `status`, `failedPasswordAttempts`, `failedMpinAttempts`, `lockedUntil`, `lockoutCount`, and `revokedAtMs` on `/users/{userId}`.

### Added / Updated Test Files
- `/server/tests/stage6-1-2-1-global-revocation.test.ts` (new — 10/10 passing)
- `/server/tests/stage6-1-2-remediation.test.ts` (persist fixture flush)
- `/server/tests/stage6-1-1-remediation.test.ts` (persist staff fixture & seed mock Firestore deletion fixture)
- `/server/tests/stage6-e2e-validation.test.ts` (persist role fixture flush)
- `/server/tests/stage5-remediation.test.ts` (persist role fixture flush)
- `/server/tests/stage3-security.test.ts` (persist staff role toggle flush)

### Reports Generated
- `/STAGE6_1_2_1_AUTH_AUDIT_REPORT.md`
- `/STAGE6_1_2_1_MULTI_INSTANCE_TEST_REPORT.md`
- `/STAGE6_1_2_1_REGRESSION_REPORT.md`
- `/STAGE6_1_2_1_FINAL_READINESS_REPORT.md`

---

## 3. Verification Summary

- **Automated Tests**: **11/11 suites passed, 141/141 assertions passed, 0 failed**.
- **Rules Lint**: `npx eslint firestore.rules` → exit `0`.
- **Type Check**: `lint_applet` (`tsc --noEmit`) → exit `0`.
- **Build**: `compile_applet` → `Build succeeded - the applet is compiled`.
- **Catalogue Integrity**: **31 active categories, 31 active services, 157 active options**.
- **Deployment / Config Safety**: No production deployment performed, no live Firebase config altered, no rules deployed, no paid Redis/second DB added, no secrets exposed, Stage 7 not started.

---

## 4. Pre-Production Checklist (External Operator Actions)

1. Run `firestore.rules` against the Firebase Rules Emulator in a Java-enabled CI environment, then deploy updated rules.
2. Verify live Cloud Firestore connectivity, named-DB IAM permissions, and real-region auth-check latency (`3` reads per opaque-session request, `2` reads per Firebase ID-token request, `0` writes).
3. Enable `identitytoolkit.googleapis.com` if upstream Firebase refresh-token revocation (`revokeRefreshTokens()`) is required alongside AVELON's authoritative backend revocation boundary.
4. Configure `RESEND_API_KEY` and `EMAIL_FROM` for live transactional password-reset email delivery.
