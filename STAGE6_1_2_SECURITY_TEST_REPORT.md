# AVELON — Stage 6.1.2 Security Test Report

**Status Vocabulary**: `PASS` | `FAIL` | `BLOCKED` | `NOT TESTED`
**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Environment**: Local Linux sandbox (no Java runtime, no live Cloud IAM credentials, no `RESEND_API_KEY`).

---

## 1. Consent Rules & Backend Ownership Tests (Finding A)

| Test Case | Expected | Execution Status | Evidence |
| --- | --- | --- | --- |
| `firestore.rules` syntax & security lint | Zero ESLint errors | `PASS` | `npx eslint firestore.rules` exited `0` (no warnings/errors). |
| `canCreateApplication` forbids `contactConsent` & `contactConsentHistory` | DENIED | `PASS` (static rule proof) / `BLOCKED` (emulator) | Verified in `stage6-1-2-remediation.test.ts` (`!('contactConsent' in data)`, `!('contactConsentHistory' in data)`, absent from `hasOnly`). |
| Customer updates own consent via direct Firestore SDK | DENIED | `PASS` (static rule proof) / `BLOCKED` (emulator) | Blocked by global `hasAny` immutable guard and customer `affectedKeys().hasOnly`. |
| Admin updates customer consent directly via Firestore SDK | DENIED | `PASS` (static rule proof) / `BLOCKED` (emulator) | Broad `isAdmin() \|\|` removed; replaced by global `hasAny` guard + explicit admin `hasOnly` allowlist excluding consent fields. |
| Partner updates customer consent directly via Firestore SDK | DENIED | `PASS` (static rule proof) / `BLOCKED` (emulator) | Blocked by global `hasAny` guard and partner `['status', 'updatedAt']` allowlist. |
| Customer/Admin/Partner modifies `contactConsentHistory` directly | DENIED | `PASS` (static rule proof) / `BLOCKED` (emulator) | Explicitly included in global `hasAny` immutable guard and omitted from all client allowlists. |
| Customer permitted non-sensitive updates & partner workflow preserved | ALLOWED | `PASS` (static rule proof) / `BLOCKED` (emulator) | Escalation, resubmission, and assigned-partner status update clauses verified intact in `stage6-1-2-remediation.test.ts`. |
| Authorized backend owner-only grant & withdrawal (`POST /api/applications/:id/contact-consent`) | ALLOWED for owner, DENIED (`403`) for admin/staff/partner/other | `PASS` | Verified in `stage6-1-2-remediation.test.ts` and `stage6-1-1-remediation.test.ts` (append-only `contactConsentHistory`). |
| Live Firestore Emulator execution of rules tests | Executable client-SDK assertions | `BLOCKED` | `which java` returned `NO_JAVA`. Firebase CLI (`/usr/local/bin/firebase`) requires Java to start Firestore Emulator. |

---

## 2. Password Recovery Email Enumeration Tests (Finding B)

All 9 scenarios executed via `POST /api/auth/forgot-password` in `server/tests/stage6-1-2-remediation.test.ts`:

| # | Scenario | HTTP Status | Public Body Identical? | `deliveryStatus` Absent? | Internal Audit Outcome Code | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Existing password account | `200` | Yes (`request_received`) | Yes | `provider_accepted` | `PASS` |
| 2 | Unknown email | `200` | Yes (`request_received`) | Yes | `account_ineligible` | `PASS` |
| 3 | OAuth-only account | `200` | Yes (`request_received`) | Yes | `account_ineligible` | `PASS` |
| 4 | Account without local password | `200` | Yes (`request_received`) | Yes | `account_ineligible` | `PASS` |
| 5 | Deletion-restricted account | `200` | Yes (`request_received`) | Yes | `deletion_restricted` | `PASS` |
| 6 | Cooldown request (within 60s) | `200` | Yes (`request_received`) | Yes | `cooldown_active` | `PASS` |
| 7 | Email provider unavailable | `200` | Yes (`request_received`) | Yes | `provider_unavailable` | `PASS` |
| 8 | Email provider rejection | `200` | Yes (`request_received`) | Yes | `provider_rejected` | `PASS` |
| 9 | Internal persistence failure (tx abort) | `200` | Yes (`request_received`) | Yes | `persistence_failed` | `PASS` |

