import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  CURRENT_JOURNAL_SCHEMA_VERSION,
  clearJournalInitFailed,
  fsyncParentDirectory,
  markJournalInitFailed,
  migrateLocalJournalFile,
  setJournalOperationInProgress,
  validateSentinelFileNonDestructive,
  writeJournalSentinelAtomic,
  type PersistedStateSnapshot,
} from '../repositories/persistence.js';
import { decryptBuffer, isVaultKeyConfigured } from '../utils/crypto.js';

export interface BackupManifest {
  backupFormatVersion: 1;
  createdAtIso: string;
  journalSchemaVersion: number;
  journalChecksumSha256: string;
  recordCounts: {
    users: number;
    sessions: number;
    applications: number;
    messages: number;
    tickets: number;
    notifications: number;
    vaultMeta: number;
    payments: number;
    processedWebhooks: number;
    auditLogs: number;
    deletionTombstones: number;
    vaultBlobFiles: number;
    catalogueVersions: number;
    hasPublishedCatalogue: boolean;
    hasDraftCatalogue: boolean;
  };
  files: Array<{
    relativePath: string;
    sha256: string;
    sizeBytes: number;
  }>;
}

const STATE_FILE = 'avelon-state-v1.json';
const CAT_PUB_FILE = 'catalogue-v3.json';
const CAT_DRAFT_FILE = 'catalogue-draft-v3.json';
const CAT_VER_FILE = 'catalogue-versions-v3.json';

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256Json(data: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function fsyncDirBestCheck(dirPath: string): void {
  fsyncParentDirectory(dirPath);
}

function copyFileAtomicSecure(src: string, dest: string): void {
  const destDir = path.dirname(path.resolve(dest));
  ensureDir(destDir);
  const nonce = crypto.randomBytes(8).toString('hex');
  const tmp = `${dest}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  const data = fs.readFileSync(src);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, dest);
    fsyncDirBestCheck(destDir);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export interface RestoreBackupOptions {
  allowSecurityRollback?: boolean;
  allowOverwriteInvalidSentinel?: boolean;
}

function assertNoSecurityRollback(
  existing: PersistedStateSnapshot,
  candidate: PersistedStateSnapshot,
  allowSecurityRollback: boolean
): void {
  if (allowSecurityRollback) return;
  const reasons: string[] = [];

  const candidateUsersById = new Map((candidate.users || []).map((u) => [u.id, u]));
  for (const existingUser of existing.users || []) {
    const candidateUser = candidateUsersById.get(existingUser.id);
    const existingVer =
      typeof existingUser.authSecurityVersion === 'number' &&
      Number.isFinite(existingUser.authSecurityVersion)
        ? Math.floor(existingUser.authSecurityVersion)
        : 0;
    if (existingVer > 0) {
      const candidateVer =
        candidateUser &&
        typeof candidateUser.authSecurityVersion === 'number' &&
        Number.isFinite(candidateUser.authSecurityVersion)
          ? Math.floor(candidateUser.authSecurityVersion)
          : 0;
      if (candidateVer < existingVer) {
        reasons.push(
          `authSecurityVersion downgrade detected for user ${existingUser.id} (${existingVer} -> ${candidateVer})`
        );
      }
    }
    if (
      (existingUser.status === 'deletion_requested' || existingUser.status === 'disabled') &&
      (!candidateUser || candidateUser.status !== existingUser.status)
    ) {
      reasons.push(
        `restricted account status rollback detected for user ${existingUser.id} (${existingUser.status})`
      );
    }
  }

  const candidateSessionsById = new Map((candidate.sessions || []).map((s) => [s.id, s]));
  for (const existingSession of existing.sessions || []) {
    if (!existingSession.revoked) continue;
    const candidateSession = candidateSessionsById.get(existingSession.id);
    if (candidateSession && !candidateSession.revoked) {
      reasons.push(`revoked session rollback detected for session ${existingSession.id}`);
    }
  }

  const candidateRestrictionsByUid = new Map(
    (candidate.accountRestrictions || []).map((r) => [r.uid, r])
  );
  for (const existingRestriction of existing.accountRestrictions || []) {
    if (!existingRestriction?.uid) continue;
    const candidateRestriction = candidateRestrictionsByUid.get(existingRestriction.uid);
    if (!candidateRestriction || candidateRestriction.status !== existingRestriction.status) {
      reasons.push(
        `account restriction rollback detected for user ${existingRestriction.uid} (${existingRestriction.status})`
      );
    }
  }

  const candidateTombstoneKeys = new Set(
    (candidate.deletionTombstones || [])
      .filter((tb) => tb.collectionPath === 'users')
      .map((tb) => tb.docId)
  );
  for (const existingTb of existing.deletionTombstones || []) {
    if (existingTb.collectionPath === 'users' && !candidateTombstoneKeys.has(existingTb.docId)) {
      reasons.push(`user deletion tombstone rollback detected for user ${existingTb.docId}`);
    }
  }

  if (reasons.length > 0) {
    throw new Error(
      `Security rollback blocked during restore (${reasons.join('; ')}). Pass allowSecurityRollback=true only after explicit operator review.`
    );
  }
}

/**
 * Creates a checksummed, mode-0o600 disaster recovery backup bundle from a data directory.
 */
export function createBackupBundle(sourceDataDir: string, backupDir: string): BackupManifest {
  const statePath = path.join(sourceDataDir, STATE_FILE);
  if (!fs.existsSync(statePath)) {
    throw new Error(`State journal not found at ${statePath}`);
  }

  const rawState = fs.readFileSync(statePath, 'utf8');
  const envelope = JSON.parse(rawState) as {
    schemaVersion?: number;
    integritySha256?: string;
    state?: PersistedStateSnapshot;
  };
  if (!envelope.state) {
    throw new Error('Invalid state journal envelope: missing state payload.');
  }

  ensureDir(backupDir);
  const files: BackupManifest['files'] = [];
  const trackAndCopy = (relPath: string) => {
    const src = path.join(sourceDataDir, relPath);
    if (!fs.existsSync(src)) return false;
    const dest = path.join(backupDir, relPath);
    copyFileAtomicSecure(src, dest);
    const buf = fs.readFileSync(dest);
    files.push({
      relativePath: relPath,
      sha256: sha256Buffer(buf),
      sizeBytes: buf.length,
    });
    return true;
  };

  trackAndCopy(STATE_FILE);
  const hasPublishedCatalogue = trackAndCopy(CAT_PUB_FILE);
  const hasDraftCatalogue = trackAndCopy(CAT_DRAFT_FILE);
  const hasVersions = trackAndCopy(CAT_VER_FILE);

  let catalogueVersions = 0;
  if (hasVersions) {
    const vers = JSON.parse(fs.readFileSync(path.join(sourceDataDir, CAT_VER_FILE), 'utf8')) as unknown;
    catalogueVersions = Array.isArray(vers) ? vers.length : 0;
  }

  const vaultDir = path.join(sourceDataDir, 'vault');
  let vaultBlobFiles = 0;
  if (fs.existsSync(vaultDir)) {
    const entries = fs.readdirSync(vaultDir).filter((f) => f.endsWith('.enc.json'));
    for (const file of entries) {
      if (trackAndCopy(path.join('vault', file))) {
        vaultBlobFiles += 1;
      }
    }
  }

  const st = envelope.state;
  const messageCount = Object.values(st.messages || {}).reduce(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0
  );

  const manifest: BackupManifest = {
    backupFormatVersion: 1,
    createdAtIso: new Date().toISOString(),
    journalSchemaVersion: envelope.schemaVersion ?? CURRENT_JOURNAL_SCHEMA_VERSION,
    journalChecksumSha256: envelope.integritySha256 || sha256Json(st),
    recordCounts: {
      users: (st.users || []).length,
      sessions: (st.sessions || []).length,
      applications: (st.applications || []).length,
      messages: messageCount,
      tickets: (st.tickets || []).length,
      notifications: (st.notifications || []).length,
      vaultMeta: (st.vaultMeta || []).length,
      payments: (st.payments || []).length,
      processedWebhooks: (st.processedWebhooks || []).length,
      auditLogs: (st.auditLogs || []).length,
      deletionTombstones: (st.deletionTombstones || []).length,
      vaultBlobFiles,
      catalogueVersions,
      hasPublishedCatalogue,
      hasDraftCatalogue,
    },
    files,
  };

  fs.writeFileSync(
    path.join(backupDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    { mode: 0o600 }
  );
  return manifest;
}

/**
 * Verifies integrity of a backup bundle (file SHA-256 hashes, journal checksum, and optional
 * AES-256-GCM decryption probe when VAULT_ENCRYPTION_KEY is configured).
 */
export function verifyBackupBundle(backupDir: string): {
  ok: boolean;
  manifest: BackupManifest;
  errors: string[];
  vaultBlobsDecryptVerified: number;
} {
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Backup manifest not found at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
  const errors: string[] = [];

  for (const entry of manifest.files) {
    const filePath = path.resolve(backupDir, entry.relativePath);
    if (!filePath.startsWith(path.resolve(backupDir) + path.sep)) {
      errors.push(`Path traversal rejected: ${entry.relativePath}`);
      continue;
    }
    if (!fs.existsSync(filePath)) {
      errors.push(`Missing file: ${entry.relativePath}`);
      continue;
    }
    const buf = fs.readFileSync(filePath);
    if (sha256Buffer(buf) !== entry.sha256) {
      errors.push(`SHA-256 mismatch: ${entry.relativePath}`);
    }
  }

  const statePath = path.join(backupDir, STATE_FILE);
  if (fs.existsSync(statePath)) {
    const env = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
      integritySha256?: string;
      state?: PersistedStateSnapshot;
    };
    if (env.state) {
      const computed = sha256Json(env.state);
      if (env.integritySha256 && env.integritySha256 !== computed) {
        errors.push('Journal envelope integritySha256 mismatch.');
      }
      if (manifest.journalChecksumSha256 !== computed) {
        errors.push('Backup manifest journalChecksumSha256 mismatch.');
      }
    } else {
      errors.push('Backup journal missing state object.');
    }
  }

  let vaultBlobsDecryptVerified = 0;
  if (isVaultKeyConfigured()) {
    for (const entry of manifest.files) {
      if (!entry.relativePath.endsWith('.enc.json')) continue;
      const fullPath = path.join(backupDir, entry.relativePath);
      if (!fs.existsSync(fullPath)) continue;
      try {
        const blob = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as {
          iv: string;
          authTag: string;
          ciphertext: string;
        };
        decryptBuffer(
          Buffer.from(blob.iv, 'base64'),
          Buffer.from(blob.authTag, 'base64'),
          Buffer.from(blob.ciphertext, 'base64')
        );
        vaultBlobsDecryptVerified += 1;
      } catch (err) {
        errors.push(
          `Vault decrypt failed for ${entry.relativePath}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    manifest,
    errors,
    vaultBlobsDecryptVerified,
  };
}

