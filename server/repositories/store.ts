import crypto from 'crypto';
import fs from 'fs';
import { getPersistenceBackendMode } from '../config/env.js';
import type {
  AccountRestrictionRecord,
  AuditAction,
  AuditEvent,
  EncryptedVaultFile,
  PasswordResetTokenRecord,
  PaymentTransaction,
  ServerAppMessage,
  ServerApplication,
  ServerNotification,
  ServerSession,
  ServerSupportTicket,
  ServerUser,
  UtrReservationRecord,
} from '../types/index.js';
import { generateRefId } from '../utils/crypto.js';
import { formatTimeAgo } from '../utils/formatting.js';
import { logger } from '../utils/logger.js';
import {
  PersistenceUnavailableError,
  commitFirestoreMutations,
  getActiveFirestoreDriver,
  getJournalLifecycleState,
  getPersistenceStatus,
  loadPersistedStateFromFirestore,
  markJournalCorruptState,
  markJournalInitFailed,
  markJournalInitialized,
  markPersistenceHydrated,
  readPersistedStateSnapshotStrict,
  recordPersistenceCommitFailure,
  resetPersistenceHealthAfterHydration,
  runFirestoreTransaction,
  sanitizeFirestoreDocId,
  savePersistedStateSync,
  withLocalJournalTransaction,
  type DeletionTombstone,
  type PendingBatchMutation,
  type PersistedNotification,
  type PersistedRuntimeState,
  type PersistedStateSnapshot,
  type PersistedVaultMeta,
} from './persistence.js';

/**
 * Durable operational repository backing AVELON backend routes.
 * - `local_journal` mode: crash-safe atomic JSON journal (schema v2 + SHA-256 checksum,
 *   mode 0o600) in `.avelon-data/avelon-state-v1.json`. Single-instance dev/test ONLY.
 * - `firestore` mode: strictly awaited targeted delta writes & explicit deletions to
 *   Cloud Firestore via FirestoreDriver (ADC only in production). ZERO background
 *   fire-and-forget writes and ZERO silent fallback to local_journal.
 */
export const usersStore = new Map<string, ServerUser>();
export const usersByEmailStore = new Map<string, string>();
export const sessionsStore = new Map<string, ServerSession>();
export const applicationsStore = new Map<string, ServerApplication>();
export const messagesStore = new Map<string, ServerAppMessage[]>();
export const ticketsStore = new Map<string, ServerSupportTicket>();
export const notificationsStore: ServerNotification[] = [];
export const encryptedVaultFilesStore = new Map<string, EncryptedVaultFile>();
export const vaultMetaStore = new Map<string, PersistedVaultMeta>();
export const paymentTransactionsStore = new Map<string, PaymentTransaction>(); // keyed by orderId
export const processedWebhookPayments = new Set<string>();
export const auditLogStore: AuditEvent[] = [];
export const deletionTombstonesStore: DeletionTombstone[] = [];
export const passwordResetTokensStore = new Map<string, PasswordResetTokenRecord>();
export const accountRestrictionsStore = new Map<string, AccountRestrictionRecord>();
export const utrReservationsStore = new Map<string, UtrReservationRecord>();

export const runtimeState: PersistedRuntimeState = {
  claimedAdminPasskeyHash: null,
  claimedAdminAt: null,
  claimedAdminByLabel: 'Primary Admin',
  claimedAdminId: null,
  provisioningLocked: false,
  commissionRatePercent: 60,
  adminFailedAttempts: 0,
  adminLockedUntil: 0,
  docVersion: 0,
};

let persistenceReady = true;
let lastPersistenceError: string | null = null;
const pendingMutations = new Map<string, PendingBatchMutation>();
let commitQueue: Promise<void> = Promise.resolve();

function mutationKey(collectionPath: string, docId: string): string {
  return `${collectionPath}::${docId}`;
}

function serializeNotification(n: ServerNotification): PersistedNotification {
  return {
    id: n.id,
    recipientScope: n.recipientScope,
    kind: n.kind,
    title: n.title,
    message: n.message,
    targetScreen: n.targetScreen,
    timestamp: n.timestamp,
    createdAtMs: n.createdAtMs,
    createdAtIso: n.createdAtIso,
    readBy: Array.from(n.readBy),
  };
}

function queueSet(
  collectionPath: string,
  docId: string,
  data: Record<string, unknown>,
  merge = false
): void {
  pendingMutations.set(mutationKey(collectionPath, docId), {
    type: 'set',
    collectionPath,
    docId,
    data: structuredClone(data),
    merge,
  });
}

function queueDelete(collectionPath: string, docId: string): void {
  pendingMutations.set(mutationKey(collectionPath, docId), {
    type: 'delete',
    collectionPath,
    docId,
  });
}

// ---- Explicit Dirty-Record Markers (avoid stale full-snapshot overwrites!) ----

export function markUserDirty(user: ServerUser): void {
  queueSet('users', user.id, user as unknown as Record<string, unknown>);
}

export function markSessionDirty(session: ServerSession): void {
  queueSet('serverSessions', session.id, session as unknown as Record<string, unknown>);
}

export function markApplicationDirty(app: ServerApplication): void {
  app.docVersion = (app.docVersion ?? 0) + 1;
  app.updatedAtMs = Date.now();
  queueSet('applications', app.id, app as unknown as Record<string, unknown>);
}

export function markMessageDirty(appId: string, msg: ServerAppMessage): void {
  queueSet(`applications/${appId}/messages`, msg.id, msg as unknown as Record<string, unknown>);
}

export function markTicketDirty(ticket: ServerSupportTicket): void {
  // Defense-in-depth (Stage 6.1.1-B): parent Firestore ticket doc MUST never contain internal notes.
  const allMessages = Array.isArray(ticket.messages) ? ticket.messages : [];
  const publicMessages = allMessages.filter((m) => m.visibility !== 'internal');
  const internalNotes = allMessages.filter((m) => m.visibility === 'internal');
  const safeParent: ServerSupportTicket = Array.isArray(ticket.messages)
    ? { ...ticket, messages: publicMessages }
    : { ...ticket };
  queueSet('tickets', ticket.id, safeParent as unknown as Record<string, unknown>);
  for (const note of internalNotes) {
    queueSet(
      `tickets/${ticket.id}/internalNotes`,
      note.id,
      { ...note, visibility: 'internal' } as unknown as Record<string, unknown>
    );
  }
}

export function markAccountRestrictionDirty(record: AccountRestrictionRecord): void {
  queueSet('accountRestrictions', record.uid, record as unknown as Record<string, unknown>);
}

export function deleteAccountRestrictionDirty(uid: string): void {
  queueDelete('accountRestrictions', uid);
}

