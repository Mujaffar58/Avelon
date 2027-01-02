import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { CatalogueState, CatalogueVersionEntry } from '../../src/types/catalogue.js';
import {
  CATALOGUE_DATA_DIR,
  FIREBASE_CONFIG,
  STATE_JOURNAL_FILE_PATH,
  VAULT_BLOBS_DIR,
  getPersistenceBackendMode,
  type PersistenceBackendMode,
} from '../config/env.js';
import type {
  AccountRestrictionRecord,
  AuditEvent,
  EncryptedVaultFile,
  PasswordResetTokenRecord,
  PaymentTransaction,
  ServerAppMessage,
  ServerApplication,
  ServerNotification,
  ServerSession,
  ServerSupportTicket,
  SupportTicketMessage,
  ServerUser,
  UtrReservationRecord,
} from '../types/index.js';
import { logger } from '../utils/logger.js';

export const CURRENT_JOURNAL_SCHEMA_VERSION = 2;
export const MAX_FIRESTORE_BATCH_OPS = 400; // Safe margin below Firestore 500-op hard limit
export const MAX_FIRESTORE_DOC_BYTES = 900_000; // Safe margin below Firestore 1 MiB hard limit

export class PersistenceUnavailableError extends Error {
  readonly code = 'PERSISTENCE_UNAVAILABLE';
  readonly partialCommit?: {
    operationId: string;
    committedBatches: number;
    totalBatches: number;
    failedAtBatch: number;
  };

  constructor(
    message: string,
    partialCommit?: {
      operationId: string;
      committedBatches: number;
      totalBatches: number;
      failedAtBatch: number;
    }
  ) {
    super(message);
    this.name = 'PersistenceUnavailableError';
    this.partialCommit = partialCommit;
  }
}

export class PersistenceConflictError extends Error {
  readonly code = 'PERSISTENCE_CONFLICT';
  constructor(message: string) {
    super(message);
    this.name = 'PersistenceConflictError';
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
  docVersion?: number;
}

export interface PersistedNotification {
  id: string;
  recipientScope: ServerNotification['recipientScope'];
  kind: ServerNotification['kind'];
  title: string;
  message: string;
  targetScreen: ServerNotification['targetScreen'];
  timestamp: string;
  createdAtMs?: number;
  createdAtIso?: string;
  readBy: string[];
}

export const MESSAGE_HYDRATION_CONCURRENCY = 10;
export const MAX_NOTIFICATIONS_HYDRATE = 200;
export const MAX_AUDIT_LOGS_HYDRATE = 500;

export interface ColdStartMetrics {
  measuredAtIso: string;
  durationMs: number;
  collectionReads: number;
  messageThreadQueries: number;
  totalDocsRead: number;
  messageThreadsLoaded: number;
  messageThreadsFailed: number;
  missingOptionalCollections: string[];
  heapUsedBytes: number;
  rssBytes: number;
  concurrencyLimit: number;
  orderingApplied: boolean;
}

export interface PaginatedSlice<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
}

function extractSortTimestampMs(record: Record<string, unknown>, fallbackId?: string): number {
  if (typeof record.createdAtMs === 'number' && Number.isFinite(record.createdAtMs)) {
    return record.createdAtMs;
  }
  if (typeof record.createdAtIso === 'string') {
    const parsed = Date.parse(record.createdAtIso);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof record.timestamp === 'string') {
    const parsed = Date.parse(record.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof fallbackId === 'string') {
    return 0;
  }
  return 0;
}

export function sortRecordsDescending<T extends object>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const ta = extractSortTimestampMs(recA, typeof recA.id === 'string' ? recA.id : undefined);
    const tb = extractSortTimestampMs(recB, typeof recB.id === 'string' ? recB.id : undefined);
    if (tb !== ta) return tb - ta;
    const idA = String(recA.id ?? '');
    const idB = String(recB.id ?? '');
    return idB.localeCompare(idA);
  });
}

