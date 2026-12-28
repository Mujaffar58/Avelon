# AVELON — Stage 6.1.1 Security & Privacy Report

**Status Vocabulary**: Strictly `PASS` | `FAIL` | `BLOCKED` | `NOT TESTED`
**Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
**Baseline**: Stage 6.1 → Stage 6.1.1

---

## Control Verification Matrix

| ID | Security / Privacy / Lifecycle Control | Status | Evidence / Notes |
| --- | --- | --- | --- |
| 6.1.1-A.1 | Deletion request materializes Firebase-only user & writes durable `accountRestrictions` | `PASS` | Verified in `stage6-1-1-remediation.test.ts` (survives restart). |
| 6.1.1-A.2 | Authoritative Firestore lookup blocks restricted UID on cold instance & fails closed (`503`) on read outage | `PASS` | Verified via contract-driver Firestore outage simulation in `stage6-1-1-remediation.test.ts`. |
| 6.1.1-A.3 | Deletion request rolls back in-memory user/email/restriction/session mutations on persistence failure (`503`) | `PASS` | Verified in `stage6-1-1-remediation.test.ts`. |
| 6.1.1-A.4 | Cancel deletion requires fresh credentials, clears `accountRestrictions` durably, and restores login | `PASS` | Verified in `stage6-1-1-remediation.test.ts` and `stage6-1-remediation.test.ts` `[D]`. |
| 6.1.1-A.5 | Firebase Auth refresh-token revocation via `identitytoolkit.googleapis.com` | `BLOCKED` | `identitytoolkit.googleapis.com` is disabled on Cloud project `1032735340555`; server logs `firebase_refresh_revoke_unavailable` and enforces restriction server-side via `accountRestrictions`. |
| 6.1.1-B.1 | Internal notes (`visibility === 'internal'`) stripped from parent `tickets/{ticketId}` Firestore docs & hydrated from `tickets/{ticketId}/internalNotes` | `PASS` | Verified in `stage6-1-1-remediation.test.ts`. |
| 6.1.1-B.2 | Customers never receive internal notes from backend ticket APIs | `PASS` | Verified in `stage6-1-remediation.test.ts` `[H]`. |
| 6.1.1-B.3 | `firestore.rules` denies all client read/write on `/tickets`, `/messages`, `/internalNotes`, and `/accountRestrictions` | `PASS` | Static rule verification (`eslint firestore.rules`: 0 errors) & test assertions in `stage6-1-1` and `stage6-1` `[F]`. |
| 6.1.1-B.4 | Deprecated client-side direct Firestore ticket helpers fail closed | `PASS` | Verified in `stage6-1-1-remediation.test.ts` (`firestoreSync.ts` throws immediately). |
| 6.1.1-B.5 | Firestore Security Rules behavioral evaluation in Firestore Emulator | `BLOCKED` | Java runtime is not installed in this environment (`which java` → `NO_JAVA`). See emulator commands below. |
| 6.1.1-C.1 | Only owning customer (`app.ownerId === req.user.id`) can grant/withdraw contact consent; admin, staff, partner, and other customers receive `403` | `PASS` | Verified in `stage6-1-1-remediation.test.ts` (including audit `rbac_denied`). |
| 6.1.1-C.2 | Strict boolean validation on `granted` & append-only `contactConsentHistory` | `PASS` | Verified in `stage6-1-1-remediation.test.ts` and `firestore.rules` allowlist (size `<= 100`, not client-writable). |
| 6.1.1-C.3 | Encrypted phone omitted from list serializers, revealed only to authorized roles with `no-store`, and wiped on withdrawal | `PASS` | Verified in `stage6-1-remediation.test.ts` `[C]`. |
| 6.1.1-D.1 | Password reset tokens stored hashed (`SHA-256`), single-use, survive restart, reject reuse/revoked/expired/mismatched tokens | `PASS` | Verified in `stage6-1-1-remediation.test.ts` and `stage6-1-remediation.test.ts` `[G]`. |
| 6.1.1-D.2 | Honest `provider_unavailable` status (including when `SMTP_HOST` is set without a driver) | `PASS` | Verified in `stage6-1-1-remediation.test.ts`. |
| 6.1.1-D.3 | Non-enumerating forgot-password responses when provider is unavailable AND when provider is active | `PASS` | Fixed enumeration leak in `authService.ts` by returning early before user lookup when `!providerConfigured`; verified in `stage6-1-remediation.test.ts` `[G]`. |
| 6.1.1-D.4 | Email delivery failure revokes newly created reset token | `PASS` | Verified in `stage6-1-1-remediation.test.ts`. |
| 6.1.1-D.5 | Password reset rate limit (`5 req / 15 min / IP`) & deletion-restricted account guard | `PASS` | Production rate limiter triggered `429` during back-to-back test calls; deletion-restricted guard exercised with mocked sender in `stage6-1-remediation.test.ts` `[G]`. |
| 6.1.1-D.6 | Reset tokens & API keys redacted from logger (`resettoken`, `resendapikey`, `apikey`) | `PASS` | Verified in `server/utils/logger.ts` and zero raw token matches in `auditLogStore`. |
| 6.1.1-D.7 | Real outbound transactional email delivery via Resend API | `BLOCKED` | `RESEND_API_KEY` and `EMAIL_FROM` are not configured in this sandbox; adapter tested via `setEmailSenderForTest()`. |
| 6.1.1-E.1 | Zero editable Firestore-only fallbacks in Admin Queue, Case Inspector, Admin Support, Admin Analytics, and Help Center | `PASS` | Verified by static assertions in `stage6-1-1-remediation.test.ts` and codebase grep. |
| SEC-PAY | Payment integrity, explicit INR currency, pre-dedupe validation, refund/failure webhook validation | `PASS` | Verified across Stage 5, 5.1, 5.2, and 5.2.1 suites (all passing). |
| SEC-VAULT | Encrypted vault upload/decrypt/delete & tombstone enforcement | `PASS` | Verified in `stage3-security.test.ts`, `stage3-1-persistence.test.ts`, and `stage6-e2e-validation.test.ts`. |
| SEC-LIVE-FS | Live Cloud Firestore & Cloud Storage IAM/network read-write verification | `BLOCKED` | Live IAM service credentials are not available in this sandbox. |
| SEC-LIVE-PAY | Live Razorpay production payments | `NOT TESTED` | Intentionally disabled per scope boundaries. |

