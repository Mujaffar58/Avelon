# AVELON — Stage 6.1 Remediation Report

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Scope:** Targeted Remediation for Outstanding Stage 6 Findings (8 Workstreams: A–H)  
**Date:** 2026-12-28  
**Preservation Guarantee:** All 31 service categories, 31 services, 157 active options, payment pricing rules, Razorpay TEST-mode webhook integrity, AES-256-GCM vault encryption, and prior Stage 3 / 3.1 / 4 / 5 / 5.1 / 5.2 / 5.2.1 / 6 features were preserved intact. No rebuild, redesign, WhatsApp API integration, live payment activation, or deployment occurred.

---

## Summary of Workstream Outcomes

| Workstream | Finding Addressed | Status | Key Changes |
| :--- | :--- | :--- | :--- |
| **A — Backend-Canonical Admin Queue** | Stale Firestore mirrors could overwrite backend operational fields or resurrect deleted applications | **PASS** | Hardened `mergeCanonicalApplications()` in `src/utils/applicationMerge.ts` with explicit `CANONICAL_BACKEND_WIN_FIELDS` and tombstone filtering (`deletedIds`). Added `isApplicationDeleted()` guard in `syncApplicationsBatch`. Wired `AdminQueueView.tsx` to use backend-canonical merging and display sync errors clearly. |
| **B — Approved Partner Assignment Integrity** | Static `INITIAL_PARTNERS` entries appeared inside the operational assignment dropdown | **PASS** | Removed `INITIAL_PARTNERS` import and all fallback options from `AdminQueueView.tsx`. Backend `/api/admin/applications` filters `approvedPartners` strictly to active, approved `partner` accounts. `/api/admin/applications/:id/assign` rejects pending, inactive, customer, admin, nonexistent, or arbitrary partner names, preserves `assignmentHistory`, and audit logs `app_assigned` / `app_unassigned`. Historical assignments render read-only as `(Historical)`. |
| **C — Secure Customer Contact Access & Consent** | Need privacy-safe manual WhatsApp Business follow-up under **"Avelon Services"** without API automation | **PASS** | Added separate unbundled optional opt-in consent (`contactFollowUpConsent`, `whatsapp_manual` / `phone_manual`) in `ServiceRequestPage.tsx` and grant/withdraw controls in `ApplicationsView.tsx`. Encrypted phone stored server-side ONLY on opt-in (`encryptedContactPhone`), strictly stripped from customer/team serializers. Added `POST /api/applications/:id/reveal-contact` (`Cache-Control: no-store`, RBAC for Admin or assigned active approved partner, purpose required, audited without logging phone digits). Ephemeral in-memory display in `CaseInspectorDrawer.tsx`. |
| **D — Account Deletion Lifecycle & Session Revocation** | `deletion_requested` accounts needed blocking across all auth paths and safe credential-verified cancellation | **PASS** | Blocked `deletion_requested` across password login, cookies, opaque Bearer tokens, and Firebase JWT auth (`403`). Requesting deletion moves state to `pending_retention` (30 days), revokes all server sessions, attempts best-effort Firebase refresh-token revocation (gracefully logs IAM dependency), returns a retention map, and keeps irreversible purge disabled (`irreversiblePurgeEnabled: false`). Cancellation (`POST /api/privacy/cancel-deletion`) requires fresh password or Firebase ID token verification — never a revoked session. |
| **E — Firestore Persistence Ordering & Cold-Start Optimization** | Sequential N+1 message reads and unsorted bounded slices risked cold-start latency and dropping newest events | **PASS** | Replaced sequential N+1 message thread hydration in `server/repositories/persistence.ts` with bounded concurrent `Promise.allSettled` batches (`MESSAGE_HYDRATION_CONCURRENCY = 10`) preserving chronological order and tolerating partial failures. Added `sortRecordsDescending()` and `paginateRecords({ limit, offset })` for notifications (`MAX_NOTIFICATIONS_HYDRATE = 200`) and audit logs (`MAX_AUDIT_LOGS_HYDRATE = 500`), exposed cold-start metrics inside `/api/admin/diagnostics/persistence`. |
| **F — Firestore Security-Rule & Schema Parity** | Parity reconciliation across newer Stage 6 / 6.1 collections and fields | **PASS (Static) / BLOCKED (Emulator)** | Updated `firestore.rules` with deny-all backend-only rules for `serverSessions`, `serverNotifications`, and `passwordResetTokens`; reconciled `applications` schema (`requestMode`, `standardBaseFee`, `selectedBaseFee`, `currency`, `feeCalculationVersion`, `calculatedAtIso`, `assignmentHistory`, `contactConsent`) while explicitly forbidding `encryptedContactPhone` from clients; expanded `tickets` statuses and added `tickets/{ticketId}/messages/{messageId}` protecting `visibility == 'internal'` strictly for Admin. `npx eslint firestore.rules` passed with 0 errors. Emulator tests remain **BLOCKED** (`java` not installed). |
| **G — Customer Password Recovery** | Backend Express accounts lacked a secure recovery path alongside Firebase Auth | **PASS (Logic) / BLOCKED (Live Email)** | Added `POST /api/auth/forgot-password` and `POST /api/auth/reset-password` with constant non-enumerating responses, rate limiting, SHA-256 hashed single-use expiring tokens (30 min TTL, never logged), prior session revocation on reset, and `deletion_requested` bypass protection. Wired `LoginScreen.tsx` to trigger Firebase `sendPasswordResetEmail` + backend recovery and provided a token-reset form. Live SMTP/email provider delivery is **BLOCKED** (`provider_not_configured`). |
| **H — Multi-Message Support Ticket Conversations** | Single-reply support tickets lacked threaded conversations, internal admin notes, and full lifecycle states | **PASS** | Extended existing `ServerSupportTicket` / `SupportTicket` model with `messages[]`, `assignedStaffId`/`assignedStaffName`, and 5 statuses (`Open`, `In Progress`, `Waiting for Customer`, `Resolved`, `Closed`). Added `POST /api/tickets/:id/messages`, `POST /api/admin/tickets/:id/messages` (supports `public` and `internal` visibility), and `POST /api/admin/tickets/:id/assign`. Internal notes are stripped from all customer responses and never generate customer notifications. Added idempotency key deduplication, `Closed` ticket reply blocking (`409`), and failure-safe notification dispatch. Updated `AdminSupportPanel.tsx` and `HelpCenterView.tsx`. |

