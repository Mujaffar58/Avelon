# Security Summary

This document summarizes the Stage 3 authentication, authorization, and data-persistence remediation applied to **AVELON** without modifying the existing frontend design, navigation, catalogue, Service Studio, or customer/partner/admin workflows.

## Reviewed Files

- `server.ts`, `server/config/env.ts`, `server/types/index.ts`
- `server/middleware/auth.ts`, `server/middleware/authorization.ts`, `server/middleware/rateLimit.ts`, `server/middleware/errorHandler.ts`
- `server/repositories/persistence.ts`, `server/repositories/store.ts`, `server/repositories/vaultRepo.ts`, `server/repositories/catalogueRepo.ts`
- `server/services/authService.ts`, `server/services/applicationService.ts`, `server/services/paymentService.ts`
- `server/controllers/authController.ts`, `server/controllers/applicationController.ts`, `server/controllers/adminController.ts`, `server/controllers/vaultController.ts`
- `server/routes/index.ts`
- `firestore.rules`, `storage.rules`
- `src/services/firestoreSync.ts`, `src/types/avelon.ts`, `src/utils/authApi.ts`, `src/components/AdminPortalGate.tsx`
- `.env.example`, `.gitignore`

## Issues Resolved

| # | Area | Finding | Resolution |
| --- | --- | --- | --- |
| 1 | Admin identity | Hardcoded personal email elevated to admin in 5 files (`env.ts`, `auth.ts`, `firestore.rules`, `storage.rules`, `src/services/firestoreSync.ts`). | Removed completely from all 5 files. Backend derives roles strictly from verified Firebase custom claims or UID-keyed persisted records; Firestore checks `admins/{uid}.active == true`. |
| 2 | First-run admin takeover | `/api/auth/admin/claim` allowed public unauthenticated claim when `ADMIN_PASSCODE` was unset. | Claim endpoint now rejects requests unless `ADMIN_BOOTSTRAP_TOKEN` is configured server-side, validated with `timingSafeEqual`, and provisioning is not yet locked (`runtimeState.provisioningLocked` persisted across restarts). |
| 3 | Auth fail-open | Invalid/malformed `Authorization: Bearer` headers could fall back to cookie authentication. | Unified `authenticateRequest()` fails closed with HTTP `401` whenever a Bearer header is present and invalid; never falls back to cookies. |
| 4 | MPIN reset bypass | `setupUserMpin()` allowed overwriting an existing MPIN if `currentPassword` was omitted. | Requires `currentPassword` or `currentMpin` whenever `user.mpinHash` already exists. |
| 5 | Unprotected & inconsistent routes | `/api/applications`, `/api/applications/sync`, `/api/applications/mine`, and `/api/notifications` lacked `requireAuth`. | Mounted `requireAuth` on all operational routes, added centralized `authorization.ts` RBAC matrix & least-privilege `staff` role, and added public non-sensitive `GET /api/health`. |
| 6 | Client spoofing & status escalation | Non-admin submissions trusted client `serviceTitle`; sync trusted client `status`; partners could assign `Refunded`, `Admin Verified`, or `Cancelled`; customers could resubmit/escalate `Completed` apps. | Enforced authoritative `fee.title`, forced non-admin synced apps to `'Submitted'`, enforced `ALLOWED_PARTNER_STATUSES` (aligned with `firestore.rules`), and enforced `TERMINAL_APPLICATION_STATUSES` locks. |
| 7 | Payment webhook bugs | `rawBody` check inspected `req.path` (unreliable inside Express `verify` hook); amount mismatch allowed falsy/missing values; webhook idempotency was in-memory only. | Matched `String(req.url || '').split('?')[0] === '/api/payments/webhook'`, validated `Number.isFinite(amountPaise) && amountPaise === tx.expectedAmountPaise`, validated `input.applicationId === tx.applicationId`, and persisted `processedWebhookPayments` atomically. |
| 8 | Rate-limit spoofing | Rate limiter read client-spoofable `X-Forwarded-For[0]`. | Uses Express `req.ip` (with `trust proxy = 1`) and added dedicated limiters (`adminAuthRateLimit`, `mpinRateLimit`, `submitRateLimit`, `webhookRateLimit`, `enquiryRateLimit`). |
| 9 | Ephemeral persistence | Backend stores (users, sessions, applications, payments, webhooks, notifications, audit logs, claim lock) lived in RAM only. | Added crash-safe atomic JSON journal persistence (`PERSISTENCE_BACKEND=local_journal`, mode `0o600`, fsync + atomic rename) for dev/preview and opt-in `FirestoreAdminAdapter` (`PERSISTENCE_BACKEND=firestore`, ADC only) for upgraded IAM environments. Vault ciphertext blobs persist encrypted under `VAULT_ENCRYPTION_KEY`. |
| 10 | Firestore rules hardening | Hardcoded email bypass; customer create allowed `'verified'` / `'successful'` if rules ever loosened; missing `isVerified()` on user/application writes. | Removed hardcoded email, enforced `admins/{uid}.active == true`, enforced `isVerified()` on `users` create/update, `canCreateApplication`, and `applications` update, and limited customer initial `paymentStatus` to `['sandbox_confirmed', 'upi_pending_verify', 'initiated', 'pending']`. |
| 11 | Client audit injection & notification leak | `POST /api/admin/audit/event` accepted arbitrary `action` strings; marking notifications read lacked ownership check. | Restricted `action` to explicit `ALLOWED_CLIENT_AUDIT_ACTIONS` allowlist and enforced `canAccessNotification()` on list, mark-read, and mark-all-read. |
| 12 | Silent persistence failure | Unchecked writes could silently drop mutations. | `flushOperationalState()` throws `PersistenceUnavailableError` mapped to HTTP `503` in `errorHandler.ts`. |