/**
 * Restores a verified backup bundle into targetDataDir (fails closed if verification fails,
 * if a security rollback would occur without explicit override, or if mandatory sentinel
 * persistence/verification fails).
 */
export function restoreBackupBundle(
  backupDir: string,
  targetDataDir: string,
  options?: RestoreBackupOptions
): BackupManifest {
  const verification = verifyBackupBundle(backupDir);
  if (!verification.ok) {
    throw new Error(`Backup verification failed: ${verification.errors.join('; ')}`);
  }

  const restoredStatePath = path.resolve(targetDataDir, STATE_FILE);
  const backupStatePath = path.resolve(backupDir, STATE_FILE);
  let candidateSchemaVersion = verification.manifest.journalSchemaVersion || CURRENT_JOURNAL_SCHEMA_VERSION;
  let candidateIntegritySha256 = verification.manifest.journalChecksumSha256;
  let candidateSnapshot: PersistedStateSnapshot | null = null;

  if (fs.existsSync(backupStatePath)) {
    const parsedCandidate = JSON.parse(fs.readFileSync(backupStatePath, 'utf8')) as {
      schemaVersion?: number;
      integritySha256?: string;
      state?: PersistedStateSnapshot;
    };
    if (!parsedCandidate.state) {
      throw new Error('Backup journal envelope missing state payload.');
    }
    candidateSnapshot = parsedCandidate.state;
    candidateSchemaVersion = parsedCandidate.schemaVersion ?? candidateSchemaVersion;
    candidateIntegritySha256 =
      parsedCandidate.integritySha256 || sha256Json(parsedCandidate.state);
  }

  // If a readable existing journal is present, block silent security rollbacks unless explicitly approved.
  if (candidateSnapshot && fs.existsSync(restoredStatePath)) {
    try {
      const existingRaw = JSON.parse(fs.readFileSync(restoredStatePath, 'utf8')) as {
        state?: PersistedStateSnapshot;
      };
      if (existingRaw?.state) {
        assertNoSecurityRollback(
          existingRaw.state,
          candidateSnapshot,
          Boolean(options?.allowSecurityRollback)
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Security rollback blocked')) {
        throw err;
      }
      // Existing journal is corrupt/unreadable — restoring from verified backup is the intended recovery path.
    }
  }

  setJournalOperationInProgress(restoredStatePath, 'RECOVERY_IN_PROGRESS');
  try {
    ensureDir(targetDataDir);
    for (const entry of verification.manifest.files) {
      const src = path.resolve(backupDir, entry.relativePath);
      const dest = path.resolve(targetDataDir, entry.relativePath);
      if (!dest.startsWith(path.resolve(targetDataDir) + path.sep)) {
        throw new Error(`Refusing unsafe restore path: ${entry.relativePath}`);
      }
      copyFileAtomicSecure(src, dest);
    }

    if (fs.existsSync(restoredStatePath)) {
      const sentinel = writeJournalSentinelAtomic(restoredStatePath, {
        restoredFromBackup: true,
        journalSchemaVersion: candidateSchemaVersion,
        integritySha256: candidateIntegritySha256,
        allowOverwriteInvalidSentinel: options?.allowOverwriteInvalidSentinel ?? true,
      });
      const sentinelCheck = validateSentinelFileNonDestructive(
        `${restoredStatePath}.initialized`,
        path.basename(restoredStatePath),
        candidateIntegritySha256
      );
      if (!sentinelCheck.valid || !sentinel.restoredFromBackupAtIso) {
        throw new Error('Post-restore sentinel verification failed.');
      }
      clearJournalInitFailed(restoredStatePath);
    }
    setJournalOperationInProgress(restoredStatePath, null);
    return verification.manifest;
  } catch (err) {
    setJournalOperationInProgress(restoredStatePath, null);
    markJournalInitFailed(
      err instanceof Error ? err.message : String(err),
      restoredStatePath
    );
    throw err;
  }
}

// --- CLI Entry Point ---
function parseArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith('backup-restore.ts');
if (isMain) {
  const command = process.argv[2];
  const dataDir = parseArg('--data-dir') || path.resolve(process.cwd(), '.avelon-data');
  const backupDir = parseArg('--backup-dir') || path.resolve(process.cwd(), '.avelon-backup');

  try {
    if (command === 'backup') {
      const manifest = createBackupBundle(dataDir, backupDir);
      console.log(JSON.stringify({ ok: true, command: 'backup', manifest }, null, 2));
    } else if (command === 'verify') {
      const result = verifyBackupBundle(backupDir);
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exit(1);
    } else if (command === 'restore') {
      const allowSecurityRollback = process.argv.includes('--allow-security-rollback');
      const manifest = restoreBackupBundle(backupDir, dataDir, { allowSecurityRollback });
      console.log(JSON.stringify({ ok: true, command: 'restore', recordCounts: manifest.recordCounts }, null, 2));
    } else if (command === 'migrate-v1-to-v2') {
      const stateFile = path.join(dataDir, STATE_FILE);
      const res = migrateLocalJournalFile(stateFile);
      console.log(JSON.stringify({ ok: true, command: 'migrate-v1-to-v2', ...res }, null, 2));
    } else {
      console.error(
        'Usage: npx tsx server/scripts/backup-restore.ts <backup|verify|restore|migrate-v1-to-v2> [--data-dir <dir>] [--backup-dir <dir>]'
      );
      process.exit(1);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