export function paginateRecords<T>(
  items: T[],
  options?: { limit?: number; offset?: number }
): PaginatedSlice<T> {
  const limit = Math.min(200, Math.max(1, Math.floor(options?.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const slice = items.slice(offset, offset + limit);
  const nextOffset = offset + slice.length < items.length ? offset + slice.length : null;
  return {
    items: slice,
    total: items.length,
    hasMore: nextOffset !== null,
    nextOffset,
  };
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
  storageBackend?: 'local_encrypted' | 'firebase_storage';
  storageObjectPath?: string;
}

export interface DeletionTombstone {
  id: string;
  collectionPath: string;
  docId: string;
  actorId: string;
  reason: string;
  deletedAtIso: string;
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
  deletionTombstones?: DeletionTombstone[];
  accountRestrictions?: AccountRestrictionRecord[];
  passwordResetTokens?: PasswordResetTokenRecord[];
  utrReservations?: UtrReservationRecord[];
}

export interface PendingBatchMutation {
  type: 'set' | 'delete';
  collectionPath: string;
  docId: string;
  data?: Record<string, unknown>;
  merge?: boolean;
  expectedDocVersion?: number;
}

export interface CataloguePersistenceBundle {
  published: CatalogueState | null;
  draft: CatalogueState | null;
  versions: CatalogueVersionEntry[];
}

/**
 * Minimal Firestore driver abstraction so Stage 3.1 contract tests can exercise
 * awaited commits, batch splitting, optimistic concurrency, deletions, and failure
 * injection (HTTP 503) without needing live IAM credentials or a Java emulator.
 * Default implementation uses the real `firebase-admin/firestore` SDK (ADC only).
 */
export interface TransactionDocRef {
  collectionPath: string;
  docId: string;
}

export interface FirestoreTransactionContext {
  get(ref: TransactionDocRef): Promise<Record<string, unknown> | null>;
  queryByFieldEquals(
    collectionPath: string,
    field: string,
    value: string | number | boolean
  ): Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  set(
    ref: TransactionDocRef,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ): void;
  delete(ref: TransactionDocRef): void;
}

export interface FirestoreDriver {
  listCollection(collectionPath: string): Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  getDocument(collectionPath: string, docId: string): Promise<Record<string, unknown> | null>;
  queryByFieldEquals?(
    collectionPath: string,
    field: string,
    value: string | number | boolean
  ): Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  setDocument(
    collectionPath: string,
    docId: string,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ): Promise<void>;
  deleteDocument(collectionPath: string, docId: string): Promise<void>;
  commitBatch(
    ops: Array<{
      type: 'set' | 'delete';
      collectionPath: string;
      docId: string;
      data?: Record<string, unknown>;
      merge?: boolean;
    }>
  ): Promise<void>;
  runVersionedTransaction(params: {
    collectionPath: string;
    docId: string;
    expectedVersion?: number;
    updater: (current: Record<string, unknown> | null) => Record<string, unknown>;
  }): Promise<Record<string, unknown>>;
  runTransaction?<T>(fn: (tx: FirestoreTransactionContext) => Promise<T>): Promise<T>;
  probeReadWrite(): Promise<{ readOk: boolean; writeOk: boolean }>;
}

/**
 * Durable object-storage abstraction for AES-256-GCM encrypted vault ciphertext blobs.
 * Default implementation uses `firebase-admin/storage` with private ACL, zero public URLs,
 * and backend-mediated authorization (does NOT rely on cross-service Storage rules targeting
 * a named Firestore database).
 */
export interface VaultObjectStorageDriver {
  putObject(objectPath: string, data: Buffer, contentType: string): Promise<void>;
  getObject(objectPath: string): Promise<Buffer | null>;
  deleteObject(objectPath: string): Promise<void>;
  probe(): Promise<boolean>;
}

interface JournalEnvelopeV1 {
  schemaVersion: 1;
  savedAtIso: string;
  state: PersistedStateSnapshot;
}

interface JournalEnvelopeV2 {
  schemaVersion: 2;
  savedAtIso: string;
  integritySha256: string;
  state: PersistedStateSnapshot;
}

let testFirestoreDriver: FirestoreDriver | null = null;
let testStorageDriver: VaultObjectStorageDriver | null = null;
let persistenceMetrics = {
  hydrated: false,
  lastSuccessfulCommitIso: null as string | null,
  lastFailedCommitIso: null as string | null,
  lastError: null as string | null,
  unresolvedFailures: 0,
  totalCommits: 0,
  totalBatchesCommitted: 0,
};

export function setPersistenceDriversForTest(drivers: {
  firestore?: FirestoreDriver | null;
  storage?: VaultObjectStorageDriver | null;
}): void {
  if ('firestore' in drivers) testFirestoreDriver = drivers.firestore ?? null;
  if ('storage' in drivers) testStorageDriver = drivers.storage ?? null;
}

export function resetPersistenceMetricsForTest(): void {
  persistenceMetrics = {
    hydrated: false,
    lastSuccessfulCommitIso: null,
    lastFailedCommitIso: null,
    lastError: null,
    unresolvedFailures: 0,
    totalCommits: 0,
    totalBatchesCommitted: 0,
  };
}

let lastColdStartMetrics: ColdStartMetrics | null = null;

export function getLastColdStartMetrics(): ColdStartMetrics | null {
  return lastColdStartMetrics ? { ...lastColdStartMetrics } : null;
}

export function markPersistenceHydrated(hydrated: boolean): void {
  persistenceMetrics.hydrated = hydrated;
}

export function recordPersistenceCommitSuccess(batchesCommitted = 1): void {
  persistenceMetrics.lastSuccessfulCommitIso = new Date().toISOString();
  persistenceMetrics.totalCommits += 1;
  persistenceMetrics.totalBatchesCommitted += batchesCommitted;
  persistenceMetrics.lastError = null;
  persistenceMetrics.unresolvedFailures = 0;
}

export function recordPersistenceCommitFailure(err: unknown): void {
  persistenceMetrics.lastFailedCommitIso = new Date().toISOString();
  persistenceMetrics.unresolvedFailures += 1;
  persistenceMetrics.lastError = redactPersistenceError(err);
}

function redactPersistenceError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Strip any bearer tokens, private keys, email addresses, or full absolute paths from diagnostic logs
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/-----BEGIN[^-]+-----/g, '[KEY_REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL_REDACTED]')
    .replace(/[A-Za-z]:\\[^\s:'"]+/g, '[FILE_PATH]')
    .replace(/\/[^\s:'"]+\.(json|initialized|tmp|lock)/gi, '[FILE_PATH]')
    .replace(/\/(?:[A-Za-z0-9._-]+\/){2,}[A-Za-z0-9._-]+/g, '[FILE_PATH]')
    .slice(0, 280);
}

export type JournalLifecycleState =
  | 'NEVER_INITIALIZED'
  | 'INITIALIZATION_IN_PROGRESS'
  | 'INITIALIZED'
  | 'INITIALIZATION_FAILED'
  | 'JOURNAL_MISSING_AFTER_INITIALIZATION'
  | 'JOURNAL_CORRUPT'
  | 'SENTINEL_WRITE_FAILED'
  | 'RECOVERY_IN_PROGRESS';

export interface JournalInitializationSentinel {
  schemaVersion: 1;
  journalSchemaVersion: number;
  initializedAtIso: string;
  lastJournalSavedAtIso: string;
  journalFileName: string;
  integritySha256?: string;
  restoredFromBackupAtIso?: string;
}

export interface SentinelIoFaultHooksForTest {
  onBeforeTempWrite?: (targetPath: string) => void;
  onBeforeFileFsync?: (targetPath: string) => void;
  onBeforeRename?: (targetPath: string) => void;
  onBeforeDirFsync?: (dirPath: string) => void;
  onAfterSentinelRenameBeforeVerify?: (sentinelPath: string) => void;
}

let testIoFaultHooks: SentinelIoFaultHooksForTest | null = null;

function isTestFaultHooksAllowed(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.AVELON_ALLOW_TEST_FAULTS === '1';
}

export function setPersistenceIoFaultHooksForTest(hooks: SentinelIoFaultHooksForTest | null): void {
  if (hooks !== null && !isTestFaultHooksAllowed()) {
    throw new Error('Persistence I/O fault hooks are strictly disabled outside test environments.');
  }
  testIoFaultHooks = hooks;
}

function getActiveFaultHooks(): SentinelIoFaultHooksForTest | null {
  return isTestFaultHooksAllowed() ? testIoFaultHooks : null;
}

const initializedJournalPaths = new Set<string>();
const initFailedJournalPaths = new Map<string, string>();
const sentinelWriteFailedJournalPaths = new Map<string, string>();
const journalCorruptPaths = new Map<string, string>();
const journalOperationStateMap = new Map<
  string,
  'INITIALIZATION_IN_PROGRESS' | 'RECOVERY_IN_PROGRESS'
>();

const STALE_TEMP_FILE_MS = 60_000;
const SENTINEL_LOCK_STALE_MS = 15_000;
const SENTINEL_LOCK_WAIT_MS = 5_000;

export function getJournalFilePath(): string {
  return (process.env.AVELON_STATE_PATH || '').trim() || STATE_JOURNAL_FILE_PATH;
}

export function getJournalSentinelPath(filePath = getJournalFilePath()): string {
  return `${path.resolve(filePath)}.initialized`;
}

export function getJournalSentinelLockPath(filePath = getJournalFilePath()): string {
  return `${getJournalSentinelPath(filePath)}.lock`;
}

export function markJournalInitialized(filePath = getJournalFilePath()): void {
  const resolved = path.resolve(filePath);
  initializedJournalPaths.add(resolved);
  initFailedJournalPaths.delete(resolved);
  sentinelWriteFailedJournalPaths.delete(resolved);
  journalCorruptPaths.delete(resolved);
  journalOperationStateMap.delete(resolved);
}

export function markJournalInitFailed(reason: string, filePath = getJournalFilePath()): void {
  const resolved = path.resolve(filePath);
  initFailedJournalPaths.set(resolved, redactPersistenceError(reason));
  journalOperationStateMap.delete(resolved);
}

export function clearJournalInitFailed(filePath = getJournalFilePath()): void {
  const resolved = path.resolve(filePath);
  initFailedJournalPaths.delete(resolved);
  sentinelWriteFailedJournalPaths.delete(resolved);
  journalCorruptPaths.delete(resolved);
}

export function markSentinelWriteFailed(reason: string, filePath = getJournalFilePath()): void {
  const resolved = path.resolve(filePath);
  sentinelWriteFailedJournalPaths.set(resolved, redactPersistenceError(reason));
  journalOperationStateMap.delete(resolved);
}

export function markJournalCorruptState(reason: string, filePath = getJournalFilePath()): void {
  const resolved = path.resolve(filePath);
  journalCorruptPaths.set(resolved, redactPersistenceError(reason));
  journalOperationStateMap.delete(resolved);
}

export function setJournalOperationInProgress(
  filePath: string,
  op: 'INITIALIZATION_IN_PROGRESS' | 'RECOVERY_IN_PROGRESS' | null
): void {
  const resolved = path.resolve(filePath);
  if (op === null) {
    journalOperationStateMap.delete(resolved);
    return;
  }
  journalOperationStateMap.set(resolved, op);
}

export function resetJournalLifecycleStateForTest(filePath?: string): void {
  if (filePath) {
    const resolved = path.resolve(filePath);
    initializedJournalPaths.delete(resolved);
    initFailedJournalPaths.delete(resolved);
    sentinelWriteFailedJournalPaths.delete(resolved);
    journalCorruptPaths.delete(resolved);
    journalOperationStateMap.delete(resolved);
    return;
  }
  initializedJournalPaths.clear();
  initFailedJournalPaths.clear();
  sentinelWriteFailedJournalPaths.clear();
  journalCorruptPaths.clear();
  journalOperationStateMap.clear();
  testIoFaultHooks = null;
}

export function resetPersistenceHealthAfterHydration(): void {
  persistenceMetrics.hydrated = true;
  persistenceMetrics.unresolvedFailures = 0;
  persistenceMetrics.lastError = null;
}

function fsExistsSafe(filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

/**
 * Syncs parent directory entry metadata after an atomic rename on POSIX systems.
 * On Windows (win32), directory-descriptor fsync is not supported by NTFS/Node;
 * that platform limitation is documented explicitly in audit reports.
 */
export function fsyncParentDirectory(dirPath: string): void {
  const hooks = getActiveFaultHooks();
  hooks?.onBeforeDirFsync?.(dirPath);
  if (process.platform === 'win32') {
    return;
  }
  let dirFd: number | null = null;
  try {
    dirFd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(dirFd);
  } finally {
    if (dirFd !== null) {
      try {
        fs.closeSync(dirFd);
      } catch {
        // ignore close error after fsync outcome is captured
      }
    }
  }
}

function sleepSyncMs(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Minimal bounded wait for synchronous sentinel lock contention
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(25, Math.max(1, end - Date.now())));
  }
}

export function cleanupStaleTempFilesSafe(targetFilePath: string): number {
  const resolved = path.resolve(targetFilePath);
  const dir = path.dirname(resolved);
  const prefix = `${path.basename(resolved)}.`;
  let removed = 0;
  try {
    if (!fsExistsSafe(dir)) return 0;
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const fullPath = path.join(dir, name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && now - stat.mtimeMs > STALE_TEMP_FILE_MS) {
          fs.unlinkSync(fullPath);
          removed += 1;
        }
      } catch {
        // Another process may have renamed/removed the temp file
      }
    }
  } catch {
    // Best-effort stale temp sweep must never hide primary I/O failure
  }
  return removed;
}

function acquireSentinelLockSync(journalFilePath: string): { lockPath: string; fd: number } {
  const resolved = path.resolve(journalFilePath);
  ensureDir(path.dirname(resolved) || CATALOGUE_DATA_DIR);
  const lockPath = getJournalSentinelLockPath(resolved);
  const deadline = Date.now() + SENTINEL_LOCK_WAIT_MS;
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(fd, `${process.pid}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`, 'utf8');
      return { lockPath, fd };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        throw new PersistenceUnavailableError(
          `Failed to acquire sentinel lock: ${redactPersistenceError(err)}`
        );
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > SENTINEL_LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Released concurrently; retry immediately
        continue;
      }
      if (Date.now() >= deadline) {
        throw new PersistenceUnavailableError('Timed out waiting for journal sentinel lock.');
      }
      sleepSyncMs(15 + Math.floor(Math.random() * 25));
    }
  }
}

function releaseSentinelLockSync(lock: { lockPath: string; fd: number }): void {
  try {
    fs.closeSync(lock.fd);
  } catch {
    // ignore close error
  }
  try {
    fs.unlinkSync(lock.lockPath);
  } catch {
    // ignore unlink error
  }
}

export function validateSentinelFileNonDestructive(
  sentinelPath: string,
  expectedJournalFileName: string,
  expectedIntegritySha256?: string
): {
  valid: boolean;
  sentinel: JournalInitializationSentinel | null;
  error?: string;
} {
  try {
    const raw = fs.readFileSync(sentinelPath, 'utf8');
    if (!raw.trim()) {
      return { valid: false, sentinel: null, error: 'Sentinel file is empty' };
    }
    const parsed = JSON.parse(raw) as Partial<JournalInitializationSentinel>;
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, sentinel: null, error: 'Sentinel payload is not an object' };
    }
    if (parsed.schemaVersion !== 1) {
      return { valid: false, sentinel: null, error: 'Unexpected sentinel schemaVersion' };
    }
    if (
      parsed.journalSchemaVersion !== undefined &&
      (typeof parsed.journalSchemaVersion !== 'number' ||
        !Number.isFinite(parsed.journalSchemaVersion) ||
        parsed.journalSchemaVersion < 1)
    ) {
      return { valid: false, sentinel: null, error: 'Invalid sentinel journalSchemaVersion' };
    }
    if (
      typeof parsed.initializedAtIso !== 'string' ||
      !Number.isFinite(Date.parse(parsed.initializedAtIso))
    ) {
      return { valid: false, sentinel: null, error: 'Invalid sentinel initializedAtIso' };
    }
    if (
      typeof parsed.lastJournalSavedAtIso !== 'string' ||
      !Number.isFinite(Date.parse(parsed.lastJournalSavedAtIso))
    ) {
      return { valid: false, sentinel: null, error: 'Invalid sentinel lastJournalSavedAtIso' };
    }
    if (parsed.journalFileName !== expectedJournalFileName) {
      return { valid: false, sentinel: null, error: 'Sentinel journalFileName mismatch' };
    }
    if (
      expectedIntegritySha256 &&
      parsed.integritySha256 &&
      parsed.integritySha256 !== expectedIntegritySha256
    ) {
      return { valid: false, sentinel: null, error: 'Sentinel integritySha256 mismatch' };
    }
    return { valid: true, sentinel: parsed as JournalInitializationSentinel };
  } catch (err) {
    return { valid: false, sentinel: null, error: redactPersistenceError(err) };
  }
}