export function markPasswordResetTokenDirty(record: PasswordResetTokenRecord): void {
  queueSet('passwordResetTokens', record.tokenHash, record as unknown as Record<string, unknown>);
}

export function markNotificationDirty(notif: ServerNotification): void {
  queueSet(
    'serverNotifications',
    notif.id,
    serializeNotification(notif) as unknown as Record<string, unknown>
  );
}

export function markVaultMetaDirty(meta: PersistedVaultMeta): void {
  queueSet('vaultMeta', meta.fileId, meta as unknown as Record<string, unknown>);
}

export function markPaymentDirty(tx: PaymentTransaction): void {
  queueSet('payments', tx.orderId, tx as unknown as Record<string, unknown>);
}

export function markWebhookProcessedDirty(idempotencyKey: string): void {
  const safeId = sanitizeFirestoreDocId(idempotencyKey);
  queueSet('webhookEvents', safeId, {
    id: idempotencyKey,
    processedAtIso: new Date().toISOString(),
  }, true);
}

export function markAuditDirty(evt: AuditEvent): void {
  queueSet('auditLogs', evt.id, evt as unknown as Record<string, unknown>);
}

export function markRuntimeStateDirty(): void {
  runtimeState.docVersion = (runtimeState.docVersion ?? 0) + 1;
  queueSet('systemConfig', 'runtime', runtimeState as unknown as Record<string, unknown>);
}

