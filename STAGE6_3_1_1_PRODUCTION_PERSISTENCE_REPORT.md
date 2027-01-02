# AVELON Stage 6.3.1.1 — Production Persistence Safety Report

**Base commit**: `109149e5859df9715fa60ea0597ee11b795b9e5a`  
**Status**: **Implemented & Tested (unit/integration verified; live Firestore runtime probe blocked in this sandbox)**

---

## 1. Objective
Ensure production cannot silently fall back to process-local `local_journal` storage, fails fast at startup on invalid or unavailable persistence configuration, and fails closed (`HTTP 503`) on operational routes when persistence is unhydrated or corrupted.

## 2. Changes Implemented
- **`server/config/env.ts` (`validateStartupEnvironment`)**:
  - Explicitly rejects `PERSISTENCE_BACKEND="local_journal"` when `NODE_ENV=production`.
  - Explicitly rejects missing `PERSISTENCE_BACKEND` in production unless `FIRESTORE_ADMIN_ENABLED === "true"`.
  - Rejects unsupported `PERSISTENCE_BACKEND` values with message: `Unsupported PERSISTENCE_BACKEND "<value>". Allowed values: "local_journal" or "firestore".`
  - Permits `local_journal` for `development` and `test` only (emits a non-fatal warning in `development`).
  - Validates `FIREBASE_PROJECT_ID` (with fallback to repo `firebase-applet-config.json` `projectId`) when `PERSISTENCE_BACKEND=firestore` in production.
  - Never logs or interpolates secret values (`VAULT_ENCRYPTION_KEY`, `RAZORPAY_KEY_SECRET`, webhook secrets) into errors or warnings.
- **`server.ts` (`startServer`)**:
  - Runs `runPersistenceReadinessCheck({ probeDatabase: startupCheck.mode === 'firestore', probeStorage: false })` when `IS_PRODUCTION` and aborts startup before `app.listen()` if unhealthy.
- **`server/routes/index.ts` (`requirePersistenceReady`)**:
  - Added router-level `requirePersistenceReady` middleware returning HTTP `503` with `{ code: 'persistence_unavailable' }` whenever `!getOperationalPersistenceHealth().hydrated` (covering failed startup hydration, corrupt journal, missing journal after initialization, and sentinel write failure).
  - Explicitly allowlists non-operational public endpoints (`/health`, `/ready`, `/catalogue`, `/catalogue/summary`, `/support/config`, `/payments/config`).
  - Explicitly attached `requirePersistenceReady` to `/admin/payments`, `/admin/payments/:orderId/refund`, and `/admin/payments/:orderId/refunds/:requestId/reconcile`.
  - **Design note discovered during regression testing**: Checking `!health.hydrated` (rather than `!health.ready`) prevents a single transient single-request write error from permanently bricking unrelated routes at `503` until restart; failing writes still roll back their own in-memory mutations and return `503` to the caller while `/api/health` continues reporting live readiness (`ok: false`, `alive: true`, `503`).
- **`server/repositories/store.ts`**:
  - Added test-only `setPersistenceReadyForTest(ready, error)` guarded strictly by `process.env.NODE_ENV === 'test'` to exercise fail-closed `503` middleware behavior.
- **`.env.example`**:
  - Documented `PERSISTENCE_BACKEND` dev/test vs production rules and `FIREBASE_PROJECT_ID`.

## 3. Verification Matrix
| Case | Expected | Result | Evidence |
|---|---|---|---|
| `development` + `local_journal` | Allowed with warning | **PASS** | `PERS-01` |
| `test` + `local_journal` | Allowed | **PASS** | `PERS-01` |
| `production` + `local_journal` | Rejected (`ok: false`), no secrets leaked | **PASS** | `PERS-01`, `OPS-03` |
| `production` + missing `PERSISTENCE_BACKEND` | Rejected (`ok: false`) | **PASS** | `PERS-01` |
| `production` + invalid `PERSISTENCE_BACKEND` | Rejected (`ok: false`) | **PASS** | `PERS-01` |
| `production` + `firestore` + `firebase-applet-config.json` / `FIREBASE_PROJECT_ID` | Allowed (`ok: true`) | **PASS** | `PERS-01`, `OPS-03` |
| Unhydrated / unhealthy persistence | Operational routes return `503 persistence_unavailable`; `/api/catalogue/summary` returns `200`; `/api/health` returns live diagnostics (`alive: true, ok: false, 503`) | **PASS** | `PERS-02` |
| Live production Firestore startup probe | Abort before listening if Firestore unreachable | **Partially Tested / Blocked** | Code wired in `server.ts`; live production probe not executed against a prod Cloud Run instance |

## 4. Honest Limitations & Remaining Blockers
- Live production Firestore startup probing and multi-instance Cloud Run failover were not executed in this sandbox.
- Firebase Authentication `identitytoolkit.googleapis.com` remains disabled in this environment.
