# AVELON — Stage 6.1 Test Matrix

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Date:** 2026-12-28  
**Status Vocabulary:** `PASS` / `FAIL` / `BLOCKED` / `NOT IMPLEMENTED`

---

## Stage 6.1 Workstream Tests (`server/tests/stage6-1-remediation.test.ts`)

| ID | Workstream | Test Scenario | Result | Evidence |
| :--- | :--- | :--- | :--- | :--- |
| 6.1-A1 | A — Canonical Merge | Backend wins over stale Firestore mirror across operational fields (`status`, `paymentStatus`, fees, `assignedTo`, `payoutStatus`, `panAckNumber`) & excludes `deletedIds` | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-A2 | A — Tombstone Guard | `POST /api/applications/sync` refuses to resurrect deleted tombstone IDs | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-B1 | B — Partner Eligibility | `/api/admin/applications` excludes pending/inactive/non-partner users from `approvedPartners` | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-B2 | B — Assignment Validation | Rejects pending partner, customer ID, nonexistent ID, and arbitrary static partner name (`400`/`404`) | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-B3 | B — Assignment History | Assign, unassign, internal ops, and reassign preserve `assignmentHistory` and log `app_assigned` / `app_unassigned` | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-C1 | C — Serializer Stripping | `encryptedContactPhone` never appears in customer or admin list serializers | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-C2 | C — Reveal Authorization | Unrelated partner (`403`) and missing purpose (`400`) denied contact reveal | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-C3 | C — Audited Reveal | Admin & assigned active approved partner receive phone with `Cache-Control: no-store`; zero phone digits in audit logs | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-C4 | C — Consent Withdrawal | Withdrawing consent deletes encrypted phone and blocks subsequent reveal (`403`) | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-D1 | D — Deletion Lifecycle | `deletion_requested` revokes all sessions, blocks login/cookie/bearer, returns `pending_retention` & `irreversiblePurgeEnabled: false`, requires fresh credentials to cancel | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-D2 | D — Firebase Token Revoke | Server-side Firebase refresh-token revocation (`identitytoolkit.googleapis.com`) | **BLOCKED** | API disabled on project `1032735340555`; backend catches & logs `firebase_refresh_revoke_unavailable` |
| 6.1-E1 | E — Cold-Start Batching | Bounded concurrent batched reads (`10`) beat sequential N+1 (`19 ms` vs `149 ms` synthetic) | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-E2 | E — Pagination Ordering | Descending sort + `limit`/`offset` pagination returns newest notifications & audit logs first | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-F1 | F — Static Rules Parity | `firestore.rules` & `storage.rules` cover all backend-only collections, block `encryptedContactPhone`, support 5 ticket statuses & internal-note isolation | **PASS** | `stage6-1-remediation.test.ts` + `npx eslint firestore.rules` (0 errors) |
| 6.1-F2 | F — Rules Emulator | Interactive Firebase Firestore Emulator rule execution tests | **BLOCKED** | `java` runtime not installed (`NO_JAVA`) |
| 6.1-G1 | G — Password Recovery Logic | Non-enumerating forgot-password, SHA-256 hashed single-use token, session revocation on reset | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-G2 | G — Reset Guards | Expired token & `deletion_requested` bypass rejected | **PASS** | `stage6-1-remediation.test.ts` (15/15) |
| 6.1-G3 | G — Live Email Delivery | Outbound SMTP / Resend email delivery for local Express password resets | **BLOCKED** | No SMTP / email provider configured (`provider_not_configured`) |
| 6.1-H1 | H — Threaded Tickets | Multi-message creation, customer reply, internal note stripped from customer & no notification leaked, 5 statuses, `Closed` reply blocked (`409`), idempotency dedupe, staff assignment | **PASS** | `stage6-1-remediation.test.ts` (15/15) |

---

## Regression & Build Verification Matrix

| Suite / Check | Result | Notes |
| :--- | :--- | :--- |
| `npx tsx server/tests/stage6-e2e-validation.test.ts` | **PASS** | 26/26 passed (updated DPDP test for revoked-session security) |
| `npx tsx server/tests/stage5-2-1-webhook-integrity.test.ts` | **PASS** | 10/10 passed |
| `npx tsx server/tests/stage5-2-payment-integrity.test.ts` | **PASS** | 7/7 passed |
| `npx tsx server/tests/stage5-1-integrity.test.ts` | **PASS** | 8/8 passed |
| `npx tsx server/tests/stage5-remediation.test.ts` | **PASS** | 15/15 passed |
| `npx tsx server/tests/stage3-security.test.ts` | **PASS** | 16/16 passed |
| `npx tsx server/tests/stage3-1-persistence.test.ts` | **PASS** | 10/10 contract driver passed (exit 0) |
| `npx eslint firestore.rules` | **PASS** | 0 errors |
| `compile_applet` (production build) | **PASS** | Build succeeded |
| `lint_applet` (`tsc --noEmit`) | **PASS** | 0 errors |

---

## External Environment Blockers

| Check | Status | Reason |
| :--- | :--- | :--- |
| Firebase Firestore Emulator Tests | **BLOCKED** | Java runtime not available in container (`NO_JAVA`) |
| Live Cloud Firestore & Storage E2E Verification | **BLOCKED** | Not executed against live production database/bucket in this stage |
| Firebase Refresh Token Revocation API | **BLOCKED** | `identitytoolkit.googleapis.com` not enabled on Cloud project `1032735340555` |
| Outbound Email Delivery (Password Recovery) | **BLOCKED** | No SMTP / Resend provider configured in environment |
| Live Razorpay Payment Activation | **BLOCKED** | Intentionally disabled (TEST mode only) |
| Manual Interactive Browser QA | **BLOCKED** | Requires human verification across live customer/partner/admin devices |
