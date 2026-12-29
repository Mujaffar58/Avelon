import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '../..');
export const PORT = Number(process.env.PORT || 3000);
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';

export const CATALOGUE_DATA_DIR = path.join(ROOT_DIR, '.avelon-data');
export const CATALOGUE_FILE_PATH = path.join(CATALOGUE_DATA_DIR, 'catalogue-v3.json');
export const CATALOGUE_DRAFT_FILE_PATH = path.join(CATALOGUE_DATA_DIR, 'catalogue-draft-v3.json');
export const CATALOGUE_VERSIONS_FILE_PATH = path.join(CATALOGUE_DATA_DIR, 'catalogue-versions-v3.json');
export const STATE_JOURNAL_FILE_PATH = path.join(CATALOGUE_DATA_DIR, 'avelon-state-v1.json');
export const VAULT_BLOBS_DIR = path.join(CATALOGUE_DATA_DIR, 'vault');
export const MAX_CATALOGUE_BYTES = 1_500_000;

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_DOC_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
export const LOCKOUT_WINDOW_MS = 1000 * 60 * 15; // 15 minutes
export const MAX_FAILED_PASSWORD_ATTEMPTS = 5;
export const MAX_FAILED_MPIN_ATTEMPTS = 5;

export const FIREBASE_CONFIG = (() => {
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      projectId?: string;
      firestoreDatabaseId?: string;
      storageBucket?: string;
    };
    return {
      projectId: (parsed.projectId || process.env.FIREBASE_PROJECT_ID || '').trim(),
      firestoreDatabaseId: (parsed.firestoreDatabaseId || '').trim(),
      storageBucket: (parsed.storageBucket || '').trim(),
    };
  } catch {
    return {
      projectId: (process.env.FIREBASE_PROJECT_ID || '').trim(),
      firestoreDatabaseId: '',
      storageBucket: '',
    };
  }
})();

export function getAdminPasscodeEnv(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

export function getAdminBootstrapTokenEnv(): string {
  return (process.env.ADMIN_BOOTSTRAP_TOKEN || '').trim();
}

export type PersistenceBackendMode = 'local_journal' | 'firestore';

export function getPersistenceBackendMode(): PersistenceBackendMode {
  const explicit = (process.env.PERSISTENCE_BACKEND || '').trim().toLowerCase();
  const firestoreOptIn = (process.env.FIRESTORE_ADMIN_ENABLED || '').trim().toLowerCase() === 'true';
  if (explicit === 'firestore' || firestoreOptIn) {
    return 'firestore';
  }
  return 'local_journal';
}

export function shouldCheckFirebaseRevocation(): boolean {
  return getPersistenceBackendMode() === 'firestore' &&
    (process.env.FIREBASE_CHECK_REVOCATION || '').trim().toLowerCase() === 'true';
}

export function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const allowLive = process.env.RAZORPAY_ALLOW_LIVE === 'true';
  const isLiveKey = keyId.startsWith('rzp_live_');
  const isTestKey = keyId.startsWith('rzp_test_');
  const liveBlocked = isLiveKey && !allowLive;

  return {
    keyId,
    keySecret,
    webhookSecret,
    mode: isLiveKey && allowLive ? ('live' as const) : ('test' as const),
    isLiveKey,
    isTestKey,
    liveBlocked,
    configured: Boolean(keyId && keySecret && !liveBlocked),
  };
}

export function getAllowedOrigins(): string[] {
  const origins = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);
  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl) {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // ignore invalid URL
    }
  }
  const extra = (process.env.ALLOWED_ORIGINS || '').split(',');
  for (const raw of extra) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // ignore invalid URL
    }
  }
  return Array.from(origins);
}

export interface PublicSupportConfig {
  deskName: string;
  email: string | null;
  phone: string | null;
  hours: string | null;
  whatsappMode: 'manual_desk';
  hasPublicEmail: boolean;
  hasPublicPhone: boolean;
}

export function getPublicSupportConfig(): PublicSupportConfig {
  const rawDesk = (process.env.SUPPORT_DESK_NAME || '').trim().slice(0, 80);
  const rawEmail = (process.env.SUPPORT_EMAIL || '').trim().slice(0, 140);
  const rawPhone = (process.env.SUPPORT_PHONE || '').trim().slice(0, 24);
  const rawHours = (process.env.SUPPORT_HOURS || '').trim().slice(0, 120);

  const validEmail =
    rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) && !rawEmail.toLowerCase().includes('example.com')
      ? rawEmail
      : null;

  const phoneDigits = rawPhone.replace(/\D/g, '');
  const validPhone =
    rawPhone && phoneDigits.length >= 10 && phoneDigits.length <= 15 && !/^0+$/.test(phoneDigits)
      ? rawPhone
      : null;

  return {
    deskName: rawDesk || 'Avelon Services',
    email: validEmail,
    phone: validPhone,
    hours: rawHours || null,
    whatsappMode: 'manual_desk',
    hasPublicEmail: Boolean(validEmail),
    hasPublicPhone: Boolean(validPhone),
  };
}

