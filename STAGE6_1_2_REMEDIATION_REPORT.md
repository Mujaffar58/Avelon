# AVELON — Stage 6.1.2 Remediation Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Firebase Project**: `profound-robot-h5zxv`
**Named Firestore Database**: `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`
**Continuation From**: Stage 6.1.1

---

## Executive Summary

All three Stage 6.1.2 findings (**Finding A**: Firestore direct-write consent bypass, **Finding B**: Password recovery email enumeration, **Finding C**: Password reset token durability and atomicity) have been reproduced in source, remediated in code without rebuilding or altering unrelated modules, verified by 10 automated test suites (0 failures), TypeScript check (`tsc --noEmit`), Vite production build, and `firestore.rules` ESLint check.

**Preservation Confirmed**: **31 active categories, 31 active services, and 157 active options** (strictly `.active === true`). No production deployment, no rules deployment to live Firebase, no live email dispatch, no live Razorpay payment activation, and no Stage 7 work were performed.

---

## Finding A — Firestore Direct-Write Consent Bypass (HIGH)

### Root Cause
- `canCreateApplication()` in `/firestore.rules` still allowed `'contactConsent'` inside `hasOnly([...])` and permitted `contactConsent is map` on client document creation.
- `match /applications/{appId} allow update` contained an unrestricted `isAdmin() ||` branch, enabling an authenticated administrator using the Firebase client SDK to directly overwrite `contactConsent`, `contactConsentHistory`, and payment/order-binding fields without going through the owner-only backend endpoint (`handleUpdateContactConsent`).

### Files Modified
- `/firestore.rules`

### Before / After
| Path / Role | Before (Stage 6.1.1) | After (Stage 6.1.2) |
| --- | --- | --- |
| Client create (`canCreateApplication`) | Permitted `contactConsent` map | Removed `'contactConsent'` from `hasOnly`; explicitly enforces `!('contactConsent' in data)` and `!('contactConsentHistory' in data)` |
| Any client update (incl. `isAdmin()`) | Admin bypassed field limits | Global guard `!incoming().diff(existing()).affectedKeys().hasAny(['contactConsent', 'contactConsentHistory', 'encryptedContactPhone', 'razorpayOrderId', 'razorpayPaymentId', 'standardBaseFee', 'selectedBaseFee', 'currency', 'feeCalculationVersion', 'calculatedAtIso', 'catalogueVersion', 'serviceConfigSnapshot', 'requestMode'])` |
| Admin update (`isAdmin()`) | Unrestricted (`isAdmin() \|\|`) | Explicit operational `affectedKeys().hasOnly([...])` allowlist excluding consent, consent history, encrypted contact phone, and order/fee-binding fields |
| Customer / Partner workflows | Owner-only consent via backend; customer escalation/resubmission & partner status via rules | Preserved intact |

### Remaining Limitation
Firestore Security Rules emulator runtime execution is `BLOCKED` in this environment because Java is not installed (`which java` → `NO_JAVA`). Static rule linting (`npx eslint firestore.rules`: 0 errors) and static structural assertions passed.

---

## Finding B — Password Recovery Email Enumeration (HIGH)

### Root Cause
- `requestPasswordReset()` returned a provider-dependent public `deliveryStatus` (`'sent'`, `'delivery_failed'`, or `'provider_unavailable'`) and differentiated error messages across unconfigured, provider-rejected, and eligible states.
- When configured, unknown emails, OAuth-only accounts, deletion-restricted accounts, invalid emails, and cooldown requests returned `deliveryStatus: 'sent'` (false delivery claim), while failing delivery for an existing account returned `deliveryStatus: 'delivery_failed'` (account enumeration leak).
- `handleForgotPassword()` did not isolate persistence flush errors from the public HTTP status code.

### Files Modified
- `/server/services/authService.ts`
- `/server/controllers/authController.ts`
- `/src/utils/authApi.ts`
- `/src/components/LoginScreen.tsx`

### Before / After
| Aspect | Before (Stage 6.1.1) | After (Stage 6.1.2) |
| --- | --- | --- |
| Public response shape | `{ ok, message, deliveryStatus, recoveryGuidance }` | `{ ok: true, status: 'request_received', message: 'If an eligible account matches that email address, a password reset request will be processed.', recoveryGuidance }` — byte-for-byte identical across all 9+ cases |
| False delivery claim | Returned `'sent'` for unknown/OAuth/restricted/cooldown emails | Removed `deliveryStatus` entirely from public response; neutral acknowledgement never claims an email was sent |
| Persistence outage exposure | Uncaught flush failure could surface HTTP `503` | Caught internally in `handleForgotPassword()`; public endpoint still returns HTTP `200` `UNIFORM_PASSWORD_RESET_RESPONSE` |
| Internal observability | Sparse audit messages | Protected admin-only `logAudit` events record distinct outcome codes (`invalid_email`, `provider_unavailable`, `cooldown_active`, `account_ineligible`, `deletion_restricted`, `persistence_failed`, `provider_accepted`, `provider_rejected`) with zero raw tokens, reset URLs, passwords, or email addresses |
| Frontend (`LoginScreen.tsx`) | Branched on `deliveryStatus` (`sent` / `delivery_failed` / `provider_unavailable`) | Displays uniform neutral acknowledgement with Google Sign-In / Firebase recovery guidance |

