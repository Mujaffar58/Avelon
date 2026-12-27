# AVELON — Stage 5 Remediation, Integration & Regression Report

**Generated:** 2026-12-27  
**Project / Applet ID:** `3d394826-995d-4c80-9b64-1ece668c20bc`  
**Firebase Project:** `profound-robot-h5zxv` | **Named Firestore DB:** `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc` | **Storage Bucket:** `profound-robot-h5zxv.firebasestorage.app`  
**Source of Truth:** `/audit-stage4/STAGE4_AUDIT_REPORT.md`  
**Deployment / Live Payments:** Strictly **not** deployed; live Razorpay keys remain blocked; no real PII or live transactions used.

---

## 1. Executive Summary
Stage 5 performed targeted P0/P1 remediation across backend API contracts, payment/webhook consistency, catalogue validation, Firestore/Storage security rules, HTTP hardening headers, production hygiene, asset/PWA deduplication, frontend–backend integration, and route-level code splitting — **without** rebuilding or redesigning the application.

All **31 categories, 31 services, and 157 active options** were preserved intact. All automated regression suites passed:
- `npx eslint firestore.rules`: **PASS (0 errors)**
- `npx tsx server/tests/stage3-security.test.ts`: **16/16 primary + subprocess restart checks PASS**
- `npx tsx server/tests/stage3-1-persistence.test.ts`: **13/13 PASS** (`localJournalPassed: 3`, `contractDriverPassed: 10`)
- `npx tsx server/tests/stage5-remediation.test.ts`: **15/15 PASS**
- `compile_applet`: **PASS**
- `lint_applet` (`tsc --noEmit`): **PASS (0 errors)**

Initial JavaScript entry bundle dropped by **87.7% raw / 89.2% gzip** (`4,759,748 B → 587,380 B` raw; `1,021,967 B → 109,994 B` gzip).

---

## 2. Pre-Implementation Baseline
- **Git status:** `NO_GIT` (no `.git` repository initialized in workspace).
- **Lockfile:** `bun.lock` present (no `package-lock.json`, so `npm audit` returns `ENOLOCK`).
- **Environment constraints:** `java` not installed (Firebase Emulator cannot run locally); live Cloud Firestore/Storage Admin credentials and Razorpay TEST keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) are not provisioned in this dev workspace.
- **Baseline tests:** Stage 3 `16/16` + restart PASS; Stage 3.1 `13/13` PASS.
- **Baseline bundle (`dist/assets/`, unminified `--minify false`):**
  - `index-iKH2CQ_9.js`: `4,759,748 B` raw (`1,021,967 B` gzip)
  - `index-DNv5vfNe.css`: `135,341 B` raw (`18,361 B` gzip)
  - `jspdf.es.min-DCK9cSwn.js`: `633,255 B` raw (`159,608 B` gzip)

---

## 3. Remediation Status by Stage 4 Finding ID

