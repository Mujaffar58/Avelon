# AVELON — Stage 6.1.2.1.1 Security Test Report
## Suite: `server/tests/stage6-1-2-1-1-missing-journal.test.ts`

**Execution Command:** `npx tsx server/tests/stage6-1-2-1-1-missing-journal.test.ts`  
**Result:** **8 / 8 PASSED, 0 FAILED** (Exit Code `0`)  
**Date:** 2026-12-29

---

## 1. Executed Test Scenarios

| ID | Scenario | Verified Behavior | Status |
| --- | --- | --- | --- |
| **6.1.2.1.1-A** | Legitimate first-run bootstrap | Clean uninitialized path reports `never_initialized`; `/api/health` and `/api/ready` return `200`; `POST /api/auth/register` returns `201`, writes journal + `.initialized` sentinel (`schemaVersion: 1`, zero PII/secrets); `GET /api/auth/me` returns `200`; state transitions to `journal_present_valid`. | **PASS** |
| **6.1.2.1.1-B** | Journal disappearance after initialization | After deleting journal while sentinel persists, **every** auth/lifecycle/health endpoint fails closed with HTTP `503`: opaque bearer `/api/auth/me`, HttpOnly cookie `/api/auth/me`, Firebase ID-token `/api/auth/me`, `POST /api/auth/login`, `POST /api/auth/register`, `GET /api/auth/admin/status`, `POST /api/auth/admin/passcode-login`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `POST /api/privacy/cancel-deletion` (both password & Firebase), `GET /api/health`, `GET /api/ready` (`journalState: "journal_missing_after_init"`). Missing journal is **never** recreated. | **PASS** |
| **6.1.2.1.1-C** | Stale in-memory state attack | While `usersStore`, `usersByEmailStore`, `sessionsStore`, `accountRestrictionsStore`, and `deletionTombstonesStore` remain populated in memory, deleting the journal causes `resolveAuthoritativeUserRecord()`, `resolveAuthoritativeUserByEmail()`, `resolveAuthoritativeSession()`, and `listActiveSessionsForUserAuthoritative()` to return `{ ok: false }`. `flushOperationalState()` and `savePersistedStateSync()` throw `PersistenceUnavailableError` and refuse to recreate an empty journal. | **PASS** |
| **6.1.2.1.1-D** | Real subprocess restart with missing journal | After initializing, deleting the journal, and spawning a brand-new `tsx` Node subprocess: lifecycle resolves to `journal_missing_after_init`, journal file is **not** recreated, `/api/health`, `/api/ready`, `/api/auth/login`, `/api/auth/register`, and `/api/auth/admin/status` all return `503`, and sentinel stays intact. | **PASS** |
| **6.1.2.1.1-E** | Corrupt journal preservation | Overwriting an initialized journal with corrupt JSON (`{corrupt-authoritative-journal-bytes`) causes `initializePersistence()` to report `journal_corrupt`, preserve the exact original corrupt bytes untouched at the original path, block overwrites (`PersistenceUnavailableError`), and fail closed `503` on `/api/auth/me`, `/api/auth/login`, `/api/health`, and `/api/ready`. | **PASS** |
| **6.1.2.1.1-F** | Operator-controlled verified backup recovery | Backed up active user (with 1 revoked session + 1 active session) and deletion-restricted user; deleted journal (verified `503`); verified backup (`verifyBackupBundle().ok === true`); restored via `restoreBackupBundle()` (verified sentinel stamped with `restoredFromBackupAtIso`); re-initialized -> `/api/health` and `/api/ready` return `200`, surviving active session returns `200`, **previously revoked session remains rejected (`401`)**, and **deletion-restricted account remains blocked (`403`)**. | **PASS** |
| **6.1.2.1.1-G** | Firestore-mode regression & outage fail-closed | Valid Firestore session returns `200`; `authSecurityVersion` bump in Firestore immediately invalidates prior session (`401`); simulated Firestore outage returns `503` on `/api/auth/me` and `/api/auth/login` even with stale local `usersStore` and `sessionsStore` populated. | **PASS** |
| **6.1.2.1.1-H** | Catalogue & log hygiene verification | Confirmed **31 active categories, 31 active services, 157 active options**. Captured logs contain zero passwords, zero Firebase ID tokens, zero reset tokens, zero opaque bearer tokens, and zero user emails from missing/corrupt journal diagnostics. | **PASS** |

---

## 2. Explicit External / Blocked Checks

These external integrations are **NOT** executed in this sandbox environment and are explicitly tracked as blocked (never treated as passed):

- **Firestore Emulator Suite:** `BLOCKED` (`NO_JAVA` runtime unavailable in sandbox).
- **Live Cloud Firestore / Storage IAM Credentials:** `BLOCKED` (sandbox lacks ADC/service-account IAM access to project `profound-robot-h5zxv`).
- **Firebase Auth Refresh-Token Revocation API (`identitytoolkit.googleapis.com`):** `BLOCKED` (API disabled on Cloud project `1032735340555`; server-side authoritative restrictions remain enforced independently).
- **Transactional Email Provider (`RESEND_API_KEY` / `EMAIL_FROM`):** `BLOCKED` (not configured in sandbox).

Note: If an attacker with full filesystem access deletes the entire data directory **including both the journal and the separate `.initialized` sentinel file** before a cold restart, no local-filesystem-only mechanism can distinguish a wiped directory from a never-initialized directory. Production multi-instance deployments must use `PERSISTENCE_BACKEND=firestore` with backed-up cloud persistence.
