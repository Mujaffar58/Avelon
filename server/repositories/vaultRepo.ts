import crypto from 'crypto';
import type { EncryptedVaultFile } from '../types/index.js';
import { decryptBuffer, encryptBuffer, isVaultKeyConfigured } from '../utils/crypto.js';
import { encryptedVaultFilesStore } from './store.js';

export function saveEncryptedVaultFile(input: {
  ownerId: string;
  fileName: string;
  mimeType: string;
  rawBuffer: Buffer;
}): EncryptedVaultFile {
  const { iv, authTag, ciphertext, sha256Short } = encryptBuffer(input.rawBuffer);
  const fileId = `VLT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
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
    uploadedAt: new Date().toISOString(),
  };
  encryptedVaultFilesStore.set(fileId, record);
  return record;
}

export function getEncryptedVaultFile(fileId: string): EncryptedVaultFile | undefined {
  return encryptedVaultFilesStore.get(fileId);
}

export function decryptVaultFile(entry: EncryptedVaultFile): Buffer {
  return decryptBuffer(entry.iv, entry.authTag, entry.ciphertext);
}

export function deleteEncryptedVaultFile(fileId: string): boolean {
  return encryptedVaultFilesStore.delete(fileId);
}

export function isPersistentVaultKeyActive(): boolean {
  return isVaultKeyConfigured();
}
