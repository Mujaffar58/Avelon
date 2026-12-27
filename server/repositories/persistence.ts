import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';
import {
  CATALOGUE_DATA_DIR,
  FIREBASE_CONFIG,
  STATE_JOURNAL_FILE_PATH,
  VAULT_BLOBS_DIR,
  getPersistenceBackendMode,
  type PersistenceBackendMode,
} from '../config/env.js';
import type {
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
import { logger } from '../utils/logger.js';

export class PersistenceUnavailableError extends Error {
  readonly code = 'PERSISTENCE_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'PersistenceUnavailableError';
  }
}

export interface PersistedRuntimeState {
  claimedAdminPasskeyHash: string | null;
  claimedAdminAt: string | null;
  claimedAdminByLabel: string;
  claimedAdminId: string | null;
  provisioningLocked: boolean;
  commissionRatePercent: number;
  adminFailedAttempts: number;
  adminLockedUntil: number;
}

export interface PersistedNotification {
  id: string;
  recipientScope: ServerNotification['recipientScope'];
  kind: ServerNotification['kind'];
  title: string;
  message: string;
  targetScreen: ServerNotification['targetScreen'];
  timestamp: string;
  readBy: string[];
}

export interface PersistedVaultMeta {
  fileId: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  originalSizeBytes: number;
  sha256Short: string;
  uploadedAt: string;
  linkedAppId?: string;
  blobStoredOnDisk: boolean;
}

export interface PersistedStateSnapshot {
  users: ServerUser[];
  sessions: ServerSession[];
  applications: ServerApplication[];
  messages: Record<string, ServerAppMessage[]>;
  tickets: ServerSupportTicket[];
  notifications: PersistedNotification[];
  vaultMeta: PersistedVaultMeta[];
  payments: PaymentTransaction[];
  processedWebhooks: string[];
  auditLogs: AuditEvent[];
  runtimeState: PersistedRuntimeState;
}

interface JournalEnvelope {
  schemaVersion: 1;
  savedAtIso: string;
  state: PersistedStateSnapshot;
}

export function getJournalFilePath(): string {
  return (process.env.AVELON_STATE_PATH || '').trim() || STATE_JOURNAL_FILE_PATH;
}

export function getVaultDirPath(): string {
  const customState = (process.env.AVELON_STATE_PATH || '').trim();
  if (customState) {
    return path.join(path.dirname(customState), 'vault');
  }
  return VAULT_BLOBS_DIR;
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

function getFirestoreAdminDb(): Firestore | null {
  if (getPersistenceBackendMode() !== 'firestore') return null;
  if (!FIREBASE_CONFIG.projectId) {
    throw new PersistenceUnavailableError(
      'FIRESTORE_PROJECT_ID is missing while PERSISTENCE_BACKEND=firestore.'
    );
  }
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: FIREBASE_CONFIG.projectId });
  return FIREBASE_CONFIG.firestoreDatabaseId &&
    FIREBASE_CONFIG.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, FIREBASE_CONFIG.firestoreDatabaseId)
    : getFirestore(app);
}

/**
 * Atomic crash-safe write: write to temp file, fsync, then rename over target.
 * Mode 0o600 restricts file permissions to the server process user.
 */