export function writeJournalSentinelAtomic(
  filePath = getJournalFilePath(),
  options?: {
    restoredFromBackup?: boolean;
    journalSchemaVersion?: number;
    integritySha256?: string;
    allowOverwriteInvalidSentinel?: boolean;
    skipIfValidUnchanged?: boolean;
  }
): JournalInitializationSentinel {
  const resolved = path.resolve(filePath);
  const sentinelPath = getJournalSentinelPath(resolved);
  const expectedName = path.basename(resolved);
  const targetSchemaVersion = options?.journalSchemaVersion ?? CURRENT_JOURNAL_SCHEMA_VERSION;
  let lock: { lockPath: string; fd: number } | null = null;

  try {
    lock = acquireSentinelLockSync(resolved);
    cleanupStaleTempFilesSafe(sentinelPath);

    const nowIso = new Date().toISOString();
    let initializedAtIso = nowIso;
    let existingSentinel: JournalInitializationSentinel | null = null;

    if (fsExistsSafe(sentinelPath)) {
      if (journalCorruptPaths.has(resolved) && !options?.allowOverwriteInvalidSentinel) {
        throw new PersistenceUnavailableError(
          `Existing initialization sentinel is flagged invalid and will not be overwritten automatically: ${journalCorruptPaths.get(resolved)}`
        );
      }
      const check = validateSentinelFileNonDestructive(sentinelPath, expectedName);
      if (!check.valid || !check.sentinel) {
        if (!options?.allowOverwriteInvalidSentinel) {
          throw new PersistenceUnavailableError(
            `Existing initialization sentinel is invalid and will not be overwritten automatically: ${check.error || 'invalid format'}`
          );
        }
      } else {
        existingSentinel = check.sentinel;
        initializedAtIso = check.sentinel.initializedAtIso;
        if (
          options?.skipIfValidUnchanged &&
          !options?.restoredFromBackup &&
          existingSentinel.journalSchemaVersion === targetSchemaVersion &&
          (!options?.integritySha256 ||
            existingSentinel.integritySha256 === options.integritySha256)
        ) {
          markJournalInitialized(resolved);
          return existingSentinel;
        }
      }
    }

    const payload: JournalInitializationSentinel = {
      schemaVersion: 1,
      journalSchemaVersion: targetSchemaVersion,
      initializedAtIso,
      lastJournalSavedAtIso: nowIso,
      journalFileName: expectedName,
      ...(options?.integritySha256 ? { integritySha256: options.integritySha256 } : {}),
      ...(options?.restoredFromBackup ? { restoredFromBackupAtIso: nowIso } : {}),
    };

    writeJsonAtomic(sentinelPath, payload, { isSentinel: true });

    const hooks = getActiveFaultHooks();
    hooks?.onAfterSentinelRenameBeforeVerify?.(sentinelPath);

    // Post-write durable verification: re-read & verify the committed sentinel before marking INITIALIZED
    const postVerify = validateSentinelFileNonDestructive(
      sentinelPath,
      expectedName,
      options?.integritySha256
    );
    if (!postVerify.valid || !postVerify.sentinel) {
      throw new PersistenceUnavailableError(
        `Sentinel post-write verification failed: ${postVerify.error || 'unreadable sentinel'}`
      );
    }

    markJournalInitialized(resolved);
    return postVerify.sentinel;
  } catch (err) {
    const redacted = redactPersistenceError(err);
    markSentinelWriteFailed(redacted, resolved);
    logger.error('state_journal_sentinel_write_failed', {
      journalFileName: expectedName,
      error: redacted,
    });
    if (err instanceof PersistenceUnavailableError) {
      throw err;
    }
    throw new PersistenceUnavailableError(
      `Failed to persist initialization sentinel: ${redacted}`
    );
  } finally {
    if (lock) {
      releaseSentinelLockSync(lock);
    }
  }
}

function validateJournalFileNonDestructive(filePath: string): {
  valid: boolean;
  snapshot: PersistedStateSnapshot | null;
  schemaVersion?: number;
  integritySha256?: string;
  error?: string;
} {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<JournalEnvelopeV1 | JournalEnvelopeV2>;
    if (parsed && parsed.schemaVersion === 2 && parsed.state) {
      const env2 = parsed as JournalEnvelopeV2;
      if (env2.integritySha256) {
        const expected = computeStateIntegrityHash(env2.state);
        if (expected !== env2.integritySha256) {
          return { valid: false, snapshot: null, error: 'Journal integrity checksum mismatch' };
        }
      }
      return {
        valid: true,
        snapshot: env2.state,
        schemaVersion: 2,
        integritySha256: env2.integritySha256 || computeStateIntegrityHash(env2.state),
      };
    }
    if (parsed && parsed.schemaVersion === 1 && parsed.state) {
      return {
        valid: true,
        snapshot: parsed.state,
        schemaVersion: 1,
        integritySha256: computeStateIntegrityHash(parsed.state),
      };
    }
    return { valid: false, snapshot: null, error: 'Unexpected state journal schema version' };
  } catch (err) {
    return { valid: false, snapshot: null, error: redactPersistenceError(err) };
  }
}

/**
 * Authoritative non-destructive 8-state lifecycle inspection for `local_journal` mode.
 * Survives process restarts via the separate `.initialized` sentinel file.
 */
export function getJournalLifecycleState(filePath = getJournalFilePath()): {
  state: JournalLifecycleState;
  filePath: string;
  sentinelPath: string;
  hasJournal: boolean;
  hasSentinel: boolean;
  sentinelValid: boolean;
  wasInitializedInProcess: boolean;
  reason?: string;
} {
  const resolved = path.resolve(filePath);
  const sentinelPath = getJournalSentinelPath(resolved);
  const expectedName = path.basename(resolved);
  const hasJournal = fsExistsSafe(resolved);
  const hasSentinel = fsExistsSafe(sentinelPath);
  const wasInitializedInProcess = initializedJournalPaths.has(resolved);
  const opInProgress = journalOperationStateMap.get(resolved);
  const sentinelFailure = sentinelWriteFailedJournalPaths.get(resolved);
  const initFailure = initFailedJournalPaths.get(resolved);
  const corruptReason = journalCorruptPaths.get(resolved);

  let sentinelValid = false;
  let sentinelError: string | undefined;
  if (hasSentinel) {
    const sCheck = validateSentinelFileNonDestructive(sentinelPath, expectedName);
    sentinelValid = sCheck.valid;
    sentinelError = sCheck.error;
  }

  if (opInProgress === 'RECOVERY_IN_PROGRESS') {
    return {
      state: 'RECOVERY_IN_PROGRESS',
      filePath: resolved,
      sentinelPath,
      hasJournal,
      hasSentinel,
      sentinelValid,
      wasInitializedInProcess,
      reason: 'Recovery operation is currently in progress',
    };
  }

  if (sentinelFailure) {
    return {
      state: 'SENTINEL_WRITE_FAILED',
      filePath: resolved,
      sentinelPath,
      hasJournal,
      hasSentinel,
      sentinelValid,
      wasInitializedInProcess,
      reason: sentinelFailure,
    };
  }

  if (opInProgress === 'INITIALIZATION_IN_PROGRESS') {
    return {
      state: 'INITIALIZATION_IN_PROGRESS',
      filePath: resolved,
      sentinelPath,
      hasJournal,
      hasSentinel,
      sentinelValid,
      wasInitializedInProcess,
      reason: 'Journal initialization is currently in progress',
    };
  }

  if (hasJournal) {
    const check = validateJournalFileNonDestructive(resolved);
    if (!check.valid) {
      return {
        state: 'JOURNAL_CORRUPT',
        filePath: resolved,
        sentinelPath,
        hasJournal,
        hasSentinel,
        sentinelValid,
        wasInitializedInProcess,
        reason: check.error || corruptReason || 'Authoritative state journal unreadable',
      };
    }
    if (hasSentinel && !sentinelValid) {
      return {
        state: 'JOURNAL_CORRUPT',
        filePath: resolved,
        sentinelPath,
        hasJournal,
        hasSentinel,
        sentinelValid: false,
        wasInitializedInProcess,
        reason: sentinelError || 'Initialization sentinel is invalid or corrupt',
      };
    }
    if (!hasSentinel) {
      return {
        state: 'INITIALIZATION_IN_PROGRESS',
        filePath: resolved,
        sentinelPath,
        hasJournal,
        hasSentinel: false,
        sentinelValid: false,
        wasInitializedInProcess,
        reason: 'Valid journal exists but mandatory durable sentinel is not yet persisted',
      };
    }
    if (initFailure) {
      return {
        state: 'INITIALIZATION_FAILED',
        filePath: resolved,
        sentinelPath,
        hasJournal,
        hasSentinel,
        sentinelValid,
        wasInitializedInProcess,
        reason: initFailure,
      };
    }
    return {
      state: 'INITIALIZED',
      filePath: resolved,
      sentinelPath,
      hasJournal,
      hasSentinel,
      sentinelValid: true,
      wasInitializedInProcess,
    };
  }

  if (hasSentinel || wasInitializedInProcess) {
    return {
      state: 'JOURNAL_MISSING_AFTER_INITIALIZATION',
      filePath: resolved,
      sentinelPath,
      hasJournal,
      hasSentinel,
      sentinelValid,
      wasInitializedInProcess,
      reason: hasSentinel
        ? 'Initialization sentinel exists on disk but authoritative journal file is missing'
        : 'Journal was initialized in this process but authoritative journal file is now missing',
    };
  }

  if (initFailure) {
    return {
      state: 'INITIALIZATION_FAILED',
      filePath: resolved,
      sentinelPath,
      hasJournal,
      hasSentinel,
      sentinelValid,
      wasInitializedInProcess,
      reason: initFailure,
    };
  }

  return {
    state: 'NEVER_INITIALIZED',
    filePath: resolved,
    sentinelPath,
    hasJournal,
    hasSentinel,
    sentinelValid,
    wasInitializedInProcess,
  };
}

export function getVaultDirPath(): string {
  const customState = (process.env.AVELON_STATE_PATH || '').trim();
  if (customState) {
    return path.join(path.dirname(customState), 'vault');
  }
  return VAULT_BLOBS_DIR;
}

export function getConfiguredStorageBucket(): string {
  return (process.env.FIREBASE_STORAGE_BUCKET || FIREBASE_CONFIG.storageBucket || '').trim();
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

function computeStateIntegrityHash(state: PersistedStateSnapshot): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(state))
    .digest('hex');
}

