# AVELON — Stage 6.2 Application Inventory Report

**Stage:** 6.2 — Complete Application Functional, Business Workflow & Customer-Journey Validation  
**Baseline:** Stage 6.1.2.1.2 (`CONDITIONALLY ACCEPTED`)  
**Stack:** React 19 + TypeScript + Vite + Tailwind CSS | Express + TypeScript backend | Firebase Auth, Firestore (named DB `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`), Firebase Storage | Local encrypted journal fallback (`local_journal`) | PWA (`vite-plugin-pwa`)

## 1. Frontend Screen & Navigation Inventory (`src/App.tsx`)

| Screen ID (`AppScreen`) | Component | Access Scope | Status |
|---|---|---|---|
| `home` | `HomeView.tsx` | Public / Customer | Verified in source |
| `services` | `ServicesCatalogView.tsx` | Public / Customer | Verified in source |
| `apply` | `ServiceRequestPage.tsx` | Auth required (`AuthRequiredGate`) | Verified in source |
| `applications` | `ApplicationsView.tsx` | Auth required (`AuthRequiredGate`) | Verified in source |
| `profile` | `ProfileView.tsx` | Auth required (+ guest language/help card) | Verified in source |
| `help` | `HelpCenterView.tsx` | Public FAQ + auth-gated ticket submission | Verified in source |
| `onboarding` | `OnboardingScreen.tsx` | Public | Verified in source |
| `login` | `LoginScreen.tsx` | Public (customer / partner modes) | Verified in source |
| `partner` | `PartnerDeskView.tsx` (lazy) | Approved Partner or Admin (`AuthRequiredGate`) | Verified in source |
| `admin` | `AdminPortalGate.tsx` → `AdminQueueView.tsx` (lazy) | Isolated Admin session | Verified in source |
| `colors` | `ColorStudioView.tsx` (lazy) | Preview/theme studio | Verified in source |

### Global Overlays & Infrastructure Components
- `FloatingDock.tsx`, `NotificationsCenter.tsx`, `OfflineIndicator.tsx`, `MpinLockOverlay.tsx`, `FirstTimeSecuritySetupModal.tsx`, `PrintableReceiptModal.tsx`, `AvelonSplash` / `AvelonShimmerLoader`, `DevPhaseDrawer.tsx` (dev-only via `import.meta.env.DEV`).
- `AdminQueueView.tsx` tabs: `queue`, `catalogue` (lazy `AdminCatalogueManager`), `workflows` (lazy `AdminWorkflowManager`), `analytics` (**newly lazy-loaded `AdminAnalyticsPanel` in Stage 6.2**), `support` (`AdminSupportPanel`), `partners`, `audit`.

### Dead / Unused / Stub Audit
- `src/components/DesignStudioPicker.tsx`: **0 imports across `src/`** (retained untouched; candidate for cleanup only with explicit user approval).
- Empty `onClick`/`onChange` handlers, `window.alert`/`confirm`/`prompt`, `TODO`/`FIXME`/`PLACEHOLDER`, and mock/demo arrays in `src/components/`, `src/services/`, `src/utils/`, `src/context/`: **0 matches found**.
- Missing global React `ErrorBoundary` in `src/main.tsx` / `src/App.tsx`: documented as P3 follow-up.

## 2. Backend API Inventory (`server/routes/index.ts`)