export function markRecordDeleted(
  collectionPath: string,
  docId: string,
  actorId: string,
  reason: string
): DeletionTombstone {
  const tombstone: DeletionTombstone = {
    id: `DEL-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
    collectionPath,
    docId,
    actorId,
    reason: reason.slice(0, 200),
    deletedAtIso: new Date().toISOString(),
  };
  deletionTombstonesStore.unshift(tombstone);
  if (deletionTombstonesStore.length > 500) {
    deletionTombstonesStore.length = 500;
  }
  queueDelete(collectionPath, docId);
  queueSet('deletionTombstones', tombstone.id, tombstone as unknown as Record<string, unknown>);
  return tombstone;
}

export function isApplicationDeleted(appId: string): boolean {
  return deletionTombstonesStore.some(
    (tb) => tb.collectionPath === 'applications' && tb.docId === appId
  );
}

export function getDeletedApplicationIds(): string[] {
  const seen = new Set<string>();
  for (const tb of deletionTombstonesStore) {
    if (tb.collectionPath === 'applications' && tb.docId) {
      seen.add(tb.docId);
    }
  }
  return Array.from(seen);
}

export function isUserDeletionRestricted(uid: string): boolean {
  const restriction = accountRestrictionsStore.get(uid);
  if (restriction && restriction.status === 'deletion_requested') return true;
  const user = usersStore.get(uid);
  if (user && user.status === 'deletion_requested') return true;
  return deletionTombstonesStore.some(
    (tb) => tb.collectionPath === 'users' && tb.docId === uid
  );
}

export function getUserAuthSecurityVersion(user: Pick<ServerUser, 'authSecurityVersion'> | null | undefined): number {
  if (!user || typeof user.authSecurityVersion !== 'number' || !Number.isFinite(user.authSecurityVersion)) {
    return 0;
  }
  return Math.max(0, Math.floor(user.authSecurityVersion));
}

export interface AuthReadMetricsSnapshot {
  sessionChecks: number;
  firebaseChecks: number;
  totalReads: number;
  totalLatencyMs: number;
  lastLatencyMs: number;
  failures: number;
}

const authReadMetrics: AuthReadMetricsSnapshot = {
  sessionChecks: 0,
  firebaseChecks: 0,
  totalReads: 0,
  totalLatencyMs: 0,
  lastLatencyMs: 0,
  failures: 0,
};

export function getAuthReadMetrics(): AuthReadMetricsSnapshot {
  return { ...authReadMetrics };
}

export function resetAuthReadMetricsForTest(): void {
  authReadMetrics.sessionChecks = 0;
  authReadMetrics.firebaseChecks = 0;
  authReadMetrics.totalReads = 0;
  authReadMetrics.totalLatencyMs = 0;
  authReadMetrics.lastLatencyMs = 0;
  authReadMetrics.failures = 0;
}

/**
 * Authoritative account lookup for Firebase & sensitive lifecycle paths.
 * - `firestore` mode: queries `users/{uid}` and `accountRestrictions/{uid}` directly
 *   from Firestore (2 point reads, 0 writes) and FAILS CLOSED on any read error.
 * - `local_journal` mode: reads strictly from the durable disk journal when present
 *   so separate processes sharing the journal never trust stale in-memory state.
 */
function fsExistsSafe(filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

/**
 * Fast fail-closed guard for auth mutation/bootstrap handlers in `local_journal` mode.
 * Returns `{ ok: true }` in `firestore` mode or when local journal is `NEVER_INITIALIZED` /
 * `INITIALIZED`; when a valid journal exists without a durable sentinel (`INITIALIZATION_IN_PROGRESS`),
 * it executes mandatory sentinel persistence via `readPersistedStateSnapshotStrict()` and fails closed
 * with HTTP 503 if sentinel creation/verification fails.
 */
export function assertLocalJournalReadyForAuth(): { ok: true } | { ok: false; error: string } {
  if (getPersistenceBackendMode() === 'firestore') {
    return { ok: true };
  }
  const lifecycle = getJournalLifecycleState();
  if (lifecycle.state === 'NEVER_INITIALIZED' || lifecycle.state === 'INITIALIZED') {
    return { ok: true };
  }
  if (lifecycle.state === 'INITIALIZATION_IN_PROGRESS' && lifecycle.hasJournal && !lifecycle.hasSentinel) {
    try {
      readPersistedStateSnapshotStrict();
      return { ok: true };
    } catch (err) {
      authReadMetrics.failures += 1;
      recordPersistenceCommitFailure(err);
      logger.error('auth_blocked_sentinel_write_failed', {
        journalState: getJournalLifecycleState(lifecycle.filePath).state,
        hasSentinel: fsExistsSafe(lifecycle.sentinelPath),
      });
      return {
        ok: false,
        error: 'Authentication service is temporarily unavailable. Please try again.',
      };
    }
  }
  authReadMetrics.failures += 1;
  recordPersistenceCommitFailure(
    new PersistenceUnavailableError(`Local journal state: ${lifecycle.state}`)
  );
  logger.error('auth_blocked_journal_unavailable', {
    journalState: lifecycle.state,
    hasSentinel: lifecycle.hasSentinel,
    sentinelValid: lifecycle.sentinelValid,
    wasInitializedInProcess: lifecycle.wasInitializedInProcess,
  });
  return {
    ok: false,
    error: 'Authentication service is temporarily unavailable. Please try again.',
  };
}

export async function resolveAuthoritativeUserRecord(uid: string): Promise<
  | { ok: true; user: ServerUser | null; restriction: AccountRestrictionRecord | null; deletedTombstone: boolean }
  | { ok: false; error: string }
> {
  if (!uid) {
    return { ok: true, user: null, restriction: null, deletedTombstone: false };
  }
  const startedAt = Date.now();
  if (getPersistenceBackendMode() !== 'firestore') {
    try {
      const disk = readPersistedStateSnapshotStrict();
      const latencyMs = Math.max(0, Date.now() - startedAt);
      authReadMetrics.firebaseChecks += 1;
      authReadMetrics.totalReads += disk.exists ? 1 : 0;
      authReadMetrics.totalLatencyMs += latencyMs;
      authReadMetrics.lastLatencyMs = latencyMs;
      if (disk.exists && disk.snapshot) {
        const user = (disk.snapshot.users || []).find((u) => u.id === uid) ?? null;
        const restriction =
          (disk.snapshot.accountRestrictions || []).find((r) => r.uid === uid) ?? null;
        const deletedTombstone = (disk.snapshot.deletionTombstones || []).some(
          (tb) => tb.collectionPath === 'users' && tb.docId === uid
        );
        return { ok: true, user, restriction, deletedTombstone };
      }
      // Legitimate `never_initialized` first run only: never fall back to process-local caches
      return {
        ok: true,
        user: null,
        restriction: null,
        deletedTombstone: false,
      };
    } catch (err) {
      authReadMetrics.failures += 1;
      recordPersistenceCommitFailure(err);
      return {
        ok: false,
        error: 'Unable to verify account status right now. Please try again.',
      };
    }
  }
  try {
    const driver = getActiveFirestoreDriver();
    const [rawUser, rawRestriction] = await Promise.all([
      driver.getDocument('users', uid),
      driver.getDocument('accountRestrictions', uid),
    ]);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    authReadMetrics.firebaseChecks += 1;
    authReadMetrics.totalReads += 2;
    authReadMetrics.totalLatencyMs += latencyMs;
    authReadMetrics.lastLatencyMs = latencyMs;

    const user = rawUser ? (rawUser as unknown as ServerUser) : null;
    const restriction = rawRestriction
      ? (rawRestriction as unknown as AccountRestrictionRecord)
      : null;
    const hasTombstone = deletionTombstonesStore.some(
      (tb) => tb.collectionPath === 'users' && tb.docId === uid
    );
    if (user) {
      usersStore.set(uid, user);
      if (user.email) usersByEmailStore.set(user.email.trim().toLowerCase(), uid);
    }
    if (restriction) {
      accountRestrictionsStore.set(uid, restriction);
    } else if (accountRestrictionsStore.has(uid)) {
      accountRestrictionsStore.delete(uid);
    }
    return { ok: true, user, restriction, deletedTombstone: hasTombstone };
  } catch (err) {
    authReadMetrics.failures += 1;
    recordPersistenceCommitFailure(err);
    return {
      ok: false,
      error: 'Unable to verify account status right now. Please try again.',
    };
  }
}

/**
 * Authoritative cross-instance session resolution keyed strictly by SHA-256 tokenHash.
 * - `firestore` mode: 1 indexed query on `serverSessions` (where tokenHash == hash) +
 *   2 parallel point reads (`users/{userId}`, `accountRestrictions/{userId}`) = 3 reads, 0 writes.
 *   NEVER falls back to process-local `sessionsStore` or `usersStore` on miss or error.
 * - `local_journal` mode: reads strictly from disk journal (never stale process-local Maps).
 *   Fails closed with `ok: false` if the durable journal exists but is corrupt/unreadable.
 */
export async function resolveAuthoritativeSession(tokenHash: string): Promise<
  | {
      ok: true;
      session: ServerSession | null;
      user: ServerUser | null;
      restriction: AccountRestrictionRecord | null;
      deletedTombstone: boolean;
      readCount: number;
      latencyMs: number;
    }
  | { ok: false; error: string }
> {
  if (!tokenHash) {
    return {
      ok: true,
      session: null,
      user: null,
      restriction: null,
      deletedTombstone: false,
      readCount: 0,
      latencyMs: 0,
    };
  }
  const startedAt = Date.now();

  if (getPersistenceBackendMode() !== 'firestore') {
    try {
      const disk = readPersistedStateSnapshotStrict();
      const latencyMs = Math.max(0, Date.now() - startedAt);
      authReadMetrics.sessionChecks += 1;
      authReadMetrics.totalReads += disk.exists ? 1 : 0;
      authReadMetrics.totalLatencyMs += latencyMs;
      authReadMetrics.lastLatencyMs = latencyMs;

      if (!disk.exists || !disk.snapshot) {
        return {
          ok: true,
          session: null,
          user: null,
          restriction: null,
          deletedTombstone: false,
          readCount: 0,
          latencyMs,
        };
      }
      const session =
        (disk.snapshot.sessions || []).find((s) => s && s.tokenHash === tokenHash) ?? null;
      if (!session) {
        return {
          ok: true,
          session: null,
          user: null,
          restriction: null,
          deletedTombstone: false,
          readCount: 1,
          latencyMs,
        };
      }
      const user = (disk.snapshot.users || []).find((u) => u && u.id === session.userId) ?? null;
      const restriction =
        (disk.snapshot.accountRestrictions || []).find((r) => r && r.uid === session.userId) ?? null;
      const deletedTombstone = (disk.snapshot.deletionTombstones || []).some(
        (tb) => tb.collectionPath === 'users' && tb.docId === session.userId
      );
      return {
        ok: true,
        session,
        user,
        restriction,
        deletedTombstone,
        readCount: 1,
        latencyMs,
      };
    } catch (err) {
      authReadMetrics.failures += 1;
      recordPersistenceCommitFailure(err);
      return {
        ok: false,
        error: 'Authentication service is temporarily unavailable. Please try again.',
      };
    }
  }

  try {
    const driver = getActiveFirestoreDriver();
    let matchedDocs: Array<{ id: string; data: Record<string, unknown> }>;
    let readCount = 0;
    if (typeof driver.queryByFieldEquals === 'function') {
      matchedDocs = await driver.queryByFieldEquals('serverSessions', 'tokenHash', tokenHash);
      readCount += Math.max(1, matchedDocs.length);
    } else {
      const allDocs = await driver.listCollection('serverSessions');
      readCount += Math.max(1, allDocs.length);
      matchedDocs = allDocs.filter((d) => d.data?.tokenHash === tokenHash);
    }

    const session = matchedDocs[0]
      ? (matchedDocs[0].data as unknown as ServerSession)
      : null;

    if (!session || !session.userId) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      authReadMetrics.sessionChecks += 1;
      authReadMetrics.totalReads += readCount;
      authReadMetrics.totalLatencyMs += latencyMs;
      authReadMetrics.lastLatencyMs = latencyMs;
      return {
        ok: true,
        session: null,
        user: null,
        restriction: null,
        deletedTombstone: false,
        readCount,
        latencyMs,
      };
    }

    const [rawUser, rawRestriction] = await Promise.all([
      driver.getDocument('users', session.userId),
      driver.getDocument('accountRestrictions', session.userId),
    ]);
    readCount += 2;
    const latencyMs = Math.max(0, Date.now() - startedAt);
    authReadMetrics.sessionChecks += 1;
    authReadMetrics.totalReads += readCount;
    authReadMetrics.totalLatencyMs += latencyMs;
    authReadMetrics.lastLatencyMs = latencyMs;

    const user = rawUser ? (rawUser as unknown as ServerUser) : null;
    const restriction = rawRestriction
      ? (rawRestriction as unknown as AccountRestrictionRecord)
      : null;
    const deletedTombstone = deletionTombstonesStore.some(
      (tb) => tb.collectionPath === 'users' && tb.docId === session.userId
    );
    return {
      ok: true,
      session,
      user,
      restriction,
      deletedTombstone,
      readCount,
      latencyMs,
    };
  } catch (err) {
    authReadMetrics.failures += 1;
    recordPersistenceCommitFailure(err);
    return {
      ok: false,
      error: 'Authentication service is temporarily unavailable. Please try again.',
    };
  }
}

/**
 * Authoritative email lookup so a user who reset their password on Server A can sign in
 * immediately with the new password on Server B (which may hold a stale cached passwordHash).
 */
export async function resolveAuthoritativeUserByEmail(emailRaw: string): Promise<
  | { ok: true; user: ServerUser | null; restriction: AccountRestrictionRecord | null; deletedTombstone: boolean }
  | { ok: false; error: string }
> {
  const email = (emailRaw || '').trim().toLowerCase();
  if (!email) {
    return { ok: true, user: null, restriction: null, deletedTombstone: false };
  }
  if (getPersistenceBackendMode() !== 'firestore') {
    try {
      const disk = readPersistedStateSnapshotStrict();
      if (disk.exists && disk.snapshot) {
        const user =
          (disk.snapshot.users || []).find(
            (u) => (u.email || '').trim().toLowerCase() === email
          ) ?? null;
        if (!user) {
          return { ok: true, user: null, restriction: null, deletedTombstone: false };
        }
        const restriction =
          (disk.snapshot.accountRestrictions || []).find((r) => r.uid === user.id) ?? null;
        const deletedTombstone = (disk.snapshot.deletionTombstones || []).some(
          (tb) => tb.collectionPath === 'users' && tb.docId === user.id
        );
        return { ok: true, user, restriction, deletedTombstone };
      }
      // Legitimate `never_initialized` first run only: never fall back to stale process-local Maps
      return {
        ok: true,
        user: null,
        restriction: null,
        deletedTombstone: false,
      };
    } catch (err) {
      authReadMetrics.failures += 1;
      recordPersistenceCommitFailure(err);
      return {
        ok: false,
        error: 'Authentication service is temporarily unavailable. Please try again.',
      };
    }
  }

  try {
    const driver = getActiveFirestoreDriver();
    let matches: Array<{ id: string; data: Record<string, unknown> }>;
    if (typeof driver.queryByFieldEquals === 'function') {
      matches = await driver.queryByFieldEquals('users', 'email', email);
    } else {
      const allUsers = await driver.listCollection('users');
      matches = allUsers.filter(
        (d) => String(d.data?.email || '').trim().toLowerCase() === email
      );
    }
    const user = matches[0] ? (matches[0].data as unknown as ServerUser) : null;
    if (!user || !user.id) {
      return { ok: true, user: null, restriction: null, deletedTombstone: false };
    }
    const rawRestriction = await driver.getDocument('accountRestrictions', user.id);
    const restriction = rawRestriction
      ? (rawRestriction as unknown as AccountRestrictionRecord)
      : null;
    const deletedTombstone = deletionTombstonesStore.some(
      (tb) => tb.collectionPath === 'users' && tb.docId === user.id
    );
    usersStore.set(user.id, user);
    usersByEmailStore.set(email, user.id);
    if (restriction) {
      accountRestrictionsStore.set(user.id, restriction);
    } else {
      accountRestrictionsStore.delete(user.id);
    }
    return { ok: true, user, restriction, deletedTombstone };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    return {
      ok: false,
      error: 'Authentication service is temporarily unavailable. Please try again.',
    };
  }
}

export async function persistSessionRevocationAuthoritative(
  sessionId: string,
  ownerUserId: string,
  reason: string
): Promise<
  | { ok: true; status: 'revoked' | 'already_revoked' | 'not_found' | 'forbidden'; session?: ServerSession }
  | { ok: false; error: string }
> {
  const nowMs = Date.now();
  if (getPersistenceBackendMode() === 'firestore') {
    try {
      const txRes = await runFirestoreTransaction<{
        status: 'revoked' | 'already_revoked' | 'not_found' | 'forbidden';
        session?: ServerSession;
      }>(async (tx) => {
        const ref = { collectionPath: 'serverSessions', docId: sessionId };
        const raw = await tx.get(ref);
        if (!raw) return { status: 'not_found' };
        const sess = raw as unknown as ServerSession;
        if (sess.userId !== ownerUserId) return { status: 'forbidden' };
        if (sess.revoked) return { status: 'already_revoked', session: sess };
        const updated: ServerSession = {
          ...sess,
          revoked: true,
          revokedAtMs: nowMs,
          revokedReason: reason,
        };
        tx.set(ref, updated as unknown as Record<string, unknown>, { merge: false });
        return { status: 'revoked', session: updated };
      });
      if (txRes.session) {
        sessionsStore.set(txRes.session.id, txRes.session);
      }
      return { ok: true, ...txRes };
    } catch (err) {
      recordPersistenceCommitFailure(err);
      return { ok: false, error: 'Unable to revoke session right now. Please try again.' };
    }
  }

  try {
    const localRes = await withLocalJournalTransaction<{
      status: 'revoked' | 'already_revoked' | 'not_found' | 'forbidden';
      session?: ServerSession;
    }>(buildSnapshot, (snapshot) => {
      const sessions = snapshot.sessions || [];
      const sess = sessions.find((s) => s.id === sessionId);
      if (!sess) return { result: { status: 'not_found' }, persist: false };
      if (sess.userId !== ownerUserId) return { result: { status: 'forbidden' }, persist: false };
      if (sess.revoked) return { result: { status: 'already_revoked', session: sess }, persist: false };
      sess.revoked = true;
      sess.revokedAtMs = nowMs;
      sess.revokedReason = reason;
      return { result: { status: 'revoked', session: { ...sess } }, persist: true };
    });
    if (localRes.persisted) {
      applySnapshot(localRes.snapshot);
    }
    return { ok: true, ...localRes.result };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    return { ok: false, error: 'Unable to revoke session right now. Please try again.' };
  }
}

export function normalizePaymentReference(rawRef: string): string {
  return rawRef.trim().toUpperCase().replace(/\s+/g, '');
}

export function computeUtrRefHash(normalizedRef: string): string {
  return crypto.createHash('sha256').update(`avelon:utr:${normalizedRef}`).digest('hex');
}

export function maskUtrReference(normalizedRef: string): string {
  return normalizedRef.length > 4 ? `••••${normalizedRef.slice(-4)}` : normalizedRef;
}

export interface AtomicUtrVerifyInput {
  applicationId: string;
  rawRef: string;
  referenceNormalized: string;
  reason: string;
  evidenceNote?: string;
  evidenceVaultFileId?: string;
  actorId: string;
  actorLabel: string;
  displayDateStr: string;
  timestampStr: string;
  nowIso: string;
  terminalStatuses: ReadonlySet<string>;
}

export type AtomicUtrVerifyResult =
  | { ok: true; duplicate: boolean; application: ServerApplication; reservation?: UtrReservationRecord }
  | {
      ok: false;
      status: number;
      error: string;
      code: 'not_found' | 'terminal' | 'razorpay_bound' | 'duplicate_utr' | 'persistence_unavailable';
      existingAppId?: string;
    };

/**
 * Transaction-safe manual payment verification with atomic UTR uniqueness reservation.
 * - `firestore` mode: single ACID transaction reading & writing `utrReservations/{hash}` and `applications/{id}`.
 * - `local_journal` mode: exclusive cross-process lockfile reloading authoritative snapshot from disk and
 *   committing atomically via temp-file + fsync + rename.
 * Failed validations or write failures NEVER leave stale permanent UTR reservations.
 */
export async function verifyManualPaymentWithAtomicUtr(
  input: AtomicUtrVerifyInput
): Promise<AtomicUtrVerifyResult> {
  const refHash = computeUtrRefHash(input.referenceNormalized);
  const maskedRef = maskUtrReference(input.referenceNormalized);

  const applyVerificationToApp = (app: ServerApplication): ServerApplication => {
    app.paymentStatus = 'verified';
    app.paymentVerificationSource = 'manual';
    app.upiRefMasked = maskedRef;
    app.manualPaymentVerification = {
      method: 'manual',
      referenceNumber: input.rawRef.slice(0, 64),
      referenceNormalized: input.referenceNormalized,
      ...(input.evidenceNote ? { evidenceNote: input.evidenceNote } : {}),
      ...(input.evidenceVaultFileId ? { evidenceVaultFileId: input.evidenceVaultFileId } : {}),
      reason: input.reason,
      verifiedById: input.actorId,
      verifiedByLabel: input.actorLabel,
      verifiedAtIso: input.nowIso,
    };
    app.updatedAt = input.displayDateStr;
    app.publicTimeline = Array.isArray(app.publicTimeline) ? app.publicTimeline : [];
    app.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: 'admin',
      authorLabel: input.actorLabel,
      statusTag: app.status,
      message: `Payment manually verified by administrator (ref ${maskedRef}).`,
      timestamp: input.timestampStr,
    });
    return app;
  };

  if (getPersistenceBackendMode() === 'firestore') {
    try {
      const txRes = await runFirestoreTransaction<AtomicUtrVerifyResult>(async (tx) => {
        const appRef = { collectionPath: 'applications', docId: input.applicationId };
        const utrRef = { collectionPath: 'utrReservations', docId: refHash };
        const [rawApp, rawUtr] = await Promise.all([tx.get(appRef), tx.get(utrRef)]);
        if (!rawApp) {
          return { ok: false, status: 404, code: 'not_found', error: 'Application not found.' };
        }
        const app = structuredClone(rawApp as unknown as ServerApplication);
        if (input.terminalStatuses.has(app.status)) {
          return {
            ok: false,
            status: 409,
            code: 'terminal',
            error: 'Payment verification cannot be changed on closed or terminal applications.',
          };
        }
        if (app.paymentStatus === 'verified' || app.paymentStatus === 'successful') {
          return { ok: true, duplicate: true, application: app };
        }
        if (app.razorpayOrderId) {
          return {
            ok: false,
            status: 409,
            code: 'razorpay_bound',
            error:
              'Razorpay-bound orders cannot be manually verified. Reconcile via Razorpay signature verification or webhook.',
          };
        }
        const existingUtr = rawUtr as unknown as UtrReservationRecord | null;
        if (existingUtr && existingUtr.applicationId !== app.id) {
          return {
            ok: false,
            status: 409,
            code: 'duplicate_utr',
            existingAppId: existingUtr.applicationId,
            error: `This payment reference (${input.rawRef}) has already been used to verify application ${existingUtr.applicationId}.`,
          };
        }
        const reservation: UtrReservationRecord = {
          id: refHash,
          maskedRef,
          applicationId: app.id,
          actorId: input.actorId,
          status: 'verified',
          createdAtIso: input.nowIso,
          updatedAtIso: input.nowIso,
        };
        const updatedApp = applyVerificationToApp(app);
        tx.set(utrRef, reservation as unknown as Record<string, unknown>, { merge: false });
        tx.set(appRef, updatedApp as unknown as Record<string, unknown>, { merge: false });
        return { ok: true, duplicate: false, application: updatedApp, reservation };
      });
      if (txRes.ok && !txRes.duplicate) {
        applicationsStore.set(txRes.application.id, txRes.application);
        if (txRes.reservation) {
          utrReservationsStore.set(txRes.reservation.id, txRes.reservation);
        }
      }
      return txRes;
    } catch (err) {
      recordPersistenceCommitFailure(err);
      return {
        ok: false,
        status: 503,
        code: 'persistence_unavailable',
        error: 'Unable to verify payment atomically right now. Please retry.',
      };
    }
  }

  try {
    const localRes = await withLocalJournalTransaction<AtomicUtrVerifyResult>(
      buildSnapshot,
      (snapshot) => {
        const apps = snapshot.applications || [];
        const reservations = snapshot.utrReservations || [];
        snapshot.utrReservations = reservations;

        const app = apps.find((a) => a.id === input.applicationId);
        if (!app) {
          return {
            result: { ok: false, status: 404, code: 'not_found', error: 'Application not found.' },
            persist: false,
          };
        }
        if (input.terminalStatuses.has(app.status)) {
          return {
            result: {
              ok: false,
              status: 409,
              code: 'terminal',
              error: 'Payment verification cannot be changed on closed or terminal applications.',
            },
            persist: false,
          };
        }
        if (app.paymentStatus === 'verified' || app.paymentStatus === 'successful') {
          return { result: { ok: true, duplicate: true, application: structuredClone(app) }, persist: false };
        }
        if (app.razorpayOrderId) {
          return {
            result: {
              ok: false,
              status: 409,
              code: 'razorpay_bound',
              error:
                'Razorpay-bound orders cannot be manually verified. Reconcile via Razorpay signature verification or webhook.',
            },
            persist: false,
          };
        }
        // Check durable UTR reservation registry first, then legacy application records
        const existingRes = reservations.find((r) => r.id === refHash);
        if (existingRes && existingRes.applicationId !== app.id) {
          return {
            result: {
              ok: false,
              status: 409,
              code: 'duplicate_utr',
              existingAppId: existingRes.applicationId,
              error: `This payment reference (${input.rawRef}) has already been used to verify application ${existingRes.applicationId}.`,
            },
            persist: false,
          };
        }
        const legacyConflict = apps.find(
          (other) =>
            other.id !== app.id &&
            other.manualPaymentVerification?.referenceNormalized &&
            computeUtrRefHash(
              normalizePaymentReference(other.manualPaymentVerification.referenceNormalized)
            ) === refHash
        );
        if (legacyConflict) {
          return {
            result: {
              ok: false,
              status: 409,
              code: 'duplicate_utr',
              existingAppId: legacyConflict.id,
              error: `This payment reference (${input.rawRef}) has already been used to verify application ${legacyConflict.id}.`,
            },
            persist: false,
          };
        }

        const reservation: UtrReservationRecord = {
          id: refHash,
          maskedRef,
          applicationId: app.id,
          actorId: input.actorId,
          status: 'verified',
          createdAtIso: input.nowIso,
          updatedAtIso: input.nowIso,
        };
        const existingIdx = reservations.findIndex((r) => r.id === refHash);
        if (existingIdx >= 0) {
          reservations[existingIdx] = reservation;
        } else {
          reservations.push(reservation);
        }
        applyVerificationToApp(app);
        return {
          result: { ok: true, duplicate: false, application: structuredClone(app), reservation },
          persist: true,
        };
      }
    );
    if (localRes.persisted && localRes.result.ok) {
      applySnapshot(localRes.snapshot);
    }
    return localRes.result;
  } catch (err) {
    recordPersistenceCommitFailure(err);
    return {
      ok: false,
      status: 503,
      code: 'persistence_unavailable',
      error: 'Unable to persist manual payment verification atomically. Please retry.',
    };
  }
}

export async function listActiveSessionsForUserAuthoritative(
  userId: string
): Promise<{ ok: true; sessions: ServerSession[] } | { ok: false; error: string }> {
  if (getPersistenceBackendMode() !== 'firestore') {
    try {
      const disk = readPersistedStateSnapshotStrict();
      if (!disk.exists || !disk.snapshot) {
        return { ok: true, sessions: [] };
      }
      const source = disk.snapshot.sessions || [];
      return { ok: true, sessions: source.filter((s) => s.userId === userId && !s.revoked) };
    } catch (err) {
      authReadMetrics.failures += 1;
      recordPersistenceCommitFailure(err);
      return { ok: false, error: 'Unable to load sessions right now. Please try again.' };
    }
  }
  try {
    const driver = getActiveFirestoreDriver();
    const docs =
      typeof driver.queryByFieldEquals === 'function'
        ? await driver.queryByFieldEquals('serverSessions', 'userId', userId)
        : (await driver.listCollection('serverSessions')).filter((d) => d.data?.userId === userId);
    const sessions = docs
      .map((d) => d.data as unknown as ServerSession)
      .filter((s) => s && s.id && !s.revoked);
    return { ok: true, sessions };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    return { ok: false, error: 'Unable to load sessions right now. Please try again.' };
  }
}

export function revokeAllSessionsForUser(userId: string, reason = 'revoked'): number {
  let count = 0;
  const nowMs = Date.now();
  for (const s of sessionsStore.values()) {
    if (s.userId === userId && !s.revoked) {
      s.revoked = true;
      s.revokedAtMs = nowMs;
      s.revokedReason = reason;
      markSessionDirty(s);
      count += 1;
    }
  }
  return count;
}

export function getPendingMutationCount(): number {
  return pendingMutations.size;
}

/**
 * Snapshot diff helper: ensures mutations to store Maps made directly by services
 * that haven't yet called mark*Dirty are still reflected safely in local_journal mode.
 */
export function buildSnapshot(): PersistedStateSnapshot {
  const messagesObj: Record<string, ServerAppMessage[]> = {};
  for (const [appId, list] of messagesStore.entries()) {
    messagesObj[appId] = list;
  }

  return {
    users: Array.from(usersStore.values()),
    sessions: Array.from(sessionsStore.values()),
    applications: Array.from(applicationsStore.values()),
    messages: messagesObj,
    tickets: Array.from(ticketsStore.values()),
    notifications: notificationsStore.map(serializeNotification),
    vaultMeta: Array.from(vaultMetaStore.values()),
    payments: Array.from(paymentTransactionsStore.values()),
    processedWebhooks: Array.from(processedWebhookPayments.values()),
    auditLogs: auditLogStore.slice(0, 500),
    runtimeState: { ...runtimeState },
    deletionTombstones: deletionTombstonesStore.slice(0, 500),
    accountRestrictions: Array.from(accountRestrictionsStore.values()),
    passwordResetTokens: Array.from(passwordResetTokensStore.values()),
    utrReservations: Array.from(utrReservationsStore.values()),
  };
}

export function applySnapshot(snapshot: PersistedStateSnapshot): void {
  usersStore.clear();
  usersByEmailStore.clear();
  for (const u of snapshot.users || []) {
    usersStore.set(u.id, u);
    if (u.email) usersByEmailStore.set(u.email.trim().toLowerCase(), u.id);
  }

  sessionsStore.clear();
  for (const s of snapshot.sessions || []) {
    sessionsStore.set(s.id, s);
  }

  applicationsStore.clear();
  for (const a of snapshot.applications || []) {
    applicationsStore.set(a.id, a);
  }

  messagesStore.clear();
  for (const [appId, list] of Object.entries(snapshot.messages || {})) {
    messagesStore.set(appId, Array.isArray(list) ? list : []);
  }

  ticketsStore.clear();
  for (const t of snapshot.tickets || []) {
    ticketsStore.set(t.id, t);
  }

  notificationsStore.length = 0;
  for (const n of snapshot.notifications || []) {
    notificationsStore.push({
      id: n.id,
      recipientScope: n.recipientScope,
      kind: n.kind,
      title: n.title,
      message: n.message,
      targetScreen: n.targetScreen,
      timestamp: n.timestamp,
      createdAtMs: n.createdAtMs,
      createdAtIso: n.createdAtIso,
      readBy: new Set<string>(Array.isArray(n.readBy) ? n.readBy : []),
    });
  }

  vaultMetaStore.clear();
  for (const v of snapshot.vaultMeta || []) {
    vaultMetaStore.set(v.fileId, v);
  }

  paymentTransactionsStore.clear();
  for (const p of snapshot.payments || []) {
    paymentTransactionsStore.set(p.orderId, p);
  }

  processedWebhookPayments.clear();
  for (const key of snapshot.processedWebhooks || []) {
    processedWebhookPayments.add(key);
  }

  auditLogStore.length = 0;
  for (const evt of snapshot.auditLogs || []) {
    auditLogStore.push(evt);
  }

  deletionTombstonesStore.length = 0;
  for (const tb of snapshot.deletionTombstones || []) {
    deletionTombstonesStore.push(tb);
  }

  accountRestrictionsStore.clear();
  for (const r of snapshot.accountRestrictions || []) {
    if (r && r.uid) accountRestrictionsStore.set(r.uid, r);
  }

  passwordResetTokensStore.clear();
  for (const tok of snapshot.passwordResetTokens || []) {
    if (tok && tok.tokenHash) passwordResetTokensStore.set(tok.tokenHash, tok);
  }

  utrReservationsStore.clear();
  for (const rec of snapshot.utrReservations || []) {
    if (rec && rec.id) utrReservationsStore.set(rec.id, rec);
  }

  if (snapshot.runtimeState) {
    runtimeState.claimedAdminPasskeyHash = snapshot.runtimeState.claimedAdminPasskeyHash ?? null;
    runtimeState.claimedAdminAt = snapshot.runtimeState.claimedAdminAt ?? null;
    runtimeState.claimedAdminByLabel = snapshot.runtimeState.claimedAdminByLabel || 'Primary Admin';
    runtimeState.claimedAdminId = snapshot.runtimeState.claimedAdminId ?? null;
    runtimeState.provisioningLocked = Boolean(
      snapshot.runtimeState.provisioningLocked || snapshot.runtimeState.claimedAdminPasskeyHash
    );
    runtimeState.commissionRatePercent =
      typeof snapshot.runtimeState.commissionRatePercent === 'number' &&
      snapshot.runtimeState.commissionRatePercent >= 10 &&
      snapshot.runtimeState.commissionRatePercent <= 90
        ? snapshot.runtimeState.commissionRatePercent
        : 60;
    runtimeState.adminFailedAttempts = Number(snapshot.runtimeState.adminFailedAttempts || 0);
    runtimeState.adminLockedUntil = Number(snapshot.runtimeState.adminLockedUntil || 0);
    runtimeState.docVersion = Number(snapshot.runtimeState.docVersion || 0);
  }
}

export function clearPendingMutationsForTest(): void {
  pendingMutations.clear();
}

export function reloadOperationalStateFromPersistence(): void {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') return;
  const lifecycle = getJournalLifecycleState();
  if (
    lifecycle.state === 'INITIALIZED' ||
    (lifecycle.state === 'INITIALIZATION_IN_PROGRESS' && lifecycle.hasJournal && !lifecycle.hasSentinel)
  ) {
    try {
      const strict = readPersistedStateSnapshotStrict();
      if (strict.exists && strict.snapshot) {
        applySnapshot(strict.snapshot);
        markJournalInitialized(lifecycle.filePath);
        resetPersistenceHealthAfterHydration();
        persistenceReady = true;
        lastPersistenceError = null;
        logger.info('operational_state_loaded', {
          mode,
          journalState: 'INITIALIZED',
          users: usersStore.size,
          applications: applicationsStore.size,
          payments: paymentTransactionsStore.size,
          vaultMeta: vaultMetaStore.size,
          auditLogs: auditLogStore.length,
          provisioningLocked: runtimeState.provisioningLocked,
        });
        return;
      }
    } catch (err) {
      const nextLifecycle = getJournalLifecycleState(lifecycle.filePath);
      markPersistenceHydrated(false);
      persistenceReady = false;
      lastPersistenceError =
        nextLifecycle.state === 'SENTINEL_WRITE_FAILED'
          ? 'Durable initialization sentinel could not be persisted.'
          : 'Authoritative state journal could not be verified.';
      recordPersistenceCommitFailure(err);
      logger.error('operational_state_unavailable', {
        mode,
        journalState: nextLifecycle.state,
        hasSentinel: fsExistsSafe(lifecycle.sentinelPath),
      });
      return;
    }
  }
  if (lifecycle.state === 'NEVER_INITIALIZED') {
    resetPersistenceHealthAfterHydration();
    persistenceReady = true;
    lastPersistenceError = null;
    return;
  }
  if (lifecycle.state === 'JOURNAL_CORRUPT') {
    markJournalCorruptState(lifecycle.reason || 'Corrupt journal', lifecycle.filePath);
    markJournalInitFailed(lifecycle.reason || 'Corrupt journal', lifecycle.filePath);
    markPersistenceHydrated(false);
    persistenceReady = false;
    lastPersistenceError = 'Authoritative state journal is corrupt or unreadable.';
    recordPersistenceCommitFailure(new PersistenceUnavailableError(lastPersistenceError));
    logger.error('state_journal_corrupt_preserved', {
      mode,
      journalState: lifecycle.state,
      hasSentinel: lifecycle.hasSentinel,
      sentinelValid: lifecycle.sentinelValid,
    });
    return;
  }
  // `JOURNAL_MISSING_AFTER_INITIALIZATION`, `INITIALIZATION_FAILED`, `SENTINEL_WRITE_FAILED`,
  // `RECOVERY_IN_PROGRESS`, or stalled `INITIALIZATION_IN_PROGRESS`: fail closed, preserve files.
  markPersistenceHydrated(false);
  persistenceReady = false;
  lastPersistenceError =
    lifecycle.state === 'JOURNAL_MISSING_AFTER_INITIALIZATION'
      ? 'Authoritative state journal is missing after initialization.'
      : lifecycle.state === 'SENTINEL_WRITE_FAILED'
        ? 'Durable initialization sentinel could not be persisted.'
        : lifecycle.state === 'RECOVERY_IN_PROGRESS'
          ? 'Authoritative state journal recovery is in progress.'
          : lifecycle.state === 'INITIALIZATION_IN_PROGRESS'
            ? 'Authoritative state journal initialization is incomplete.'
            : 'Authoritative state journal failed to initialize.';
  recordPersistenceCommitFailure(new PersistenceUnavailableError(lastPersistenceError));
  logger.error('operational_state_unavailable', {
    mode,
    journalState: lifecycle.state,
    hasSentinel: lifecycle.hasSentinel,
    sentinelValid: lifecycle.sentinelValid,
    wasInitializedInProcess: lifecycle.wasInitializedInProcess,
  });
}

export async function initializePersistence(): Promise<void> {
  if (getPersistenceBackendMode() === 'firestore') {
    try {
      const snapshot = await loadPersistedStateFromFirestore();
      applySnapshot(snapshot);
      pendingMutations.clear();
      markPersistenceHydrated(true);
      persistenceReady = true;
      lastPersistenceError = null;
      logger.info('firestore_state_hydrated', {
        users: usersStore.size,
        applications: applicationsStore.size,
        payments: paymentTransactionsStore.size,
        vaultMeta: vaultMetaStore.size,
        tombstones: deletionTombstonesStore.length,
        auditLogs: auditLogStore.length,
      });
    } catch (err) {
      markPersistenceHydrated(false);
      persistenceReady = false;
      lastPersistenceError = err instanceof Error ? err.message : String(err);
      logger.error('firestore_hydration_failed', { error: lastPersistenceError });
      throw err;
    }
    return;
  }
  reloadOperationalStateFromPersistence();
  pendingMutations.clear();
}

/**
 * Re-reads authoritative state from the active backend without dropping pending local mutations.
 */
export async function reconcileAndReloadFromPersistence(): Promise<void> {
  await commitQueue;
  await initializePersistence();
}

/**
 * Synchronous durable flush strictly for `local_journal` mode.
 * Fails loudly in `firestore` mode so fire-and-forget writes are impossible.
 */
export function flushOperationalState(): void {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    throw new PersistenceUnavailableError(
      'flushOperationalState() cannot be called in firestore mode. Await flushOperationalStateAsync() instead.'
    );
  }
  const snapshot = buildSnapshot();
  try {
    savePersistedStateSync(snapshot);
    pendingMutations.clear();
    persistenceReady = true;
    lastPersistenceError = null;
  } catch (err) {
    persistenceReady = false;
    lastPersistenceError = err instanceof Error ? err.message : String(err);
    logger.error('state_flush_failed', { mode, error: lastPersistenceError });
    throw err;
  }
}

/**
 * Awaited durable persistence commit.
 * - In `local_journal` mode: writes atomic checksummed schema-v2 journal synchronously.
 * - In `firestore` mode: commits ONLY queued dirty deltas and explicit deletions via a
 *   serialized promise mutex, awaits completion, and throws PersistenceUnavailableError
 *   (mapped to HTTP 503) if the database rejects or fails.
 */
export async function flushOperationalStateAsync(): Promise<void> {
  const mode = getPersistenceBackendMode();
  if (mode === 'local_journal') {
    flushOperationalState();
    return;
  }

  // Queue this commit strictly after any in-flight commit to guarantee FIFO ordering
  const runCommit = async () => {
    if (pendingMutations.size === 0) return;

    const entries = Array.from(pendingMutations.entries());
    const ops = entries.map(([, op]) => op);
    pendingMutations.clear();

    try {
      await commitFirestoreMutations(ops);
      persistenceReady = true;
      lastPersistenceError = null;
    } catch (err) {
      // Restore only ops that weren't replaced by a newer mutation while this commit was in flight
      for (const [k, op] of entries) {
        if (!pendingMutations.has(k)) {
          pendingMutations.set(k, op);
        }
      }
      persistenceReady = false;
      lastPersistenceError = err instanceof Error ? err.message : String(err);
      recordPersistenceCommitFailure(err);
      logger.error('firestore_commit_failed', {
        error: lastPersistenceError,
        pendingOps: pendingMutations.size,
      });
      throw err;
    }
  };

  const next = commitQueue.then(runCommit, runCommit);
  // Keep queue chain alive even if an individual caller's commit rejects
  commitQueue = next.catch(() => undefined);
  await next;
}

export function getOperationalPersistenceHealth() {
  const status = getPersistenceStatus();
  return {
    mode: status.mode,
    ready: status.ready && persistenceReady,
    hydrated: status.hydrated,
    pendingMutations: pendingMutations.size,
    lastError: lastPersistenceError,
  };
}

/** Test-only hook to exercise fail-closed 503 middleware behavior without altering production paths. */
export function setPersistenceReadyForTest(ready: boolean, error: string | null = null): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('setPersistenceReadyForTest may only be called in test mode.');
  }
  markPersistenceHydrated(ready);
  persistenceReady = ready;
  lastPersistenceError = error;
}

export function logAudit(entry: {
  actorId: string;
  actorLabel: string;
  actorRole: AuditEvent['actorRole'];
  action: AuditAction;
  targetSummary: string;
  outcome: AuditEvent['outcome'];
}): AuditEvent {
  const now = new Date();
  const event: AuditEvent = {
    id: generateRefId('AUD', 4),
    ...entry,
    timestamp: formatTimeAgo(now),
    createdAtMs: now.getTime(),
    createdAtIso: now.toISOString(),
  };
  auditLogStore.unshift(event);
  if (auditLogStore.length > 500) {
    auditLogStore.length = 500;
  }
  markAuditDirty(event);
  logger.info('audit_event', {
    action: entry.action,
    outcome: entry.outcome,
    role: entry.actorRole,
    target: entry.targetSummary.slice(0, 120),
  });
  if (getPersistenceBackendMode() === 'local_journal') {
    try {
      flushOperationalState();
    } catch (err) {
      logger.error('audit_persist_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return event;
}

export async function logAuditAsync(entry: {
  actorId: string;
  actorLabel: string;
  actorRole: AuditEvent['actorRole'];
  action: AuditAction;
  targetSummary: string;
  outcome: AuditEvent['outcome'];
}): Promise<AuditEvent> {
  const event = logAudit(entry);
  await flushOperationalStateAsync();
  return event;
}

export function pushNotification(
  input: Omit<ServerNotification, 'id' | 'timestamp' | 'readBy'>
): ServerNotification {
  const now = new Date();
  const item: ServerNotification = {
    ...input,
    id: `NTF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    timestamp: formatTimeAgo(now),
    createdAtMs: now.getTime(),
    createdAtIso: now.toISOString(),
    readBy: new Set<string>(),
  };
  notificationsStore.unshift(item);
  if (notificationsStore.length > 200) {
    notificationsStore.length = 200;
  }
  markNotificationDirty(item);
  if (getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }
  return item;
}

export async function pushNotificationAsync(
  input: Omit<ServerNotification, 'id' | 'timestamp' | 'readBy'>
): Promise<ServerNotification> {
  const item = pushNotification(input);
  await flushOperationalStateAsync();
  return item;
}

// Synchronously hydrate local journal on module load so existing scripts/tests see persisted state immediately
if (getPersistenceBackendMode() === 'local_journal') {
  reloadOperationalStateFromPersistence();
}
