# Avelon Firestore Security Specification

## Data Invariants
1. **Identity Isolation**: Users may only read/write their own `/users/{userId}`, `/users/{userId}/vault/{docId}`, and `/users/{userId}/notifications/{notifId}` documents. No blanket signed-in reads exist on PII.
2. **No Self-Assigned Privileges**: Users can never create or update `role` to `'admin'` or `'partner'`, and `/admins/{uid}` + `/partners/{uid}` are read-only from the client SDK.
3. **Application Ownership & Master Gate**: `/applications/{appId}` is readable only by its `ownerId`, its `assignedPartnerUserId`, or an `admin`. Every read/write on `/applications/{appId}/messages/{messageId}` fetches the parent application document to enforce identical synchronous access control.
4. **Immutable Ownership & Timestamps**: `ownerId`, `id`, and `createdAt` cannot change after creation. `createdAt` / `updatedAt` must equal `request.time`.
5. **Terminal State Locking**: Once an application reaches `Completed` or a ticket reaches `Resolved`, non-admin updates are blocked.
6. **Verified Identity**: All client write operations require `request.auth.token.email_verified == true`.
7. **Strict Keys & Bounds**: Every create validates exact keys with `hasAll` and `hasOnly`, every string enforces `.size()` limits, and every document ID matches `^[a-zA-Z0-9_\\-]+$`.

## Dirty Dozen Test Payloads (Expected: `PERMISSION_DENIED`)
1. Unauthenticated read of `/users/u1`
2. Authenticated non-owner `get` on `/users/u2` (PII leak attempt)
3. Self-escalation create on `/users/u1` with `{ role: "admin" }`
4. Shadow field update on `/users/u1` adding `{ isVerified: true }`
5. Spoofed admin email with `email_verified: false` reading `/applications/AVL-1`
6. Creating `/applications/bad$id` with invalid characters or >64-char ID poisoning
7. Creating `/applications/AVL-99` with `ownerId: "victim-uid"` (identity spoofing)
8. Non-owner listing `/applications` without `where('ownerId', '==', uid)`
9. Customer updating `/applications/AVL-1` to `{ status: "Completed" }` (state shortcutting)
10. Updating `/applications/AVL-1` after `status == "Completed"` (terminal lock bypass)
11. Posting `/applications/AVL-1/messages/m1` as an unrelated user (Master Gate bypass)
12. Creating `/tickets/t1` with a 10,000-character `message` or client-forged `createdAt`