### Remaining Limitation
Timing differences between fast-path checks (`invalid_email`, `provider_unavailable`) and transactional lookups are bounded by rate limiting (`5 req / 15 min / IP`) and per-email cooldown (`60s`), without introducing sleep-based DoS vectors.

---

## Finding C — Password Reset Token Durability and Atomicity (HIGH)

### Root Cause
1. `requestPasswordReset()` wrote tokens to an in-memory Map and invoked `sendPasswordResetEmail()` *before* `flushOperationalStateAsync()` committed the token durably.
2. `confirmPasswordReset()` was synchronous and operated on process-local memory maps before flushing asynchronously afterwards, allowing cross-instance races, double consumption, and partial-state inconsistency on crash/outage.
3. Cooldown tracking existed only in a process-local Map.

### Files Modified
- `/server/types/index.ts`: Added `passwordChangedAtMs?: number` on `ServerUser` and `deliveryState?`, `providerMessageId?`, `updatedAtIso?` on `PasswordResetTokenRecord`.
- `/server/repositories/persistence.ts`: Added `TransactionDocRef`, `FirestoreTransactionContext`, `runTransaction` on `FirestoreDriver` and `createRealFirestoreDriver()`, `runFirestoreTransaction()`, and cross-process locked `withLocalJournalTransaction()` (`fs.openSync(lockPath, 'wx', 0o600)` + reload-from-disk + mutate + atomic `tmp/fsync/rename`).
- `/server/services/authService.ts`:
  - `persistResetTokenBeforeSend()` executes a multi-document ACID transaction (Firestore) or cross-process locked atomic write (`local_journal`) to look up the user authoritatively, check deletion restrictions and durable multi-instance cooldown, revoke prior active tokens, and persist the SHA-256 hashed token (`deliveryState: 'persisted'`) **strictly before** calling `sendPasswordResetEmail()`.
  - If token persistence fails, email dispatch is aborted, memory is untouched, `persistence_failed` is recorded internally, and the uniform neutral public response is returned.
  - Post-delivery updates transition `deliveryState` to `provider_accepted` or revoke the token (`status: 'revoked'`, `deliveryState: 'provider_rejected' | 'provider_unavailable'`).
  - `confirmPasswordReset()` is now `async` and executes a single atomic transaction (computing `scrypt` password hash *outside* the DB lock):
    - **Read phase**: reads token doc, user doc, `accountRestrictions/{uid}`, and queries `serverSessions` where `userId == uid`.
    - **Validate**: verifies hash exists, unused, unrevoked, unexpired, email match, and not deletion-restricted. (On email mismatch or deletion restriction, revokes token cleanly inside the transaction.)
    - **Atomic Write phase**: marks token `status: 'used'` + `usedAtMs`, updates `passwordHash`, resets lockout counters, sets `passwordChangedAtMs = nowMs`, revokes up to `390` active sessions in-transaction (leaving headroom under Firestore's 500-op cap), and writes the completion `auditLogs` entry.
    - Updates process-local caches strictly **after** commit succeeds; on any transaction abort/conflict/error, returns HTTP `503` with zero in-memory mutation.
- `/server/middleware/auth.ts`: `lookupSessionByToken()` rejects and revokes any session with `s.createdAtMs < user.passwordChangedAtMs`, providing defense-in-depth global invalidation even for concurrent sessions or accounts with `>390` active sessions.
- `/server/controllers/authController.ts`: Awaits async `confirmPasswordReset()` and safely isolates secondary flush errors.

### Remaining Limitations
- Live Cloud Firestore transaction execution against `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc` is `BLOCKED` due to absent IAM credentials in the sandbox; verified via a real contract-driver ACID transaction harness simulating snapshot isolation, concurrent multi-instance contention, and transaction aborts.
- Real outbound email delivery via Resend API is `BLOCKED` until `RESEND_API_KEY` and `EMAIL_FROM` are provisioned.
- `identitytoolkit.googleapis.com` remains disabled on Cloud project `1032735340555` (`BLOCKED`).

---

## Test File Updates
- `/server/tests/stage6-1-2-remediation.test.ts` (NEW): 8 comprehensive tests covering Findings A, B, C, and catalogue preservation.
- `/server/tests/stage6-1-1-remediation.test.ts`: Updated `GROUP D` assertions from `deliveryStatus` to `status: 'request_received'`, imported `auditLogStore` and `flushOperationalState`, awaited async `confirmPasswordReset`, backdated durable token timestamps for cooldown-bypass revocation testing, and re-fetched live token entry after atomic snapshot reload.
- `/server/tests/stage6-1-remediation.test.ts`: Updated `[G]` assertions from `deliveryStatus` to `status: 'request_received'` and flushed manually expired token timestamp to disk.
