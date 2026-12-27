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

/**
 * Clean repository abstraction layer.
 * In AI Studio Starter Tier (where IAM-backed Admin SDK writes to Firestore are restricted),
 * these stores hold live backend session/queue/payment caches while permanent persistence lives
 * in Cloud Firestore via the authenticated Firebase Client SDK + hardened firestore.rules.
 * When deployed to a Blaze / Cloud Functions project, swap these methods for Firestore Admin SDK.
 */
export const usersStore = new Map<string, ServerUser>();
export const usersByEmailStore = new Map<string, string>();
export const sessionsStore = new Map<string, ServerSession>();
export const applicationsStore = new Map<string, ServerApplication>();
export const messagesStore = new Map<string, ServerAppMessage[]>();
export const ticketsStore = new Map<string, ServerSupportTicket>();
export const notificationsStore: ServerNotification[] = [];
export const encryptedVaultFilesStore = new Map<string, EncryptedVaultFile>();
export const paymentTransactionsStore = new Map<string, PaymentTransaction>(); // keyed by orderId
export const processedWebhookPayments = new Set<string>();
export const auditLogStore: AuditEvent[] = [];

export const runtimeState = {
  claimedAdminPasskeyHash: null as string | null,
  claimedAdminAt: null as string | null,
  claimedAdminByLabel: 'Primary Admin',
  commissionRatePercent: 60,
};

export function logAudit(entry: {
  actorId: string;
  actorLabel: string;
  actorRole: AuditEvent['actorRole'];
  action: AuditAction;
  targetSummary: string;
  outcome: AuditEvent['outcome'];
}): AuditEvent {
  const event: AuditEvent = {
    id: generateRefId('AUD', 3),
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
  return event;
}

export function pushNotification(
  input: Omit<ServerNotification, 'id' | 'timestamp' | 'readBy'>
): ServerNotification {
  const item: ServerNotification = {
    ...input,
    id: `NTF-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    timestamp: formatTimeAgo(new Date()),
    readBy: new Set<string>(),
  };
  notificationsStore.unshift(item);
  if (notificationsStore.length > 200) {
    notificationsStore.length = 200;
  }
  return item;
}