## Safeguards Verified

| Control | Verification Method | Status |
| --- | --- | --- |
| Zero hardcoded admin emails | Repo-wide `grep` for previous email & `BOOTSTRAPPED_ADMIN_EMAIL` | Passed (0 matches) |
| Firestore rules syntax & lint | `npx eslint firestore.rules` | Passed (exit 0) |
| TypeScript & Vite production build | `compile_applet` + `lint_applet` (`tsc --noEmit`) | Passed |
| Auth, RBAC, isolation, MPIN, webhook, rate-limit, terminal-lock, audit allowlist, persistence failure & subprocess restart | `npx tsx server/tests/stage3-security.test.ts` | Passed (16/16 including restart child process) |
| Firestore Emulator Suite (`security_spec.md`) | `which java` check | Blocked (`java` not installed in container) |
| Live Admin SDK Firestore writes (`PERSISTENCE_BACKEND=firestore`) | Starter Tier IAM check | Blocked (IAM grant unconfirmed for service account) |

## Operational Limitations & Operator Prerequisites

1. **Before redeploying `firestore.rules`**: Removing the hardcoded personal email means no Firebase user is an admin until an operator creates `/admins/{uid}` with `{ uid: "<uid>", active: true }` in Firestore database `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`. Do **not** deploy updated rules before seeding `/admins/{uid}` or admin Console Firestore access will be locked out.
2. **Backend Admin Console setup**: Configure `ADMIN_PASSCODE` (recommended) or a one-time `ADMIN_BOOTSTRAP_TOKEN` in **Settings → Secrets**. Without either secret, admin provisioning stays intentionally locked.
3. **Encrypted Vault persistence**: Set a persistent 32-byte hex/base64 `VAULT_ENCRYPTION_KEY` in **Settings → Secrets** so uploaded vault blobs decrypt across server restarts. Without it, an ephemeral per-process key is generated and old blobs return HTTP `409`.
4. **`storage.rules` named-database caveat**: `storage.rules` calls `firestore.exists(/databases/(default)/documents/admins/$(request.auth.uid))`, which targets `(default)` rather than named DB `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`. Admin Storage access will remain denied until Firebase Storage rules support targeting the named DB or custom claims are used.
5. **Cloud Firestore Admin backend & token revocation**: Both `PERSISTENCE_BACKEND=firestore` and `verifyIdToken(token, true)` require IAM grants on GCP project `profound-robot-h5zxv` for `ais-sandbox@ais-asia-southeast1-27297e060c.iam.gserviceaccount.com`, which are not enabled on Starter Tier. Preview therefore runs on crash-safe `local_journal` storage (`.avelon-data/avelon-state-v1.json`).
6. **Dependency audit**: `bun audit` reported 3 moderate transitive dev/build vulnerabilities (`glob@11.1.0`, `minimatch`) via `eslint`, `@firebase/eslint-plugin-security-rules`, and `vite-plugin-pwa`. Left unchanged to avoid breaking tooling compatibility.

