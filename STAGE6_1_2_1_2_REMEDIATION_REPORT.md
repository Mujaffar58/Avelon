# AVELON — Stage 6.1.2.1.2 Remediation Report
**Durable Sentinel Write Failure Remediation & Authentication Fail-Closed Integrity**

- **Project**: AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)
- **Firebase Project / Database**: `profound-robot-h5zxv` / `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`
- **Previous Baseline**: Stage 6.1.2.1.1 (`CONDITIONALLY ACCEPTED`)
- **Verdict**: **CONDITIONALLY ACCEPTED**

---

## 1. Original HIGH-Severity Finding
In `server/repositories/persistence.ts` inside `readPersistedStateSnapshotStrict()`, creating the durable `.initialized` sentinel for a valid journal that lacked a sentinel was wrapped in a swallowed `try { ... } catch {}` block:

```ts
try {
  writeJournalSentinelAtomic(lifecycle.filePath);
} catch {
  // Do not block reads solely if sentinel write fails on read-only path
}
```

If sentinel persistence failed (read-only filesystem, `EACCES`, `ENOSPC`, fsync/rename failure, or corrupt post-write state), the function silently succeeded and allowed authentication and subsequent operations to proceed without a durable initialization sentinel. A subsequent journal disappearance across a restart could then be misclassified as `NEVER_INITIALIZED`.

## 2. Root Cause
1. Sentinel creation inside `readPersistedStateSnapshotStrict()` was treated as best-effort instead of a mandatory durability invariant.
2. The lifecycle model only distinguished 5 lowercase states and did not explicitly represent `INITIALIZATION_IN_PROGRESS`, `SENTINEL_WRITE_FAILED`, or `RECOVERY_IN_PROGRESS`.
3. `writeJsonAtomic()` used non-exclusive temp opening (`'w'`) without a random nonce and did not `fsync()` the parent directory after atomic rename.
4. `writeJournalSentinelAtomic()` lacked cross-process lock serialization, stale `.tmp` cleanup, post-write readback validation, and protection against overwriting invalid/corrupt sentinels.
5. `restoreBackupBundle()` did not mark `RECOVERY_IN_PROGRESS`, did not `fsync()` copied files or parent directories, and did not block silent security rollbacks (downgraded `authSecurityVersion`, un-revoked sessions, or cleared deletion/restriction states).

## 3. Files Changed
1. `server/repositories/persistence.ts`
   - Replaced the swallowed `try/catch` in `readPersistedStateSnapshotStrict()` with mandatory durable sentinel creation/verification that throws `PersistenceUnavailableError` (HTTP `503`) on any failure.
   - Introduced canonical 8-state `JournalLifecycleState`:
     - `NEVER_INITIALIZED`
     - `INITIALIZATION_IN_PROGRESS`
     - `INITIALIZED`
     - `INITIALIZATION_FAILED`
     - `JOURNAL_MISSING_AFTER_INITIALIZATION`
     - `JOURNAL_CORRUPT`
     - `SENTINEL_WRITE_FAILED`
     - `RECOVERY_IN_PROGRESS`
   - Extended `JournalInitializationSentinel` with `journalSchemaVersion` (optional on legacy Stage 6.1.2.1.1 v1 sentinels for safe backward compatibility) and `integritySha256`.
   - Hardened `writeJsonAtomic()` (exported): exclusive `'wx'` temp file (`0o600`) with 8-byte random nonce, file `fsyncSync`, atomic `renameSync`, POSIX parent-directory `fsyncParentDirectory()`, stale `.tmp` sweep (>60s), and redacted error messages.
   - Hardened `writeJournalSentinelAtomic()`: exclusive `.sentinel.lock` (`'wx'`, `0o600`, stale recovery + bounded retry), refuses to overwrite invalid/corrupt or flagged sentinels unless `allowOverwriteInvalidSentinel: true`, avoids unnecessary rewrites when `skipIfValidUnchanged: true`, validates post-write readback against expected filename and `integritySha256`, transitions to `SENTINEL_WRITE_FAILED` on any failure, and never swallows errors.
   - Added `setPersistenceIoFaultHooksForTest()` strictly gated to `NODE_ENV === 'test'` or `AVELON_ALLOW_TEST_FAULTS === '1'` (throws in production).
   - Updated `redactPersistenceError()` to scrub Bearer tokens, private keys, emails, and POSIX/Windows absolute paths.
   - Updated `getPersistenceStatus()`, `runPersistenceReadinessCheck()` (`sentinelVerified`), and `getAdminPersistenceDiagnostics()` (consistent nullable `journalState`, `sentinelVerified`, safe `recoveryHint` with zero absolute paths).
   - Hardened `savePersistedStateSync()` to block writes in `SENTINEL_WRITE_FAILED` and `RECOVERY_IN_PROGRESS` states and to pass `journalSchemaVersion` and `integritySha256` into mandatory sentinel updates.
