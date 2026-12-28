# AVELON — Stage 6.1 Persistence & Cold-Start Report

**Project:** AVELON (`3d394826-995d-4c80-9b64-1ece668c20bc`)  
**Named Firestore DB:** `ai-studio-3d394826-995d-4c80-9b64-1ece668c20bc`  
**Date:** 2026-12-28

---

## 1. Cold-Start Hydration Optimization (Workstream E)

### Root Cause
Previously, cold-start hydration in `server/repositories/persistence.ts` loaded per-application message threads in a sequential `for ... await` loop (N+1 serial round-trips). In addition, notifications and audit logs were not consistently sorted by descending timestamp before bounding, risking loss of the newest records during hydration or API slicing.

### Changes Implemented
1. **Bounded Concurrent Batched Message Reads:**
   - Replaced sequential N+1 loop with chunked `Promise.allSettled` batches using `MESSAGE_HYDRATION_CONCURRENCY = 10`.
   - Preserves chronological message order inside each thread (`createdAtMs` / timestamp ascending).
   - Tolerates partial subcollection failures without aborting hydration of the remaining threads.
2. **Optional Collection Safety:**
   - Added `safeListOptionalCollection` so missing optional collections do not crash cold-start hydration.
3. **Descending Timestamp Ordering & Bounded Pagination:**
   - Stamped `createdAtMs` / `createdAtIso` on `AuditEvent`, `ServerNotification`, `PersistedNotification`, and `ServerAppMessage`.
   - Applied `sortRecordsDescending()` before bounding hydration (`MAX_NOTIFICATIONS_HYDRATE = 200`, `MAX_AUDIT_LOGS_HYDRATE = 500`).
   - Added `paginateRecords(items, { limit, offset })` (capped at 200 per page) on `/api/notifications` and `/api/admin/audit`, returning `total`, `hasMore`, and `nextOffset` while keeping existing payload keys backward-compatible.
4. **Cold-Start Diagnostics:**
   - Added `ColdStartMetrics` and `getLastColdStartMetrics()` exposed inside `GET /api/admin/diagnostics/persistence`.

### Measured Benchmark (Synthetic 30 Threads @ 4ms Simulated Round-Trip Latency)
Executed inside `npx tsx server/tests/stage6-1-remediation.test.ts`:
- **Sequential N+1 baseline:** `149 ms`
- **Bounded batched concurrency (10):** `19 ms`
- **Improvement:** **~7.8× faster** wall-clock time on message hydration batching while preserving exact ordering and pagination invariants.

*(Live Cloud Firestore cold-start latency measurement remains **BLOCKED** pending live Firestore credentials/execution outside local-journal test mode.)*

---

## 2. Backend-Canonical Merge & Tombstone Protection (Workstream A)

- `src/utils/applicationMerge.ts` defines `CANONICAL_BACKEND_WIN_FIELDS` covering status, payment state/mode, fees, pricing snapshots, assignment, `assignmentHistory`, `contactConsent`, `hasRevealableContact`, documents, timelines, notes, PAN/official refs, escalation, payout status, timestamps, and `docVersion`.
- During merging, backend records unconditionally overwrite stale Firestore mirrors on every canonical field (verified by test where a stale mirror could not inject a conflicting `status`, `paymentStatus`, `totalAmount`, `assignedTo`, `payoutStatus`, or `panAckNumber`).
- Tombstone exclusion (`deletedIds`) prevents stale Firestore mirrors from resurrecting deleted applications inside both `mergeCanonicalApplications()` and `POST /api/applications/sync`.

---

## 3. Verification Status

- `server/tests/stage3-1-persistence.test.ts`: **10/10 contract driver passed (exit 0)**
  - `liveCloudFirestoreVerified`: `false` (**BLOCKED**)
  - `liveCloudStorageVerified`: `false` (**BLOCKED**)
  - `emulatorVerified`: `false` (**BLOCKED** — Java not installed)
- `server/tests/stage6-1-remediation.test.ts` Workstreams A & E: **PASS**
- `npx eslint firestore.rules`: **PASS (0 errors)**
