# AVELON — Stage 6.3 Customer Journey Report

**Stage:** 6.3  
**Catalogue Baseline:** 31 active categories / 31 active services / 157 active options (verified intact)

---

## 1. End-to-End Journeys Assessed

| Journey | Entry / API / Component | Status | Evidence / Classification |
|---|---|---|---|
| **First-time discovery & catalogue browsing** | `GET /api/catalogue`, `src/data/newCatalogue.ts`, `ServiceRequestPage.tsx` | **PASS** | Runtime verified (`31/31/157`) in `stage6-3-business-ops.test.ts` & `stage6-2-validation.test.ts` |
| **Account registration & sign-in** | `POST /api/auth/register`, `POST /api/auth/login`, scoped HttpOnly cookies & Bearer auth | **PASS** | Runtime verified across 18 suites (`local_journal`) |
| **Account switch & profile isolation** | `src/App.tsx`, `src/utils/profileState.ts`, `src/components/ProfileView.tsx` | **PASS** | Runtime verified (Stage 6.2.1.1 & 6.2.1.1.1 suites — 8/8 scenarios A–H) |
| **Pay Now service submission** | `POST /api/applications` (`requestMode: 'pay_now'`), server fee authority & immutable `serviceConfigSnapshot` | **PASS** | Runtime verified (`stage6-3-business-ops.test.ts`, `stage6-e2e-validation.test.ts`) |
| **Consult First service submission** | `POST /api/applications` (`requestMode: 'consult_first'`, `₹0` callback or pending fee) | **PASS** | Runtime verified (`stage6-3-business-ops.test.ts`, `stage6-2-validation.test.ts`) |
| **Duplicate submit protection** | Explicit `applicationId` idempotency in `submitApplication()` | **PASS** | Runtime verified (`stage6-2-validation.test.ts`) |
| **Document upload, link & resubmission** | `POST /api/vault/files`, `POST /api/applications/:id/link-vault-file`, `POST /api/applications/:id/resubmit` | **PASS** | Runtime verified (magic-byte check, MIME normalization, terminal-status lock, `vault_file_accessed` audit) |
| **Refund visibility & customer update** | `refund.processed` webhook → `boundApp.paymentStatus = 'refund_completed'` + timeline + notification | **PASS** (Fixed in Stage 6.3 **FIN-01**) | Runtime verified (`stage6-3-business-ops.test.ts`) |
| **Manual follow-up consent & withdrawal** | `POST /api/applications/:id/contact-consent` (owner-only, encrypted phone dropped on withdrawal) | **PASS** | Runtime verified (`stage6-1-1`, `stage6-1-2`, `stage6-2`) |
| **Support config & private ticket thread** | `GET /api/support/config`, `POST /api/tickets`, `POST /api/tickets/:id/messages` | **PASS** | Runtime verified (`whatsappMode: 'manual_desk'`, no fabricated email/phone, internal notes hidden) |
| **Live checkout & transactional email delivery** | Razorpay live mode, `RESEND_API_KEY` password reset email | **BLOCKED** | Intentionally disabled / unconfigured in sandbox |

---

## 2. Customer Trust & Clarity Findings

- **F-CUST-01 (Low, Source Audit, Fixed: N):** `GET /api/support/config` accurately returns `null` for unconfigured `PUBLIC_SUPPORT_EMAIL` and `PUBLIC_SUPPORT_PHONE` instead of fabricating placeholder contact details. Before a public pilot, operators MUST configure real verified business contact variables so `HelpCenterView` renders live email/phone links.
- **F-CUST-02 (Medium, Source Audit, Fixed: N):** Customers currently have no self-service payment history / refund initiation screen beyond per-application status badges and verified receipt downloads (`getVerifiedReceipt`). Partial refunds keep the transaction verified with reconciliation notes pending manual finance follow-up.
- **F-CUST-03 (Low, Runtime Verified, Fixed: Y via FIN-01):** Previously, a customer whose Razorpay payment was fully refunded continued seeing `paymentStatus: 'verified'` on the application card with no refund notification or timeline update. Now resolved by `FIN-01`.

---

## 3. Manual WhatsApp Business Desk Preservation

Verified across `server/config/env.ts`, `src/components/HelpCenterView.tsx`, and `src/components/ServiceRequestPage.tsx`:
- `whatsappMode` is strictly `'manual_desk'`.
- Desk display name is **`Avelon Services`**.
- Zero automated WhatsApp Business API, webhook, or outbound messaging integrations (`api.whatsapp.com`, `graph.facebook.com`, `wa.me` automation) exist in the codebase.
