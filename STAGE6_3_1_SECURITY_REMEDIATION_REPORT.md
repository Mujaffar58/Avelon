# AVELON — Stage 6.3.1 Security Remediation Report

- **Base Commit Reference**: `2e44dc5bbee0325a346ff6922954ab4a128fa711` (`NO_DOT_GIT` inside build container)
- **Scope**: `SEC-01` (Locked-account consistency across Firebase & opaque sessions), RBAC for refund/ledger endpoints, suspended-partner authorization hardening, and secret hygiene
- **Firestore Rules ESLint**: `npx eslint firestore.rules` — **PASS** (exit `0`)

---

## SEC-01 — Locked-Account Enforcement Consistency

- **Severity**: HIGH
- **Root Cause**:
  - `validateSessionTokenAuthoritative()` (opaque session path, `server/middleware/auth.ts`) checked `user.status === 'disabled' || restriction?.status === 'disabled'`, but **omitted** `user.status === 'locked' || restriction?.status === 'locked'`.
  - The Firebase bearer token branch in `authenticateRequest()` checked `authoritative.restriction?.status === 'locked'`, but **omitted** `authoritative.user?.status === 'locked'`.
  - As a result, a locked account could continue using an existing opaque session (or a Firebase token if only `user.status` was `'locked'`).
- **Implementation**:
  - Updated `server/middleware/auth.ts`:
    - `validateSessionTokenAuthoritative()` now blocks `user.status === 'locked' || restriction?.status === 'locked'` with HTTP `403` and message `'Account access is temporarily restricted. Please contact support.'`
    - `authenticateRequest()` Firebase branch now checks `authoritative.user?.status === 'locked' || authoritative.restriction?.status === 'locked'` with the identical HTTP `403` status and message.
    - `findActiveSession()` (non-security legacy helper) also excludes `user.status === 'locked'`.
  - Aligned `server/tests/stage6-e2e-validation.test.ts` (`[AUTH] Invalid password returns 401 and lockout triggers after repeated failures`) from the legacy `200` expectation to `403`, reflecting the intentional security tightening while preserving automatic unlock (`user.status = 'active'`) on successful password login after the lockout window expires.
- **Cross-Instance Integrity Preserved**:
  - `authSecurityVersion`, `passwordChangedAtMs`, `authRevokedBeforeMs`, durable missing-journal checks, and sentinel fail-closed checks remain intact and verified by all Stage 6.1.2.1 regression suites.
- **Test Evidence (Executed)**:
  - `server/tests/stage6-3-1-remediation.test.ts` — `[SEC-01] Locked account is blocked identically (403) on BOTH opaque sessions and Firebase bearer tokens`: **PASS** (verified both `user.status = 'locked'` and `accountRestrictionsStore` `status = 'locked'` independently across opaque session and mocked Firebase JWT).
  - `server/tests/stage6-1-2-1-global-revocation.test.ts`: **PASS**.
  - `server/tests/stage6-1-2-1-1-missing-journal.test.ts`: **PASS**.
  - `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts`: **PASS**.
  - `server/tests/stage6-e2e-validation.test.ts`: **26/26 PASS** (including updated lockout `403` assertion).

---

## Authorization & Secret Hygiene Controls

- **Admin Refund & Payment Ledger RBAC**:
  - Both `GET /api/admin/payments` and `POST /api/admin/payments/:orderId/refund` require `requireAuth, requireAdmin` (`customer`, `partner`, and `staff` receive HTTP `403`).
  - `listAdminPaymentLedger()` returns strictly non-sensitive transaction metadata and audit summaries; verified `RAZORPAY_WEBHOOK_SECRET` never appears in API output.
- **Suspended-Partner Authorization Enforcement**:
  - Replaced `requirePartnerOrAdmin = requireRoles('partner', 'admin')` in `server/middleware/auth.ts` with an explicit middleware checking `partnerDetails.status === 'suspended'` (`403` + `rbac_denied` audit log) and requiring `partnerDetails.status === 'approved'`.
  - Added `isPartnerAccountEligible()` to centralized policy helpers in `server/middleware/authorization.ts` (`canReadApplication`, `isPartnerAssignedToApplication`, `canUpdateApplicationStatus`, `canAccessApplicationThread`, `canAccessVaultFile`), blocking suspended partners even on shared routes (`/api/applications/:id/messages`, `/api/vault/files/:fileId`).
- **Remaining Limitations / External Blockers**:
  - Live Firebase Auth token verification against Google's `identitytoolkit.googleapis.com` remains externally disabled on project `1032735340555`; Firebase auth-path tests execute via `setFirebaseTokenVerifierForTest` in `NODE_ENV=test`.
  - Firestore Emulator tests could not execute due to `NO_JAVA` in the build container.
