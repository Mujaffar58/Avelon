import crypto from 'crypto';

// Derive vault AES-256-GCM key from env var or ephemeral in-memory random bytes (never written to disk)
const EPHEMERAL_VAULT_SECRET = crypto.randomBytes(32);

export function isVaultKeyConfigured(): boolean {
  return (process.env.VAULT_ENCRYPTION_KEY || '').trim().length >= 16;
}

export function isStrongVaultKeyConfigured(): boolean {
  return (process.env.VAULT_ENCRYPTION_KEY || '').trim().length >= 32;
}

export function getVaultEncryptionKey(): Buffer {
  const configured = (process.env.VAULT_ENCRYPTION_KEY || '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'VAULT_ENCRYPTION_KEY (minimum 16 characters, recommended 32+) is required in production to prevent undecryptable encrypted vault blobs across restarts.'
    );
  }
  return EPHEMERAL_VAULT_SECRET;
}

export function assertVaultKeyReadyForProduction(): void {
  if (process.env.NODE_ENV === 'production' && !isVaultKeyConfigured()) {
    throw new Error(
      'Startup aborted: VAULT_ENCRYPTION_KEY is missing or too short for production mode.'
    );
  }
}

export function hashSecret(value: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(value, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecret(value: string, storedHash: string): boolean {
  if (!value || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(value, salt, 64);
    const stored = Buffer.from(keyHex, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function verifyHmacSha256(
  payload: string | Buffer,
  secret: string,
  signatureHex: string
): boolean {
  if (!secret || !signatureHex || !/^[0-9a-f]+$/i.test(signatureHex)) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function encryptBuffer(plaintext: Buffer): {
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
  sha256Short: string;
} {
  const key = getVaultEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const sha256Short = sha256Hex(plaintext).slice(0, 12).toUpperCase();
  return { iv, authTag, ciphertext, sha256Short };
}

export function decryptBuffer(iv: Buffer, authTag: Buffer, ciphertext: Buffer): Buffer {
  const key = getVaultEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateRefId(prefix: string, byteLen = 4): string {
  return `${prefix}-${crypto.randomBytes(byteLen).toString('hex').toUpperCase()}`;
}

export function generateAppRefId(): string {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `AVL-${year}-${suffix}`;
}

export function maskPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return '•••• ••••';
  return `+91 •••••• ${digits.slice(-4)}`;
}

export function maskIdRef(raw: string): string {
  const clean = raw.replace(/\s+/g, '').toUpperCase();
  if (!clean) return 'Not provided';
  if (clean.length <= 4) return `••••${clean}`;
  return `${'•'.repeat(Math.min(8, clean.length - 4))}${clean.slice(-4)}`;
}

export function maskUpiRef(raw?: string): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/\s+/g, '').toUpperCase();
  if (!clean) return undefined;
  return clean.length <= 4 ? clean : `••••${clean.slice(-4)}`;
}