function validateFirestoreDocSize(collectionPath: string, docId: string, data: Record<string, unknown>): void {
  const byteLen = Buffer.byteLength(JSON.stringify(data), 'utf8');
  if (byteLen > MAX_FIRESTORE_DOC_BYTES) {
    throw new PersistenceUnavailableError(
      `Document ${collectionPath}/${docId} exceeds safe Firestore size limit (${byteLen} > ${MAX_FIRESTORE_DOC_BYTES} bytes).`
    );
  }
}

function getFirebaseAdminApp() {
  if (!FIREBASE_CONFIG.projectId) {
    throw new PersistenceUnavailableError(
      'FIREBASE_PROJECT_ID is missing while PERSISTENCE_BACKEND=firestore.'
    );
  }
  return getApps().length
    ? getApp()
    : initializeApp({
        projectId: FIREBASE_CONFIG.projectId,
        ...(getConfiguredStorageBucket() ? { storageBucket: getConfiguredStorageBucket() } : {}),
      });
}

function getFirestoreAdminDb(): Firestore {
  const app = getFirebaseAdminApp();
  return FIREBASE_CONFIG.firestoreDatabaseId &&
    FIREBASE_CONFIG.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, FIREBASE_CONFIG.firestoreDatabaseId)
    : getFirestore(app);
}

function createRealFirestoreDriver(): FirestoreDriver {
  return {
    async listCollection(collectionPath) {
      const db = getFirestoreAdminDb();
      const snap = await db.collection(collectionPath).get();
      return snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }));
    },
    async getDocument(collectionPath, docId) {
      const db = getFirestoreAdminDb();
      const snap = await db.collection(collectionPath).doc(docId).get();
      return snap.exists ? ((snap.data() as Record<string, unknown>) || {}) : null;
    },
    async queryByFieldEquals(collectionPath, field, value) {
      const db = getFirestoreAdminDb();
      const snap = await db.collection(collectionPath).where(field, '==', value).get();
      return snap.docs.map((d) => ({
        id: d.id,
        data: (d.data() as Record<string, unknown>) || {},
      }));
    },
    async setDocument(collectionPath, docId, data, options) {
      validateFirestoreDocSize(collectionPath, docId, data);
      const db = getFirestoreAdminDb();
      await db.collection(collectionPath).doc(docId).set(data, { merge: options?.merge ?? false });
    },
    async deleteDocument(collectionPath, docId) {
      const db = getFirestoreAdminDb();
      await db.collection(collectionPath).doc(docId).delete();
    },
    async commitBatch(ops) {
      const db = getFirestoreAdminDb();
      const batch = db.batch();
      for (const op of ops) {
        const ref = db.collection(op.collectionPath).doc(op.docId);
        if (op.type === 'delete') {
          batch.delete(ref);
        } else {
          const payload = op.data || {};
          validateFirestoreDocSize(op.collectionPath, op.docId, payload);
          batch.set(ref, payload, { merge: op.merge ?? false });
        }
      }
      await batch.commit();
    },
    async runVersionedTransaction({ collectionPath, docId, expectedVersion, updater }) {
      const db = getFirestoreAdminDb();
      const ref = db.collection(collectionPath).doc(docId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.exists ? ((snap.data() as Record<string, unknown>) || {}) : null;
        if (
          expectedVersion !== undefined &&
          current &&
          typeof current.docVersion === 'number' &&
          current.docVersion !== expectedVersion
        ) {
          throw new PersistenceConflictError(
            `Version conflict on ${collectionPath}/${docId}: expected ${expectedVersion}, found ${current.docVersion}.`
          );
        }
        const next = updater(current);
        validateFirestoreDocSize(collectionPath, docId, next);
        tx.set(ref, next, { merge: false });
        return next;
      });
    },
    async runTransaction<T>(fn: (tx: FirestoreTransactionContext) => Promise<T>): Promise<T> {
      const db = getFirestoreAdminDb();
      return db.runTransaction(async (fsTx) => {
        const ctx: FirestoreTransactionContext = {
          async get(ref) {
            const snap = await fsTx.get(db.collection(ref.collectionPath).doc(ref.docId));
            return snap.exists ? ((snap.data() as Record<string, unknown>) || {}) : null;
          },
          async queryByFieldEquals(collectionPath, field, value) {
            const snap = await fsTx.get(
              db.collection(collectionPath).where(field, '==', value)
            );
            return snap.docs.map((d) => ({
              id: d.id,
              data: (d.data() as Record<string, unknown>) || {},
            }));
          },
          set(ref, data, options) {
            validateFirestoreDocSize(ref.collectionPath, ref.docId, data);
            fsTx.set(db.collection(ref.collectionPath).doc(ref.docId), data, {
              merge: options?.merge ?? false,
            });
          },
          delete(ref) {
            fsTx.delete(db.collection(ref.collectionPath).doc(ref.docId));
          },
        };
        return fn(ctx);
      });
    },
    async probeReadWrite() {
      const db = getFirestoreAdminDb();
      const probeRef = db.collection('systemConfig').doc('_readiness_probe');
      await probeRef.get();
      const readOk = true;
      await probeRef.set(
        {
          checkedAtIso: new Date().toISOString(),
          databaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
        },
        { merge: true }
      );
      return { readOk, writeOk: true };
    },
  };
}

function createRealStorageDriver(): VaultObjectStorageDriver {
  const getBucket = () => {
    const bucketName = getConfiguredStorageBucket();
    if (!bucketName) {
      throw new PersistenceUnavailableError(
        'FIREBASE_STORAGE_BUCKET is missing while encrypted vault object storage is enabled.'
      );
    }
    return getStorage(getFirebaseAdminApp()).bucket(bucketName);
  };
  return {
    async putObject(objectPath, data, contentType) {
      const file = getBucket().file(objectPath);
      await file.save(data, {
        contentType,
        resumable: false,
        metadata: {
          cacheControl: 'no-store, private',
        },
      });
    },
    async getObject(objectPath) {
      const file = getBucket().file(objectPath);
      const [exists] = await file.exists();
      if (!exists) return null;
      const [buf] = await file.download();
      return buf;
    },
    async deleteObject(objectPath) {
      const file = getBucket().file(objectPath);
      await file.delete({ ignoreNotFound: true });
    },
    async probe() {
      const [exists] = await getBucket().exists();
      return Boolean(exists);
    },
  };
}

export function getActiveFirestoreDriver(): FirestoreDriver {
  if (getPersistenceBackendMode() !== 'firestore') {
    throw new PersistenceUnavailableError('Firestore Admin backend is not enabled.');
  }
  if (testFirestoreDriver) return testFirestoreDriver;
  return createRealFirestoreDriver();
}

export function getActiveStorageDriver(): VaultObjectStorageDriver {
  if (getPersistenceBackendMode() !== 'firestore') {
    throw new PersistenceUnavailableError('Firebase Storage object backend is not enabled.');
  }
  if (testStorageDriver) return testStorageDriver;
  return createRealStorageDriver();
}

export function sanitizeFirestoreDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 128);
  return cleaned || `doc_${Date.now()}`;
}

/**
 * Atomic crash-safe write: exclusive temp file ('wx', mode 0o600, random nonce),
 * file fsync, atomic rename, and parent-directory fsync (POSIX).
 */