| Stage 4 ID | Severity | Area | Status | Summary of Fix & Verification |
| :--- | :--- | :--- | :--- | :--- |
| **CTR-01** | P0 | Contract | **FIXED AND VERIFIED** | `handleAdminAssignApplication` accepts `partnerUserId ?? assignedPartnerUserId`, persists `assignedTeamType`, preserves `'settled'` payout status. Verified in `stage5-remediation.test.ts`. |
| **CTR-02** | P0 | Contract | **FIXED AND VERIFIED** | `handleAdminVerifyManualPayment` accepts only `'verify' \| 'reject'` (or `verified === true`), rejects invalid values (`400`), blocks rejecting verified payments (`409`), deduplicates verify (`duplicate: true`). Updated `workflowApi.ts`, `CaseInspectorDrawer.tsx`, `AdminQueueView.tsx`. |
| **CTR-03** | P0 | Contract | **FIXED AND VERIFIED** | `createTeamStatusHandler` maps `note ?? remark`, persists `correctionRequestNote`, `officialRefNumber`, `appointmentDetails`, restricts `panAckNumber`/`adminRemarks`/`ackDocName`/`finalPanDocName` to admins. |
| **CTR-04** | P0 | Contract | **FIXED AND VERIFIED** | `handleResubmitDocument` maps `docLabel ?? label`, verifies `vaultFileId` exists (`404`) & belongs to caller (`403`), enforces terminal-state lock (`409`), links encrypted vault file metadata. |
| **CTR-05** | P0 | Contract | **FIXED AND VERIFIED** | `handlePartnerPayouts` returns `totalEarned`, `settledAmount`, `pendingAmount` alongside compatibility aliases `settledTotal`, `pendingTotal`. |
| **CTR-06** | P0 | Contract | **FIXED AND VERIFIED** | `handleAdminListTickets` returns `{ tickets, counts: { open, inProgress, resolved, total } }`. `AdminSupportPanel.tsx` uses server counts. |
| **CTR-07** | P0 | Contract / RBAC | **FIXED AND VERIFIED** | Added `'role:customer'` to `ServerNotification['recipientScope']`; `canAccessNotification` isolates customer broadcasts from partners; `handleAdminBroadcast` validates `targetScreen` and returns `{ notificationId, notification }`. |
| **CTR-08** | P0 | Contract / Finance | **FIXED AND VERIFIED** | `handleSettlePayout` validates `payoutStatus` (`pending \| on_hold \| settled`), enforces transition matrix, rejects unassigned (`400`), rejects incomplete/unpaid (`409`), rejects duplicate settlement (`409`). |
| **PAY-UI-01** | P0 | Payments / E2E | **FIXED BUT NOT FULLY VERIFIED** | `ServiceRequestPage.tsx` now submits authoritatively to `/api/applications` **first**, removes fake `'sandbox_confirmed'` status, calls `/api/payments/config`, and wires `createRazorpayOrder` + Razorpay TEST Checkout script + `verifyRazorpayPayment`. Honest `'pending'` notice shown when keys are unconfigured. **Not verified end-to-end against live Razorpay Checkout** (keys not configured in dev). |
| **RULES-01** | P0 | Security Rules | **FIXED BUT NOT FULLY VERIFIED** | `firestore.rules` updated with Stage 3.1 fields (`docVersion`, `updatedAtMs`, `catalogueVersion`, `serviceConfigSnapshot`, `razorpayOrderId`, `razorpayPaymentId`), removed `'sandbox_confirmed'` from client create, added default-deny rules for Stage 3.1 backend-only collections. `firestoreSync.ts` defaulted client payment status to `'pending'`. `eslint firestore.rules` passes; **live rules emulator execution blocked** (`java` absent). |
| **RULES-02** | P0 | Security Rules | **FIXED BUT NOT FULLY VERIFIED** | `storage.rules` switched `isAdmin()` from broken `(default)` DB lookup to verified `request.auth.token.admin == true` custom claim and explicitly denied `/encrypted-vault/{allEncrypted=**}`. **Live Storage rules execution blocked** (no emulator / cloud deploy forbidden). |
| **STUDIO-02** | P1 | Validation | **FIXED AND VERIFIED** | `validateCataloguePayload` enforces non-negative finite fees, duplicate ID checks across categories/services/extraCharges/options/fields/steps, validates all 18 `FIELD_TYPE_META` types, validates `showWhenFieldId` references, and checks both `svc.workflow.steps` and legacy `svc.steps` against `ALLOWED_STEP_KINDS`. *(Note: Stage 5 test caught and fixed a bug where only `svc.steps` was checked.)* |
| **SEC-02** | P1 | Error Handling | **FIXED AND VERIFIED** | `errorHandler.ts` handles malformed JSON (`SyntaxError` → HTTP `400 INVALID_JSON`) and oversized payloads (`entity.too.large` → HTTP `413 PAYLOAD_TOO_LARGE`). Verified both in unit tests and live `curl`. |
| **HDR-01** | P1 | HTTP Hardening | **FIXED AND VERIFIED** | Disabled `x-powered-by`; added `Content-Security-Policy` (iframe/Firebase/Razorpay compatible), `Permissions-Policy`, and production-HTTPS `Strict-Transport-Security`. Verified live on `/api/health`. |
| **DEV-01** | P1 | Prod Hygiene | **FIXED AND VERIFIED** | `DevPhaseDrawer` gated behind `import.meta.env.DEV` (lazy chunk tree-shaken from production build); "Use Sample Scan" gated behind `import.meta.env.DEV` in `ApplicationsView.tsx`; PWA `devOptions.enabled` disabled in prod. |
| **VAULT-05** | P1 | Reliability | **FIXED AND VERIFIED** | Removed silent upload error swallowing in `SmartVaultManager.tsx` and `ServiceRequestPage.tsx`; actionable errors surface cleanly and un-uploaded files are not falsely attached. |
| **VAULT-06** | P1 | Crypto / Ops | **FIXED AND VERIFIED** | `getVaultEncryptionKey()` and startup `assertVaultKeyReadyForProduction()` fail fast in `NODE_ENV === 'production'` when `VAULT_ENCRYPTION_KEY` is missing or `< 16` chars. Verified in `stage5-remediation.test.ts`. |
| **VAULT-07** | P1 | Privacy / Copy | **FIXED AND VERIFIED** | `SmartVaultManager.tsx` no longer persists unmasked `rawPreviewValue` in state/`localStorage` (stores masked value) and updates copy from "in server memory" to "in encrypted persistent storage". |
| **MPIN-01** | P1 | Security Rules | **FIXED BUT NOT FULLY VERIFIED** | `firestore.rules` hardened `users/{userId}/security/lock` so clients cannot reset active lockouts or decrease `failedAttempts` while locked. Syntax passes; **emulator runtime test blocked**. |
| **CAT-DUP-01** | P1 | Catalogue Integrity | **FIXED AND VERIFIED** | `AdminWorkflowManager.tsx` now routes saves through `saveStudioDraft` + `publishStudioDraft` from `CatalogueContext`, preserving draft/publish/version history. |
| **ASSET-01** | P1 | Data Leakage / Hygiene | **FIXED AND VERIFIED** | Moved referenced `ColorStudioView` screenshot to `src/assets/images/color-studio-ref.jpg` (excluded from Workbox precache); removed remaining 3 unreferenced internal files and deleted `public/assets/aistudio/`. Verified absent in `dist/` and `dist/sw.js`; HTTP requests return SPA `text/html` fallback. |
| **BUNDLE-01** | P1 | Performance | **FIXED AND VERIFIED** | Converted `AdminQueueView`, `AdminCatalogueManager`, `AdminWorkflowManager`, `PartnerDeskView`, and `ColorStudioView` to `React.lazy()` + `<Suspense>`; configured function-form `manualChunks` in `vite.config.ts` (`react-vendor`, `firebase-vendor`, `ui-motion`, `catalogue-data`). |
| **UI-SNAP-01** | P1 | Snapshot Compat | **FIXED AND VERIFIED** | `CaseInspectorDrawer.tsx` reads `detailsObj.basicInfo ?? detailsObj.fields`, `detailsObj.requestMode ?? detailsObj.proceedMode`, and displays `serviceConfigSnapshot.versionNumber` badge. |
| **ID-01** | P2 | ID Entropy | **FIXED AND VERIFIED** | Server `generateAppRefId()` upgraded to CSPRNG `AVL-YYYY-[0-9A-F]{8}` with collision retry loop; client uses server-assigned IDs (preview uses `PREVIEW-*`). Verified 200 serial + 10 concurrent unique IDs. |
| **PAY-WH-01** | P2 | Webhook Consistency | **FIXED AND VERIFIED** | Extracted shared `markApplicationPaymentVerified()` helper used by both `verifyRazorpayPayment` and `processRazorpayWebhook`. Verified identical transitions, timeline, notification, HMAC 401, amount mismatch 400, and replay idempotency. |
| **PWA-DUP-01** | P2 | PWA Config | **FIXED AND VERIFIED** | Set `includeAssets: []` and added `'pwa-*.png'` to `workbox.globIgnores` in `vite.config.ts`. Verified `dist/sw.js` has **28 precache entries, 0 duplicates**. |
| **SNAP-FEE-01** | P2 | Data Accuracy | **FIXED AND VERIFIED** | `ServiceRequestPage.tsx` records `studioSnapshot.baseFee` as the selected mode fee (`consultFee` or `basePayNowFee`) alongside `standardBaseFee: basePayNowFee`. |

