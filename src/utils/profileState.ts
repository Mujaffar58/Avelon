import type { AuthUser, UserProfile } from '../types/avelon';
import { maskPhone } from './security';

export const LEGACY_PROFILE_STORAGE_KEY = 'avelon_profile_v1';
export const PROFILE_PREFS_STORAGE_PREFIX = 'avelon_prefs_v1_';
export const PROFILE_CACHE_STORAGE_PREFIX = 'avelon_profile_cache_v1_';

export const MAX_AVATAR_HTTPS_LENGTH = 1024;
export const MAX_AVATAR_DATA_URL_LENGTH = 200_000;

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;
const ALREADY_MASKED_RE = /[•*]|X{3,}/;

export type ProfileSyncState = 'idle' | 'loading' | 'synced' | 'offline_cached' | 'error';

export interface UserPreferencesCache {
  avatarUrl: string;
  twoFactorPreview: boolean;
}

export interface ProfileDisplayCache {
  fullName: string;
  email: string;
  phoneMasked: string;
  city: string;
  state: string;
  language: 'en' | 'hi';
  cachedAtIso: string;
}

export const DEFAULT_USER_PREFERENCES: UserPreferencesCache = {
  avatarUrl: '',
  twoFactorPreview: false,
};

function clampText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

/**
 * Validates avatar presentation URLs strictly before saving or rendering.
 * Allows only:
 * - empty string
 * - safe HTTPS URLs (<= 1024 chars, no whitespace/control chars)
 * - safe raster base64 data URLs (jpeg/jpg/png/webp, <= 200,000 chars)
 * Rejects javascript:, http:, data:image/svg+xml, malformed URLs, and oversized payloads.
 */
export function validateAvatarUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (trimmed.toLowerCase().startsWith('data:')) {
    if (trimmed.length > MAX_AVATAR_DATA_URL_LENGTH) return '';
    return SAFE_IMAGE_DATA_URL_RE.test(trimmed) ? trimmed : '';
  }

  if (trimmed.length > MAX_AVATAR_HTTPS_LENGTH || CONTROL_OR_SPACE_RE.test(trimmed)) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return trimmed;
  } catch {
    return '';
  }
}

/**
 * Ensures cached/displayed phone values are NEVER raw unmasked phone numbers.
 */
export function sanitizeMaskedPhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (ALREADY_MASKED_RE.test(trimmed)) {
    return trimmed.slice(0, 32);
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 4) return '';
  return maskPhone(digits);
}

export function getPrefsStorageKey(accountId: string): string {
  return `${PROFILE_PREFS_STORAGE_PREFIX}${accountId}`;
}

export function getProfileCacheStorageKey(accountId: string): string {
  return `${PROFILE_CACHE_STORAGE_PREFIX}${accountId}`;
}

export function parsePreferencesCache(raw: unknown): UserPreferencesCache {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return { ...DEFAULT_USER_PREFERENCES };
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  if (!obj) return { ...DEFAULT_USER_PREFERENCES };

  return {
    avatarUrl: validateAvatarUrl(obj.avatarUrl),
    twoFactorPreview: Boolean(obj.twoFactorPreview),
  };
}

export function buildProfileDisplayCache(
  user: Pick<AuthUser, 'fullName' | 'email' | 'phoneMasked' | 'city' | 'state' | 'language'>,
  nowIso: string = new Date().toISOString()
): ProfileDisplayCache {
  return {
    fullName: clampText(user.fullName, 120),
    email: clampText(user.email, 180),
    phoneMasked: sanitizeMaskedPhone(user.phoneMasked),
    city: clampText(user.city ?? '', 80),
    state: clampText(user.state ?? '', 80),
    language: user.language === 'hi' ? 'hi' : 'en',
    cachedAtIso: nowIso,
  };
}

export function parseProfileDisplayCache(raw: unknown): ProfileDisplayCache | null {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  if (!obj) return null;
  const fullName = clampText(obj.fullName, 120);
  const email = clampText(obj.email, 180);
  if (!fullName && !email) return null;

  return {
    fullName,
    email,
    phoneMasked: sanitizeMaskedPhone(obj.phoneMasked),
    city: clampText(obj.city, 80),
    state: clampText(obj.state, 80),
    language: obj.language === 'hi' ? 'hi' : 'en',
    cachedAtIso: clampText(obj.cachedAtIso, 40),
  };
}

/**
 * Combines authoritative backend profile fields with local-only presentation preferences.
 * Backend-managed fields (fullName, email, phoneMasked, city, state, language) ALWAYS win,
 * including intentionally empty strings returned by the server.
 */
export function mergeAuthoritativeProfile(
  serverUser: Pick<
    AuthUser,
    'fullName' | 'email' | 'phoneMasked' | 'city' | 'state' | 'language' | 'consent'
  >,
  prefs: UserPreferencesCache,
  googlePhotoFallback?: string
): { profile: UserProfile; language: 'en' | 'hi' } {
  const safeAvatar = prefs.avatarUrl || validateAvatarUrl(googlePhotoFallback);
  return {
    profile: {
      fullName: serverUser.fullName ?? '',
      email: serverUser.email ?? '',
      phone: sanitizeMaskedPhone(serverUser.phoneMasked),
      city: serverUser.city ?? '',
      state: serverUser.state ?? '',
      avatarUrl: safeAvatar,
      dpdpConsentAccepted: Boolean(serverUser.consent?.acceptedAt ?? true),
      twoFactorPreview: Boolean(prefs.twoFactorPreview),
    },
    language: serverUser.language === 'hi' ? 'hi' : 'en',
  };
}