## Backup & Recovery Guide

- **Local Journal Mode (`local_journal`)**:
  - Back up `.avelon-data/avelon-state-v1.json`, `.avelon-data/catalogue-*.json`, and `.avelon-data/vault/` (encrypted ciphertext blobs) on a scheduled encrypted snapshot outside the container.
  - Note: Keep `VAULT_ENCRYPTION_KEY` in a separate secret manager; without it, vault backups cannot be decrypted.
  - Corrupt journal files are automatically moved aside as `.corrupt.<timestamp>` rather than silently overwritten.
- **Firestore Mode (`firestore`, after Blaze/IAM upgrade)**:
  - Enable scheduled Cloud Firestore exports (`gcloud firestore export gs://<backup-bucket> --database=ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`) and Point-in-Time Recovery (PITR) in GCP Console.
  - Periodically restore into a staging database and validate document counts for `users`, `applications`, `payments`, `auditLogs`, and `admins` before cutover.

## PoC Verification

All executable PoC checks were run against an isolated temporary `AVELON_STATE_PATH` directory via:

```bash
npx tsx server/tests/stage3-security.test.ts
```

Observed output summary: **16/16 primary assertions passed (plus subprocess restart checks)** covering:

1. `GET /api/health` returns `{ ok: true, persistence: { mode: "local_journal", ready: true } }` without exposing secrets.
2. Unauthenticated requests to `/api/auth/me`, `/api/applications/mine`, `/api/applications` (POST), `/api/notifications`, `/api/admin/applications`, `/api/admin/audit`, `/api/partner/applications`, `/api/vault/status`, and `/api/tickets` all return `401`.
3. `POST /api/auth/admin/claim` rejects missing token (`403`), wrong token (`403`), accepts valid one-time token (`201`), and rejects duplicate claim (`403`) both immediately and **after subprocess restart**.
4. Invalid/malformed `Authorization: Bearer` headers return `401` even when a valid customer session cookie is attached; mismatched `X-Avelon-Expected-Role` returns `409`.
5. `POST /api/auth/mpin/setup` rejects overwriting an existing MPIN without `currentPassword`/`currentMpin` (`401`) and succeeds with valid `currentMpin` (`200`).
6. Pending partner cannot access `/api/partner/*` or `/api/admin/*` (`403`).
7. Server ignores spoofed `serviceTitle`, `govtFee`, `serviceFee`, `totalAmount` on application creation and forces non-admin synced apps to `status: "Submitted"` and `paymentStatus: "pending"`.
8. Customer B is blocked (`403`) from reading messages, resubmitting, escalating, downloading, or deleting Customer A's application and vault files.
9. Partner B is isolated from Partner A's applications (`403`); Partner A cannot set `Refunded`, `Admin Verified`, or `Cancelled` (`403`); `staff` can read/manage tickets but is blocked (`403`) from admin mutations.
10. Webhook verification rejects bad HMAC (`401`), rejects amount mismatch (`400`), accepts valid webhook (`200`), and deduplicates replay (`duplicate: true`) both in-process and **after subprocess restart**.
11. Terminal-state lock returns `409` on customer resubmit/escalate and partner status changes for `Completed` apps.
12. `POST /api/admin/audit/event` rejects unknown action strings (`400`).
13. Rotating spoofed `X-Forwarded-For` headers triggers persistent lockout (`423`) and rate limiting (`429`).
14. Invalid persistence write target throws `PersistenceUnavailableError` loudly instead of dropping data.
15. Brand-new child `tsx` process booted on the same state file restores admin session, claim lock, customer/application status/payment, partner assignments, notifications, audit logs, webhook idempotency set, and encrypted vault blob decryption.