---

## 4. Modified & Created Files Inventory

**Backend:**
- `/server/types/index.ts`
- `/server/middleware/authorization.ts`
- `/server/middleware/errorHandler.ts`
- `/server/utils/crypto.ts`
- `/server/validators/index.ts`
- `/server/services/applicationService.ts`
- `/server/services/paymentService.ts`
- `/server/controllers/applicationController.ts`
- `/server/controllers/adminController.ts`
- `/server.ts`

**Security Rules, Assets & Build Config:**
- `/firestore.rules`
- `/storage.rules`
- `/vite.config.ts`
- Moved `public/assets/aistudio/Screenshot_2026-12-23-...jpg` → `/src/assets/images/color-studio-ref.jpg`; removed `public/assets/aistudio/`

**Frontend:**
- `/src/types/avelon.ts`
- `/src/utils/workflowApi.ts`
- `/src/services/firestoreSync.ts`
- `/src/components/CaseInspectorDrawer.tsx`
- `/src/components/AdminQueueView.tsx`
- `/src/components/AdminSupportPanel.tsx`
- `/src/components/AdminWorkflowManager.tsx`
- `/src/components/ApplicationsView.tsx`
- `/src/components/ColorStudioView.tsx`
- `/src/components/ServiceRequestPage.tsx`
- `/src/components/SmartVaultManager.tsx`
- `/src/App.tsx`

