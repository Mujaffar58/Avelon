# AVELON — Stage 6.1.2.1.2 Security Test Report
**Sentinel Durability, Fault Injection, Concurrency & Fail-Closed Auth Verification**

- **Suite**: `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts`
- **Result**: **8/8 PASSED, 0 FAILED**
- **Real OS Read-Only Directory Test**: **EXECUTED** (`NOTE: Real chmod 0o555 read-only directory test EXECUTED (non-root uid).`)
- **Stage 6.1.2.1.1 Missing-Journal Suite**: **8/8 PASSED, 0 FAILED**

---

## Scenario Results

| Scenario | Description | Status | Key Verified Assertions |
|---|---|---|---|
| **A** | Mandatory sentinel persistence + real `chmod 0o555` read-only directory | **PASS** | Valid journal without sentinel transitions to `SENTINEL_WRITE_FAILED`; opaque bearer, cookie, Firebase ID token, login, register, forgot-password, and reset-password all return HTTP `503` with zero absolute path / token / stack leaks; `/api/catalogue` remains `200`; `/api/health` returns `503` with `alive: true`; `/api/ready` returns `503` with `ready: false`, `journalState: SENTINEL_WRITE_FAILED`, `sentinelVerified: false`; `getAdminPersistenceDiagnostics()` returns safe `recoveryHint` with zero path leaks; restoring `0o700` allows clean recovery to `INITIALIZED`. |
| **B** | All 5 sentinel I/O fault-injection hooks | **PASS** | `onBeforeTempWrite`, `onBeforeFileFsync`, `onBeforeRename`, `onBeforeDirFsync`, and `onAfterSentinelRenameBeforeVerify` each throw `PersistenceUnavailableError`, transition to `SENTINEL_WRITE_FAILED`, leave **0** orphan `.tmp` files, and redact absolute paths and Bearer tokens from error strings. |
| **C** | Explicit 8-state lifecycle machine coverage | **PASS** | All 8 canonical states verified reachable and accurately classified: `NEVER_INITIALIZED`, `INITIALIZATION_IN_PROGRESS`, `INITIALIZED`, `INITIALIZATION_FAILED`, `JOURNAL_MISSING_AFTER_INITIALIZATION`, `JOURNAL_CORRUPT`, `SENTINEL_WRITE_FAILED`, `RECOVERY_IN_PROGRESS`. `RECOVERY_IN_PROGRESS` throws `PersistenceUnavailableError` on strict reads. |
| **D** | Corrupt / empty / truncated / wrong-schema / mismatched sentinel preservation & stale `.tmp` cleanup | **PASS** | All 5 invalid sentinel variants fail closed, are **never overwritten** by `readPersistedStateSnapshotStrict()` or `writeJournalSentinelAtomic()`, and preserve exact original bytes. `cleanupStaleTempFilesSafe()` removes stale `.tmp` files (>60s old) while leaving fresh `.tmp` files intact. |
| **E** | Avoid unnecessary rewrite of valid unchanged sentinel | **PASS** | `writeJournalSentinelAtomic(..., { skipIfValidUnchanged: true })` preserves exact `lastJournalSavedAtIso` and file `mtimeMs`. |
| **F** | Real 2-subprocess concurrent sentinel write contention | **PASS** | Two independent Node child processes racing to initialize the same missing sentinel synchronize cleanly via exclusive `.sentinel.lock`; both exit `0`, final sentinel is valid, lockfile is removed, and **0** `.tmp` files remain. |
| **G** | Backup/recovery security-rollback guard & sentinel failure handling | **PASS** | Default `restoreBackupBundle()` blocks downgrade of `authSecurityVersion` (`3 -> 1`), un-revocation of revoked session, and clearing of `deletion_requested` / `accountRestrictions`. Fault-injected sentinel rename failure during an explicitly allowed restore throws `PersistenceUnavailableError`. Healthy explicitly allowed restore succeeds and stamps `restoredFromBackupAtIso`. |
| **H** | Catalogue preservation & production fault-hook guard | **PASS** | Active catalogue verified at **31 categories, 31 services, 157 options**. Calling `setPersistenceIoFaultHooksForTest()` with `NODE_ENV=production` throws `disabled outside test environments`. |

## Honest Platform & Environment Limitations
- **Directory `fsync()` on Windows**: `fsyncParentDirectory()` executes `fs.openSync(dirPath, 'r')` + `fs.fsyncSync(dirFd)` on POSIX (Linux/macOS); on `process.platform === 'win32'`, directory-descriptor `fsync()` is skipped because NTFS/Node does not support POSIX dir `fsync`.
- **Both Journal AND Sentinel Deleted Before Cold Restart**: If an operator or filesystem wipe removes *both* `avelon-state-v1.json` and `avelon-state-v1.json.initialized` before a cold restart, no local-filesystem-only mechanism can distinguish that state from `NEVER_INITIALIZED`. (In-process before restart, `wasInitializedInProcess` still catches the loss and fails closed with `503`.) Multi-instance production deployments **must** use `PERSISTENCE_BACKEND=firestore` with cloud backups/PITR.
- **External Cloud Checks**: Firestore Emulator (`NO_JAVA`), live Cloud Firestore/Storage IAM credentials, `identitytoolkit.googleapis.com` (disabled on project `1032735340555`), and `RESEND_API_KEY` remain unconfigured/blocked in this sandbox.
