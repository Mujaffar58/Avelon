# AVELON Stage 6.3.1.1 — Atomic UTR Uniqueness & Manual Verification Integrity Report

**Base commit**: `109149e5859df9715fa60ea0597ee11b795b9e5a`  
**Status**: **Implemented & Tested (local_journal atomic lock verified; Firestore ACID transaction path implemented, live Firestore contention test blocked in this sandbox)**

---

## 1. Objective
Replace the race-prone in-memory `applicationsStore` duplicate UTR scan with an atomic, durable UTR reservation store keyed by a salted SHA-256 hash, and connect mandatory UTR + reason + optional evidence capture into both Admin Queue and Case Inspector UIs.

## 2. Changes Implemented
- **Types & Hashing (`server/types/index.ts`, `server/repositories/store.ts`)**:
  - Added `UtrReservationRecord` with `id` = SHA-256(`avelon:utr:<normalizedRef>`), `maskedRef`, `applicationId`, `actorId`, `status`, timestamps.
  - `normalizePaymentReference(rawRef)` performs `rawRef.trim().toUpperCase().replace(/\s+/g, '')`.
  - `maskUtrReference(normalizedRef)` retains only the last 4 characters (`••••XXXX`).
  - No raw bank reference is stored in reservation document IDs or audit log summaries.
- **Atomic Reservation (`server/repositories/store.ts`, `server/repositories/persistence.ts`)**:
  - Added `verifyManualPaymentWithAtomicUtr()`:
    - In `firestore` mode: executes inside a single ACID `runFirestoreTransaction`.
    - In `local_journal` mode: executes inside an exclusive lockfile `withLocalJournalTransaction` that reloads from disk before validating/writing and commits atomically.
    - Checks legacy application records as a fallback to prevent reuse of pre-Stage-6.3.1.1 manual references.
    - Failed validations or writes never leave stale permanent reservations.
  - Wired `utrReservations` into `PersistedStateSnapshot`, v1 journal migration, `savePersistedStateSync`, `loadPersistedStateFromFirestore`, `buildSnapshot()`, and `applySnapshot()`.
- **Controller (`server/controllers/applicationController.ts`)**:
  - Replaced in-memory duplicate UTR scan in `handleAdminVerifyManualPayment()` with `verifyManualPaymentWithAtomicUtr()`.
- **Firestore Security Rules (`firestore.rules`)**:
  - Added deny-all client rules (`allow read, write: if false;`) for `utrReservations/{refHash}`.
  - Validated with `npx eslint firestore.rules` -> **PASS**.
- **Connected Admin UI (`src/components/CaseInspectorDrawer.tsx`, `src/components/AdminQueueView.tsx`, `src/utils/workflowApi.ts`)**:
  - Replaced parameterless `verifyApplicationPayment(id, 'verify')` calls with inline form (`CaseInspectorDrawer`) and dedicated Manual Payment Verification Modal (`AdminQueueView`) requiring UTR + reason (+ optional evidence note).
  - Surfaces `paymentVerificationSource` (`manual` vs `gateway`).

## 3. Verification Results (`UTR-01` & `OPS-01`)
| Scenario | Result |
|---|---|
| Missing reason validation fails (`400`) and leaves zero stale reservation; retry succeeds (`200`) | **PASS** |
| Concurrent simultaneous verification with same UTR (`UTR 9988776655` vs `utr9988776655`) via `Promise.all` -> exact `[200, 409]` | **PASS** |
| Distinct punctuation preserved (`UTR-12345678` vs `UTR_12345678`) per exact normalization contract | **PASS** |
| All `utrReservationsStore` keys match `/^[0-9a-f]{64}$/` with zero raw UTR in doc IDs | **PASS** |
| Duplicate UTR blocked after journal snapshot reload / simulated restart (`409`, audited `manual_payment_duplicate_ref_blocked`) | **PASS** |

## 4. Honest Limitations
- Multi-instance Firestore ACID contention tests (`runFirestoreTransaction`) were not executed against a live Firestore database in this sandbox.
- Because `normalizePaymentReference` strips whitespace and uppercases (preserving hyphens/underscores), `UTR-12345678` and `UTR_12345678` are intentionally treated as distinct references. Operators should enter bank UTRs verbatim without inventing punctuation.