---

## Verification Summary (Executed Commands)

- `npx tsx server/tests/stage6-1-remediation.test.ts` — **15/15 passed, 0 failed**
- `npx tsx server/tests/stage6-e2e-validation.test.ts` — **26/26 passed, 0 failed**
- `npx tsx server/tests/stage5-2-1-webhook-integrity.test.ts` — **10/10 passed, 0 failed**
- `npx tsx server/tests/stage5-2-payment-integrity.test.ts` — **7/7 passed, 0 failed**
- `npx tsx server/tests/stage5-1-integrity.test.ts` — **8/8 passed, 0 failed**
- `npx tsx server/tests/stage5-remediation.test.ts` — **15/15 passed, 0 failed**
- `npx tsx server/tests/stage3-security.test.ts` — **16/16 passed, 0 failed**
- `npx tsx server/tests/stage3-1-persistence.test.ts` — **10/10 contract driver passed (exit 0)**
- `npx eslint firestore.rules` — **0 errors**
- `compile_applet` (Vite + Express build) — **Succeeded**
- `lint_applet` (`tsc --noEmit`) — **0 errors**

---

## Readiness Verdicts

- **Internal Testing Readiness:** **READY** — All automated suites, build, TypeScript checks, and static Firestore rule checks pass.
- **Controlled Pilot Readiness:** **CONDITIONAL** — Requires enabling `identitytoolkit.googleapis.com` for Firebase refresh-token revocation, configuring an email provider (SMTP/Resend) for local account reset delivery, completing live Firestore/Storage verification, and manual browser QA across customer/partner/admin journeys.
- **Public Production Readiness:** **NOT READY (BLOCKED)** — Live Razorpay activation remains intentionally disabled, Firebase Emulator verification is blocked by missing Java in this container, live Firestore/Storage/email integrations are unverified end-to-end, and irreversible DPDP purge requires legal/business sign-off.
