# AVELON — Stage 6.3.1 Partner Operations Report

- **Base Commit Reference**: `2e44dc5bbee0325a346ff6922954ab4a128fa711` (`NO_DOT_GIT` inside build container)
- **Scope**: `OPS-02` (Complete partner suspension/reactivation lifecycle and assignment restrictions)

---

## OPS-02 — Partner Lifecycle Management

- **Severity**: HIGH
- **Root Cause**: `decidePartnerApplicant()` in `server/services/authService.ts` and `handleAdminPartnerDecision()` in `server/controllers/adminController.ts` previously supported only `'approve' | 'reject'`, with no formal `'activate'`, `'suspend'`, or `'reactivate'` transitions, no session revocation upon suspension, and no explicit auditable policy for open assignments held by a suspended partner.
- **Implementation**:
  - Extended `PartnerDetails` in `server/types/index.ts` with `'suspended'` status, `suspendedAt?`, `suspendedReason?`, `reactivatedAt?`, and append-only `lifecycleHistory?: PartnerLifecycleEntry[]`.
  - Added audit actions: `partner_activated`, `partner_suspended`, `partner_reactivated`.
  - Updated `decidePartnerApplicant()` (`server/services/authService.ts`) and `handleAdminPartnerDecision()` (`server/controllers/adminController.ts`):
    - Enforces explicit lifecycle transition validation (`suspend` only from `approved`, `reactivate` only from `suspended`, `activate` from `pending`/`suspended`, `reject` disallowed directly on `approved`).
    - On **`suspend`**:
      - Preserves `role = 'partner'` so historical attribution and payout history remain intact, while setting `partnerDetails.status = 'suspended'`.
      - Immediately increments `authSecurityVersion`, sets `authRevokedBeforeMs`, and revokes all active partner sessions.
      - Identifies all open (non-terminal) assignments (`openAssignmentIds`).
      - If admin specifies `reassignTo: 'Unassigned' | 'Internal Ops'`, reassigns them audibly with `assignmentHistory` and public timeline entries (preserving settled payouts).
      - Otherwise flags `assignmentPolicy: 'admin_reassignment_required'`.
    - On **`reactivate`**:
      - Restores `partnerDetails.status = 'approved'`, records `reactivatedAt`, clears `suspendedReason`, and logs `partner_reactivated` while preserving full `lifecycleHistory`.
  - Updated `requirePartnerOrAdmin` (`server/middleware/auth.ts`) and policy helpers (`server/middleware/authorization.ts`) so suspended partners receive HTTP `403` on all partner routes, assigned application mutations, message threads, and linked vault files.
  - Existing assignment guard in `handleAdminAssignApplication()` continues blocking suspended partners (`partner.partnerDetails?.status !== 'approved'` -> HTTP `400`).
- **Test Evidence (Executed)**:
  - `server/tests/stage6-3-1-remediation.test.ts` — `[OPS-02] Partner suspend revokes access/sessions, blocks assignments, handles open cases & reactivates cleanly`: **PASS**
    - Verified open assignment listed in `openAssignmentIds` with `assignmentPolicy === 'admin_reassignment_required'`.
    - Verified active session immediately revoked (`401`).
    - Verified re-login while suspended blocked (`403`) on `/api/partner/applications`, `/api/partner/applications/:id/status`, and `/api/partner/payouts`.
    - Verified new case assignment to suspended partner blocked (`400`).
    - Verified reactivation restores Partner Desk access and preserves `lifecycleHistory`.
    - Verified suspend with `reassignTo: 'Internal Ops'` audibly reassigns the open case and clears `assignedPartnerUserId`.
  - `server/tests/stage6-3-business-ops.test.ts` — partner approval gating: **PASS**.
- **Remaining Limitations**: Reactivation keeps previously unassigned/reassigned historical cases with their new owner (does not automatically pull them back). Previously held cases that were never reassigned remain attributed to the partner unless admin explicitly reassigns them during or after suspension.
