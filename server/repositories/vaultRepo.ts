import crypto from 'crypto';
import { getPersistenceBackendMode } from '../config/env.js';
import type { EncryptedVaultFile } from '../types/index.js';
import { decryptBuffer, encryptBuffer, isVaultKeyConfigured } from '../utils/crypto.js';
import {
  PersistenceUnavailableError,
  buildVaultStorageObjectPath,
  deleteEncryptedVaultBlobSync,
  deleteVaultBlobFromObjectStorage,
  loadEncryptedVaultBlobSync,
  loadVaultBlobFromObjectStorage,
  saveEncryptedVaultBlobSync,
  saveVaultBlobToObjectStorage,
  type PersistedVaultMeta,
} from './persistence.js';
import {
  encryptedVaultFilesStore,
  flushOperationalState,
  flushOperationalStateAsync,
  markRecordDeleted,
  markVaultMetaDirty,
  vaultMetaStore,
} from './store.js';

function buildEncryptedRecord(input: {
  ownerId: string;
  fileName: string;
  mimeType: string;
  rawBuffer: Buffer;
  linkedAppId?: string;
}): EncryptedVaultFile {
  const { iv, authTag, ciphertext, sha256Short } = encryptBuffer(input.rawBuffer);
  const fileId = `VLT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  return {
    fileId,
    ownerId: input.ownerId,
    fileName: input.fileName,
    mimeType: input.mimeType,
    originalSizeBytes: input.rawBuffer.length,
    iv,
    authTag,
    ciphertext,
    sha256Short,
    uploadedAt: new Date().toISOString(),
    linkedAppId: input.linkedAppId,
  };
}

function toMeta(record: EncryptedVaultFile, blobStoredOnDisk: boolean): PersistedVaultMeta {
  return {
    fileId: record.fileId,
    ownerId: record.ownerId,
    fileName: record.fileName,
    mimeType: record.mimeType,
    originalSizeBytes: record.originalSizeBytes,
    sha256Short: record.sha256Short,
    uploadedAt: record.uploadedAt,
    linkedAppId: record.linkedAppId,
    blobStoredOnDisk,
    storageBackend: record.storageBackend,
    storageObjectPath: record.storageObjectPath,
  };
}

export function saveEncryptedVaultFile(input: {
  ownerId: string;
  fileName: string;
  mimeType: string;
  rawBuffer: Buffer;
  linkedAppId?: string;
}): EncryptedVaultFile {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'saveEncryptedVaultFile() cannot run synchronously in firestore mode. Use saveEncryptedVaultFileAsync().'
    );
  }
  const record = buildEncryptedRecord(input);
  record.storageBackend = 'local_encrypted';

  let blobStoredOnDisk = false;
  if (isVaultKeyConfigured()) {
    saveEncryptedVaultBlobSync(record);
    blobStoredOnDisk = true;
  }

  encryptedVaultFilesStore.set(record.fileId, record);
  const meta = toMeta(record, blobStoredOnDisk);
  vaultMetaStore.set(record.fileId, meta);
  markVaultMetaDirty(meta);
  flushOperationalState();
  return record;
}

export async function saveEncryptedVaultFileAsync(input: {
  ownerId: string;
  fileName: string;
  mimeType: string;
  rawBuffer: Buffer;
  linkedAppId?: string;
}): Promise<EncryptedVaultFile> {
  if (getPersistenceBackendMode() === 'firestore') {
    if (!isVaultKeyConfigured()) {
      throw new PersistenceUnavailableError(
        'VAULT_ENCRYPTION_KEY must be configured in firestore mode to persist encrypted vault documents durably.'
      );
    }
    const record = buildEncryptedRecord(input);
    record.storageBackend = 'firebase_storage';
    record.storageObjectPath = buildVaultStorageObjectPath(record.ownerId, record.fileId);

    // 1. Write ciphertext blob to durable object storage FIRST
    await saveVaultBlobToObjectStorage(record);

    // 2. Write metadata to Firestore vaultMeta (clean up orphan blob if metadata fails!)
    const meta = toMeta(record, false);
    vaultMetaStore.set(record.fileId, meta);
    markVaultMetaDirty(meta);
    try {
      await flushOperationalStateAsync();
    } catch (err) {
      vaultMetaStore.delete(record.fileId);
      await deleteVaultBlobFromObjectStorage(record.storageObjectPath).catch(() => undefined);
      throw err;
    }

    encryptedVaultFilesStore.set(record.fileId, record);
    return record;
  }
  return saveEncryptedVaultFile(input);
}

export function getEncryptedVaultFile(fileId: string): EncryptedVaultFile | undefined {
  const cached = encryptedVaultFilesStore.get(fileId);
  if (cached) return cached;
  if (getPersistenceBackendMode() === 'local_journal') {
    const diskEntry = loadEncryptedVaultBlobSync(fileId);
    if (diskEntry) {
      encryptedVaultFilesStore.set(fileId, diskEntry);
      return diskEntry;
    }
  }
  return undefined;
}

export async function getEncryptedVaultFileAsync(fileId: string): Promise<EncryptedVaultFile | undefined> {
  const cached = encryptedVaultFilesStore.get(fileId);
  if (cached) return cached;

  if (getPersistenceBackendMode() === 'firestore') {
    const meta = vaultMetaStore.get(fileId);
    if (!meta || !meta.storageObjectPath) return undefined;
    const remote = await loadVaultBlobFromObjectStorage(meta.storageObjectPath);
    if (remote) {
      encryptedVaultFilesStore.set(fileId, remote);
      return remote;
    }
    return undefined;
  }
  return getEncryptedVaultFile(fileId);
}

export function updateEncryptedVaultFileLink(fileId: string, linkedAppId: string): void {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'updateEncryptedVaultFileLink() cannot run synchronously in firestore mode. Use updateEncryptedVaultFileLinkAsync().'
    );
  }
  const entry = getEncryptedVaultFile(fileId);
  if (entry) {
    entry.linkedAppId = linkedAppId;
    if (isVaultKeyConfigured()) {
      saveEncryptedVaultBlobSync(entry);
    }
  }
  const meta = vaultMetaStore.get(fileId);
  if (meta) {
    meta.linkedAppId = linkedAppId;
    markVaultMetaDirty(meta);
  }
  flushOperationalState();
}

export async function updateEncryptedVaultFileLinkAsync(
  fileId: string,
  linkedAppId: string
): Promise<void> {
  if (getPersistenceBackendMode() === 'firestore') {
    const entry = await getEncryptedVaultFileAsync(fileId);
    if (entry) {
      entry.linkedAppId = linkedAppId;
      await saveVaultBlobToObjectStorage(entry);
    }
    const meta = vaultMetaStore.get(fileId);
    if (meta) {
      meta.linkedAppId = linkedAppId;
      markVaultMetaDirty(meta);
    }
    await flushOperationalStateAsync();
    return;
  }
  updateEncryptedVaultFileLink(fileId, linkedAppId);
}

export function decryptVaultFile(entry: EncryptedVaultFile): Buffer {
  return decryptBuffer(entry.iv, entry.authTag, entry.ciphertext);
}

export function deleteEncryptedVaultFile(fileId: string, actorId = 'system'): boolean {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'deleteEncryptedVaultFile() cannot run synchronously in firestore mode. Use deleteEncryptedVaultFileAsync().'
    );
  }
  const existed = encryptedVaultFilesStore.delete(fileId);
  const metaExisted = vaultMetaStore.delete(fileId);
  deleteEncryptedVaultBlobSync(fileId);
  if (existed || metaExisted) {
    markRecordDeleted('vaultMeta', fileId, actorId, 'Authorized vault document deletion');
    flushOperationalState();
  }
  return existed || metaExisted;
}

export async function deleteEncryptedVaultFileAsync(
  fileId: string,
  actorId = 'system'
): Promise<boolean> {
  if (getPersistenceBackendMode() === 'firestore') {
    const cached = encryptedVaultFilesStore.get(fileId);
    const meta = vaultMetaStore.get(fileId);
    const objectPath = cached?.storageObjectPath || meta?.storageObjectPath;
    if (!cached && !meta) return false;

    if (objectPath) {
      await deleteVaultBlobFromObjectStorage(objectPath);
    }
    encryptedVaultFilesStore.delete(fileId);
    vaultMetaStore.delete(fileId);
    markRecordDeleted('vaultMeta', fileId, actorId, 'Authorized vault document deletion');
    await flushOperationalStateAsync();
    return true;
  }
  return deleteEncryptedVaultFile(fileId);
}

export function isPersistentVaultKeyActive(): boolean {
  return isVaultKeyConfigured();
}