/**
 * Builds a temporary display-only profile strictly from a previously confirmed,
 * account-scoped backend cache during offline/unreachable states.
 * NEVER synthesizes a confirmed profile from Firebase displayName or email,
 * and NEVER falls back to another account's cache.
 */
export function buildOfflineCachedProfile(
  cache: ProfileDisplayCache | null,
  prefs: UserPreferencesCache,
  options?: { expectedEmail?: string; googlePhotoUrl?: string }
): { profile: UserProfile | null; language: 'en' | 'hi'; fromCache: boolean } {
  if (!cache) {
    return {
      profile: null,
      language: 'en',
      fromCache: false,
    };
  }
  // Reject cached entry if its email disagrees with the newly active account identity
  const expectedEmail = (options?.expectedEmail || '').trim().toLowerCase();
  const cachedEmail = (cache.email || '').trim().toLowerCase();
  if (expectedEmail && cachedEmail && expectedEmail !== cachedEmail) {
    return {
      profile: null,
      language: 'en',
      fromCache: false,
    };
  }
  const safeAvatar = prefs.avatarUrl || validateAvatarUrl(options?.googlePhotoUrl);
  return {
    profile: {
      fullName: cache.fullName,
      email: cache.email,
      phone: sanitizeMaskedPhone(cache.phoneMasked),
      city: cache.city,
      state: cache.state,
      avatarUrl: safeAvatar,
      dpdpConsentAccepted: true,
      twoFactorPreview: Boolean(prefs.twoFactorPreview),
    },
    language: cache.language,
    fromCache: true,
  };
}

/**
 * Checks whether a Firebase account email and backend session email disagree.
 */
export function hasIdentityMismatch(
  firebaseEmail: string | null | undefined,
  backendEmail: string | null | undefined
): boolean {
  const fb = (firebaseEmail || '').trim().toLowerCase();
  const be = (backendEmail || '').trim().toLowerCase();
  if (!fb || !be) return false;
  return fb !== be;
}

/**
 * Race-condition & account-isolation guard for async profile hydration.
 * Rejects stale sequence numbers, logout/empty active account, account switches,
 * and responses whose returned user ID/email disagrees with the requested account.
 */
export function shouldApplyHydrationResponse(params: {
  requestSeq: number;
  latestSeq: number;
  requestAccountId: string;
  currentAccountId: string;
  requestGeneration?: number;
  currentGeneration?: number;
  returnedUserId?: string;
  returnedUserEmail?: string;
  expectedEmail?: string;
  requireExactUserId?: boolean;
}): boolean {
  if (!params.requestAccountId || !params.currentAccountId) return false;
  if (params.requestSeq !== params.latestSeq) return false;
  if (
    params.requestGeneration !== undefined &&
    params.currentGeneration !== undefined &&
    params.requestGeneration !== params.currentGeneration
  ) {
    return false;
  }
  if (params.requestAccountId !== params.currentAccountId) return false;
  if (
    params.requireExactUserId &&
    params.returnedUserId &&
    params.returnedUserId !== params.requestAccountId
  ) {
    return false;
  }
  if (
    params.expectedEmail &&
    params.returnedUserEmail &&
    hasIdentityMismatch(params.expectedEmail, params.returnedUserEmail)
  ) {
    return false;
  }
  return true;
}

/**
 * Race-condition & account-isolation guard for async profile saves.
 * Prevents a save started under Account A from updating Account B's UI or
 * silently accepting a response belonging to a different backend session.
 */
export function shouldApplySaveResponse(params: {
  requestGeneration: number;
  currentGeneration: number;
  requestAccountId: string;
  currentAccountId: string;
  returnedUserId?: string;
  returnedUserEmail?: string;
  expectedEmail?: string;
  requireExactUserId?: boolean;
}): boolean {
  if (!params.requestAccountId || !params.currentAccountId) return false;
  if (params.requestGeneration !== params.currentGeneration) return false;
  if (params.requestAccountId !== params.currentAccountId) return false;
  if (
    params.requireExactUserId &&
    params.returnedUserId &&
    params.returnedUserId !== params.requestAccountId
  ) {
    return false;
  }
  if (
    params.expectedEmail &&
    params.returnedUserEmail &&
    hasIdentityMismatch(params.expectedEmail, params.returnedUserEmail)
  ) {
    return false;
  }
  return true;
}

export interface StorageLike {
  removeItem(key: string): void;
}

export function clearAccountProfileStorage(
  storage: StorageLike | null | undefined,
  accountId?: string
): void {
  if (!storage) return;
  try {
    storage.removeItem(LEGACY_PROFILE_STORAGE_KEY);
    if (accountId) {
      storage.removeItem(`${LEGACY_PROFILE_STORAGE_KEY}_${accountId}`);
      storage.removeItem(getProfileCacheStorageKey(accountId));
      storage.removeItem(getPrefsStorageKey(accountId));
    }
  } catch {
    // ignore storage errors
  }
}