---

## Pending External Verification Commands (Run Once Prerequisites Are Installed)

### 1. Firestore Security Rules Emulator Test (requires Java + Firebase CLI)
```bash
# Confirm Java is available (required by Firebase Firestore Emulator)
java -version

# Run Firestore rules emulator verification against the repository rules
firebase emulators:exec --only firestore --project profound-robot-h5zxv "npm run test:rules || npx tsx server/tests/stage6-1-1-remediation.test.ts"
```
Specifically assert in the emulator that:
1. Unauthenticated, customer, partner, and admin **client SDK** reads/writes to `/accountRestrictions/{uid}` are **denied**.
2. Unauthenticated, customer, partner, and admin **client SDK** reads/writes to `/tickets/{ticketId}`, `/tickets/{ticketId}/messages/{messageId}`, and `/tickets/{ticketId}/internalNotes/{noteId}` are **denied**.
3. Client SDK creation/update of `contactConsentHistory` and `encryptedContactPhone` on `/applications/{appId}` is **denied**.

### 2. Live Transactional Email Verification (requires Resend domain & env vars)
Set `RESEND_API_KEY` and `EMAIL_FROM` in the target runtime environment (never committed to source), trigger `POST /api/auth/forgot-password` for a controlled test account, and confirm `deliveryStatus: "sent"` with receipt of the reset link and single-use completion.

### 3. Firebase Refresh-Token Revocation API
Enable `identitytoolkit.googleapis.com` in Google Cloud Console for project `1032735340555` (`profound-robot-h5zxv`) with appropriate IAM permissions on the backend service account so `revokeFirebaseRefreshTokensIfSupported()` completes alongside durable `accountRestrictions`.
