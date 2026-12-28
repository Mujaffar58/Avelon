# AVELON — Stage 6.1.1 Regression Report

**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Date**: 2026-12-28
**Environment**: Local Linux sandbox (`local_journal` + contract-driver Firestore simulation; no Java, no live IAM, no `RESEND_API_KEY`).

---

## Test Suite Results

| # | Command | Result | Exact Summary |
| --- | --- | --- | --- |
| 1 | `npx tsx server/tests/stage6-1-1-remediation.test.ts` | `PASS` | `13/13 passed, 0 failed` (re-run after `.active === true` fix) |
| 2 | `npx tsx server/tests/stage6-1-remediation.test.ts` | `PASS` | `15/15 passed, 0 failed` (see test updates below) |
| 3 | `npx tsx server/tests/stage6-e2e-validation.test.ts` | `PASS` | `26/26 passed, 0 failed` |
| 4 | `npx tsx server/tests/stage5-2-1-webhook-integrity.test.ts` | `PASS` | `10 passed, 0 failed` |
| 5 | `npx tsx server/tests/stage5-2-payment-integrity.test.ts` | `PASS` | `7 passed, 0 failed` |
| 6 | `npx tsx server/tests/stage5-1-integrity.test.ts` | `PASS` | `8 passed, 0 failed` |
| 7 | `npx tsx server/tests/stage5-remediation.test.ts` | `PASS` | `15/15 passed, 0 failed` |
| 8 | `npx tsx server/tests/stage3-security.test.ts` | `PASS` | `16/16 primary assertions passed (plus subprocess restart checks)` |
| 9 | `npx tsx server/tests/stage3-1-persistence.test.ts` | `PASS` | `13/13 passed` (`localJournalPassed: 3`, `contractDriverPassed: 10`; live cloud/emulator flags `false`) |

**Total Automated Suites**: **9/9 passing** (0 failures).

---

## Static Checks & Build Verification

| Check | Command / Tool | Result | Notes |
| --- | --- | --- | --- |
| Firestore Rules Lint | `npx eslint firestore.rules` | `PASS` | 0 errors (run before final docs; `firestore.rules` unchanged since pass). |
| TypeScript Check | `lint_applet` (`tsc --noEmit`) | `PASS` | 0 errors after fixing 3 minor type annotations (see below). |
| Production Build | `compile_applet` (Vite build) | `PASS` | `Build succeeded - the applet is compiled`. |
| Firestore Emulator Rules Execution | `which java` | `BLOCKED` | `NO_JAVA` — emulator cannot execute in this sandbox. |

---

## Catalogue Preservation Verification

Verified strictly against the actual schema boolean field (`.active === true`) in `server/tests/stage6-1-1-remediation.test.ts`:
- Active Categories: **31 / 31**
- Active Services: **31 / 31**
- Active Options: **157 / 157**

---

## Explicit Test Updates Made During Stage 6.1.1

1. **`server/tests/stage6-1-remediation.test.ts` — `[F]` (Firestore Rules Parity)**
   - Previous assertion checked `visibility == 'public'`, which reflected Stage 6.1's partial client-access rules on `/tickets`.
   - Updated to assert Stage 6.1.1-B's stricter backend-only lockdown: `match /tickets/{ticketId} { allow read, write: if false;`, `match /internalNotes/{noteId}`, `match /accountRestrictions/{uid}`, and `'contactConsentHistory'`.
2. **`server/tests/stage6-1-remediation.test.ts` — `[G]` (Customer Password Recovery)**
   - Caught a genuine email-enumeration leak when no email provider was configured (fixed in `server/services/authService.ts` by returning the uniform `provider_unavailable` response before looking up `usersByEmailStore`).
   - Updated the unconfigured check to assert identical messages with `deliveryStatus === 'provider_unavailable'`.
   - Added `resetRateLimitersForTest()` before the second `[G]` sub-test because the new production `passwordResetRateLimit` (`5 req / 15 min / IP`) legitimately returned `429` on the 6th rapid request from `127.0.0.1` (production limit was **not** weakened).
   - Wrapped the `deletion_requested` password-reset guard check in `setEmailSenderForTest()` + `resetPasswordResetCooldownsForTest()` so it genuinely exercises the account-restriction branch rather than returning early on `provider_unavailable`.
3. **`server/tests/stage6-1-1-remediation.test.ts` — `[PRESERVE]` (Catalogue Check)**
   - Fixed `.enabled !== false` to `.active === true` to match `CatalogueCategory`, `CatalogueService`, and `ServiceOptionConfig` interfaces.

---

## Issues Caught & Fixed by `lint_applet` (`tsc --noEmit`)

1. `server/controllers/applicationController.ts(746)`: Narrowed `status` ternary to `'granted' as const` / `'withdrawn' as const`.
2. `server/services/authService.ts(950)`: Imported `PasswordResetTokenRecord` and explicitly typed `tokenRecord`.
3. `server/tests/stage6-1-1-remediation.test.ts(774-778)`: Replaced nonexistent `.enabled` property with `.active === true`.

All three were fixed cleanly and verified by co-executing `compile_applet`, `lint_applet`, and `stage6-1-1-remediation.test.ts` together.