2. `server/repositories/store.ts`
   - Updated `assertLocalJournalReadyForAuth()` to allow only `NEVER_INITIALIZED` and `INITIALIZED`; when a valid journal lacks a sentinel (`INITIALIZATION_IN_PROGRESS`), executes mandatory sentinel persistence via `readPersistedStateSnapshotStrict()` and fails closed (`ok: false` → HTTP `503`) on failure.
   - Updated `reloadOperationalStateFromPersistence()` to handle all 8 canonical lifecycle states without overwriting/recreating missing or corrupt journals.
3. `server/scripts/backup-restore.ts`
   - Upgraded `copyFileAtomicSecure()` with exclusive `'wx'` temp file (`0o600`), random nonce, file `fsync`, atomic rename, and POSIX parent-directory `fsync`.
   - Added `assertNoSecurityRollback()` blocking silent downgrade of `authSecurityVersion`, un-revocation of revoked sessions, clearing of `deletion_requested`/`disabled` status, clearing of `accountRestrictions`, or removal of user `deletionTombstones` unless `allowSecurityRollback: true` (`--allow-security-rollback`) is explicitly passed.
   - Transitions lifecycle through `RECOVERY_IN_PROGRESS`, validates post-restore sentinel readback (`restoredFromBackupAtIso` + checksum), clears `RECOVERY_IN_PROGRESS`, and records `INITIALIZATION_FAILED` / propagates errors on any failure.
4. `server/tests/stage6-1-2-1-1-missing-journal.test.ts`
   - Updated lifecycle state string assertions to canonical uppercase Stage 6.1.2.1.2 names.
5. `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts`
   - Added comprehensive verification suite covering Scenarios A–H.

## 4. Compatibility Note: Legacy `loadPersistedStateSync()`
`server/repositories/persistence.ts` retains `loadPersistedStateSync()` strictly for backward compatibility with `server/tests/stage3-1-persistence.test.ts`. Startup initialization (`reloadOperationalStateFromPersistence()`), transactional writes (`withLocalJournalTransaction()`), and all authoritative auth lookup functions (`resolveAuthoritativeUserRecord()`, `resolveAuthoritativeUserByEmail()`, `resolveAuthoritativeSession()`, `listActiveSessionsForUserAuthoritative()`) use only the non-destructive, fail-closed `readPersistedStateSnapshotStrict()`.

## 5. Independent Static Audit Grep
- Zero occurrences of `Do not block reads solely` anywhere in `server/`.
- Zero swallowed `catch` blocks around `writeJournalSentinelAtomic()` in `server/repositories/` or `server/scripts/`.
- Zero fallback to process-local `usersStore`, `sessionsStore`, `accountRestrictionsStore`, or `deletionTombstonesStore` when `local_journal` fails.
- `npx eslint firestore.rules` exited `0` (rules unchanged and clean).