export function writeJsonAtomic(
  filePath: string,
  payload: unknown,
  options?: { isSentinel?: boolean }
): void {
  const dirPath = path.dirname(path.resolve(filePath)) || CATALOGUE_DATA_DIR;
  ensureDir(dirPath);
  cleanupStaleTempFilesSafe(filePath);
  const nonce = crypto.randomBytes(8).toString('hex');
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  const data = JSON.stringify(payload, null, 2);
  const hooks = getActiveFaultHooks();
  let fd: number | null = null;
  try {
    hooks?.onBeforeTempWrite?.(filePath);
    fd = fs.openSync(tmpFile, 'wx', 0o600);
    fs.writeFileSync(fd, data, 'utf8');
    hooks?.onBeforeFileFsync?.(filePath);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    hooks?.onBeforeRename?.(filePath);
    fs.renameSync(tmpFile, filePath);
    fsyncParentDirectory(dirPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fsExistsSafe(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
    const label = options?.isSentinel
      ? 'Failed to persist initialization sentinel'
      : 'Failed to persist operational state';
    throw new PersistenceUnavailableError(`${label}: ${redactPersistenceError(err)}`);
  }
}

function getRecoveryHintForJournalState(state: JournalLifecycleState): string | null {
  switch (state) {
    case 'SENTINEL_WRITE_FAILED':
      return 'Verify storage directory write permissions, disk quota, and mount health, then retry initialization or run backup recovery.';
    case 'JOURNAL_MISSING_AFTER_INITIALIZATION':
      return 'Do not recreate an empty journal. Restore the authoritative journal and vault bundle from a verified backup.';
    case 'JOURNAL_CORRUPT':
      return 'Preserve existing journal and sentinel files for investigation and restore from a verified backup.';
    case 'INITIALIZATION_FAILED':
      return 'Inspect redacted persistence error logs, fix the underlying storage issue, and re-run startup verification.';
    case 'INITIALIZATION_IN_PROGRESS':
      return 'Wait for sentinel persistence to complete or retry a strict readiness probe.';
    case 'RECOVERY_IN_PROGRESS':
      return 'Wait for the active backup restoration to finish and verify sentinel health before resuming traffic.';
    default:
      return null;
  }
}

export function getPersistenceStatus(): {
  mode: PersistenceBackendMode;
  ready: boolean;
  hydrated: boolean;
  sentinelVerified?: boolean;
  journalPath?: string;
  journalState?: JournalLifecycleState;
} {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    // Never treat projectId alone as ready — require successful hydration and zero unresolved failures
    const ready =
      Boolean(FIREBASE_CONFIG.projectId) &&
      persistenceMetrics.hydrated &&
      persistenceMetrics.unresolvedFailures === 0;
    return {
      mode,
      ready,
      hydrated: persistenceMetrics.hydrated,
    };
  }
  const lifecycle = getJournalLifecycleState();
  const journalHealthy =
    lifecycle.state === 'NEVER_INITIALIZED' || lifecycle.state === 'INITIALIZED';
  const sentinelVerified =
    lifecycle.state === 'INITIALIZED' ? lifecycle.sentinelValid : lifecycle.state === 'NEVER_INITIALIZED' ? false : false;
  return {
    mode,
    ready: journalHealthy && persistenceMetrics.hydrated && persistenceMetrics.unresolvedFailures === 0,
    hydrated: journalHealthy && persistenceMetrics.hydrated,
    sentinelVerified,
    journalPath: lifecycle.filePath,
    journalState: lifecycle.state,
  };
}

export function getLivenessStatus() {
  return {
    alive: true,
    uptimeSeconds: Math.floor(process.uptime()),
  };
}

export async function runPersistenceReadinessCheck(options: { probeDatabase?: boolean; probeStorage?: boolean } = {}) {
  const mode = getPersistenceBackendMode();
  const localLifecycle = mode === 'local_journal' ? getJournalLifecycleState() : null;
  const localHealthy =
    localLifecycle !== null &&
    (localLifecycle.state === 'NEVER_INITIALIZED' ||
      localLifecycle.state === 'INITIALIZED');
  const sentinelVerified =
    localLifecycle !== null
      ? localLifecycle.state === 'INITIALIZED' && localLifecycle.sentinelValid
      : null;

  const baseChecks = {
    mode,
    configPresent: mode === 'firestore' ? Boolean(FIREBASE_CONFIG.projectId) : true,
    projectSelected: mode === 'firestore' ? Boolean(FIREBASE_CONFIG.projectId) : true,
    databaseSelected:
      mode === 'firestore' ? Boolean(FIREBASE_CONFIG.firestoreDatabaseId || '(default)') : true,
    hydrated: mode === 'firestore' ? persistenceMetrics.hydrated : localHealthy && persistenceMetrics.hydrated,
    unresolvedFailures: persistenceMetrics.unresolvedFailures,
    readProbeOk: mode === 'local_journal' ? localHealthy : false,
    writeProbeOk:
      mode === 'local_journal'
        ? localHealthy && persistenceMetrics.unresolvedFailures === 0
        : false,
    storageProbeOk: mode === 'local_journal' ? true : (null as boolean | null),
    ...(localLifecycle
      ? {
          journalState: localLifecycle.state,
          sentinelVerified,
        }
      : {}),
  };

  if (mode === 'firestore' && options.probeDatabase) {
    try {
      const driver = getActiveFirestoreDriver();
      const probe = await driver.probeReadWrite();
      baseChecks.readProbeOk = probe.readOk;
      baseChecks.writeProbeOk = probe.writeOk;
    } catch (err) {
      baseChecks.readProbeOk = false;
      baseChecks.writeProbeOk = false;
      recordPersistenceCommitFailure(err);
    }
  } else if (mode === 'firestore') {
    baseChecks.readProbeOk = persistenceMetrics.hydrated;
    baseChecks.writeProbeOk = persistenceMetrics.hydrated && persistenceMetrics.unresolvedFailures === 0;
  }

  if (mode === 'firestore' && options.probeStorage) {
    try {
      baseChecks.storageProbeOk = await getActiveStorageDriver().probe();
    } catch {
      baseChecks.storageProbeOk = false;
    }
  }

  const ready =
    baseChecks.configPresent &&
    baseChecks.projectSelected &&
    baseChecks.databaseSelected &&
    baseChecks.hydrated &&
    baseChecks.readProbeOk &&
    baseChecks.writeProbeOk &&
    baseChecks.unresolvedFailures === 0 &&
    (baseChecks.storageProbeOk === null || baseChecks.storageProbeOk === true);

  return {
    ready,
    checks: baseChecks,
  };
}

export async function getAdminPersistenceDiagnostics() {
  const mode = getPersistenceBackendMode();
  const readiness = await runPersistenceReadinessCheck({
    probeDatabase: mode === 'firestore',
    probeStorage: mode === 'firestore' && Boolean(getConfiguredStorageBucket()),
  });
  const localLifecycle = mode === 'local_journal' ? getJournalLifecycleState() : null;
  return {
    liveness: getLivenessStatus(),
    readiness,
    projectId: FIREBASE_CONFIG.projectId || null,
    firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
    storageBucketConfigured: Boolean(getConfiguredStorageBucket()),
    journalState: localLifecycle ? localLifecycle.state : null,
    sentinelVerified: localLifecycle ? localLifecycle.sentinelValid : null,
    recoveryHint: localLifecycle ? getRecoveryHintForJournalState(localLifecycle.state) : null,
    metrics: {
      hydrated: persistenceMetrics.hydrated,
      totalCommits: persistenceMetrics.totalCommits,
      totalBatchesCommitted: persistenceMetrics.totalBatchesCommitted,
      unresolvedFailures: persistenceMetrics.unresolvedFailures,
      lastSuccessfulCommitIso: persistenceMetrics.lastSuccessfulCommitIso,
      lastFailedCommitIso: persistenceMetrics.lastFailedCommitIso,
      lastError: persistenceMetrics.lastError ? redactPersistenceError(persistenceMetrics.lastError) : null,
      coldStart: getLastColdStartMetrics(),
    },
    warnings: [
      ...(mode === 'local_journal'
        ? [
            'Local journal mode is for single-instance development/testing only and is unsuitable for horizontally scaled or ephemeral-filesystem production hosting.',
          ]
        : []),
      ...(!getConfiguredStorageBucket() && mode === 'firestore'
        ? ['FIREBASE_STORAGE_BUCKET is not configured for durable encrypted vault blobs.']
        : []),
    ],
  };
}

// ---- Local Journal Schema Migration (v1 -> v2) & Backup/Restore ----

export function migrateLocalJournalFile(filePath = getJournalFilePath()): {
  migrated: boolean;
  fromVersion: number;
  toVersion: number;
  backupPath?: string;
} {
  if (!fs.existsSync(filePath)) {
    return { migrated: false, fromVersion: 0, toVersion: CURRENT_JOURNAL_SCHEMA_VERSION };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<JournalEnvelopeV1 | JournalEnvelopeV2>;
  if (parsed.schemaVersion === CURRENT_JOURNAL_SCHEMA_VERSION && parsed.state) {
    return { migrated: false, fromVersion: 2, toVersion: 2 };
  }
  if (parsed.schemaVersion === 1 && parsed.state) {
    const backupPath = `${filePath}.v1.backup.${Date.now()}`;
    fs.copyFileSync(filePath, backupPath);
    fs.chmodSync(backupPath, 0o600);
    const normalizedState: PersistedStateSnapshot = {
      ...parsed.state,
      vaultMeta: parsed.state.vaultMeta || [],
      deletionTombstones: parsed.state.deletionTombstones || [],
      accountRestrictions: parsed.state.accountRestrictions || [],
      passwordResetTokens: parsed.state.passwordResetTokens || [],
      utrReservations: parsed.state.utrReservations || [],
      runtimeState: {
        ...parsed.state.runtimeState,
        docVersion: parsed.state.runtimeState?.docVersion ?? 1,
      },
    };
    const v2: JournalEnvelopeV2 = {
      schemaVersion: 2,
      savedAtIso: new Date().toISOString(),
      integritySha256: computeStateIntegrityHash(normalizedState),
      state: normalizedState,
    };
    writeJsonAtomic(filePath, v2);
    return { migrated: true, fromVersion: 1, toVersion: 2, backupPath };
  }
  throw new PersistenceUnavailableError(
    `Unsupported journal schema version: ${String(parsed.schemaVersion)}`
  );
}

export function loadPersistedStateSync(): PersistedStateSnapshot | null {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    return null;
  }
  const filePath = getJournalFilePath();
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<JournalEnvelopeV1 | JournalEnvelopeV2>;
    if (parsed && parsed.schemaVersion === 2 && parsed.state) {
      const env2 = parsed as JournalEnvelopeV2;
      if (env2.integritySha256) {
        const expected = computeStateIntegrityHash(env2.state);
        if (expected !== env2.integritySha256) {
          throw new Error('Journal integrity checksum mismatch');
        }
      }
      return env2.state;
    }
    if (parsed && parsed.schemaVersion === 1 && parsed.state) {
      // Auto-upgrade v1 safely by creating a backup copy first
      const migrated = migrateLocalJournalFile(filePath);
      logger.info('state_journal_migrated', migrated);
      return loadPersistedStateSync();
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
      error: redactPersistenceError(err),
      backedUpTo: path.basename(backup),
    });
    return null;
  }
}

/**
 * Non-destructive strict reader for authoritative cross-instance auth checks in `local_journal` mode.
 * Never renames, creates, or wipes the journal file; throws PersistenceUnavailableError when
 * the journal is missing after initialization, corrupt, unreadable, sentinel persistence fails,
 * or initialization/recovery is incomplete so authentication fails closed with HTTP 503.
 */
