# AVELON — Stage 4 Complete Application Audit, End-to-End Functional Testing & Launch Readiness Assessment

**Audit Date:** 2026-12-27  
**Mode:** Strictly **READ-ONLY** source-code inspection, static/build/HTTP verification, and isolated automated backend testing (zero application files modified, zero production deployments, zero live payments, zero real customer PII).  
**Target Applet / Project:** `3d394826-995d-4c80-9b64-1ece668c20bc` · Firebase Project `profound-robot-h5zxv` · Named Firestore DB `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc` · Storage Bucket `profound-robot-h5zxv.firebasestorage.app`  
**Prior Stage Baseline:** Stage 3 (Auth, RBAC, Payment Integrity, Local Journal) and Stage 3.1 (Firestore Persistence, Chunked Commits, Tombstones, Storage Vault Contract) implemented prior to this audit.

---

## 1. Executive Summary

AVELON is a well-structured, ambitious Indian digital-services platform built on React + Vite + TypeScript + Express + Firebase Auth/Firestore with a genuine schema-driven Service Studio (31 categories, 31 active services, 157 active options) and solid backend security foundations from Stages 3 & 3.1.

However, **end-to-end integration between the React frontend and Express backend contains critical contract mismatches that silently break core admin, partner, and customer workflows**, the **customer-facing Razorpay checkout API helpers are completely unused** (zero references in UI), **`firestore.rules` and `storage.rules` have drifted** from Stage 3.1, and **internal specification files (~1 MB) are publicly served and precached by the service worker**. In addition, the **initial JavaScript bundle is 4.54 MiB raw (~998 KiB gzipped)**, heavily impacting mobile performance on Indian 3G/4G networks.

**Overall Launch Readiness Verdict:** **NO-GO FOR PUBLIC PRODUCTION** (Ready for **Stage 5 Targeted Remediation & Re-verification**; suitable for continued internal development/testing only).

---

## 2. Launch Readiness Verdict & Decision Gate

| Gate | Status | Reason |
|---|---|---|
| Public Production Launch | **NO-GO** | 8 confirmed API contract mismatches, 1 broken Case Inspector snapshot mapping, Razorpay UI unwired, `firestore.rules` & `storage.rules` drift, client-side `sandbox_confirmed` direct writes, public internal PDF/screenshots, missing CSP/HSTS headers, 4.54 MiB JS bundle. |
| Closed Beta (Internal / Test Only) | **CONDITIONAL (After P0 fixes)** | Fix `CTR-01` to `CTR-08`, Case Inspector keys, `SEC-02`, and `STUDIO-02`, remove `public/assets/aistudio/` and gate `DevPhaseDrawer`. |
| Local Backend Core Security | **STRONG BASELINE** | 23/23 security, RBAC, vault encryption, HMAC webhook, snapshot immutability, concurrency, and rate-limit tests passed. |
| Cloud Firestore / Storage Live Cutover | **BLOCKED** | Preview sandbox runs on Starter Tier (`local_journal` mode); live `PERSISTENCE_BACKEND=firestore` and Storage IAM writes cannot be exercised here. |

---

## 3. Audit Scope, Methodology & Constraints

