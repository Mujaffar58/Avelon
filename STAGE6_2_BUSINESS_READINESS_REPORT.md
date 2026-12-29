# AVELON — Stage 6.2 Business Readiness Report

## 1. Operational Readiness (Zero Manual Firestore Editing Required)
An operator can manage day-to-day business operations entirely through the AVELON UI and API without touching Firestore manually:
- **Catalogue & Pricing:** Admin Catalogue Studio supports drafting, saving, discarding, publishing, version history, restoring, and resetting across all **31 categories, 31 services, and 157 active options**.
- **Customer Intake & Fees:** Supports both **Pay Now** and **Consult First** on all 31 services, plus **9 ₹0 assistance options** that cleanly bypass online payment orders.
- **Manual Payment Verification:** UPI reference verification queue works in Admin Queue alongside Razorpay **TEST-mode** order/verify/webhook flows.
- **Partner Lifecycle:** Partner signup (`partner_pending`) → explicit Admin approve/reject decision (`400` on invalid input) → assignment → fulfillment status updates → payout ledger & settlement (`not_applicable` for unsettled cancelled/rejected/refunded cases) → CSV export.
- **Customer Communication:** Private in-app case message threads, multi-message support tickets with internal staff notes, and explicit opt-in **manual WhatsApp Business (`Avelon Services`)** / phone follow-up with audited contact reveal and withdrawal. Zero WhatsApp API integration.
- **DPDP Compliance:** Explicit registration/request/follow-up consents, masked identifiers, JSON data export, and account deletion/cancel lifecycle.

## 2. External Blockers Preventing Live Production Launch
| Dependency | Status | Impact |
|---|---|---|
| Live Razorpay keys & webhook | Intentionally disabled (`rzp_test_` only) | Cannot accept real customer payments yet |
| `RESEND_API_KEY` / `EMAIL_FROM` | `BLOCKED` (unconfigured) | Password recovery & transactional emails cannot send externally |
| Firebase Auth `identitytoolkit.googleapis.com` | `BLOCKED` (disabled on Cloud project `1032735340555`) | Live cloud sign-in flows blocked until enabled |
| Live Cloud Firestore & Storage IAM verification | `BLOCKED` | Security rules verified via ESLint only; live IAM not tested |
| Firestore Emulator | `BLOCKED` (`NO_JAVA` in sandbox) | Contract driver + `local_journal` tested; emulator rules tests pending |
| `PATCH /api/auth/profile` backend endpoint | Partial (P2/P3 gap) | Profile edits persist locally / Firestore client sync, not via Express backend |

## 3. Recommended Pre-Pilot Checklist (Post-Stage 6.2)
1. Enable `identitytoolkit.googleapis.com` and run live Firestore/Storage IAM + Emulator checks in a Java-enabled CI environment.
2. Configure `RESEND_API_KEY` / `EMAIL_FROM` and test real password-recovery email delivery.
3. Add a global React `ErrorBoundary` and public support email / `Avelon Services` desk info inside `HelpCenterView.tsx` for logged-out visitors.
4. Execute an interactive mobile & desktop browser QA walkthrough before opening a controlled pilot.