export function readPersistedStateSnapshotStrict(): {
  exists: boolean;
  state: JournalLifecycleState;
  snapshot: PersistedStateSnapshot | null;
} {
  if (getPersistenceBackendMode() === 'firestore') {
    return { exists: false, state: 'NEVER_INITIALIZED', snapshot: null };
  }
  const lifecycle = getJournalLifecycleState();
  if (lifecycle.state === 'NEVER_INITIALIZED') {
    return { exists: false, state: 'NEVER_INITIALIZED', snapshot: null };
  }
  if (lifecycle.state === 'RECOVERY_IN_PROGRESS') {
    logger.error('state_journal_recovery_in_progress', {
      journalFileName: path.basename(lifecycle.filePath),
    });
    throw new PersistenceUnavailableError(
      'Authoritative state journal recovery is currently in progress.'
    );
  }
  if (lifecycle.state === 'SENTINEL_WRITE_FAILED') {
    logger.error('state_journal_sentinel_write_failed_blocked', {
      journalFileName: path.basename(lifecycle.filePath),
      reason: lifecycle.reason || 'Durable sentinel persistence failed',
    });
    throw new PersistenceUnavailableError(
      'Durable initialization sentinel could not be persisted.'
    );
  }
  if (lifecycle.state === 'JOURNAL_MISSING_AFTER_INITIALIZATION') {
    logger.error('state_journal_missing_after_init', {
      hasSentinel: lifecycle.hasSentinel,
      wasInitializedInProcess: lifecycle.wasInitializedInProcess,
      journalFileName: path.basename(lifecycle.filePath),
    });
    throw new PersistenceUnavailableError(
      'Authoritative state journal is missing after initialization. Automatic empty recreation is blocked.'
    );
  }
  if (lifecycle.state === 'INITIALIZATION_FAILED') {
    logger.error('state_journal_init_failed', {
      journalFileName: path.basename(lifecycle.filePath),
      reason: lifecycle.reason || 'Initialization failed',
    });
    throw new PersistenceUnavailableError(
      'Authoritative state journal failed to initialize.'
    );
  }
  if (lifecycle.state === 'JOURNAL_CORRUPT') {
    const reason = lifecycle.reason || 'Authoritative state journal or sentinel is corrupt';
    markJournalCorruptState(reason, lifecycle.filePath);
    logger.error('state_journal_corrupt_preserved', {
      journalFileName: path.basename(lifecycle.filePath),
      error: reason,
      hasSentinel: lifecycle.hasSentinel,
      sentinelValid: lifecycle.sentinelValid,
    });
    throw new PersistenceUnavailableError(
      `Authoritative state journal unreadable: ${reason}`
    );
  }

  const check = validateJournalFileNonDestructive(lifecycle.filePath);
  if (!check.valid || !check.snapshot) {
    const reason = check.error || 'Unreadable journal';
    markJournalCorruptState(reason, lifecycle.filePath);
    logger.error('state_journal_corrupt_preserved', {
      journalFileName: path.basename(lifecycle.filePath),
      error: reason,
    });
    throw new PersistenceUnavailableError(
      `Authoritative state journal unreadable: ${reason}`
    );
  }

  // Mandatory durable sentinel persistence: NEVER swallow write/fsync/rename/validation failures.
  if (!lifecycle.hasSentinel) {
    setJournalOperationInProgress(lifecycle.filePath, 'INITIALIZATION_IN_PROGRESS');
    writeJournalSentinelAtomic(lifecycle.filePath, {
      journalSchemaVersion: check.schemaVersion ?? CURRENT_JOURNAL_SCHEMA_VERSION,
      integritySha256: check.integritySha256,
    });
  } else {
    const sCheck = validateSentinelFileNonDestructive(
      lifecycle.sentinelPath,
      path.basename(lifecycle.filePath),
      check.integritySha256
    );
    if (!sCheck.valid) {
      const reason = sCheck.error || 'Invalid sentinel file';
      markJournalCorruptState(reason, lifecycle.filePath);
      logger.error('state_journal_sentinel_invalid_preserved', {
        journalFileName: path.basename(lifecycle.filePath),
        error: reason,
      });
      throw new PersistenceUnavailableError(
        `Authoritative initialization sentinel invalid: ${reason}`
      );
    }
    markJournalInitialized(lifecycle.filePath);
  }
  return { exists: true, state: 'INITIALIZED', snapshot: check.snapshot };
}

export function savePersistedStateSync(
  snapshot: PersistedStateSnapshot,
  options?: { allowRecoveryWrite?: boolean }
): void {
  const mode = getPersistenceBackendMode();
  if (mode === 'firestore') {
    throw new PersistenceUnavailableError(
      'Synchronous state persistence is disabled in firestore mode. Call await flushOperationalStateAsync().'
    );
  }
  const filePath = getJournalFilePath();
  const lifecycle = getJournalLifecycleState(filePath);
  if (!options?.allowRecoveryWrite) {
    if (lifecycle.state === 'JOURNAL_MISSING_AFTER_INITIALIZATION') {
      logger.error('state_journal_missing_after_init_write_blocked', {
        hasSentinel: lifecycle.hasSentinel,
        wasInitializedInProcess: lifecycle.wasInitializedInProcess,
        journalFileName: path.basename(lifecycle.filePath),
      });
      throw new PersistenceUnavailableError(
        'Authoritative state journal is missing after initialization. Refusing to recreate an empty journal; restore from a verified backup.'
      );
    }
    if (lifecycle.state === 'JOURNAL_CORRUPT') {
      logger.error('state_journal_corrupt_write_blocked', {
        journalFileName: path.basename(lifecycle.filePath),
      });
      throw new PersistenceUnavailableError(
        'Authoritative state journal is corrupt. Refusing to overwrite the preserved file; restore from a verified backup.'
      );
    }
    if (lifecycle.state === 'INITIALIZATION_FAILED') {
      throw new PersistenceUnavailableError(
        'Authoritative state journal initialization failed. Refusing to write state.'
      );
    }
    if (lifecycle.state === 'SENTINEL_WRITE_FAILED') {
      throw new PersistenceUnavailableError(
        'Durable initialization sentinel write failed. Refusing to write state until storage health is restored.'
      );
    }
    if (lifecycle.state === 'RECOVERY_IN_PROGRESS') {
      throw new PersistenceUnavailableError(
        'Authoritative state journal recovery is currently in progress. Refusing concurrent writes.'
      );
    }
  }
  const normalized: PersistedStateSnapshot = {
    ...snapshot,
    deletionTombstones: snapshot.deletionTombstones || [],
    accountRestrictions: snapshot.accountRestrictions || [],
    passwordResetTokens: snapshot.passwordResetTokens || [],
    utrReservations: snapshot.utrReservations || [],
  };
  const integritySha256 = computeStateIntegrityHash(normalized);
  const envelope: JournalEnvelopeV2 = {
    schemaVersion: CURRENT_JOURNAL_SCHEMA_VERSION,
    savedAtIso: new Date().toISOString(),
    integritySha256,
    state: normalized,
  };
  const wasNeverInitialized = lifecycle.state === 'NEVER_INITIALIZED';
  if (wasNeverInitialized) {
    setJournalOperationInProgress(filePath, 'INITIALIZATION_IN_PROGRESS');
  }
  writeJsonAtomic(filePath, envelope);
  writeJournalSentinelAtomic(filePath, {
    restoredFromBackup: Boolean(options?.allowRecoveryWrite),
    journalSchemaVersion: CURRENT_JOURNAL_SCHEMA_VERSION,
    integritySha256,
    allowOverwriteInvalidSentinel: Boolean(options?.allowRecoveryWrite),
  });
  recordPersistenceCommitSuccess(1);
}

// ---- Complete Firestore Hydration, Targeted Commits & Deletions ----

async function safeListOptionalCollection(
  driver: FirestoreDriver,
  collectionPath: string,
  missingTracker: string[]
): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  try {
    return await driver.listCollection(collectionPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('not_found') || msg.includes('not found') || msg.includes('missing')) {
      missingTracker.push(collectionPath);
      return [];
    }
    throw err;
  }
}

