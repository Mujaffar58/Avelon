import crypto from 'crypto';
import type {
  AuditAction,
  AuditEvent,
  EncryptedVaultFile,
  PaymentTransaction,
  ServerAppMessage,
  ServerApplication,
  ServerNotification,
  ServerSession,
  ServerSupportTicket,
  ServerUser,
} from '../types/index.js';
import { formatTimeAgo } from '../utils/formatting.js';
import { generateRefId } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import {
  getPersistenceStatus,
  loadPersistedStateFromFirestore,
  loadPersistedStateSync,
  persistStateToFirestoreBatch,
  savePersistedStateSync,
  type PersistedNotification,
  type PersistedRuntimeState,
  type PersistedStateSnapshot,
  type PersistedVaultMeta,
} from './persistence.js';
import { getPersistenceBackendMode } from '../config/env.js';

/**
 * Durable operational repository backing AVELON backend routes.
 * - Default preview mode (`PERSISTENCE_BACKEND=local_journal`): crash-safe atomic JSON journal
 *   in `.avelon-data/avelon-state-v1.json` (mode 0o600) so records, locks, idempotency sets,
 *   and audit logs survive server restarts without requiring IAM grants on Starter Tier projects.
 * - Upgraded Cloud Run / Blaze mode (`PERSISTENCE_BACKEND=firestore`): hydrates from and commits
 *   to Cloud Firestore via Firebase Admin SDK using Application Default Credentials (no private keys).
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

export const runtimeState: PersistedRuntimeState = {
  claimedAdminPasskeyHash: null,
  claimedAdminAt: null,
  claimedAdminByLabel: 'Primary Admin',
  claimedAdminId: null,
  provisioningLocked: false,
  commissionRatePercent: 60,
  adminFailedAttempts: 0,
  adminLockedUntil: 0,
};

let persistenceReady = true;
let lastPersistenceError: string | null = null;

function buildSnapshot(): PersistedStateSnapshot {
  const messagesObj: Record<string, ServerAppMessage[]> = {};
  for (const [appId, list] of messagesStore.entries()) {
    messagesObj[appId] = list;
  }

  const notifications: PersistedNotification[] = notificationsStore.map((n) => ({
    id: n.id,
    recipientScope: n.recipientScope,
    kind: n.kind,
    title: n.title,
    message: n.message,
    targetScreen: n.targetScreen,
    timestamp: n.timestamp,
    readBy: Array.from(n.readBy),
  }));

  return {
    users: Array.from(usersStore.values()),
    sessions: Array.from(sessionsStore.values()),
    applications: Array.from(applicationsStore.values()),
    messages: messagesObj,
    tickets: Array.from(ticketsStore.values()),
    notifications,
    vaultMeta: Array.from(vaultMetaStore.values()),
    payments: Array.from(paymentTransactionsStore.values()),
    processedWebhooks: Array.from(processedWebhookPayments.values()),
    auditLogs: auditLogStore.slice(0, 500),
    runtimeState: { ...runtimeState },
  };
}

function applySnapshot(snapshot: PersistedStateSnapshot): void {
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
  }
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
      persistenceReady = true;
      lastPersistenceError = null;
      logger.info('firestore_state_hydrated', {
        users: usersStore.size,
        applications: applicationsStore.size,
        payments: paymentTransactionsStore.size,
        auditLogs: auditLogStore.length,
      });
    } catch (err) {
      persistenceReady = false;
      lastPersistenceError = err instanceof Error ? err.message : String(err);
      logger.error('firestore_hydration_failed', { error: lastPersistenceError });
      throw err;
    }
    return;
  }
  reloadOperationalStateFromPersistence();
  persistenceReady = true;
  lastPersistenceError = null;
}

/**
 * Flush operational state synchronously in local_journal mode.
 * Throws PersistenceUnavailableError if durable write fails — callers must NOT report success.
 */
export function flushOperationalState(): void {
  const mode = getPersistenceBackendMode();
  const snapshot = buildSnapshot();
  if (mode === 'local_journal') {
    try {
      savePersistedStateSync(snapshot);
      persistenceReady = true;
      lastPersistenceError = null;
    } catch (err) {
      persistenceReady = false;
      lastPersistenceError = err instanceof Error ? err.message : String(err);
      logger.error('state_flush_failed', { mode, error: lastPersistenceError });
      throw err;
    }
    return;
  }
  // In Firestore mode, trigger async durable commit and track errors
  void persistStateToFirestoreBatch(snapshot).catch((err) => {
    persistenceReady = false;
    lastPersistenceError = err instanceof Error ? err.message : String(err);
    logger.error('firestore_batch_flush_failed', { error: lastPersistenceError });
  });
}

export async function flushOperationalStateAsync(): Promise<void> {
  const snapshot = buildSnapshot();
  if (getPersistenceBackendMode() === 'firestore') {
    try {
      await persistStateToFirestoreBatch(snapshot);
      persistenceReady = true;
      lastPersistenceError = null;
    } catch (err) {
      persistenceReady = false;
      lastPersistenceError = err instanceof Error ? err.message : String(err);
      logger.error('firestore_flush_failed', { error: lastPersistenceError });
      throw err;
    }
    return;
  }
  flushOperationalState();
}

export function getOperationalPersistenceHealth() {
  const status = getPersistenceStatus();
  return {
    mode: status.mode,
    ready: status.ready && persistenceReady,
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
  const event: AuditEvent = {
    id: generateRefId('AUD', 4),
    ...entry,
    timestamp: formatTimeAgo(new Date()),
  };
  auditLogStore.unshift(event);
  if (auditLogStore.length > 500) {
    auditLogStore.length = 500;
  }
  logger.info('audit_event', {
    action: entry.action,
    outcome: entry.outcome,
    role: entry.actorRole,
    target: entry.targetSummary.slice(0, 120),
  });
  try {
    flushOperationalState();
  } catch (err) {
    // Do not throw recursive error while logging audit events, but preserve loud error log
    logger.error('audit_persist_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return event;
}

export function pushNotification(
  input: Omit<ServerNotification, 'id' | 'timestamp' | 'readBy'>
): ServerNotification {
  const item: ServerNotification = {
    ...input,
    id: `NTF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    timestamp: formatTimeAgo(new Date()),
    readBy: new Set<string>(),
  };
  notificationsStore.unshift(item);
  if (notificationsStore.length > 200) {
    notificationsStore.length = 200;
  }
  flushOperationalState();
  return item;
}

// Synchronously hydrate local journal on module load so existing scripts/tests see persisted state immediately
if (getPersistenceBackendMode() === 'local_journal') {
  reloadOperationalStateFromPersistence();
}
