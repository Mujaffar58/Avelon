# AVELON — Stage 6.2 Admin & Partner Operations Report

**Personas Evaluated:** Administrator, approved service partner, AVELON operations employee (`staff`).  
**Verification Method:** Inspection of `AdminQueueView.tsx`, `PartnerDeskView.tsx`, `adminController.ts`, `adminOpsService.ts`, `authService.ts`, `formatting.ts`, `vaultController.ts`, `applicationController.ts` + automated tests (`stage6-2-validation.test.ts` + existing Stage 5/6 suites).

## 1. Admin Operations Verification

| Workflow | Behavior | Stage 6.2 Finding / Action |
|---|---|---|
| Isolated Admin Portal | Uses `?portal=admin` / `#admin` / `/admin` and strictly checks the isolated admin cookie; never adopts customer/Google tokens. | Verified |
| Partner Approval Queue | `POST /api/admin/partners/:userId/decision` calls `decidePartnerApplicant()`. | **FIXED (P2):** Previously silently rejected applicants when `decision` was missing or mistyped. Now strictly requires `'approve'` or `'reject'` and returns HTTP `400` otherwise. |
| Application Queue & Assignment | Admin assigns approved partners (`assignedPartnerUserId`), updates statuses, adds public remarks / internal notes, and records audit events. | Verified (Stage 6 & 6.2 suites) |
| Manual Payment Verification | Admin verifies UPI references manually; blocked on Razorpay-bound and terminal cases (Stage 6 guard preserved). | Verified (Stage 6 suite) |
| Contact Reveal (`Avelon Services` Manual Desk) | `POST /api/applications/:id/reveal-contact` decrypts the revealable phone ONLY when `contactConsent.granted === true`, logs `contact_revealed` audit event, and denies with `403` + `contact_reveal_denied` after withdrawal. Zero WhatsApp API integration exists. | Verified (`stage6-2-validation.test.ts`) |
| Analytics & Commission Ledger | `GET /api/admin/analytics` and `POST /api/admin/commission-rate` (10%–90%). | **FIXED (P2):** `buildPayoutRow()` now zeroes `partnerShare` and sets `payoutStatus: 'not_applicable'` for non-settled `Cancelled`, `Rejected`, and `Refunded` applications so analytics and pending payouts are never inflated. |
| Catalogue Studio | Draft/save/discard/publish/version/restore/reset with 31/31/157 default baseline preserved. | Verified (Stage 3.1 & Stage 6 suites) |
| Support Ticket Operations | Staff/Admin list, assign, update status, reply publicly, or add private internal notes (`visibility: 'internal'`). | Verified (customer never sees internal notes) |
| Persistence Diagnostics | `GET /api/admin/diagnostics/persistence` exposes `journalState`, `sentinelVerified`, `recoveryHint`, and collection counts (admin-only). | Verified (Stage 6.1.2.1.2 suite) |

## 2. Partner Operations Verification
- **Role Gate:** Pending partners (`partner_pending`) are blocked from Partner Desk and redirected/logged out until explicitly approved by Admin.
- **Task Isolation:** Partners see ONLY their assigned applications (`assignedPartnerUserId`), cannot access Admin endpoints (`403` on `/api/admin/partners`), and cannot access another partner's cases.
- **Payout Ledger (`GET /api/partner/payouts`):** Verified that cancelled/rejected/refunded unsettled cases show `partnerShare: 0`, `payoutStatus: 'not_applicable'`, and contribute `₹0` to `pendingAmount`. Historical `'settled'` records remain intact.
- **CSV Export:** Works cleanly via `downloadCsvReport()` in both `PartnerDeskView.tsx` and `AdminQueueView.tsx`.

## 3. Operations Employee (`staff`) Boundaries
- Staff may access review/read/ticket-support routes (`requireStaffOrAdmin`: `/admin/audit`, `/admin/applications`, `/admin/applications/:id/{remarks,internal-notes}`, `/admin/tickets/**`).
- Staff are blocked from destructive/financial/partner-approval routes (`requireAdmin`: `/admin/partners/**`, `/admin/analytics`, `/admin/commission-rate`, `/admin/payouts/:id/settle`, `/admin/catalogue/**`, `/admin/users/:userId/force-logout`, `/admin/broadcast`).

## 4. Known Operational Notes
- Manual WhatsApp Business follow-up requires human staff action via `Avelon Services` after audited contact reveal — by explicit business requirement, no WhatsApp API/automation exists.
- `AdminAnalyticsPanel` is now lazy-loaded inside `AdminQueueView.tsx`, improving Admin Queue initial load time.