export async function loadPersistedStateFromFirestore(options?: {
  messageConcurrency?: number;
}): Promise<PersistedStateSnapshot> {
  const driver = getActiveFirestoreDriver();
  const startedAt = Date.now();
  const concurrency = Math.min(
    25,
    Math.max(1, Math.floor(options?.messageConcurrency ?? MESSAGE_HYDRATION_CONCURRENCY))
  );
  const missingOptionalCollections: string[] = [];

  try {
    const [
      usersDocs,
      sessionsDocs,
      appsDocs,
      ticketsDocs,
      notifsDocs,
      paymentsDocs,
      webhooksDocs,
      auditDocs,
      runtimeData,
      vaultMetaDocs,
      tombstoneDocs,
      accountRestrictionsDocs,
      passwordResetTokensDocs,
      utrReservationsDocs,
    ] = await Promise.all([
      driver.listCollection('users'),
      driver.listCollection('serverSessions'),
      driver.listCollection('applications'),
      safeListOptionalCollection(driver, 'tickets', missingOptionalCollections),
      safeListOptionalCollection(driver, 'serverNotifications', missingOptionalCollections),
      safeListOptionalCollection(driver, 'payments', missingOptionalCollections),
      safeListOptionalCollection(driver, 'webhookEvents', missingOptionalCollections),
      safeListOptionalCollection(driver, 'auditLogs', missingOptionalCollections),
      driver.getDocument('systemConfig', 'runtime'),
      safeListOptionalCollection(driver, 'vaultMeta', missingOptionalCollections),
      safeListOptionalCollection(driver, 'deletionTombstones', missingOptionalCollections),
      safeListOptionalCollection(driver, 'accountRestrictions', missingOptionalCollections),
      safeListOptionalCollection(driver, 'passwordResetTokens', missingOptionalCollections),
      safeListOptionalCollection(driver, 'utrReservations', missingOptionalCollections),
    ]);

    // Bounded batched concurrent reads for per-application message threads (eliminates sequential N+1 loop)
    const messages: Record<string, ServerAppMessage[]> = {};
    let messageThreadsFailed = 0;
    let messageDocsCount = 0;
    for (let i = 0; i < appsDocs.length; i += concurrency) {
      const batch = appsDocs.slice(i, i + concurrency);
      const settled = await Promise.allSettled(
        batch.map(async (appDoc) => {
          const msgDocs = await driver.listCollection(`applications/${appDoc.id}/messages`);
          return { appId: appDoc.id, msgDocs };
        })
      );
      for (const result of settled) {
        if (result.status === 'fulfilled') {
          const { appId, msgDocs } = result.value;
          if (msgDocs.length > 0) {
            messageDocsCount += msgDocs.length;
            const ordered = msgDocs
              .map((d) => d.data as unknown as ServerAppMessage)
              .sort((a, b) => {
                const ta = a.createdAtMs ?? (Date.parse(a.timestamp) || 0);
                const tb = b.createdAtMs ?? (Date.parse(b.timestamp) || 0);
                if (ta !== tb) return ta - tb;
                return String(a.id || '').localeCompare(String(b.id || ''));
              });
            messages[appId] = ordered;
          }
        } else {
          messageThreadsFailed += 1;
          logger.warn('message_thread_hydration_partial_failure', {
            error: redactPersistenceError(result.reason),
          });
        }
      }
    }

    // Re-hydrate segregated internal notes from tickets/{ticketId}/internalNotes with bounded concurrency
    const hydratedTickets: ServerSupportTicket[] = ticketsDocs.map(
      (d) => ({ ...(d.data as unknown as ServerSupportTicket) })
    );
    let ticketInternalNotesCount = 0;
    for (let i = 0; i < hydratedTickets.length; i += concurrency) {
      const batch = hydratedTickets.slice(i, i + concurrency);
      const settled = await Promise.allSettled(
        batch.map(async (ticket) => {
          const noteDocs = await safeListOptionalCollection(
            driver,
            `tickets/${ticket.id}/internalNotes`,
            missingOptionalCollections
          );
          return { ticket, noteDocs };
        })
      );
      for (const result of settled) {
        if (result.status === 'fulfilled') {
          const { ticket, noteDocs } = result.value;
          if (noteDocs.length > 0) {
            ticketInternalNotesCount += noteDocs.length;
            const existingPublic = Array.isArray(ticket.messages)
              ? ticket.messages.filter((m) => m.visibility !== 'internal')
              : [];
            const seen = new Set(existingPublic.map((m) => m.id));
            const internalMsgs: SupportTicketMessage[] = noteDocs
              .map((d) => d.data as unknown as SupportTicketMessage)
              .filter((m) => m && m.id && !seen.has(m.id))
              .map((m) => ({ ...m, visibility: 'internal' as const }));
            ticket.messages = [...existingPublic, ...internalMsgs].sort(
              (a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0)
            );
          }
        } else {
          logger.warn('ticket_internal_notes_hydration_partial_failure', {
            error: redactPersistenceError(result.reason),
          });
        }
      }
    }

    // Always sort notifications & audit logs descending by timestamp BEFORE bounding
    // so the newest operational and security records are NEVER silently dropped.
    const notifications = sortRecordsDescending(
      notifsDocs.map((d) => d.data as unknown as PersistedNotification)
    ).slice(0, MAX_NOTIFICATIONS_HYDRATE);

    const auditLogs = sortRecordsDescending(
      auditDocs.map((d) => d.data as unknown as AuditEvent)
    ).slice(0, MAX_AUDIT_LOGS_HYDRATE);

    const defaultRuntime: PersistedRuntimeState = {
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

    const mem = process.memoryUsage();
    const totalDocsRead =
      usersDocs.length +
      sessionsDocs.length +
      appsDocs.length +
      ticketsDocs.length +
      notifsDocs.length +
      paymentsDocs.length +
      webhooksDocs.length +
      auditDocs.length +
      (runtimeData ? 1 : 0) +
      vaultMetaDocs.length +
      tombstoneDocs.length +
      accountRestrictionsDocs.length +
      passwordResetTokensDocs.length +
      messageDocsCount +
      ticketInternalNotesCount;

    lastColdStartMetrics = {
      measuredAtIso: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
      collectionReads: 13,
      messageThreadQueries: appsDocs.length + hydratedTickets.length,
      totalDocsRead,
      messageThreadsLoaded: Object.keys(messages).length,
      messageThreadsFailed,
      missingOptionalCollections,
      heapUsedBytes: mem.heapUsed,
      rssBytes: mem.rss,
      concurrencyLimit: concurrency,
      orderingApplied: true,
    };

    return {
      users: usersDocs.map((d) => d.data as unknown as ServerUser),
      sessions: sessionsDocs.map((d) => d.data as unknown as ServerSession),
      applications: sortRecordsDescending(
        appsDocs.map((d) => d.data as unknown as ServerApplication)
      ),
      messages,
      tickets: sortRecordsDescending(hydratedTickets),
      notifications,
      vaultMeta: vaultMetaDocs.map((d) => d.data as unknown as PersistedVaultMeta),
      payments: paymentsDocs.map((d) => d.data as unknown as PaymentTransaction),
      processedWebhooks: webhooksDocs.map((d) => String(d.data.id || d.id)),
      auditLogs,
      runtimeState: runtimeData ? (runtimeData as unknown as PersistedRuntimeState) : defaultRuntime,
      deletionTombstones: tombstoneDocs.map((d) => d.data as unknown as DeletionTombstone),
      accountRestrictions: accountRestrictionsDocs.map(
        (d) => d.data as unknown as AccountRestrictionRecord
      ),
      passwordResetTokens: passwordResetTokensDocs.map(
        (d) => d.data as unknown as PasswordResetTokenRecord
      ),
      utrReservations: utrReservationsDocs.map(
        (d) => d.data as unknown as UtrReservationRecord
      ),
    };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Firestore read failed: ${redactPersistenceError(err)}`
    );
  }
}

/**
 * Commits bounded batches of targeted set/delete operations to Firestore.
 * Respects <=400 ops per batch and <=900 KiB per document.
 * Reports exact partial-completion details if a later batch fails.
 */
export async function commitFirestoreMutations(
  ops: PendingBatchMutation[]
): Promise<{ batchesCommitted: number; operationId: string }> {
  if (ops.length === 0) {
    return { batchesCommitted: 0, operationId: 'noop' };
  }
  const driver = getActiveFirestoreDriver();
  for (const op of ops) {
    if (op.type === 'set') {
      validateFirestoreDocSize(op.collectionPath, op.docId, op.data || {});
    }
  }
  const operationId = `OP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const chunks: PendingBatchMutation[][] = [];
  for (let i = 0; i < ops.length; i += MAX_FIRESTORE_BATCH_OPS) {
    chunks.push(ops.slice(i, i + MAX_FIRESTORE_BATCH_OPS));
  }

  let committed = 0;
  try {
    for (let idx = 0; idx < chunks.length; idx++) {
      await driver.commitBatch(chunks[idx]);
      committed += 1;
    }
    recordPersistenceCommitSuccess(committed);
    return { batchesCommitted: committed, operationId };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    const partial =
      chunks.length > 1
        ? {
            operationId,
            committedBatches: committed,
            totalBatches: chunks.length,
            failedAtBatch: committed + 1,
          }
        : undefined;
    throw new PersistenceUnavailableError(
      `Firestore batch commit failed (${operationId}, ${committed}/${chunks.length} batches): ${redactPersistenceError(err)}`,
      partial
    );
  }
}

export async function runVersionedFirestoreUpdate(params: {
  collectionPath: string;
  docId: string;
  expectedVersion?: number;
  updater: (current: Record<string, unknown> | null) => Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const driver = getActiveFirestoreDriver();
  try {
    const res = await driver.runVersionedTransaction({
      ...params,
      updater: (current) => {
        const next = params.updater(current);
        validateFirestoreDocSize(params.collectionPath, params.docId, next);
        return next;
      },
    });
    recordPersistenceCommitSuccess(1);
    return res;
  } catch (err) {
    if (err instanceof PersistenceConflictError) throw err;
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Firestore transaction failed for ${params.collectionPath}/${params.docId}: ${redactPersistenceError(err)}`
    );
  }
}

export async function runFirestoreTransaction<T>(
  fn: (tx: FirestoreTransactionContext) => Promise<T>
): Promise<T> {
  const driver = getActiveFirestoreDriver();
  if (typeof driver.runTransaction !== 'function') {
    throw new PersistenceUnavailableError(
      'Active Firestore driver does not support multi-document ACID transactions.'
    );
  }
  try {
    const res = await driver.runTransaction(fn);
    recordPersistenceCommitSuccess(1);
    return res;
  } catch (err) {
    if (err instanceof PersistenceConflictError) throw err;
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Firestore transaction failed: ${redactPersistenceError(err)}`
    );
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Cross-process atomic transaction helper for `local_journal` mode.
 * Acquires an exclusive lockfile (O_CREAT|O_EXCL), reloads the latest snapshot directly
 * from disk (so multiple Node processes sharing the journal see each other's writes),
 * invokes `fn(snapshot)`, and atomically persists via temp-file + fsync + rename.
 * If `fn` throws or the write fails, nothing is committed to disk.
 */
export async function withLocalJournalTransaction<T>(
  buildFallbackSnapshot: () => PersistedStateSnapshot,
  fn: (snapshot: PersistedStateSnapshot) => { result: T; persist: boolean }
): Promise<{ result: T; snapshot: PersistedStateSnapshot; persisted: boolean }> {
  const filePath = getJournalFilePath();
  ensureDir(path.dirname(filePath) || CATALOGUE_DATA_DIR);
  const lockPath = `${filePath}.txn.lock`;
  const maxWaitMs = 5_000;
  const staleLockMs = 15_000;
  const deadline = Date.now() + maxWaitMs;
  let lockFd: number | null = null;

  while (lockFd === null) {
    try {
      lockFd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(lockFd, `${process.pid}:${Date.now()}`, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        throw new PersistenceUnavailableError(
          `Failed to acquire local journal lock: ${redactPersistenceError(err)}`
        );
      }
      // Recover stale lockfiles left by a crashed process
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleLockMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock was released between stat and unlink; retry immediately
        continue;
      }
      if (Date.now() >= deadline) {
        throw new PersistenceUnavailableError(
          'Timed out waiting for local journal transaction lock.'
        );
      }
      await sleepMs(15 + Math.floor(Math.random() * 25));
    }
  }

  try {
    // Non-destructive strict read: refuses to fall back to in-memory state if the journal is
    // missing after initialization, corrupt, or failed to initialize.
    const strict = readPersistedStateSnapshotStrict();
    const working: PersistedStateSnapshot = strict.exists && strict.snapshot
      ? structuredClone(strict.snapshot)
      : structuredClone(buildFallbackSnapshot());
    if (!working.accountRestrictions) working.accountRestrictions = [];
    if (!working.passwordResetTokens) working.passwordResetTokens = [];
    if (!working.deletionTombstones) working.deletionTombstones = [];
    if (!working.utrReservations) working.utrReservations = [];

    const { result, persist } = fn(working);
    if (persist) {
      savePersistedStateSync(working);
    }
    return { result, snapshot: working, persisted: persist };
  } finally {
    try {
      fs.closeSync(lockFd);
    } catch {
      // ignore close error
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore unlink error
    }
  }
}

export async function persistDocumentToFirestore(
  collectionPath: string,
  docId: string,
  data: Record<string, unknown>,
  options?: { merge?: boolean }
): Promise<void> {
  validateFirestoreDocSize(collectionPath, docId, data);
  const driver = getActiveFirestoreDriver();
  try {
    await driver.setDocument(collectionPath, docId, data, options);
    recordPersistenceCommitSuccess(1);
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Firestore write failed for ${collectionPath}/${docId}: ${redactPersistenceError(err)}`
    );
  }
}

export async function deleteDocumentFromFirestore(
  collectionPath: string,
  docId: string
): Promise<void> {
  const driver = getActiveFirestoreDriver();
  try {
    await driver.deleteDocument(collectionPath, docId);
    recordPersistenceCommitSuccess(1);
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Firestore delete failed for ${collectionPath}/${docId}: ${redactPersistenceError(err)}`
    );
  }
}

/**
 * Full-snapshot writer preserved strictly for backup restoration / initial migration tooling.
 * Includes vaultMeta AND deletionTombstones. Normal request paths use targeted delta commits!
 */
export async function persistStateToFirestoreBatch(
  snapshot: PersistedStateSnapshot
): Promise<{ batchesCommitted: number; operationId: string }> {
  const ops: PendingBatchMutation[] = [
    {
      type: 'set',
      collectionPath: 'systemConfig',
      docId: 'runtime',
      data: snapshot.runtimeState as unknown as Record<string, unknown>,
      merge: false,
    },
  ];
  for (const u of snapshot.users) {
    ops.push({ type: 'set', collectionPath: 'users', docId: u.id, data: u as unknown as Record<string, unknown>, merge: false });
  }
  for (const s of snapshot.sessions) {
    ops.push({ type: 'set', collectionPath: 'serverSessions', docId: s.id, data: s as unknown as Record<string, unknown>, merge: false });
  }
  for (const a of snapshot.applications) {
    ops.push({ type: 'set', collectionPath: 'applications', docId: a.id, data: a as unknown as Record<string, unknown>, merge: false });
  }
  for (const t of snapshot.tickets) {
    const publicMessages = Array.isArray(t.messages)
      ? t.messages.filter((m) => m.visibility !== 'internal')
      : undefined;
    const internalMessages = Array.isArray(t.messages)
      ? t.messages.filter((m) => m.visibility === 'internal')
      : [];
    const safeTicket: ServerSupportTicket = publicMessages
      ? { ...t, messages: publicMessages }
      : { ...t };
    ops.push({ type: 'set', collectionPath: 'tickets', docId: t.id, data: safeTicket as unknown as Record<string, unknown>, merge: false });
    for (const note of internalMessages) {
      ops.push({
        type: 'set',
        collectionPath: `tickets/${t.id}/internalNotes`,
        docId: note.id,
        data: note as unknown as Record<string, unknown>,
        merge: false,
      });
    }
  }
  for (const p of snapshot.payments) {
    ops.push({ type: 'set', collectionPath: 'payments', docId: p.orderId, data: p as unknown as Record<string, unknown>, merge: false });
  }
  for (const v of snapshot.vaultMeta) {
    ops.push({ type: 'set', collectionPath: 'vaultMeta', docId: v.fileId, data: v as unknown as Record<string, unknown>, merge: false });
  }
  for (const key of snapshot.processedWebhooks) {
    const safeId = sanitizeFirestoreDocId(key);
    ops.push({
      type: 'set',
      collectionPath: 'webhookEvents',
      docId: safeId,
      data: { id: key, processedAtIso: new Date().toISOString() },
      merge: true,
    });
  }
  for (const n of snapshot.notifications.slice(0, 200)) {
    ops.push({ type: 'set', collectionPath: 'serverNotifications', docId: n.id, data: n as unknown as Record<string, unknown>, merge: false });
  }
  for (const evt of snapshot.auditLogs.slice(0, 500)) {
    ops.push({ type: 'set', collectionPath: 'auditLogs', docId: evt.id, data: evt as unknown as Record<string, unknown>, merge: false });
  }
  for (const tb of snapshot.deletionTombstones || []) {
    ops.push({ type: 'set', collectionPath: 'deletionTombstones', docId: tb.id, data: tb as unknown as Record<string, unknown>, merge: false });
  }
  for (const restriction of snapshot.accountRestrictions || []) {
    ops.push({
      type: 'set',
      collectionPath: 'accountRestrictions',
      docId: restriction.uid,
      data: restriction as unknown as Record<string, unknown>,
      merge: false,
    });
  }
  for (const tokenRec of snapshot.passwordResetTokens || []) {
    ops.push({
      type: 'set',
      collectionPath: 'passwordResetTokens',
      docId: tokenRec.tokenHash,
      data: tokenRec as unknown as Record<string, unknown>,
      merge: false,
    });
  }
  for (const utrRec of snapshot.utrReservations || []) {
    ops.push({
      type: 'set',
      collectionPath: 'utrReservations',
      docId: utrRec.id,
      data: utrRec as unknown as Record<string, unknown>,
      merge: false,
    });
  }
  for (const [appId, thread] of Object.entries(snapshot.messages)) {
    for (const msg of thread) {
      ops.push({
        type: 'set',
        collectionPath: `applications/${appId}/messages`,
        docId: msg.id,
        data: msg as unknown as Record<string, unknown>,
        merge: false,
      });
    }
  }
  return commitFirestoreMutations(ops);
}

// ---- Firestore Catalogue & Service Studio Persistence ----

export async function loadCatalogueFromFirestore(): Promise<CataloguePersistenceBundle> {
  const driver = getActiveFirestoreDriver();
  try {
    const [publishedDoc, draftDoc, versionDocs] = await Promise.all([
      driver.getDocument('catalogue', 'current'),
      driver.getDocument('catalogueDrafts', 'current'),
      driver.listCollection('catalogueVersions'),
    ]);
    const published = publishedDoc?.catalogueJson
      ? (JSON.parse(String(publishedDoc.catalogueJson)) as CatalogueState)
      : null;
    const draft = draftDoc?.catalogueJson
      ? (JSON.parse(String(draftDoc.catalogueJson)) as CatalogueState)
      : null;
    const versions = versionDocs
      .map((d) => {
        const snapshot = d.data.snapshotJson
          ? (JSON.parse(String(d.data.snapshotJson)) as CatalogueState)
          : undefined;
        return {
          versionId: String(d.data.versionId || d.id),
          versionNumber: Number(d.data.versionNumber || 0),
          publishedAtIso: String(d.data.publishedAtIso || ''),
          publishedBy: String(d.data.publishedBy || ''),
          summary: String(d.data.summary || ''),
          categoriesCount: Number(d.data.categoriesCount || 0),
          servicesCount: Number(d.data.servicesCount || 0),
          snapshot,
        } as CatalogueVersionEntry;
      })
      .sort((a, b) => b.versionNumber - a.versionNumber);
    return { published, draft, versions };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Failed to load catalogue from Firestore: ${redactPersistenceError(err)}`
    );
  }
}

export async function saveCataloguePublishedToFirestore(data: CatalogueState): Promise<void> {
  await persistDocumentToFirestore(
    'catalogue',
    'current',
    {
      id: 'current',
      version: data.version,
      publishedVersion: data.publishedVersion ?? 1,
      catalogueJson: JSON.stringify(data),
      updatedBy: data.updatedBy || 'admin',
      updatedAtIso: data.updatedAtIso || new Date().toISOString(),
    },
    { merge: false }
  );
}

export async function saveCatalogueDraftToFirestore(data: CatalogueState): Promise<void> {
  await persistDocumentToFirestore(
    'catalogueDrafts',
    'current',
    {
      id: 'current',
      version: data.version,
      catalogueJson: JSON.stringify(data),
      updatedBy: data.updatedBy || 'admin',
      updatedAtIso: data.updatedAtIso || new Date().toISOString(),
    },
    { merge: false }
  );
}

export async function deleteCatalogueDraftFromFirestore(): Promise<void> {
  await deleteDocumentFromFirestore('catalogueDrafts', 'current');
}

export async function saveCatalogueVersionToFirestore(entry: CatalogueVersionEntry): Promise<void> {
  await persistDocumentToFirestore(
    'catalogueVersions',
    entry.versionId,
    {
      versionId: entry.versionId,
      versionNumber: entry.versionNumber,
      publishedAtIso: entry.publishedAtIso,
      publishedBy: entry.publishedBy,
      summary: entry.summary,
      categoriesCount: entry.categoriesCount,
      servicesCount: entry.servicesCount,
      snapshotJson: entry.snapshot ? JSON.stringify(entry.snapshot) : '',
    },
    { merge: false }
  );
}

export async function resetCatalogueInFirestore(): Promise<void> {
  await commitFirestoreMutations([
    { type: 'delete', collectionPath: 'catalogue', docId: 'current' },
    { type: 'delete', collectionPath: 'catalogueDrafts', docId: 'current' },
  ]);
}

// ---- Encrypted Vault Ciphertext Blob Helpers (Local Disk + Firebase Storage Object Storage) ----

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

export function buildVaultStorageObjectPath(ownerId: string, fileId: string): string {
  const safeOwner = ownerId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(fileId)) {
    throw new Error('Invalid vault file identifier.');
  }
  return `encrypted-vault/${safeOwner}/${fileId}.enc.json`;
}

function serializeVaultEnvelope(entry: EncryptedVaultFile) {
  return {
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
}

function deserializeVaultEnvelope(raw: Record<string, unknown>): EncryptedVaultFile {
  return {
    fileId: String(raw.fileId),
    ownerId: String(raw.ownerId),
    fileName: String(raw.fileName),
    mimeType: String(raw.mimeType),
    originalSizeBytes: Number(raw.originalSizeBytes || 0),
    iv: Buffer.from(String(raw.iv), 'base64'),
    authTag: Buffer.from(String(raw.authTag), 'base64'),
    ciphertext: Buffer.from(String(raw.ciphertext), 'base64'),
    sha256Short: String(raw.sha256Short),
    uploadedAt: String(raw.uploadedAt),
    linkedAppId: typeof raw.linkedAppId === 'string' ? raw.linkedAppId : undefined,
  };
}

export function saveEncryptedVaultBlobSync(entry: EncryptedVaultFile): void {
  const filePath = resolveVaultBlobPath(entry.fileId);
  writeJsonAtomic(filePath, serializeVaultEnvelope(entry));
}

export function loadEncryptedVaultBlobSync(fileId: string): EncryptedVaultFile | null {
  try {
    const filePath = resolveVaultBlobPath(fileId);
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    return {
      ...deserializeVaultEnvelope(raw),
      storageBackend: 'local_encrypted',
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

export async function saveVaultBlobToObjectStorage(entry: EncryptedVaultFile): Promise<string> {
  const objectPath = entry.storageObjectPath || buildVaultStorageObjectPath(entry.ownerId, entry.fileId);
  const payload = Buffer.from(JSON.stringify(serializeVaultEnvelope(entry)), 'utf8');
  try {
    await getActiveStorageDriver().putObject(objectPath, payload, 'application/octet-stream');
    recordPersistenceCommitSuccess(1);
    return objectPath;
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Encrypted vault object write failed: ${redactPersistenceError(err)}`
    );
  }
}

export async function loadVaultBlobFromObjectStorage(
  objectPath: string
): Promise<EncryptedVaultFile | null> {
  try {
    const buf = await getActiveStorageDriver().getObject(objectPath);
    if (!buf) return null;
    const raw = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
    return {
      ...deserializeVaultEnvelope(raw),
      storageBackend: 'firebase_storage',
      storageObjectPath: objectPath,
    };
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Encrypted vault object read failed: ${redactPersistenceError(err)}`
    );
  }
}

export async function deleteVaultBlobFromObjectStorage(objectPath: string): Promise<void> {
  try {
    await getActiveStorageDriver().deleteObject(objectPath);
    recordPersistenceCommitSuccess(1);
  } catch (err) {
    recordPersistenceCommitFailure(err);
    throw new PersistenceUnavailableError(
      `Encrypted vault object delete failed: ${redactPersistenceError(err)}`
    );
  }
}
