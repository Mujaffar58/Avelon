# AVELON — Stage 6.1.2.1 Multi-Instance Test, Concurrency & Cost Report

**Suite**: `server/tests/stage6-1-2-1-global-revocation.test.ts`  
**Command**: `npx tsx server/tests/stage6-1-2-1-global-revocation.test.ts`  
**Result**: **10/10 passed, 0 failed** (exit `0`)

---

## 1. Multi-Instance Verification Matrix

| Test ID | Scenario | Backend Mode | Expected | Actual | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `6.1.2.1-FS` (1) | Session created on Server A binds `securityVersion=0` and is accepted on cold Server B (local Maps cleared) | Shared transactional Firestore mock | `200`, `3` reads, `0` writes | `200`, `3` reads, `0` writes (`1ms` in-memory mock) | **PASS** |
| `6.1.2.1-FS` (2) | Password reset on Server A increments `authSecurityVersion` (0→1), sets `passwordChangedAtMs` & `authRevokedBeforeMs`, revokes session; **stale Server B** (holding pre-reset user & unrevoked session in memory) rejects old session; artificially unrevoked future-timestamped overflow session rejected by `securityVersion` mismatch; Server B rejects old password (`401`) and accepts new password (`200`, bound to `securityVersion=1`); survives simulated restart | Shared transactional Firestore mock | `401` old, `401` overflow bypass, `401` old pw, `200` new pw, `200` post-restart | All assertions matched | **PASS** |
| `6.1.2.1-CONC` | Forced Firestore transaction conflict/abort returns `503` with zero mutation (`authSecurityVersion` stays `1`, active session stays valid); 3 concurrent reset confirmations yield strictly 1 success & 2 rejections (`authSecurityVersion` becomes `2`); duplicate concurrent logouts are idempotent (`200`, `200`, subsequent auth `401`) | Shared transactional Firestore mock | `503` abort rollback, 1/3 race winner, `200`/`200` idempotent logout | All assertions matched | **PASS** |
| `6.1.2.1-OUTAGE` | Firestore read outage while valid session sits in local memory fails closed (`503`) on `/api/auth/me` and `/api/auth/logout`, leaks zero internal DB host/port strings, keeps `/api/health` responding (`alive: true`), recovers immediately when DB returns | Shared transactional Firestore mock | `503`, no leak, `alive: true`, recovery `200` | All assertions matched | **PASS** |
| `6.1.2.1-FB` | Firebase ID token: valid post-revocation (`200`, `2` reads, `0` writes); invalid/expired/wrong-aud/iss (`401`); pre-revocation `auth_time` (`401`); first-time clean Firebase user (`200`, role `customer`); deletion-restricted (`403`); disabled (`403`); DB outage (`503`) | Shared transactional Firestore mock + test verifier hook | All 7 cases match | All 7 cases matched | **PASS** |
| `6.1.2.1-PROC` | **Two real independent Node.js Express child processes** sharing one `AVELON_STATE_PATH` journal: register on A → accepted on B; logout on B → rejected immediately on A & B; login on A → accepted on B; admin force-logout on B → rejected immediately on A & B; customer calling force-logout → `403`; admin disable on B → old session `401` (non-oracle ordering) & new login `403`; restart Process A → revocations survive | Shared `local_journal` (2 OS processes) | All cross-process & restart assertions match | All assertions matched | **PASS** |
| `6.1.2.1-CORRUPT` | Corrupt `local_journal` file fails closed (`503`) non-destructively (file NOT deleted or renamed) without trusting stale memory | `local_journal` | `503`, file preserved | `503`, file preserved | **PASS** |
| `6.1.2.1-AUDIT` | `auditLogStore` contains zero raw session tokens, reset tokens, passwords, or Firebase JWTs | In-process | Zero leaks | Zero leaks | **PASS** |
| `6.1.2.1-RULES` | `firestore.rules` locks down `serverSessions`, `sessions`, `accountRestrictions`, `passwordResetTokens`, and blocks client writes to `authSecurityVersion`, `passwordChangedAtMs`, `authRevokedBeforeMs`, `passwordHash`, `mpinHash`, `revokedAtMs` | Static inspection | All guards present | All guards present | **PASS** |
| `6.1.2.1-CAT` | Default service catalogue intact (`31` active categories, `31` active services, `157` active options) | In-process | `31 / 31 / 157` | `31 / 31 / 157` | **PASS** |

---

## 2. Performance & Firestore Cost Measurement (Phase I)

No paid Redis, secondary database, or extra infrastructure was introduced.

| Auth Path | Firestore Reads / Request | Firestore Writes / Request | Index Requirement | Measured Mock Latency |
| :--- | :---: | :---: | :--- | :---: |
| Opaque session (`Bearer` or Cookie) | **3 reads** (`serverSessions` query by `tokenHash` + `users/{uid}` + `accountRestrictions/{uid}`) | **0 writes** | Automatic single-field index on `serverSessions.tokenHash` | `1 ms` (local mock) |
| Firebase ID Token | **2 reads** (`users/{uid}` + `accountRestrictions/{uid}`; signature verified via cached Google public keys) | **0 writes** | Primary document key lookups only | `< 1 ms` (local mock) |
| Password Login | **2 reads** (`users` query by `email` + `accountRestrictions/{uid}`) | **1 write** (new `serverSessions` doc; +1 user write only if lockout counter resets) | Automatic single-field index on `users.email` | N/A |

**Estimated Cloud Firestore Cost Impact** (standard pricing reference, ~USD $0.06 per 100k reads in multi-region; varies by region/tier):
- 100,000 authenticated opaque-session requests ≈ 300,000 reads ≈ **~$0.18** (with **0 writes**).
- 100,000 authenticated Firebase ID-token requests ≈ 200,000 reads ≈ **~$0.12** (with **0 writes**).
- Trade-off: Immediate zero-window global revocation across unlimited instances without introducing Redis/memory-cache staleness.
- **Note on real network latency**: Live Cloud Firestore RTT in `asia-southeast1` / target region could not be measured in this sandbox (`BLOCKED`: no live Cloud Firestore IAM credentials). Expected real-world overhead is one query + one parallel point-read round trip per request (~10–40 ms in-region).

---

## 3. Blocked / Not Tested Checks

| Check | Status | Reason |
| :--- | :--- | :--- |
| Firebase Rules Emulator execution | `BLOCKED` | Java runtime unavailable (`NO_JAVA`) |
| Live Cloud Firestore transaction & index query latency | `BLOCKED` | Live Cloud Firestore IAM credentials unavailable in sandbox |
| Live `revokeRefreshTokens()` (`identitytoolkit.googleapis.com`) | `BLOCKED` | API disabled on Cloud project `1032735340555` |
| Live transactional password-reset email delivery (`RESEND_API_KEY`) | `BLOCKED` | `RESEND_API_KEY` / `EMAIL_FROM` not configured |
