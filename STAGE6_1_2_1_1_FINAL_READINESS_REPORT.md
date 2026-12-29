# AVELON — Stage 6.1.2.1.1 Final Readiness Report
## Strict Missing-Journal Authentication Handling & Persistence Integrity

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Date:** 2026-12-29  
**Verdict:** **CONDITIONALLY ACCEPTED (Source & Local Automated Verification Complete; External Cloud/Emulator Checks Remain Blocked)**

---

## 1. Acceptance Criteria Checklist

1. **Missing-journal fails closed with HTTP `503` (zero fallback to `usersStore`, `sessionsStore`, `usersByEmailStore`, `accountRestrictionsStore`, `deletionTombstonesStore`):** **PASS** (verified in `6.1.2.1.1-B`, `6.1.2.1.1-C`, `6.1.2.1.1-D`).
2. **Legitimate first-run bootstrap works (`never_initialized`):** **PASS** (`6.1.2.1.1-A`).
3. **Durable initialization state survives restarts (`.initialized` sentinel separate from journal):** **PASS** (`6.1.2.1.1-D`).
4. **Never synthesizes active accounts, never silently recreates empty journal, never overwrites corrupt/missing-after-init journal:** **PASS** (`6.1.2.1.1-B`, `6.1.2.1.1-C`, `6.1.2.1.1-D`, `6.1.2.1.1-E`).
5. **Corrupt journal preserved untouched at original path & returns `503`:** **PASS** (`6.1.2.1.1-E`).
6. **`/api/health` and `/api/ready` report unhealthy (`503`, `ready: false`) when journal is missing after init or corrupt:** **PASS** (`6.1.2.1.1-B`, `6.1.2.1.1-D`, `6.1.2.1.1-E`).
7. **Firebase ID-token, opaque bearer, HttpOnly cookie, password login, registration, admin status/claim/passcode, forgot/reset password, and cancel-deletion paths audited & fail closed:** **PASS** (`6.1.2.1.1-B`, code audit in `store.ts`, `authController.ts`, `authService.ts`).
8. **Operator recovery from verified backup restores auth while keeping revoked sessions revoked and deletion restrictions enforced:** **PASS** (`6.1.2.1.1-F`).
9. **Safe operational diagnostics (no tokens, passwords, reset tokens, Firebase ID tokens, or user emails logged):** **PASS** (`6.1.2.1.1-H`).
10. **Firestore-mode authoritative auth & fail-closed `503` outage regression:** **PASS** (contract/mock driver verified in `6.1.2.1.1-G` and Stage 6.1.2.1/3.1 suites).
11. **All 12 automated test suites pass with zero weakened assertions:** **PASS** (149/149 passed, 0 failed).
12. **Catalogue preserved (`31 / 31 / 157`):** **PASS**.
13. **`tsc --noEmit`, Vite build, and `eslint firestore.rules` pass cleanly:** **PASS**.
14. **Live Cloud Firestore / Emulator / IAM / Email / Production deploy readiness:** **BLOCKED externally** — not executed in this sandbox; therefore verdict is **CONDITIONALLY ACCEPTED** rather than claiming full production readiness.

---

## 2. Operator Recovery Procedure (Missing or Corrupt Local Journal)

Do **not** delete `.initialized`, overwrite a corrupt journal, or restart repeatedly expecting auto-repair. Follow these steps:

1. **Confirm unhealthy state & preserve evidence**
   - Verify `GET /api/ready` returns `503` with `checks.journalState` equal to `journal_missing_after_init` or `journal_corrupt`.
   - Copy any remaining `.avelon-data/` contents (including corrupt journal bytes and `.initialized` sentinel) to an offline forensic location.
2. **Verify the backup bundle before restoring**
   ```bash
   npx tsx server/scripts/backup-restore.ts verify --backup-dir <path-to-backup>
   ```
   Confirm `ok: true` and zero checksum/decryption errors.
3. **Restore the verified backup explicitly**
   ```bash
   npx tsx server/scripts/backup-restore.ts restore --data-dir <path-to-data-dir> --backup-dir <path-to-backup>
   ```
   This restores `avelon-state-v1.json` (and any vault/catalogue files) atomically (`mode 0o600`), verifies every SHA-256 hash, clears any prior `init_failed` marker, and stamps `avelon-state-v1.json.initialized` with `restoredFromBackupAtIso`.
4. **Restart the server and verify readiness**
   - Confirm `GET /api/health` returns `200` (`ok: true`) and `GET /api/ready` returns `200` (`ready: true`, `checks.journalState: "journal_present_valid"`).
   - Confirm previously revoked sessions remain rejected (`401`) and deletion-restricted accounts remain blocked (`403`).

---

## 3. Remaining External Blockers (Not Resolved in Sandbox)

- **Firestore Emulator:** `NO_JAVA` unavailable in sandbox (`BLOCKED`).
- **Live Cloud Firestore / Storage IAM credentials:** unavailable in sandbox (`BLOCKED`).
- **Firebase Auth `identitytoolkit.googleapis.com`:** disabled on Cloud project `1032735340555` (`BLOCKED`).
- **Transactional Email (`RESEND_API_KEY` / `EMAIL_FROM`):** unconfigured in sandbox (`BLOCKED`).
- **Production multi-instance deployment requirement:** `local_journal` mode is strictly for single-instance development/testing; production must run `PERSISTENCE_BACKEND=firestore` with verified cloud backup/PITR policies.