| Domain | Endpoints | Auth / Role Middleware |
|---|---|---|
| Health & Readiness | `GET /api/health`, `GET /api/ready` | Public (non-sensitive status) |
| Auth & Admin | `GET /auth/admin/status`, `POST /auth/admin/claim`, `POST /auth/admin/passcode-login`, `POST /auth/register`, `POST /auth/partner-apply`, `POST /auth/login`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/mpin/setup`, `POST /auth/mpin/verify` | Rate-limited; `requireAuth` on session/MPIN routes |
| Sessions & Privacy | `GET /sessions`, `POST /sessions/:id/revoke`, `POST /sessions/revoke-others`, `GET /privacy/export`, `POST /privacy/delete-request`, `POST /privacy/cancel-deletion` | `requireAuth` (except token-verified `cancel-deletion`) |
| Catalogue | `GET /catalogue`, `GET /catalogue/summary`, `PUT /admin/catalogue`, `GET/PUT/DELETE /admin/catalogue/draft`, `POST /admin/catalogue/publish`, `GET /admin/catalogue/versions`, `POST /admin/catalogue/versions/:versionId/restore`, `POST /admin/catalogue/reset` | Public read; `requireAuth + requireAdmin` on admin routes |
| Applications | `GET /applications/preview`, `POST /applications`, `POST /applications/sync`, `GET /applications/mine`, `POST /applications/:id/resubmit`, `GET/POST /applications/:id/messages`, `POST /applications/:id/escalate`, `POST /applications/:id/contact-consent`, `POST /applications/:id/reveal-contact`, `POST /applications/:id/link-vault-file` | `requireAuth` (+ `requirePartnerOrAdmin` on `reveal-contact`) |
| Admin Ops | `GET /admin/audit`, `POST /admin/audit/event`, `GET /admin/diagnostics/persistence`, `POST /admin/users/:userId/force-logout`, `GET /admin/partners`, `POST /admin/partners/:userId/decision`, `GET /admin/applications`, `POST /admin/applications/:id/{assign,verify-payment,pan-details,status,remarks,internal-notes}`, `GET /admin/analytics`, `POST /admin/commission-rate`, `POST /admin/payouts/:id/settle`, `GET /admin/tickets`, `POST /admin/tickets/:id/{status,messages,assign}`, `POST /admin/broadcast` | `requireStaffOrAdmin` on review/read/support routes; `requireAdmin` on privileged mutations |
| Partner Desk | `GET /partner/applications`, `POST /partner/applications/:id/{status,remarks,internal-notes}`, `GET /partner/payouts` | `requireAuth + requirePartnerOrAdmin` |
| Notifications & Tickets | `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `GET/POST /tickets`, `POST /tickets/:id/messages` | `requireAuth` (+ `enquiryRateLimit`) |
| Encrypted Vault | `GET /vault/status`, `POST /vault/files`, `GET /vault/files/:fileId`, `DELETE /vault/files/:fileId` | `requireAuth` (+ `uploadRateLimit`) |
| Payments (TEST mode) | `GET /payments/config`, `POST /payments/create-order`, `POST /payments/verify`, `POST /payments/webhook`, `GET /payments/receipt/:orderId` | `requireAuth` on order/verify/receipt; HMAC-verified webhook |

Note: No `PATCH /api/auth/profile` backend endpoint exists; profile edits persist locally / to Firestore (when signed in with verified Firebase Auth). Documented as partial backend parity.

## 3. Data Layer & Storage Inventory
- **16 top-level Firestore collections:** `accountRestrictions`, `applications`, `auditLogs`, `catalogue`, `catalogueDrafts`, `catalogueVersions`, `deletionTombstones`, `passwordResetTokens`, `payments`, `serverNotifications`, `serverSessions`, `systemConfig`, `tickets`, `users`, `vaultMeta`, `webhookEvents`.
- **2 subcollections:** `applications/{id}/messages`, `tickets/{id}/internalNotes`.
- **Storage rules (`storage.rules`):** Default deny; `/encrypted-vault/**` server-only (Admin SDK); `/users/{userId}/vault/{fileName}` & `/applications/{appId}/documents/{userId}/{fileName}` capped at 5 MB, strictly `application/pdf`, `image/jpeg`, `image/png`.
- **Service Catalogue (`getActiveCatalogue()`):** **31 active categories, 31 active services, 157 active options**, 0 duplicates, 0 orphan category mappings, 0 missing descriptions/turnaround/instructions, 31/31 `payNowEnabled` & `consultFirstEnabled`, **9 zero-fee options**.
