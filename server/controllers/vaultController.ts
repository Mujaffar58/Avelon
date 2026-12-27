import type { Response } from 'express';
import { ALLOWED_DOC_MIMES, MAX_UPLOAD_BYTES } from '../config/env.js';
import { canAccessVaultFile, canDeleteVaultFile } from '../middleware/authorization.js';
import { applicationsStore, flushOperationalState, logAudit } from '../repositories/store.js';
import {
  decryptVaultFile,
  deleteEncryptedVaultFile,
  getEncryptedVaultFile,
  isPersistentVaultKeyActive,
  saveEncryptedVaultFile,
  updateEncryptedVaultFileLink,
} from '../repositories/vaultRepo.js';
import type { AuthedRequest } from '../types/index.js';
import { sanitizeDownloadFilename, verifyFileMagicBytes } from '../validators/index.js';

export function handleVaultStatus(_req: AuthedRequest, res: Response) {
  return res.json({
    encrypted: true,
    persistentKeyConfigured: isPersistentVaultKeyActive(),
    maxUploadBytes: MAX_UPLOAD_BYTES,
    allowedMimeTypes: Array.from(ALLOWED_DOC_MIMES),
  });
}

export function handleUploadVaultFile(req: AuthedRequest, res: Response) {
  const fileNameRaw = String(req.body?.fileName || 'document.pdf').trim();
  const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
  const rawBase64 = String(req.body?.dataBase64 || req.body?.base64Data || '').trim();
  const linkedAppId =
    typeof req.body?.linkedAppId === 'string' ? req.body.linkedAppId.trim() : undefined;

  if (!ALLOWED_DOC_MIMES.has(mimeType)) {
    return res.status(400).json({ error: 'Only PDF, JPEG, and PNG files are accepted.' });
  }
  if (!rawBase64) {
    return res.status(400).json({ error: 'File payload is missing.' });
  }

  let rawBuffer: Buffer;
  try {
    const cleaned = rawBase64.includes(',') ? rawBase64.split(',')[1] : rawBase64;
    rawBuffer = Buffer.from(cleaned, 'base64');
  } catch {
    return res.status(400).json({ error: 'Invalid base64 file encoding.' });
  }
  if (rawBuffer.length === 0 || rawBuffer.length > MAX_UPLOAD_BYTES) {
    return res.status(400).json({
      error: `File size must be between 1 byte and ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`,
    });
  }
  if (!verifyFileMagicBytes(rawBuffer, mimeType)) {
    return res.status(400).json({
      error: 'File content does not match the declared file type.',
    });
  }

  const safeName = sanitizeDownloadFilename(fileNameRaw, mimeType);
  const saved = saveEncryptedVaultFile({
    ownerId: req.user!.id,
    fileName: safeName,
    mimeType,
    rawBuffer,
  });

  if (linkedAppId) {
    const targetApp = applicationsStore.get(linkedAppId);
    if (targetApp && (targetApp.ownerId === req.user!.id || req.user!.role === 'admin')) {
      updateEncryptedVaultFileLink(saved.fileId, targetApp.id);
    }
  }

  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'vault_file_uploaded',
    targetSummary: `${saved.fileId} (${mimeType}, ${rawBuffer.length}B)`,
    outcome: 'success',
  });

  return res.status(201).json({
    fileId: saved.fileId,
    fileName: saved.fileName,
    mimeType: saved.mimeType,
    sizeBytes: saved.originalSizeBytes,
    sha256Short: saved.sha256Short,
    encrypted: true,
    persistentKeyConfigured: isPersistentVaultKeyActive(),
    uploadedAt: saved.uploadedAt,
  });
}

export function handleGetVaultFile(req: AuthedRequest, res: Response) {
  const entry = getEncryptedVaultFile(String(req.params.fileId || ''));
  if (!entry) return res.status(404).json({ error: 'Vault file not found.' });

  if (!canAccessVaultFile(req.user!, entry, (id) => applicationsStore.get(id))) {
    return res.status(403).json({ error: 'Not authorized to access this document.' });
  }

  let plaintext: Buffer;
  try {
    plaintext = decryptVaultFile(entry);
  } catch {
    return res.status(409).json({
      error: 'Document could not be decrypted. Configure a persistent VAULT_ENCRYPTION_KEY and re-upload.',
    });
  }

  res.setHeader('Content-Type', entry.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${entry.fileName}"`);
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(plaintext);
}

export function handleDeleteVaultFile(req: AuthedRequest, res: Response) {
  const fileId = String(req.params.fileId || '');
  const entry = getEncryptedVaultFile(fileId);
  if (!entry) return res.status(404).json({ error: 'Vault file not found.' });
  if (!canDeleteVaultFile(req.user!, entry)) {
    return res.status(403).json({ error: 'Not authorized to delete this document.' });
  }
  deleteEncryptedVaultFile(fileId);
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'vault_file_deleted',
    targetSummary: `${fileId} deleted`,
    outcome: 'success',
  });
  return res.json({ deleted: true, fileId });
}

export function handleLinkVaultFile(req: AuthedRequest, res: Response) {
  const appId = String(req.params.id || '');
  const fileId = String(req.body?.fileId || '').trim();
  const docLabel = String(req.body?.docLabel || 'Supporting Document').trim().slice(0, 120);
  const app = applicationsStore.get(appId);
  const entry = getEncryptedVaultFile(fileId);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!entry) return res.status(404).json({ error: 'Vault file not found.' });
  if (app.ownerId !== req.user!.id && req.user!.role !== 'admin') {
    return res.status(403).json({ error: 'Not authorized to update this application.' });
  }
  if (!canDeleteVaultFile(req.user!, entry)) {
    return res.status(403).json({ error: 'Not authorized to link this vault file.' });
  }
  updateEncryptedVaultFileLink(entry.fileId, app.id);
  const matched = app.documents.find((d) => d.label === docLabel);
  if (matched) {
    matched.vaultFileId = entry.fileId;
    matched.encrypted = true;
    matched.sha256Short = entry.sha256Short;
  } else {
    app.documents.push({
      id: `DOC-${entry.fileId.slice(-6)}`,
      label: docLabel,
      fileName: entry.fileName,
      fileSizeBytes: entry.originalSizeBytes,
      mimeType: entry.mimeType,
      verifiedLocal: true,
      uploadedAt: entry.uploadedAt.slice(0, 10),
      status: 'Submitted',
      vaultFileId: entry.fileId,
      encrypted: true,
      sha256Short: entry.sha256Short,
    });
  }
  flushOperationalState();
  const { internalNotes: _hidden, ...customerSafe } = app;
  return res.json({
    application: req.user!.role === 'customer' ? customerSafe : app,
    linked: true,
    fileId: entry.fileId,
    sha256Short: entry.sha256Short,
  });
}
