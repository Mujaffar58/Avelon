# AVELON — Stage 6.1.2.1.1 Remediation Report
## Strict Missing-Journal Authentication Handling & Persistence Integrity

**Project ID:** `3d394826-995d-4c80-9b64-1ece668c20bc`  
**Firebase Project:** `profound-robot-h5zxv`  
**Named Firestore Database:** `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`  
**Baseline:** Stage 6.1.2.1 — Global Session Revocation & Cross-Instance Authentication Integrity  
**Date:** 2026-12-29

---

## 1. Findings Remediated

| ID | Severity | Location | Root Cause | Remediation |
| --- | --- | --- | --- | --- |
| **6.1.2.1.1-A** | **HIGH** | `server/repositories/store.ts` (`resolveAuthoritativeUserRecord`) | When `local_journal` file did not exist (`!disk.exists`), fell back to process-local `usersStore`, `accountRestrictionsStore`, and `deletionTombstonesStore`. | Replaced with strict `readPersistedStateSnapshotStrict()` backed by durable initialization sentinel state. Missing-after-init, corrupt, and `init_failed` states return `{ ok: false }` (HTTP `503`); even `never_initialized` never reads process-local auth Maps. |
| **6.1.2.1.1-B** | **HIGH** | `server/repositories/store.ts` (`resolveAuthoritativeUserByEmail`) | Same stale process-local fallback (`usersByEmailStore`, `usersStore`, `accountRestrictionsStore`, `deletionTombstonesStore`) when `!disk.exists`. | Removed all in-memory fallbacks; fails closed with `{ ok: false }` (HTTP `503`) on missing-after-init, corrupt, or `init_failed` journals, and returns `null` on true `never_initialized`. |
| **6.1.2.1.1-C** | **HIGH** | `server/repositories/store.ts` (`listActiveSessionsForUserAuthoritative`) | Fell back to `Array.from(sessionsStore.values())` when `!disk.exists`. | Removed in-memory fallback; fails closed with `{ ok: false }` (HTTP `503`) on missing-after-init, corrupt, or `init_failed` journals; returns `[]` on `never_initialized`. |
| **6.1.2.1.1-D** | **HIGH** | `server/repositories/persistence.ts` (`savePersistedStateSync`, `withLocalJournalTransaction`, `getPersistenceStatus`, `runPersistenceReadinessCheck`) | No durable initialization marker existed; corrupt files could be silently renamed on startup (`loadPersistedStateSync`), allowing subsequent writes to recreate an empty journal and `/api/health` + `/api/ready` to report healthy. | Added `JournalLifecycleState` (`never_initialized`, `journal_present_valid`, `journal_missing_after_init`, `journal_corrupt`, `init_failed`) plus durable `.initialized` sentinel file (`mode 0o600`, non-sensitive metadata only) so missing-after-init survives process restarts. Blocked non-recovery writes when missing-after-init, corrupt, or `init_failed`. Switched `withLocalJournalTransaction()` to non-destructive strict reads. Updated health/readiness endpoints to return `503` (`ready: false`) whenever the journal is unavailable or corrupt. |
| **6.1.2.1.1-E** | **MEDIUM-HIGH** | `server/controllers/authController.ts` (`handlePrivacyCancelDeletion`, auth bootstrap/mutation handlers) & `server/services/authService.ts` | Firebase branch of `handlePrivacyCancelDeletion` fell back to `|| accountRestrictionsStore.get(...)` / `|| usersStore.get(...)`; password branch called sync `cancelDeletionWithPassword()` reading process-local Maps; bootstrap/mutation endpoints could mutate stores or report unclaimed admin when the journal was missing after init or corrupt. | Removed local Map fallbacks in `handlePrivacyCancelDeletion`; added async authoritative `cancelDeletionWithPasswordAuthoritative()`; guarded `handleAdminStatus`, `handleAdminClaim`, `handleAdminPasscodeLogin`, `handleRegister`, `handlePartnerApply`, `handleForgotPassword`, and `handleResetPassword` with `assertLocalJournalReadyForAuth()` before any in-memory mutation. |
| **6.1.2.1.1-F** | **MEDIUM** | `server/scripts/backup-restore.ts` (`restoreBackupBundle`) | Restoring a verified backup did not explicitly write/refresh the durable `.initialized` sentinel file or clear any in-process `init_failed` marker. | Updated `restoreBackupBundle()` to clear `init_failed` and atomically write `${targetStatePath}.initialized` with `restoredFromBackupAtIso` after verifying and restoring the journal. |

---

## 2. Files Modified

- `server/repositories/persistence.ts` — durable `.initialized` sentinel, `JournalLifecycleState`, `getJournalLifecycleState()`, `writeJournalSentinelAtomic()`, `markJournalInitialized()`, `markJournalInitFailed()`, `clearJournalInitFailed()`, `resetJournalLifecycleStateForTest()`, `resetPersistenceHealthAfterHydration()`, hardened `readPersistedStateSnapshotStrict()`, `savePersistedStateSync()`, `withLocalJournalTransaction()`, `getPersistenceStatus()`, `runPersistenceReadinessCheck()`.
- `server/repositories/store.ts` — `assertLocalJournalReadyForAuth()`, strict non-fallback `resolveAuthoritativeUserRecord()`, `resolveAuthoritativeUserByEmail()`, `resolveAuthoritativeSession()`, `listActiveSessionsForUserAuthoritative()`, non-destructive `reloadOperationalStateFromPersistence()` and `initializePersistence()`.
- `server/services/authService.ts` — added `cancelDeletionWithPasswordAuthoritative()`.
- `server/controllers/authController.ts` — removed stale Firebase cancel-deletion fallback, switched password cancel-deletion to authoritative async helper, added `assertLocalJournalReadyForAuth()` pre-guards on auth bootstrap/registration/reset routes, avoided secondary `flushOperationalStateAsync()` after `503` responses.
- `server/scripts/backup-restore.ts` — refreshed durable `.initialized` sentinel on verified `restoreBackupBundle()`.
- `server/tests/stage6-1-2-1-1-missing-journal.test.ts` — new automated verification suite (8 scenarios, A–H).

---

## 3. Preserved Functionality & Boundaries

- Service catalogue strictly preserved: **31 active categories, 31 active services, 157 active options**.
- `loadPersistedStateSync()` direct quarantine helper preserved solely for existing Stage 3.1 unit compatibility; startup/init and all authoritative auth/transaction paths strictly use non-destructive `getJournalLifecycleState()` + `readPersistedStateSnapshotStrict()`.
- No WhatsApp API integration, no live Razorpay activation, no production deployment, no `firestore.rules` deploy, no paid infrastructure/Redis added, no UI redesign, no Stage 6.2/7 work performed.