1. **Static & Source Inspection:** Read-only review of configs (`package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `firebase-applet-config.json`, `metadata.json`), security rules (`firestore.rules`, `storage.rules`), `server.ts`, all Express routes/controllers/services/middleware/validators, and core frontend views/contexts/APIs.
2. **Static Tooling & Live HTTP Smoke Checks:** `npx tsc --noEmit`, `npx eslint firestore.rules`, `npm audit --omit=dev`, `dist/` bundle/gzip inspection, `dist/sw.js` & `dist/manifest.webmanifest` inspection, and `curl` against `http://localhost:3000`.
3. **Isolated Automated E2E Test Harness:** Executed from `/tmp/avelon-stage4-audit.ts` (and removed after run) against an isolated `os.tmpdir()` journal (`AVELON_STATE_PATH`) with `PERSISTENCE_BACKEND=local_journal`, zero mutation of workspace or `.avelon-data/`.
4. **Honesty Policy:** Capabilities requiring cloud IAM, Java emulator, live Razorpay merchant keys, or real mobile hardware are explicitly marked **BLOCKED** or **NOT TESTABLE**.

---

## 4. Category Ratings (0–100)

| # | Category | Score | Rating Band | Key Driver |
|---|---|:---:|---|---|
| 1 | Architecture & Modularity | 78 | Good | Clean controller/service/repo separation; dual auth & dual catalogue editors add complexity. |
| 2 | Core Backend Security & Auth | 84 | Strong | Scrypt, timing-safe HMAC, Firebase ID token verification, HttpOnly scoped cookies, bootstrap lock, rate limiting. |
| 3 | Authorization & RBAC Isolation | 88 | Strong | Least-privilege `staff`, assigned-partner checks, forbidden-status blocks; minor `customer` broadcast leak. |
| 4 | Frontend ↔ Backend Integration | 38 | Critical | 8 reproduced API contract mismatches (`CTR-01..08`) + Case Inspector snapshot mismatch. |
| 5 | Service Catalogue & Service Studio | 82 | Strong | 157/157 active options pass server-fee submission + immutable snapshot; negative fee accepted; dual editor bypasses draft. |
| 6 | Payments & Financial Integrity | 46 | Weak | Server HMAC/webhook/idempotency strong, but **UI never calls Razorpay API** & writes `sandbox_confirmed` client-side. |
| 7 | Data Persistence & Integrity | 76 | Good | Atomic writes, `integritySha256`, tombstones, snapshot immutability; `firestore.rules` & `storage.rules` drifted. |
| 8 | Document Vault & Encryption | 80 | Good | AES-256-GCM at rest, magic bytes, path sanitization, RBAC; silent upload fallbacks & ephemeral key risk. |
| 9 | Security Rules (`firestore` / `storage`) | 48 | Weak | Named DB path bug in `storage.rules`; missing Stage 3.1 fields/collections in `firestore.rules`; owner-writable MPIN lock. |
| 10 | Security Headers & Hardening | 58 | Fair | `nosniff`, `Referrer-Policy`, strict CORS OK; `X-Powered-By` exposed, missing CSP/HSTS/Permissions-Policy, malformed JSON → 500. |
| 11 | DPDP / Privacy & Data Minimization | 66 | Fair | Masking, export endpoint, deletion request flag, CSV formula neutralization; plaintext `rawPreviewValue` in UI state, no purge job. |
| 12 | Performance & Bundle Optimization | 42 | Weak | `index-*.js` is **4.54 MiB raw / 998 KiB gzip**; 918 KB internal screenshots precached in SW. |
| 13 | PWA & Offline Readiness | 68 | Fair | Valid manifest, icons, `denylist` for `/api/` & `/admin`; `devOptions.enabled: true`, duplicate precache entries, internal assets cached. |
| 14 | Code Quality & Type Safety | 84 | Strong | `tsc --noEmit` 0 errors, `eslint firestore.rules` 0 errors, zero `dangerouslySetInnerHTML`/`eval`/`window.alert`. |
| 15 | Supply Chain & Build Hygiene | 55 | Fair | `bun.lock` present but no `package-lock.json` for `npm audit`; internal PDF/screenshots shipped in `public/assets/aistudio/`. |
| 16 | Production Observability & DR | 64 | Fair | `/api/health`, `/api/ready`, admin persistence diagnostics, structured JSON audit logs; no automated backup export/purge or alerting. |
| — | **Composite Weighted Score** | **66** | **Needs Remediation** | Strong backend security undermined by integration mismatches, unwired payments, rules drift, and bundle weight. |

---

## 5. Honest Test Execution Summary (Counts)

| Status | Count | Notes |
|---|:---:|---|
| **PASS** | 25 | 23 isolated automated tests + `tsc --noEmit` + `eslint firestore.rules` (plus live HTTP checks folded below). |
| **FAIL** | 12 | 8 API contract mismatches (`CTR-01..08`), `STUDIO-02` (negative fee), `SEC-02` (malformed JSON → 500), Case Inspector mismatch, public asset exposure/SW precache. |
| **BLOCKED** | 4 | Live Cloud Firestore backend writes, Firebase Storage IAM object writes, local Firebase Emulator rules execution (`java` missing), live Razorpay checkout API round-trip. |
| **NOT TESTABLE** | 4 | Physical mobile PWA install prompt, screen-reader / assistive-tech traversal, visual multi-viewport browser QA, multi-region load/stress testing. |
| **NOT IMPLEMENTED** | 5 | Automated DPDP account erasure job, Express-auth password reset flow, partner forgot-password flow, customer-side Razorpay checkout UI wiring, automated encrypted backup download/restore endpoint. |

---

## 6. Critical & High Findings Register

| ID | Severity | Area | Location | Summary & Evidence | Recommended Stage 5 Fix |
|---|---|---|---|---|---|
| **CTR-01** | **HIGH** | API Contract | `src/utils/workflowApi.ts:181-196` vs `server/controllers/applicationController.ts:175-177` | UI sends `{ assignedTo, assignedTeamType, assignedPartnerUserId }`; backend reads `req.body.partnerUserId`. **Reproduced:** HTTP 200 with `assignedPartnerUserId=undefined`. Partners never see cases assigned via Admin UI. | Accept/standardize on `partnerUserId` (or support both during transition) and update shared types. |
| **CTR-02** | **HIGH** | API Contract | `src/utils/workflowApi.ts:198-209` vs `server/controllers/applicationController.ts:219-246` | UI sends `{ decision: 'verified' \| 'pending' }`; backend requires `'verify'`, `'reject'`, or `verified === true`. **Reproduced:** HTTP 400 `"Explicit admin confirmation required."` | Align contract to `'verify' \| 'reject'` across UI (`CaseInspectorDrawer`, `AdminQueueView`) and server. |
| **CTR-03** | **HIGH** | API Contract | `src/utils/workflowApi.ts:211-234` vs `server/controllers/applicationController.ts:315-320` | UI sends `remark`, `panAckNumber`, `adminRemarks`, `correctionRequestNote`, `ackDocName`, `finalPanDocName`, `officialRefNumber`, `appointmentDetails`. Backend reads `note` and silently drops all other fields. **Reproduced:** `timeline="Status updated to Documents Required."`, `panAckNumber=undefined`. | Read `note ?? remark`, validate & persist the allowed operational metadata fields on status updates. |
| **CTR-04** | **HIGH** | API Contract | `src/utils/workflowApi.ts:161-179` vs `server/controllers/applicationController.ts:111-122` | UI sends `docLabel`, `note`, `vaultFileId`; backend reads `label` and drops `note` & `vaultFileId`. **Reproduced:** saved `label="Updated Document"`, `vaultFileId=undefined`. | Accept `docLabel ?? label`, validate ownership & persist `vaultFileId` + `note`. |
| **CTR-05** | **HIGH** | API Contract | `src/utils/workflowApi.ts:332-340` vs `server/controllers/adminController.ts:162-167` | UI expects `{ commissionRatePercent, totalEarned, settledAmount, pendingAmount, rows }`; backend returns `{ commissionRatePercent, settledTotal, pendingTotal, rows }`. **Reproduced** mismatch causes `PartnerDeskView.tsx:123-135` to lose server totals. | Standardize payout summary keys across API and client. |
| **CTR-06** | **HIGH** | API Contract | `src/utils/workflowApi.ts:403-408` vs `server/controllers/adminController.ts:266-268` | UI expects `{ tickets, counts }`; backend returns `{ tickets }` only. Mitigated partially by client-side recomputation in `AdminSupportPanel.tsx:88-92`. | Return `counts` from server or simplify client type. |
| **CTR-07** | **HIGH** | API Contract / Privacy | `src/utils/workflowApi.ts:410-429`, `AdminSupportPanel.tsx:278` vs `server/controllers/adminController.ts:302-327` | (a) UI expects `{ notification }`; backend returns `{ notificationId }`. (b) UI sends `audience: 'customer'` ("Citizens Only"), which backend maps to `'all'`. **Reproduced:** `partnerSawCitizenBroadcast=true`. | Add `role:customer` recipientScope, check it in `canAccessNotification`, and return full notification object. |
| **CTR-08** | **HIGH** | API Contract / Finance | `src/utils/workflowApi.ts:319-330`, `AdminAnalyticsPanel.tsx:536-538` vs `server/controllers/adminController.ts:120-146` | UI allows setting `'pending' \| 'on_hold' \| 'settled'`; backend ignores body and **unconditionally sets `'settled'`**. Also lacks guard checking case completion/payment verification. **Reproduced:** `requested=on_hold, actual=settled`. | Validate allowed `payoutStatus` transitions and enforce completion/payment precondition before settling. |
| **UI-SNAP-01** | **HIGH** | Admin/Partner Workflow | `src/components/ServiceRequestPage.tsx:556,561` vs `src/components/CaseInspectorDrawer.tsx:819-822,842` | Request submissions store answers under `serviceDetails.basicInfo` and mode under `serviceDetails.requestMode`; Inspector reads `detailsObj.fields` and `detailsObj.proceedMode`. Staff/Admin/Partners cannot see dynamic answers or Consult-First mode. | Standardize schema keys (`basicInfo`/`requestMode` vs `fields`/`proceedMode`) with backward-compatible fallback reader. |
| **PAY-UI-01** | **HIGH** | Payments | `src/utils/workflowApi.ts:517-540` + `src/components/ServiceRequestPage.tsx:633-661` | `createRazorpayOrder` and `verifyRazorpayPayment` have **zero UI call sites** across `src/`. `ServiceRequestPage.tsx` writes applications directly to Firestore with client-calculated fees and hardcoded `paymentStatus: 'sandbox_confirmed'`, and swallows `submitServerApplication` errors. | Route submission through authoritative server `POST /api/applications`; wire Razorpay Checkout modal (TEST mode) with `serviceOption` + `applicationId`. |
| **RULES-01** | **HIGH** | Security Rules | `firestore.rules:142-157,232-247,318-326` | `isValidAppCore`/`canCreateApplication` omit Stage 3.1 fields (`docVersion`, `updatedAtMs`, `catalogueVersion`, `serviceConfigSnapshot`, `razorpayOrderId`, `razorpayPaymentId`). Only `catalogue/current` matched — missing `catalogueDrafts/current`, `catalogueVersions/{versionId}`, `vaultMeta`, `deletionTombstones`, `webhookEvents`, `systemConfig`. | Sync `firestore.rules` with Stage 3.1 schema and verify with Emulator Suite when Java is available. |
| **RULES-02** | **HIGH** | Storage Rules | `storage.rules:21,37-42` | Line 21 queries `firestore.exists(/databases/(default)/documents/admins/...)`, failing on named DB `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`. Comment on lines 37–42 claims partner read access, but rule only allows owner or admin. | Update named DB reference (or switch to custom claims); align rule or comment for partner read. |

---

## 7. Medium & Low Findings Register

| ID | Severity | Area | Location | Finding & Evidence | Remediation |
|---|---|---|---|---|---|
| **SEC-02** | **MEDIUM** | Error Handling | `server/middleware/errorHandler.ts:8-50` | Malformed JSON body triggers `unhandled_api_error` and returns **HTTP 500** instead of HTTP 400. **Reproduced.** | Handle `SyntaxError` with `'body' in err && err.status === 400` → return clean HTTP 400 JSON. |
| **STUDIO-02** | **MEDIUM** | Validation | `server/validators/index.ts:194-220` | `validateCataloguePayload` accepts negative `serviceFee` (**Reproduced:** HTTP 200). Does not check negative fees, duplicate IDs, or step schemas. | Add strict numeric (`>= 0`), unique ID, and step/field schema validation. |
| **ASSET-01** | **MEDIUM** | Info Disclosure / Perf | `public/assets/aistudio/*` + `vite.config.ts:74` | Internal PDF spec (86 KB) and 3 screenshots (918 KB) return **HTTP 200** publicly AND all 3 JPGs are **precached in `dist/sw.js`**. | Move internal specs/screenshots out of `public/`; restrict Workbox `globPatterns`. |
| **BUNDLE-01** | **MEDIUM** | Performance | `dist/assets/index-iKH2CQ_9.js` | Main JS bundle is **4,759,748 bytes raw (~4.54 MiB) / 1,021,967 bytes gzip (~998 KiB)**. | Route-level `React.lazy()` code splitting (Admin Console, Service Studio, Partner Desk, `newCatalogue.ts` splitting). |
| **HDR-01** | **MEDIUM** | HTTP Hardening | `server.ts:17-25` | `X-Powered-By: Express` exposed (**verified live**). Missing `Strict-Transport-Security`, `Content-Security-Policy`, `Permissions-Policy`. | Call `app.disable('x-powered-by')`; add HSTS (prod), CSP (iframe-compatible `frame-ancestors`), and `Permissions-Policy`. |
| **DEV-01** | **MEDIUM** | Production Hygiene | `src/components/DevPhaseDrawer.tsx`, `ApplicationsView.tsx:545`, `vite.config.ts:113-117` | `DevPhaseDrawer` (with "Open Admin Console" & "Reset Demo Data") not gated by `import.meta.env.DEV`; customer doc resubmit shows "Use Sample Scan"; PWA `devOptions.enabled: true`. | Gate dev drawer & sample scan behind `import.meta.env.DEV`; disable PWA `devOptions` in prod. |
| **VAULT-05** | **MEDIUM** | Reliability | `src/components/ServiceRequestPage.tsx:484-486`, `SmartVaultManager.tsx:166-177` | Upload errors to encrypted vault are silently swallowed, creating document cards with no `vaultFileId`. | Surface actionable upload errors and block submission of required docs without confirmed upload. |
| **VAULT-06** | **MEDIUM** | Crypto / Operations | `server/utils/crypto.ts:3-12` | If `VAULT_ENCRYPTION_KEY` is absent, server falls back to ephemeral in-memory bytes; restarting makes all persisted encrypted blobs permanently undecryptable. | Fail fast on startup in production if `VAULT_ENCRYPTION_KEY` is missing or <32 bytes. |
| **AUTH-05** | **MEDIUM** | Auth UX / Parity | `src/components/LoginScreen.tsx:102,132-145`, `FirebaseProvider.tsx:193`, `App.tsx:1348` | Forgot Password only triggers Firebase reset (legacy Express accounts unsupported); Partner login has no password reset; `isFirebaseAdmin` hardcoded `false`. | Implement server password reset flow or unify on Firebase Auth; remove dead `isFirebaseAdmin` branches or wire custom claims. |
| **MPIN-01** | **MEDIUM** | Security Rules | `firestore.rules:473-489` | Owner can write `users/{uid}/security/lock`, allowing client-side PBKDF2 MPIN lockout counter reset to `0`. | Move lockout enforcement server-side or restrict updates via rules. |
| **VAULT-07** | **MEDIUM** | Privacy / Copy | `SmartVaultManager.tsx:188,364,500`, `ProfileView.tsx:547,576` | `rawPreviewValue` (unmasked ID) is kept in React state/`localStorage` (confirmed **NOT** written to Firestore in `firestoreSync.ts:652-696`). Copy at line 364 still reads "in server memory". | Avoid storing unmasked ID values in `localStorage`; update copy to reflect encrypted persistent storage. |
| **CAT-DUP-01** | **MEDIUM** | Catalogue Integrity | `AdminWorkflowManager.tsx:156` vs `AdminCatalogueManager.tsx` | Two catalogue editors coexist: Service Studio uses Draft → Publish → Version History; `AdminWorkflowManager` calls `saveCatalogue(...)` directly and supports fewer field types. | Deprecate direct write path in `AdminWorkflowManager` or route through Service Studio draft/publish API. |
| **ID-01** | **LOW** | Collision Risk | `server/utils/crypto.ts:85-89`, `ServiceRequestPage.tsx:100-108` | Server uses 5-digit `crypto.randomInt(10000,99999)` without collision retry; client uses `Math.random()` 6-digit suffix. | Use server-generated IDs with collision check or CSPRNG/ULID-style suffix. |
| **PAY-WH-01** | **LOW** | Webhook Consistency | `server/services/paymentService.ts:409-420` | Webhook `payment.captured` marks `paymentStatus = 'verified'`, but unlike `verifyRazorpayPayment:296-298` does not advance `app.status`, append timeline entry, or notify customer. | Share single `markApplicationPaymentVerified()` helper between verify and webhook paths. |
| **SUPPLY-01** | **LOW** | Supply Chain | Workspace root | `bun.lock` exists, but no `package-lock.json` (`npm audit --omit=dev` exits `ENOLOCK`). | Standardize package manager / generate lockfile compatible with CI vulnerability scanning. |
| **PWA-DUP-01** | **LOW** | PWA Config | `dist/sw.js` | Icons (`apple-touch-icon.png`, `favicon.ico`, `icon.svg`, `pwa-*.png`) appear twice in precache manifest. | Deduplicate `includeAssets` vs `globPatterns` in `vite.config.ts`. |
| **DPDP-02** | **LOW** | Compliance | `server/controllers/authController.ts:191-212` | Deletion endpoint sets `status = 'deletion_requested'` only — no automated purge/anonymization worker or admin execution route. | Add retention-window purge job + admin deletion review queue. |
| **SNAP-FEE-01** | **LOW** | Data Accuracy | `src/components/ServiceRequestPage.tsx:562-571` | `studioSnapshot.baseFee` records `basePayNowFee` even when customer selects `consult_first` mode. | Record actual selected mode fee alongside catalog standard fee. |

---

## 8. Verified Positive Strengths

- **Schema-Driven Service Studio Execution:** `ServiceRequestPage.tsx` genuinely renders overview, options, `basic_info`, custom steps, documents, payment, review, confirmation, conditional field visibility, validation presets, button labels/variants, and taxable vs non-taxable extra charges + 18% GST.
- **100% Catalogue Submission Accuracy (`CAT-01`):** **157/157** active options across **31/31** active services submitted cleanly with server-derived fees, accurate GST math, zero duplicate IDs, client fee-tamper rejection, and immutable `serviceConfigSnapshot`.
- **Strong Backend Auth & RBAC (`AUTH-01..04`, `RBAC-01..05`):** Bootstrap lock, least-privilege `staff`, partner assignment isolation, forbidden-status blocks, cross-customer 403s, scrypt hashing, timing-safe HMAC checks, and HttpOnly scoped cookies (`SameSite=None; Secure; Partitioned` on HTTPS).
- **Encrypted Vault Security (`VAULT-01..04`):** AES-256-GCM ciphertext on disk (plaintext marker verified absent), magic-byte MIME spoof rejection, >5 MB rejection, path-traversal filename sanitization, and owner/assigned-partner RBAC.
- **XSS & Formula Injection Hygiene:** Zero `dangerouslySetInnerHTML`, `eval`, `new Function`, `window.open`, `window.alert`, or `javascript:` sinks. `csvExport.ts` neutralizes formula injection (`= + - @ \t \r`). `receiptPdf.ts` sanitizes non-ASCII PDF text, omits internal notes, and lazy-loads `jspdf`.
- **Firestore Vault Privacy:** `syncVaultDocToFirestore` (`src/services/firestoreSync.ts:652-696`) strictly writes `maskedValue` and **never** persists `rawPreviewValue`.
- **Live Request Carousel & Scroll Reset:** Horizontal swipe carousel present in `ExpressHomeLayout`; scroll-to-top enforced on navigation/step changes; `AdminAnalyticsPanel.tsx:483` unique `key={rowId}` fix confirmed.
- **PWA Safety:** `dist/sw.js` excludes `/api/` and `/admin` from SPA navigation fallback and uses `NetworkOnly` for `/api/`.

---

## 9. Service Catalogue Coverage Matrix (31 Categories · 31 Services · 157 Active Options)

Live `/api/catalogue/summary`: `categoriesCount: 31`, `servicesCount: 31`, `activeServicesCount: 31`, `publishedVersion: 1`, `hasDraft: false`, `usingOverride: false`.

| # | Category ID | Category Name | Service ID | Active Options | API E2E Submit | Server Fee & Snapshot |
|---|---|---|---|---|:---:|:---:|
| 1 | `pan-services` | PAN Card | `pan-card` | 7 | PASS | PASS |
| 2 | `aadhaar-services` | Aadhaar | `aadhaar` | 9 | PASS | PASS |
| 3 | `passport-services` | Passport | `passport` | 5 | PASS | PASS |
| 4 | `voter-id-services` | Voter ID | `voter-id` | 6 | PASS | PASS |
| 5 | `dl-rto-services` | Driving Licence & RTO | `driving-licence` | 8 | PASS | PASS |
| 6 | `vehicle-rc-services` | Vehicle Registration | `vehicle-registration` | 7 | PASS | PASS |
| 7 | `gst-services` | GST | `gst` | 9 | PASS | PASS |
| 8 | `udyam-msme-services` | Udyam (MSME) | `udyam-msme` | 3 | PASS | PASS |
| 9 | `income-tax-itr` | Income Tax & ITR | `income-tax-itr` | 7 | PASS | PASS |
| 10 | `govt-certificates` | Government Certificates | `government-certificates` | 6 | PASS | PASS |
| 11 | `birth-death-certs` | Birth & Death Certificate | `birth-death-certificate` | 7 | PASS | PASS |
| 12 | `marriage-registration` | Marriage Registration | `marriage-registration` | 3 | PASS | PASS |
| 13 | `caste-income-domicile` | Caste, Income & Domicile | `caste-income-domicile` | 6 | PASS | PASS |
| 14 | `land-property-records` | Land Records & Property | `land-records` | 7 | PASS | PASS |
| 15 | `business-registration` | Business Registration | `business-registration` | 5 | PASS | PASS |
| 16 | `company-llp` | Company & LLP | `company-llp` | 7 | PASS | PASS |
| 17 | `fssai-services` | FSSAI Food Licence | `fssai-licence` | 4 | PASS | PASS |
| 18 | `trade-licence` | Trade Licence | `trade-licence` | 2 | PASS | PASS |
| 19 | `shop-establishment` | Shop & Establishment | `shop-establishment` | 2 | PASS | PASS |
| 20 | `trademark-ip` | Trademark & IP | `trademark-ip` | 4 | PASS | PASS |
| 21 | `dsc-services` | Digital Signature (DSC) | `digital-signature-dsc` | 3 | PASS | PASS |
| 22 | `epfo-pf` | EPFO & PF | `epfo-pf` | 5 | PASS | PASS |
| 23 | `esic-services` | ESIC | `esic` | 2 | PASS | PASS |
| 24 | `scholarships` | Government Scholarships | `government-scholarships` | 2 | PASS | PASS |
| 25 | `govt-jobs-exams` | Government Jobs & Exams | `government-jobs-exams` | 3 | PASS | PASS |
| 26 | `banking-financial` | Banking & Financial | `banking-financial` | 5 | PASS | PASS |
| 27 | `insurance-services` | Insurance | `insurance` | 4 | PASS | PASS |
| 28 | `loan-credit` | Loans & Credit | `loans-credit` | 6 | PASS | PASS |
| 29 | `utility-payments` | Utility Bills & Connections | `utility-services` | 3 | PASS | PASS |
| 30 | `govt-schemes` | Government Schemes | `government-schemes` | 5 | PASS | PASS |
| 31 | `other-citizen-services` | Legal & Citizen Services | `legal-citizen-services` | 5 | PASS | PASS |
| **Total** | **31** | — | **31** | **157** | **157/157 PASS** | **157/157 PASS** |

---

## 10. Complete API Route & RBAC Inventory (`server/routes/index.ts`)

| Route Group | Endpoint | Method | Auth / Role Middleware | Rate Limiter |
|---|---|---|---|---|
| Health | `/api/health`, `/api/ready` | GET | Public (non-sensitive status) | `apiRateLimit` |
| Auth | `/api/auth/admin/status` | GET | Public | `apiRateLimit` |
| Auth | `/api/auth/admin/claim`, `/api/auth/admin/passcode-login` | POST | Public (bootstrap/passcode gated) | `adminAuthRateLimit` |
| Auth | `/api/auth/register`, `/api/auth/partner-apply`, `/api/auth/login` | POST | Public | `authRateLimit` |
| Auth | `/api/auth/logout` | POST | Same-origin CSRF check for cookies | `apiRateLimit` |
| Auth | `/api/auth/me` | GET | `requireAuth` | `apiRateLimit` |
| MPIN | `/api/auth/mpin/setup`, `/api/auth/mpin/verify` | POST | `requireAuth` | `mpinRateLimit` |
| Sessions | `/api/sessions`, `/api/sessions/:id/revoke`, `/api/sessions/revoke-others` | GET/POST | `requireAuth` (owner scoped) | `apiRateLimit` |
| DPDP Privacy | `/api/privacy/export`, `/api/privacy/delete-request`, `/api/privacy/cancel-deletion` | GET/POST | `requireAuth` (admin self-delete blocked) | `apiRateLimit` |
| Catalogue | `/api/catalogue`, `/api/catalogue/summary` | GET | Public | `apiRateLimit` |
| Service Studio | `/api/admin/catalogue` (PUT), `/draft` (GET/PUT/DELETE), `/publish` (POST), `/versions` (GET), `/versions/:versionId/restore` (POST), `/reset` (POST) | GET/PUT/POST/DELETE | `requireAuth`, `requireAdmin` | `apiRateLimit` |
| Applications | `/api/applications/preview`, `/mine`, `/:id/resubmit`, `/:id/messages`, `/:id/escalate`, `/:id/link-vault-file` | GET/POST | `requireAuth` (+ ownership policy) | `apiRateLimit` |
| Applications | `/api/applications`, `/api/applications/sync` | POST | `requireAuth` | `submitRateLimit` |
| Admin Ops | `/api/admin/applications`, `/audit`, `/tickets`, `/tickets/:id/status`, `/applications/:id/remarks`, `/applications/:id/internal-notes` | GET/POST | `requireAuth`, `requireStaffOrAdmin` | `apiRateLimit` |
| Admin Ops | `/api/admin/audit/event`, `/diagnostics/persistence`, `/partners`, `/partners/:userId/decision`, `/applications/:id/assign`, `/verify-payment`, `/pan-details`, `/status`, `/analytics`, `/commission-rate`, `/payouts/:id/settle`, `/broadcast` | GET/POST | `requireAuth`, `requireAdmin` | `apiRateLimit` |
| Partner Desk | `/api/partner/applications`, `/:id/status`, `/:id/remarks`, `/:id/internal-notes`, `/payouts` | GET/POST | `requireAuth`, `requirePartnerOrAdmin` (+ assigned check) | `apiRateLimit` |
| Notifications | `/api/notifications`, `/:id/read`, `/read-all` | GET/POST | `requireAuth` (scope filtered) | `apiRateLimit` |
| Tickets | `/api/tickets` (GET/POST) | GET/POST | `requireAuth` | `enquiryRateLimit` (POST) |
| Vault | `/api/vault/status`, `/files` (POST), `/files/:fileId` (GET/DELETE) | GET/POST/DELETE | `requireAuth` (+ owner/assigned partner) | `uploadRateLimit` (POST) |
| Payments | `/api/payments/config` | GET | Public (non-secret flags) | `apiRateLimit` |
| Payments | `/api/payments/create-order`, `/verify`, `/receipt/:orderId` | POST/GET | `requireAuth` | `paymentRateLimit` |
| Payments | `/api/payments/webhook` | POST | HMAC (`x-razorpay-signature`) on `rawBody` | `webhookRateLimit` |

---

## 11. Isolated Automated Audit Test Matrix (33 Tests Executed)

| Test ID | Group | Description | Result | Evidence |
|---|---|---|:---:|---|
| `AUTH-01` | Auth/RBAC | Unauthenticated `/api/admin/applications` denied | PASS | HTTP 401 |
| `AUTH-02` | Auth/RBAC | Admin claim rejects wrong bootstrap token | PASS | HTTP 403 |
| `AUTH-03` | Auth/RBAC | Admin claim succeeds with valid token | PASS | HTTP 201 |
| `AUTH-04` | Auth/RBAC | Duplicate admin claim permanently locked | PASS | HTTP 403 |
| `RBAC-01` | Auth/RBAC | Admin approves partner applicant | PASS | HTTP 200, `role=partner` |
| `RBAC-02` | Auth/RBAC | Staff least-privilege enforced | PASS | readApps=200, catalogue/partners/broadcast=403 |
| `RBAC-03` | Auth/RBAC | Unassigned partner blocked from updating case | PASS | HTTP 403 |
| `RBAC-04` | Auth/RBAC | Assigned partner blocked from forbidden status (`Refunded`) | PASS | HTTP 403 |
| `RBAC-05` | Auth/RBAC | Cross-customer resubmit & escalate denied | PASS | resub=403, escalate=403 |
| `CAT-01` | Catalogue | All 31 active services / 157 options submit w/ server fee + snapshot | PASS | 157/157 passed, `dup=0`, tamper ignored |
| `SEC-01` | Security | Deeply nested forbidden key (`otp`) check in `serviceDetails` | PASS | `nestedOtpLeaked=false` (depth 3 dropped) |
| `CTR-01` | Contract | `assignApplicationHandler` UI payload assigns `partnerUserId` | **FAIL** | HTTP 200, `assignedPartnerUserId=undefined` |
| `CTR-02` | Contract | `verifyApplicationPayment` UI payload (`'verified'`) accepted | **FAIL** | HTTP 400 `"Explicit admin confirmation required."` |
| `CTR-03` | Contract | `updateWorkflowStatus` UI payload preserves `remark` & `panAckNumber` | **FAIL** | Generic timeline message; `panAckNumber=undefined` |
| `CTR-04` | Contract | `resubmitApplicationDocument` UI payload preserves `docLabel` & `vaultFileId` | **FAIL** | `label="Updated Document"`, `vaultFileId=undefined` |
| `CTR-05` | Contract | `fetchPartnerPayouts` response matches UI keys | **FAIL** | Returns `settledTotal/pendingTotal`, UI expects `totalEarned/settledAmount/pendingAmount` |
| `CTR-06` | Contract | `fetchAdminTickets` response includes `counts` | **FAIL** | Returns `[tickets]` only |
| `CTR-07` | Contract | `sendAdminBroadcast` returns `notification` & isolates `'customer'` | **FAIL** | Returns `[notificationId]`; `partnerSawCitizenBroadcast=true` |
| `CTR-08` | Contract | `settlePartnerPayout` honors requested `payoutStatus` (`'on_hold'`) | **FAIL** | `requested=on_hold, actual=settled` |
| `VAULT-01` | Vault | Valid PDF encrypted at rest & traversal sanitized | PASS | HTTP 201, `fileName="._._etc_passwd.pdf"`, `plaintextOnDisk=false` |
| `VAULT-02` | Vault | MIME-spoofed payload rejected by magic-byte check | PASS | HTTP 400 |
| `VAULT-03` | Vault | Oversized (>5 MB) upload rejected | PASS | HTTP 400 |
| `VAULT-04` | Vault | Vault RBAC: owner/assigned-partner allowed, others 403 | PASS | custB=403, partnerQ=403, partnerP=200 |
| `PAY-01` | Payments | Verify cross-user 403, bad HMAC 400, valid 200, replay idempotent | PASS | cross=403, badSig=400, valid=200, `replayDup=true` |
| `PAY-02` | Payments | Webhook bad HMAC 401, mismatch 400, valid 200, duplicate idempotent | PASS | badSig=401, mismatch=400, valid=200, `dup=true` |
| `PAY-03` | Payments | Live Razorpay key blocked in dev mode | PASS | `liveBlocked=true`, order HTTP 403 |
| `STUDIO-01` | Studio | Draft isolated, publish bumps version, old snapshot immutable | PASS | draft=200, `hasDraft=true`, `oldSnapFee=199` |
| `STUDIO-02` | Studio | Negative `serviceFee` rejected by catalogue validator | **FAIL** | HTTP 200 (accepted negative fee) |
| `PERS-01` | Persistence | Local journal persisted with `schemaVersion: 2` & `integritySha256` | PASS | Keys: `schemaVersion`, `savedAtIso`, `integritySha256`, `state` |
| `DPDP-01` | Privacy | Export works & deletion request marks account | PASS | export=200, deleteReq=200, `status=deletion_requested` |
| `SEC-02` | Security | Malformed JSON returns 400 cleanly | **FAIL** | HTTP 500 (`unhandled_api_error`) |
| `RES-01` | Resilience | 10 concurrent submissions produce unique IDs, zero loss | PASS | 10/10 unique created |
| `SEC-03` | Security | Auth rate limiter triggers HTTP 429 | PASS | 429 received |

---

## 12. Domain-Specific Audit Summaries

### 12.1 Authentication & Account Lifecycle
- Firebase ID token verification uses `firebase-admin/auth` against Google public keys; roles come strictly from verified custom claims or server role records keyed by UID.
- Password hashing uses `crypto.scryptSync` with 16-byte random salt and `timingSafeEqual`.
- Session tokens are 32-byte base64url strings stored as SHA-256 hashes in scoped HttpOnly cookies.
- Gaps: Express accounts lack Forgot Password; Partner login supports Express only with no reset; `isFirebaseAdmin` hardcoded `false`.

### 12.2 Authorization & Multi-Tenant Isolation
- Centralized `ROLE_PERMISSIONS` matrix enforces least-privilege `staff` access cleanly.
- Cross-customer and cross-partner isolation verified via `RBAC-03..05` and `VAULT-04`.
- Only leak found: `audience: 'customer'` broadcast reaches partners (`CTR-07`).

### 12.3 Payments & Razorpay Integration
- Backend implementation is solid (`PAY-01..03`): server-derived paise totals, HMAC-SHA256 verification, raw-body webhook validation, idempotent replay handling, live-key blocking in dev.
- Critical gap: **Frontend never invokes `createRazorpayOrder` or `verifyRazorpayPayment`**. Live `/api/payments/config` confirms `configured: false, mode: "test"`. Webhook does not yet advance `app.status` or emit customer notifications (`PAY-WH-01`).

### 12.4 Document Vault & Smart Vault
- Backend encrypts PDF/JPEG/PNG with AES-256-GCM, checks magic bytes, limits size to 5 MB, and enforces RBAC.
- Gaps: Silent upload failure fallbacks in UI (`VAULT-05`), ephemeral key fallback risk (`VAULT-06`), plaintext `rawPreviewValue` in local state/`localStorage` (`VAULT-07`), stale copy referencing "server memory".

### 12.5 Firestore & Storage Rules
- `npx eslint firestore.rules` passes syntax checks, but **schema drift (`RULES-01`)** and **named-DB path mismatch in `storage.rules` (`RULES-02`)** block clean cloud cutover.
- `firestore.rules:473-489` permits owner writes to `security/lock` (`MPIN-01`).

### 12.6 Service Studio & Dynamic Workflow
- End-to-end draft isolation, publishing, versioning, and historical snapshot immutability verified (`STUDIO-01`).
- Gaps: Dual editor bypass (`AdminWorkflowManager.tsx:156`), missing negative fee/schema validation (`STUDIO-02`), and Case Inspector key mismatch (`UI-SNAP-01`).

### 12.7 Customer Experience & Scroll/Carousel
- Scroll-to-top reset enforced across screens and form steps; horizontal live-request carousel implemented; all-services overview → Apply → options flow implemented.
- Customer-facing friction: `DevPhaseDrawer` exposed in non-dev builds; "Use Sample Scan" button visible in document re-upload; silent upload failures; no customer Razorpay checkout UI.

### 12.8 Security Headers, CORS & Input Validation
- Live headers on `GET /api/health`: `X-Powered-By: Express`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
- CORS properly omits `Access-Control-Allow-Origin` for `https://evil.example.com`.
- Missing: CSP, HSTS, `Permissions-Policy`, `app.disable('x-powered-by')`.
- Malformed JSON returns 500 (`SEC-02`).

### 12.9 PWA, Performance & Bundle Breakdown
| Asset | Raw Size | Gzip Size | Notes |
|---|---:|---:|---|
| `dist/assets/index-iKH2CQ_9.js` | 4,759,748 B (4.54 MiB) | 1,021,967 B (998 KiB) | **Oversized** — needs route splitting |
| `dist/assets/jspdf.es.min-DCK9cSwn.js` | 633,255 B (618 KiB) | 159,608 B (156 KiB) | Lazy-loaded (good) |
| `dist/assets/index.es-CXIV1JvX.js` | 340 KB | — | Secondary chunk |
| `dist/assets/html2canvas-Dc8GUPep.js` | 325 KB | — | PDF helper chunk |
| `dist/assets/index-DNv5vfNe.css` | 135,341 B (132 KiB) | 18,361 B (17.9 KiB) | Acceptable |
| `public/assets/aistudio/*` | ~1,004 KB | — | **Internal files exposed (HTTP 200) & JPGs precached in SW** |

`dist/manifest.webmanifest` is valid (`name`, `short_name`, `start_url`, `display: standalone`, `icons`, `purpose: maskable`, `shortcuts`). `dist/sw.js` correctly excludes `/api/` and `/admin` from SPA fallback.

### 12.10 DPDP / Indian Compliance Readiness
- Good: masking of mobile/ID/UPI refs, consent flag required on submission, privacy export endpoint, deletion request marker, CSV formula neutralization, PDF internal-note stripping.
- Remaining: automated deletion purge worker (`DPDP-02`), plaintext `rawPreviewValue` removal from localStorage (`VAULT-07`), customer-only broadcast isolation (`CTR-07`).

### 12.11 Backup, Recovery & Operations
- Local journal uses atomic write + `fsync` + `rename` + `schemaVersion: 2` + `integritySha256`.
- `/api/health` and `/api/ready` respond HTTP 200; `/api/admin/diagnostics/persistence` is admin-protected (401 unauth).
- Missing: scheduled encrypted offsite backup export/restore API, production fail-fast check for `VAULT_ENCRYPTION_KEY`, and error-tracking/alerting integration.

### 12.12 Supply Chain & Static Analysis
- `npx tsc --noEmit`: **PASS** (0 errors).
- `npx eslint firestore.rules`: **PASS** (0 errors).
- `npm audit --omit=dev`: **NOT RUNNABLE (`ENOLOCK`)** — workspace uses `bun.lock` with no `package-lock.json`.

---

## 13. Blocked / Not-Testable Items (Explicit Transparency)

1. **BLOCKED — Live `PERSISTENCE_BACKEND=firestore` & Firebase Storage IAM:** Starter Tier sandbox does not grant IAM permissions for Admin SDK Firestore/Storage writes.
2. **BLOCKED — Firebase Emulator Rules Suite:** `java` is not installed in this container, preventing automated execution of `firestore.rules` / `storage.rules` unit tests.
3. **BLOCKED — Live Razorpay Test-Mode Checkout:** `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` are unset on the running environment (and UI is unwired).
4. **NOT TESTABLE — Real Mobile PWA Install, Screen Readers & Visual Multi-Viewport QA:** Requires physical Android/iOS devices and interactive browser testing.
5. **NOT TESTABLE — Load / Stress & Cold-Start Latency:** Requires staging environment mirroring production Cloud Run/Firestore quotas.

---

## 14. Prioritized Stage 5 Remediation Roadmap

### P0 — Must Fix Before Any Beta / External Testing
1. **Fix all 8 API contract mismatches (`CTR-01` through `CTR-08`)** — single source of truth shared request/response DTOs between `src/utils/workflowApi.ts` and Express controllers; isolate `audience: 'customer'`; enforce payout status transition guards.
2. **Fix Case Inspector dynamic snapshot keys (`UI-SNAP-01`)** — read `basicInfo` / `requestMode` (with fallback to `fields` / `proceedMode`).
3. **Wire authoritative submission & Razorpay TEST Checkout (`PAY-UI-01`, `PAY-WH-01`)** — submit through `POST /api/applications` (no client-side `sandbox_confirmed`), pass `serviceOption` + `applicationId` to `createRazorpayOrder`, unify webhook/verify status update helper.
4. **Sync `firestore.rules` & `storage.rules` (`RULES-01`, `RULES-02`, `MPIN-01`)** — add Stage 3.1 fields/collections, fix named Firestore DB path in `storage.rules`, secure `security/lock`.
5. **Remove exposed internal assets & gate dev UI (`ASSET-01`, `DEV-01`)** — delete/move `public/assets/aistudio/`, gate `DevPhaseDrawer` and "Use Sample Scan" behind `import.meta.env.DEV`, set `devOptions.enabled: false` in production builds.

### P1 — Hardening & Reliability
6. **Input & error hardening (`SEC-02`, `STUDIO-02`, `HDR-01`)** — return HTTP 400 on malformed JSON, validate catalogue fees/IDs/schemas, disable `X-Powered-By`, add HSTS/CSP/`Permissions-Policy`.
7. **Vault reliability & crypto fail-fast (`VAULT-05`, `VAULT-06`, `VAULT-07`)** — surface upload errors (no silent local-only cards), require persistent `VAULT_ENCRYPTION_KEY` in production, stop persisting `rawPreviewValue` in `localStorage`, update stale copy.
8. **Unify catalogue editor (`CAT-DUP-01`) & server IDs (`ID-01`)** — route `AdminWorkflowManager` edits through draft/publish API; generate collision-checked IDs server-side.
9. **Performance / bundle splitting (`BUNDLE-01`, `PWA-DUP-01`)** — lazy-load Admin Console, Service Studio, Partner Desk, and split `dist/assets/index-*.js` well below 500 KB gzip; deduplicate SW precache entries.

### P2 — Production Launch & Compliance
10. **Password reset & auth parity (`AUTH-05`)**, **DPDP automated purge worker (`DPDP-02`)**, **CI lockfile/vulnerability scanning (`SUPPLY-01`)**, **scheduled encrypted backup export/restore**, and **full staging verification** with live Firestore/Storage, Firebase Emulator Suite, Razorpay TEST mode, and real-device PWA testing.

---

## 15. Final Sign-Off Note

Zero existing application source files, security rules, dependencies, or operational journals were modified during Stage 4. This report (`audit-stage4/STAGE4_AUDIT_REPORT.md`) is the sole artifact produced. Recommended next step: **Stage 5 — Targeted P0/P1 Remediation & Contract-Test Automation**, followed by staging cutover testing once Cloud Firestore/Storage IAM and Razorpay TEST credentials are provisioned.