**Tests & Report:**
- `/server/tests/stage5-remediation.test.ts` *(new)*
- `/audit-stage5/STAGE5_REMEDIATION_REPORT.md` *(new)*

---

## 5. Before / After Bundle Size Comparison (Unminified `--minify false`)

| Metric | Baseline (Before Stage 5) | After Stage 5 | Delta |
| :--- | ---: | ---: | ---: |
| Entry JS (`index-*.js`) raw | `4,759,748 B` (~4.54 MiB) | `587,380 B` (~573.6 KiB) | **−87.7%** |
| Entry JS (`index-*.js`) gzip | `1,021,967 B` (~998.0 KiB) | `109,994 B` (~107.4 KiB) | **−89.2%** |
| CSS (`index-*.css`) raw / gzip | `135,341 B` / `18,361 B` | `135,341 B` / `18,398 B` | ~unchanged |
| Lazy `AdminQueueView-*.js` | in entry | `1,155,731 B` / `259,646 B` gz | split |
| Lazy `AdminCatalogueManager-*.js` | in entry | `184,168 B` / `26,466 B` gz | split |
| Lazy `AdminWorkflowManager-*.js` | in entry | `39,979 B` / `6,788 B` gz | split |
| Lazy `PartnerDeskView-*.js` | in entry | `19,499 B` / `4,176 B` gz | split |
| Lazy `ColorStudioView-*.js` | in entry | `14,962 B` / `3,641 B` gz | split |
| Vendor `firebase-vendor-*.js` | in entry | `1,435,568 B` / `317,252 B` gz | cached |
| Vendor `react-vendor-*.js` | in entry | `562,866 B` / `106,558 B` gz | cached |
| Vendor `ui-motion-*.js` | in entry | `529,452 B` / `146,418 B` gz | cached |
| Data `catalogue-data-*.js` | in entry | `82,666 B` / `20,826 B` gz | cached |
| Service Worker `dist/sw.js` duplicates | 3+ duplicated icon sets | **0 duplicates** (28 unique entries) | fixed |
| `dist/assets/aistudio` leaked dir | present | **absent** (`false`) | removed |

---

## 6. Automated Test Results