Additional privacy assertions:
- Zero raw reset tokens in journal, Firestore mock, or audit logs: `PASS`
- Zero reset URLs (`resetToken=`) in audit logs: `PASS`
- Zero unnecessary email addresses in password-reset audit summaries: `PASS`
- Real outbound Resend HTTPS delivery: `BLOCKED` (`RESEND_API_KEY` and `EMAIL_FROM` not configured in sandbox)

---

## 3. Token Durability, Ordering, Atomicity, Multi-Instance & Failure Injection (Finding C)

| Test Case | Result | Evidence |
| --- | --- | --- |
| Persist-before-send ordering (`local_journal`) | `PASS` | During `setEmailSenderForTest` callback, SHA-256 hashed token ALREADY exists on disk with `status: 'active'` and `deliveryState: 'persisted'`; raw token absent from disk. |
| Persist-before-send ordering (`firestore` tx driver) | `PASS` | During email callback, token document already exists inside Firestore mock with `status: 'active'` and `deliveryState: 'persisted'`. |
| Persistence failure aborts email dispatch | `PASS` | Firestore tx abort injected → `emailsSentOnFailure === 0`, public HTTP `200` neutral response, internal `persistence_failed` logged. |
| Provider rejection / exception revokes token durably | `PASS` | Both `{ status: 'delivery_failed' }` and thrown socket exception leave token `status: 'revoked'` + `deliveryState: 'provider_rejected'` on disk. |
| Cold restart recovery | `PASS` | `passwordResetTokensStore.clear()` + `reloadOperationalStateFromPersistence()` preserves revoked & active token states (`stage6-1-1-remediation.test.ts`). |
| Multi-instance concurrent replay (`local_journal` lockfile) | `PASS` | `Promise.all` of 2 concurrent `confirmPasswordReset(token)` calls → exactly 1 succeeds, 1 fails. |
| Multi-instance concurrent replay (`firestore` ACID tx driver) | `PASS` | Cold instance with empty caches; `Promise.all` of 2 concurrent `confirmPasswordReset(token)` calls → exactly 1 succeeds, 1 fails; sequential replay returns `400`. |
| Transaction abort rollback during confirm | `PASS` | Injected Firestore tx abort → HTTP `503`, token remains `active`, `passwordHash` unchanged, active session remains `revoked: false`. |
| Atomic state consistency post-reset | `PASS` | Token `status: 'used'` + `usedAtMs`, `passwordHash` updated, `failedPasswordAttempts: 0`, `passwordChangedAtMs` set, prior sessions `revoked: true`. |
| Global `passwordChangedAtMs` session cutoff | `PASS` | Artificially unrevoked session with `createdAtMs < passwordChangedAtMs` rejected with HTTP `401`. |
| Expired token rejection | `PASS` | Verified in `stage6-1-remediation.test.ts` `[G]` (disk-flushed expired token returns `400`). |
| Mismatched email token rejection & revocation | `PASS` | Verified in `stage6-1-1-remediation.test.ts` `[6.1.1-D]` (`ok: false`, token durably revoked). |
| Deletion-restricted confirmation blocked | `PASS` | Verified in `stage6-1-remediation.test.ts` `[G]` & `stage6-1-1-remediation.test.ts`. |
| Live Cloud Firestore multi-instance ACID test | `BLOCKED` | Live Cloud Firestore IAM credentials unavailable in sandbox. |
| Live `identitytoolkit.googleapis.com` refresh-token revocation | `BLOCKED` | API disabled on Cloud project `1032735340555`. |
| Process kill (`SIGKILL`) mid-confirm crash harness | `NOT TESTED` | Covered logically by atomic `tmp` + `fsync` + `rename` (local journal) and single ACID `runTransaction` (Firestore); dedicated OS-level `SIGKILL` fault injection not executed. |