function writeJsonAtomic(filePath: string, payload: unknown): void {
  ensureDir(path.dirname(filePath) || CATALOGUE_DATA_DIR);
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const data = JSON.stringify(payload, null, 2);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpFile, 'w', 0o600);
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpFile, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
    throw new PersistenceUnavailableError(
      `Failed to persist operational state: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export function getPersistenceStatus(): {
  mode: PersistenceBackendMode;
  ready: boolean;
  journalPath?: string;
} {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    return {
      mode,
      ready: Boolean(FIREBASE_CONFIG.projectId),
    };
  }
  return {
    mode,
    ready: true,
    journalPath: getJournalFilePath(),
  };
}

export function loadPersistedStateSync(): PersistedStateSnapshot | null {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    // Firestore hydration is async and happens via hydrateFromFirestoreIfEnabled()
    return null;
  }
  const filePath = getJournalFilePath();
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<JournalEnvelope>;
    if (parsed && parsed.schemaVersion === 1 && parsed.state) {
      return parsed.state;
    }
    throw new Error('Unexpected state journal schema version');
  } catch (err) {
    const backup = `${filePath}.corrupt.${Date.now()}`;
    try {
      fs.renameSync(filePath, backup);
    } catch {
      // ignore rename failure
    }
    logger.error('state_journal_corrupt', {
      error: err instanceof Error ? err.message : String(err),
      backedUpTo: path.basename(backup),
    });
    return null;
  }
}

export function savePersistedStateSync(snapshot: PersistedStateSnapshot): void {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    // Asynchronous Firestore mirror triggered via savePersistedStateAsync()
    // Callers using Firestore mode should await flushOperationalStateAsync()
    return;
  }
  const envelope: JournalEnvelope = {
    schemaVersion: 1,
    savedAtIso: new Date().toISOString(),
    state: snapshot,
  };
  writeJsonAtomic(getJournalFilePath(), envelope);
}

/**
 * Hydrates operational collections from Cloud Firestore via Admin SDK.
 * Activated ONLY when PERSISTENCE_BACKEND=firestore (requires user-owned / upgraded
 * project with roles/datastore.user granted to the runtime service account via ADC).
 */
export async function loadPersistedStateFromFirestore(): Promise<PersistedStateSnapshot> {
  const db = getFirestoreAdminDb();
  if (!db) {
    throw new PersistenceUnavailableError('Firestore Admin backend is not enabled.');
  }
  try {
    const [
      usersSnap,
      sessionsSnap,
      appsSnap,
      ticketsSnap,
      notifsSnap,
      paymentsSnap,
      webhooksSnap,
      auditSnap,
      runtimeSnap,
      vaultMetaSnap,
    ] = await Promise.all([
      db.collection('users').get(),
      db.collection('serverSessions').get(),
      db.collection('applications').get(),
      db.collection('tickets').get(),
      db.collection('serverNotifications').orderBy('timestamp', 'desc').limit(200).get(),
      db.collection('payments').get(),
      db.collection('webhookEvents').get(),
      db.collection('auditLogs').orderBy('timestamp', 'desc').limit(500).get(),
      db.collection('systemConfig').doc('runtime').get(),
      db.collection('vaultMeta').get(),
    ]);

    const messages: Record<string, ServerAppMessage[]> = {};
    for (const appDoc of appsSnap.docs) {
      const msgSnap = await appDoc.ref.collection('messages').get();
      if (!msgSnap.empty) {
        messages[appDoc.id] = msgSnap.docs.map((d) => d.data() as ServerAppMessage);
      }
    }

    return {
      users: usersSnap.docs.map((d) => d.data() as ServerUser),
      sessions: sessionsSnap.docs.map((d) => d.data() as ServerSession),
      applications: appsSnap.docs.map((d) => d.data() as ServerApplication),
      messages,
      tickets: ticketsSnap.docs.map((d) => d.data() as ServerSupportTicket),
      notifications: notifsSnap.docs.map((d) => d.data() as PersistedNotification),
      vaultMeta: vaultMetaSnap.docs.map((d) => d.data() as PersistedVaultMeta),
      payments: paymentsSnap.docs.map((d) => d.data() as PaymentTransaction),
      processedWebhooks: webhooksSnap.docs.map((d) => d.id),
      auditLogs: auditSnap.docs.map((d) => d.data() as AuditEvent),
      runtimeState: (runtimeSnap.exists
        ? (runtimeSnap.data() as PersistedRuntimeState)
        : {
            claimedAdminPasskeyHash: null,
            claimedAdminAt: null,
            claimedAdminByLabel: 'Primary Admin',
            claimedAdminId: null,
            provisioningLocked: false,
            commissionRatePercent: 60,
            adminFailedAttempts: 0,
            adminLockedUntil: 0,
          }),
    };
  } catch (err) {
    throw new PersistenceUnavailableError(
      `Firestore read failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Atomic transactional persistence for critical Firestore mutations (e.g., admin provisioning,
 * payment verification + application update, webhook idempotency).
 */
export async function runFirestoreTransaction<T>(
  fn: (tx: FirebaseFirestore.Transaction, db: Firestore) => Promise<T>
): Promise<T> {
  const db = getFirestoreAdminDb();
  if (!db) {
    throw new PersistenceUnavailableError('Firestore Admin backend is not enabled.');
  }
  return db.runTransaction((tx) => fn(tx, db));
}

export async function persistDocumentToFirestore(
  collectionPath: string,
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
  const db = getFirestoreAdminDb();
  if (!db) return;
  try {
    await db.collection(collectionPath).doc(docId).set(data, { merge: true });
  } catch (err) {
    throw new PersistenceUnavailableError(
      `Firestore write failed for ${collectionPath}/${docId}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

export async function persistStateToFirestoreBatch(
  snapshot: PersistedStateSnapshot
): Promise<void> {
  const db = getFirestoreAdminDb();
  if (!db) return;
  try {
    // Commit runtime config & records in bounded batches (<500 ops each)
    const ops: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, unknown> }> = [
      {
        ref: db.collection('systemConfig').doc('runtime'),
        data: snapshot.runtimeState as unknown as Record<string, unknown>,
      },
    ];
    for (const u of snapshot.users) {
      ops.push({ ref: db.collection('users').doc(u.id), data: u as unknown as Record<string, unknown> });
    }
    for (const s of snapshot.sessions) {
      ops.push({ ref: db.collection('serverSessions').doc(s.id), data: s as unknown as Record<string, unknown> });
    }
    for (const a of snapshot.applications) {
      ops.push({ ref: db.collection('applications').doc(a.id), data: a as unknown as Record<string, unknown> });
    }
    for (const t of snapshot.tickets) {
      ops.push({ ref: db.collection('tickets').doc(t.id), data: t as unknown as Record<string, unknown> });
    }
    for (const p of snapshot.payments) {
      ops.push({ ref: db.collection('payments').doc(p.orderId), data: p as unknown as Record<string, unknown> });
    }
    for (const key of snapshot.processedWebhooks) {
      const safeId = key.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 128);
      ops.push({
        ref: db.collection('webhookEvents').doc(safeId),
        data: { id: key, processedAtIso: new Date().toISOString() },
      });
    }
    for (const n of snapshot.notifications.slice(0, 100)) {
      ops.push({
        ref: db.collection('serverNotifications').doc(n.id),
        data: n as unknown as Record<string, unknown>,
      });
    }
    for (const evt of snapshot.auditLogs.slice(0, 100)) {
      ops.push({
        ref: db.collection('auditLogs').doc(evt.id),
        data: evt as unknown as Record<string, unknown>,
      });
    }
    for (const [appId, thread] of Object.entries(snapshot.messages)) {
      for (const msg of thread) {
        ops.push({
          ref: db.collection('applications').doc(appId).collection('messages').doc(msg.id),
          data: msg as unknown as Record<string, unknown>,
        });
      }
    }

    for (let i = 0; i < ops.length; i += 400) {
      const chunk = ops.slice(i, i + 400);
      const batch = db.batch();
      for (const op of chunk) {
        batch.set(op.ref, op.data, { merge: true });
      }
      await batch.commit();
    }
  } catch (err) {
    throw new PersistenceUnavailableError(
      `Firestore batch commit failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// ---- Encrypted Vault Ciphertext Blob Helpers (strictly path-confined) ----

function resolveVaultBlobPath(fileId: string): string {
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(fileId)) {
    throw new Error('Invalid vault file identifier.');
  }
  const baseDir = path.resolve(getVaultDirPath());
  const resolved = path.resolve(baseDir, `${fileId}.enc.json`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid vault file path.');
  }
  return resolved;
}

export function saveEncryptedVaultBlobSync(entry: EncryptedVaultFile): void {
  const filePath = resolveVaultBlobPath(entry.fileId);
  const serialized = {
    fileId: entry.fileId,
    ownerId: entry.ownerId,
    fileName: entry.fileName,
    mimeType: entry.mimeType,
    originalSizeBytes: entry.originalSizeBytes,
    iv: entry.iv.toString('base64'),
    authTag: entry.authTag.toString('base64'),
    ciphertext: entry.ciphertext.toString('base64'),
    sha256Short: entry.sha256Short,
    uploadedAt: entry.uploadedAt,
    linkedAppId: entry.linkedAppId,
  };
  writeJsonAtomic(filePath, serialized);
}

export function loadEncryptedVaultBlobSync(fileId: string): EncryptedVaultFile | null {
  try {
    const filePath = resolveVaultBlobPath(fileId);
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      fileId: string;
      ownerId: string;
      fileName: string;
      mimeType: string;
      originalSizeBytes: number;
      iv: string;
      authTag: string;
      ciphertext: string;
      sha256Short: string;
      uploadedAt: string;
      linkedAppId?: string;
    };
    return {
      fileId: raw.fileId,
      ownerId: raw.ownerId,
      fileName: raw.fileName,
      mimeType: raw.mimeType,
      originalSizeBytes: raw.originalSizeBytes,
      iv: Buffer.from(raw.iv, 'base64'),
      authTag: Buffer.from(raw.authTag, 'base64'),
      ciphertext: Buffer.from(raw.ciphertext, 'base64'),
      sha256Short: raw.sha256Short,
      uploadedAt: raw.uploadedAt,
      linkedAppId: raw.linkedAppId,
    };
  } catch {
    return null;
  }
}

export function deleteEncryptedVaultBlobSync(fileId: string): void {
  try {
    const filePath = resolveVaultBlobPath(fileId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore missing file cleanup
  }
}
