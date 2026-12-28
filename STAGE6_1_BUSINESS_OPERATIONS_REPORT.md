# AVELON — Stage 6.1 Business Operations Report

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Scope:** Operational Readiness, Manual Customer Follow-Up, Partner Governance & Support Desk  
**Date:** 2026-12-28

---

## 1. Preserved Business Catalogue & Commercial Rules

- **Service Catalogue:** 31 categories, 31 services, and 157 active options preserved unchanged (confirmed by `stage6-e2e-validation.test.ts` 26/26).
- **Payment Modes:** All 31 services retain both **Pay Now** and **Consult First** (₹0 consultation default) with authoritative server-side fee calculation and GST strictly on Avelon service fees.
- **Payment Provider:** Razorpay remains strictly in **TEST mode** with HMAC-SHA256 signature verification and hardened webhook validation.

---

## 2. Admin & Partner Operational Improvements

- **Single Source of Truth in Admin Queue:** Admin staff now always see authoritative backend values for status, payment verification, fees, assigned partner, payout status, and official reference numbers. Stale cloud mirrors cannot roll back completed or verified work, and deleted records cannot reappear.
- **Verified Partner Routing Only:** The static dummy partner list (`INITIAL_PARTNERS`) has been removed from operational assignment. Admins can assign applications strictly to **active, Admin-approved Partner accounts**, **Internal Ops**, or **Unassigned**, with a clear empty state when no approved partners exist. Every assign, unassign, and reassign writes an immutable `assignmentHistory` entry and audit event. Historical assignments remain visibly preserved even if a partner is later deactivated.

---

## 3. Manual Follow-Up Desk ("Avelon Services")

- Customers choose explicitly — via an **unchecked, unbundled optional checkbox** — whether they want manual follow-up from **"Avelon Services"** over WhatsApp Business (manual) or phone call.
- Customers may grant or withdraw this consent anytime inside **My Applications**. Withdrawing consent immediately deletes the encrypted phone number from the server.
- Only Admins and the assigned active approved Partner can click **Reveal Contact** inside the case inspector, supplying a documented reason. Phone numbers are never stored in browser storage, URLs, or audit logs, and no automated WhatsApp API messaging is enabled.

---

## 4. Support Desk Upgrades

- **Full Threaded Conversations:** Customers and support staff now exchange multi-message replies inside the existing Support Ticket queue (`HelpCenterView` ↔ `AdminSupportPanel`).
- **Clear Operational States:** Tickets support `Open`, `In Progress`, `Waiting for Customer`, `Resolved`, and `Closed`. Customer replies on `Waiting for Customer` tickets automatically return the ticket to `In Progress`; `Closed` tickets reject further replies and direct the customer to open a new request.
- **Private Internal Notes:** Admins and staff can coordinate via internal notes hidden strictly from customers and excluded from customer notifications.

---

## 5. Readiness Verdicts & Required Pre-Launch Actions

- **Internal Testing:** **READY**
- **Controlled Pilot:** **CONDITIONAL** — Before onboarding real pilot customers:
  1. Enable `identitytoolkit.googleapis.com` in Google Cloud project `1032735340555` for Firebase refresh-token revocation.
  2. Configure an outbound email provider (SMTP or Resend) for local-account password reset delivery.
  3. Approve at least one real Partner account (or route cases through **Internal Ops**).
  4. Complete manual browser QA on mobile and desktop across customer, partner, and admin flows.
- **Public Production:** **NOT READY (BLOCKED)** — Pending live Firestore/Storage verification, Firebase Emulator verification (Java required), live Razorpay KYC/keys activation (when approved), legal sign-off on irreversible DPDP purge retention periods, and the controlled pilot gates above.
