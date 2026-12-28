import crypto from 'crypto';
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
} from '../types/index.js';
import { generateRefId } from '../utils/crypto.js';
import { formatTimeAgo } from '../utils/formatting.js';
import { logger } from '../utils/logger.js';
import {
  PersistenceUnavailableError,
  commitFirestoreMutations,
  getActiveFirestoreDriver,
  getPersistenceStatus,
  loadPersistedStateFromFirestore,
  loadPersistedStateSync,
  markPersistenceHydrated,
  recordPersistenceCommitFailure,
  sanitizeFirestoreDocId,
  savePersistedStateSync,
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

/**
 * Authoritative account lookup for Firebase & sensitive lifecycle paths.
 * In `firestore` mode, queries `users/{uid}` and `accountRestrictions/{uid}` directly
 * from Firestore and FAILS CLOSED if the read fails (preventing stale-instance bypass).
 */
export async function resolveAuthoritativeUserRecord(uid: string): Promise<
  | { ok: true; user: ServerUser | null; restriction: AccountRestrictionRecord | null; deletedTombstone: boolean }
  | { ok: false; error: string }
> {
  if (!uid) {
    return { ok: true, user: null, restriction: null, deletedTombstone: false };
  }
  const hasTombstone = deletionTombstonesStore.some(
    (tb) => tb.collectionPath === 'users' && tb.docId === uid
  );
  if (getPersistenceBackendMode() !== 'firestore') {
    return {
      ok: true,
      user: usersStore.get(uid) ?? null,
      restriction: accountRestrictionsStore.get(uid) ?? null,
      deletedTombstone: hasTombstone,
    };
  }
  try {
    const driver = getActiveFirestoreDriver();
    const [rawUser, rawRestriction] = await Promise.all([
      driver.getDocument('users', uid),
      driver.getDocument('accountRestrictions', uid),
    ]);
    const user = rawUser ? (rawUser as unknown as ServerUser) : null;
    const restriction = rawRestriction
      ? (rawRestriction as unknown as AccountRestrictionRecord)
      : null;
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
    recordPersistenceCommitFailure(err);
    return {
      ok: false,
      error: 'Unable to verify account status right now. Please try again.',
    };
  }
}

export function revokeAllSessionsForUser(userId: string): number {
  let count = 0;
  for (const s of sessionsStore.values()) {
    if (s.userId === userId && !s.revoked) {
      s.revoked = true;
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
  const loaded = loadPersistedStateSync();
  if (loaded) {
    applySnapshot(loaded);
    logger.info('operational_state_loaded', {
      mode: getPersistenceBackendMode(),
      users: usersStore.size,
      applications: applicationsStore.size,
      payments: paymentTransactionsStore.size,
      vaultMeta: vaultMetaStore.size,
      auditLogs: auditLogStore.length,
      provisioningLocked: runtimeState.provisioningLocked,
    });
  }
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
  markPersistenceHydrated(true);
  persistenceReady = true;
  lastPersistenceError = null;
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