1. **Stage 3 Security & Restart Suite** (`npx tsx server/tests/stage3-security.test.ts`): **16/16 primary + 4/4 subprocess restart checks PASSED**.
2. **Stage 3.1 Persistence & DR Suite** (`npx tsx server/tests/stage3-1-persistence.test.ts`): **13/13 PASSED** (`localJournalPassed: 3`, `contractDriverPassed: 10`, live cloud/emulator `false`).
3. **Stage 5 Remediation Suite** (`npx tsx server/tests/stage5-remediation.test.ts`): **15/15 PASSED**:
   - `CAT-COUNT-01`: 31 categories, 31 services, 157 active options preserved.
   - `ID-01`: 200 serial + 10 concurrent submissions yield unique CSPRNG `AVL-YYYY-[0-9A-F]{8}` IDs.
   - `SEC-02`: Malformed JSON → `400 INVALID_JSON`; >2 MB payload → `413 PAYLOAD_TOO_LARGE`.
   - `VAULT-06`: Missing/short `VAULT_ENCRYPTION_KEY` throws in `NODE_ENV=production`.
   - `STUDIO-02`: Negative fees, duplicate IDs, invalid field types, broken `showWhenFieldId`, invalid `workflow.steps[].kind` rejected (`400`); all 18 `FIELD_TYPE_META` types accepted.
   - `CTR-01`: `partnerUserId` + `assignedTeamType` persisted.
   - `CTR-02`: Invalid decision → `400`, verify idempotent (`duplicate: true`), reject-after-verify → `409`.
   - `CTR-03`: `remark` mapped, `officialRefNumber` + `appointmentDetails` persisted.
   - `CTR-04`: Completed lock → `409`, missing `vaultFileId` → `404`, foreign `vaultFileId` → `403`, owned link → `200`.
   - `CTR-08` + `CTR-05`: Unassigned → `400`, unpaid/incomplete → `409`, invalid status → `400`, `pending → on_hold → settled` → `200`, duplicate settle → `409`; payouts returns canonical totals + legacy aliases.
   - `CTR-06`: Admin tickets returns `{ tickets, counts: { open, inProgress, resolved, total } }`.
   - `CTR-07`: Customer broadcast scoped to `'role:customer'`, invisible to partner.
   - `PAY-WH-01`: Cross-customer verify → `403`, invalid HMAC → `401`, amount mismatch → `400`, both verify & webhook transition `Submitted → Admin Verified`, replay → `duplicate: true`.
   - `RBAC`: Customer/Partner blocked from admin routes (`403`); cross-customer vault blocked (`403`).
4. **Firestore Rules ESLint** (`npx eslint firestore.rules`): **PASS (0 errors)**.
5. **Build & Typecheck** (`compile_applet` + `lint_applet`): **PASS (0 errors)**.

---

## 7. Live Dev Server Smoke Checks (`http://localhost:3000`)
- `GET /api/health`: `HTTP 200`, **no** `X-Powered-By` header, **has** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Content-Security-Policy`.
- `GET /api/ready`: `HTTP 200` (`ready: true`, `mode: "local_journal"`).
- `POST /api/auth/login` with malformed JSON `{"bad":`: `HTTP 400` `{"error":"Invalid JSON request payload.","code":"INVALID_JSON"}`.
- `GET /api/payments/config`: `HTTP 200` `{"provider":"razorpay","mode":"test","configured":false,"liveBlocked":false,"keyId":null}`.
- `GET /assets/aistudio/test.pdf`: SPA fallback `Content-Type: text/html` (no static PDF served; directory removed).

---

## 8. Blocked Items & Honest Remaining Limits (`BLOCKED BY ENVIRONMENT`)
The following could **not** be executed against live infrastructure in this dev sandbox and **must** be verified before any production launch:
1. **Live Cloud Firestore & Named DB Cutover:** Requires provisioned service credentials and `PERSISTENCE_BACKEND=firestore` against `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`.
2. **Firebase Security Rules Runtime Emulator (`firestore.rules` & `storage.rules`):** `java` is not installed, so emulator-based allow/deny matrices could not run locally (syntax/lint passed via `eslint`).
3. **Live Cloud Storage Encrypted Vault Round-Trip:** Needs real bucket credentials for `profound-robot-h5zxv.firebasestorage.app`.
4. **Live Razorpay TEST Checkout End-to-End:** `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are unset (`configured: false`). Client integration gracefully leaves requests `pending` with an honest notice until TEST keys are supplied.
5. **Production `npm audit`:** Repository uses `bun.lock` without `package-lock.json`.

---

## 9. Recommended Pre-Launch Checklist
1. Supply `VAULT_ENCRYPTION_KEY` (32+ random bytes), `RAZORPAY_KEY_ID` (`rzp_test_...`), `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` via secure server secrets.
2. Run Firebase Rules emulator tests in CI (with Java installed) for both `firestore.rules` and `storage.rules`.
3. Verify one end-to-end Razorpay **TEST** mode payment (checkout open → cancel → retry → verify → webhook replay) in staging.
4. Set `PERSISTENCE_BACKEND=firestore` in staging and verify `/api/ready` checks pass with live Cloud Firestore & Cloud Storage.
5. Run a dependency vulnerability scan compatible with `bun.lock` before go-live.
