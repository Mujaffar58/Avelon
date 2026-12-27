import crypto from 'crypto';
import type { EncryptedVaultFile } from '../types/index.js';
import { decryptBuffer, encryptBuffer, isVaultKeyConfigured } from '../utils/crypto.js';
import {
  deleteEncryptedVaultBlobSync,
  loadEncryptedVaultBlobSync,
  saveEncryptedVaultBlobSync,
} from './persistence.js';
import {
  encryptedVaultFilesStore,
  flushOperationalState,
  vaultMetaStore,
} from './store.js';

export function saveEncryptedVaultFile(input: {
  ownerId: string;
  fileName: string;
  mimeType: string;
  rawBuffer: Buffer;
  linkedAppId?: string;
}): EncryptedVaultFile {
  const { iv, authTag, ciphertext, sha256Short } = encryptBuffer(input.rawBuffer);
  const fileId = `VLT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const uploadedAt = new Date().toISOString();
  const record: EncryptedVaultFile = {
    fileId,
    ownerId: input.ownerId,
    fileName: input.fileName,
    mimeType: input.mimeType,
    originalSizeBytes: input.rawBuffer.length,
    iv,
    authTag,
    ciphertext,
    sha256Short,
    uploadedAt,
    linkedAppId: input.linkedAppId,
  };

  let blobStoredOnDisk = false;
  if (isVaultKeyConfigured()) {
    saveEncryptedVaultBlobSync(record);
    blobStoredOnDisk = true;
  }

  encryptedVaultFilesStore.set(fileId, record);
  vaultMetaStore.set(fileId, {
    fileId,
    ownerId: record.ownerId,
    fileName: record.fileName,
    mimeType: record.mimeType,
    originalSizeBytes: record.originalSizeBytes,
    sha256Short: record.sha256Short,
    uploadedAt: record.uploadedAt,
    linkedAppId: record.linkedAppId,
    blobStoredOnDisk,
  });
  flushOperationalState();
  return record;
}

export function getEncryptedVaultFile(fileId: string): EncryptedVaultFile | undefined {
  const cached = encryptedVaultFilesStore.get(fileId);
  if (cached) return cached;
  const diskEntry = loadEncryptedVaultBlobSync(fileId);
  if (diskEntry) {
    encryptedVaultFilesStore.set(fileId, diskEntry);
    return diskEntry;
  }
  return undefined;
}

export function updateEncryptedVaultFileLink(fileId: string, linkedAppId: string): void {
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
  }
  flushOperationalState();
}

export function decryptVaultFile(entry: EncryptedVaultFile): Buffer {
  return decryptBuffer(entry.iv, entry.authTag, entry.ciphertext);
}

export function deleteEncryptedVaultFile(fileId: string): boolean {
  const existed = encryptedVaultFilesStore.delete(fileId);
  const metaExisted = vaultMetaStore.delete(fileId);
  deleteEncryptedVaultBlobSync(fileId);
  if (existed || metaExisted) {
    flushOperationalState();
  }
  return existed || metaExisted;
}

export function isPersistentVaultKeyActive(): boolean {
  return isVaultKeyConfigured();
}
