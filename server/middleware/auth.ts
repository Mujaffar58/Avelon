import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import type { NextFunction, Request, Response } from 'express';
import {
  FIREBASE_CONFIG,
  IS_PRODUCTION,
  SESSION_TTL_MS,
  getPersistenceBackendMode,
  shouldCheckFirebaseRevocation,
} from '../config/env.js';
import {
  accountRestrictionsStore,
  flushOperationalState,
  isUserDeletionRestricted,
  logAudit,
  markSessionDirty,
  resolveAuthoritativeUserRecord,
  revokeAllSessionsForUser,
  sessionsStore,
  usersStore,
} from '../repositories/store.js';
import type {
  AccountRole,
  AuthedRequest,
  CallerIdentity,
  ServerSession,
  ServerUser,
  SessionScope,
} from '../types/index.js';
import { sha256Hex } from '../utils/crypto.js';
import { formatTimeAgo } from '../utils/formatting.js';
import { logger } from '../utils/logger.js';
import { requireRoles } from './authorization.js';

export const LEGACY_SESSION_COOKIE = 'avelon_session';
export const SCOPE_COOKIE_NAMES: Record<SessionScope, string> = {
  customer: 'avelon_session_customer',
  partner: 'avelon_session_partner',
  admin: 'avelon_session_admin',
};

const JWT_LIKE_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

// Initialize Firebase Admin strictly with projectId ONLY — verifyIdToken() requires NO IAM.
const firebaseAdminApp = (() => {
  if (!FIREBASE_CONFIG.projectId) return null;
  try {
    return getApps().length
      ? getApp()
      : initializeApp({ projectId: FIREBASE_CONFIG.projectId });
  } catch (err) {
    logger.warn('firebase_admin_init_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
})();

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  name: string;
  emailVerified: boolean;
  claimsRole?: AccountRole;
}

/**
 * Verifies a Firebase ID token strictly against Google public keys via firebase-admin.
 * Roles are derived ONLY from trusted server-controlled custom claims (verified emails only)
 * or the persisted server-side role record keyed by verified `uid` — NEVER from hardcoded emails.
 */
export async function verifyFirebaseIdToken(
  idToken: string
): Promise<VerifiedFirebaseToken | null> {
  if (!firebaseAdminApp || !idToken || !JWT_LIKE_RE.test(idToken)) return null;
  try {
    const checkRevoked = shouldCheckFirebaseRevocation();
    const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(idToken, checkRevoked);
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    const emailVerified = Boolean(decoded.email_verified);

    let claimsRole: AccountRole | undefined;
    if (emailVerified) {
      if (decoded.admin === true || decoded.role === 'admin') {
        claimsRole = 'admin';
      } else if (decoded.staff === true || decoded.role === 'staff') {
        claimsRole = 'staff';
      } else if (decoded.partner === true || decoded.role === 'partner') {
        claimsRole = 'partner';
      }
    }

    // Server-side role record lookup keyed by verified UID (never by email or client header)
    if (!claimsRole) {
      const storedUser = usersStore.get(decoded.uid);
      if (storedUser && storedUser.role && storedUser.role !== 'customer') {
        claimsRole = storedUser.role;
      }
    }

    return {
      uid: decoded.uid,
      email,
      name: typeof decoded.name === 'string' ? decoded.name : email.split('@')[0] || 'Citizen',
      emailVerified,
      claimsRole,
    };
  } catch {
    return null;
  }
}

/**
 * Best-effort Firebase refresh-token revocation.
 * Note: requires Firebase Admin IAM credentials (ADC / service account); returns structured
 * diagnostics rather than silently pretending revocation succeeded when IAM is absent.
 */
export async function revokeFirebaseRefreshTokensIfSupported(uid: string): Promise<{
  attempted: boolean;
  revoked: boolean;
  reason?: string;
}> {
  if (!firebaseAdminApp || !uid) {
    return { attempted: false, revoked: false, reason: 'firebase_admin_not_initialized' };
  }
  try {
    await getAdminAuth(firebaseAdminApp).revokeRefreshTokens(uid);
    return { attempted: true, revoked: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn('firebase_refresh_revoke_unavailable', {
      reason: msg.slice(0, 160),
    });
    return {
      attempted: true,
      revoked: false,
      reason: msg.toLowerCase().includes('credential') || msg.toLowerCase().includes('permission')
        ? 'iam_credentials_required'
        : 'provider_error',
    };
  }
}

export function roleToScope(role: AccountRole): SessionScope {
  if (role === 'admin' || role === 'staff') return 'admin';
  if (role === 'partner') return 'partner';
  return 'customer';
}

export function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return req.secure || proto === 'https' || IS_PRODUCTION;
}

export function buildCookieString(
  name: string,
  value: string,
  maxAgeMs: number,
  https: boolean
): string {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    attrs.push('Secure', 'Partitioned');
  }
  return attrs.join('; ');
}

export function appendSetCookie(res: Response, cookieVal: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieVal]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieVal]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieVal]);
  }
}

export function setScopedSessionCookie(
  res: Response,
  req: Request,
  role: AccountRole,
  rawToken: string
): void {
  const https = isHttpsRequest(req);
  const name = SCOPE_COOKIE_NAMES[roleToScope(role)];
  appendSetCookie(res, buildCookieString(name, rawToken, SESSION_TTL_MS, https));
  appendSetCookie(res, buildCookieString(LEGACY_SESSION_COOKIE, '', 0, https));
}

export function clearScopedSessionCookies(
  res: Response,
  req: Request,
  scope?: SessionScope
): void {
  const https = isHttpsRequest(req);
  appendSetCookie(res, buildCookieString(LEGACY_SESSION_COOKIE, '', 0, https));
  if (scope) {
    appendSetCookie(res, buildCookieString(SCOPE_COOKIE_NAMES[scope], '', 0, https));
  } else {
    appendSetCookie(res, buildCookieString(SCOPE_COOKIE_NAMES.customer, '', 0, https));
    appendSetCookie(res, buildCookieString(SCOPE_COOKIE_NAMES.partner, '', 0, https));
    appendSetCookie(res, buildCookieString(SCOPE_COOKIE_NAMES.admin, '', 0, https));
  }
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
}

function extractRequestedScope(req: Request): SessionScope | null {
  const raw = String(req.headers['x-avelon-scope'] || '').trim().toLowerCase();
  if (raw === 'admin' || raw === 'partner' || raw === 'customer') return raw;
  return null;
}

export function isSameOriginMutation(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return true;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function synthesizeFirebaseUser(
  verified: VerifiedFirebaseToken,
  existing?: ServerUser | null
): ServerUser {
  const effectiveRole: AccountRole = verified.claimsRole || existing?.role || 'customer';
  if (existing) {
    return { ...existing, role: effectiveRole };
  }
  return {
    id: verified.uid,
    fullName: verified.name,
    email: verified.email,
    phoneMasked: '•••• ••••',
    role: effectiveRole,
    status: 'active',
    passwordHash: '',
    mpinHash: null,
    failedPasswordAttempts: 0,
    failedMpinAttempts: 0,
    lockoutCount: 0,
    lockedUntil: 0,
    consent: {
      policyVersion: '2026.1',
      purposes: ['firebase_verified_identity'],
      acceptedAt: new Date().toISOString(),
    },
    createdAt: formatTimeAgo(new Date()),
  };
}

function lookupSessionByToken(rawToken: string): { user: ServerUser; session: ServerSession } | null {
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  for (const s of sessionsStore.values()) {
    if (s.tokenHash === tokenHash && !s.revoked) {
      if (Date.now() - s.createdAtMs > SESSION_TTL_MS) {
        s.revoked = true;
        markSessionDirty(s);
        if (getPersistenceBackendMode() === 'local_journal') {
          try {
            flushOperationalState();
          } catch {
            // ignore secondary flush error on expiry cleanup
          }
        }
        return null;
      }
      const user = usersStore.get(s.userId);
      if (!user) return null;
      if (user.status === 'deletion_requested' || isUserDeletionRestricted(s.userId)) {
        s.revoked = true;
        markSessionDirty(s);
        return null;
      }
      if (
        typeof user.passwordChangedAtMs === 'number' &&
        user.passwordChangedAtMs > 0 &&
        s.createdAtMs < user.passwordChangedAtMs
      ) {
        s.revoked = true;
        markSessionDirty(s);
        return null;
      }
      s.lastActiveAt = formatTimeAgo(new Date());
      return { user, session: s };
    }
  }
  return null;
}

export function findActiveSession(
  req: Request
): { user: ServerUser; session: ServerSession; viaCookie: boolean } | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    const authType = String(req.headers['x-avelon-auth-type'] || '').trim().toLowerCase();
    // Never treat a Firebase JWT as a legacy opaque session token
    if (authType === 'firebase' || JWT_LIKE_RE.test(token)) {
      return null;
    }
    const found = lookupSessionByToken(token);
    return found ? { ...found, viaCookie: false } : null;
  }

  const cookies = parseCookies(req.headers.cookie);
  const scope = extractRequestedScope(req);
  let rawToken = '';
  if (scope && cookies[SCOPE_COOKIE_NAMES[scope]]) {
    rawToken = cookies[SCOPE_COOKIE_NAMES[scope]];
  } else if (!scope) {
    rawToken =
      cookies[SCOPE_COOKIE_NAMES.customer] ||
      cookies[SCOPE_COOKIE_NAMES.partner] ||
      cookies[SCOPE_COOKIE_NAMES.admin] ||
      cookies[LEGACY_SESSION_COOKIE] ||
      '';
  }
  if (!rawToken) return null;
  const found = lookupSessionByToken(rawToken);
  return found ? { ...found, viaCookie: true } : null;
}

interface AuthResolution {
  ok: true;
  user: ServerUser;
  caller: CallerIdentity;
  session?: ServerSession;
  viaCookie: boolean;
}

type AuthFailure = {
  ok: false;
  status: 401 | 403 | 409 | 503;
  error: string;
  sessionMismatch?: boolean;
};

/**
 * Single authoritative identity resolution function.
 * Rule: if an Authorization: Bearer header is supplied, it MUST succeed on its own;
 * an invalid/expired/malformed Bearer token NEVER silently falls back to cookies.
 */
export async function authenticateRequest(req: AuthedRequest): Promise<AuthResolution | AuthFailure> {
  const rawAuthHeader = req.headers.authorization;
  if (rawAuthHeader !== undefined) {
    const authHeader = String(rawAuthHeader).trim();
    if (!authHeader.startsWith('Bearer ')) {
      return { ok: false, status: 401, error: 'Malformed Authorization header.' };
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return { ok: false, status: 401, error: 'Missing bearer token.' };
    }

    const authType = String(req.headers['x-avelon-auth-type'] || '').trim().toLowerCase();
    if (authType === 'firebase' || JWT_LIKE_RE.test(token)) {
      const verified = await verifyFirebaseIdToken(token);
      if (!verified) {
        logAudit({
          actorId: 'anonymous',
          actorLabel: 'Bearer Auth Gate',
          actorRole: 'anonymous',
          action: 'auth_token_invalid',
          targetSummary: `Rejected invalid/expired Firebase ID token on ${req.method} ${req.path}`,
          outcome: 'blocked',
        });
        return { ok: false, status: 401, error: 'Invalid or expired authentication token.' };
      }
      const authoritative = await resolveAuthoritativeUserRecord(verified.uid);
      if (!authoritative.ok) {
        logger.error('firebase_account_status_lookup_failed', { uid: verified.uid });
        return {
          ok: false,
          status: 503,
          error: authoritative.error,
        };
      }
      if (
        authoritative.deletedTombstone ||
        authoritative.restriction?.status === 'deletion_requested' ||
        authoritative.user?.status === 'deletion_requested' ||
        accountRestrictionsStore.get(verified.uid)?.status === 'deletion_requested'
      ) {
        revokeAllSessionsForUser(verified.uid);
        return {
          ok: false,
          status: 403,
          error: 'Account deletion request is pending. Use the cancellation flow to restore access.',
        };
      }
      const user = synthesizeFirebaseUser(verified, authoritative.user);
      return {
        ok: true,
        user,
        caller: {
          id: verified.uid,
          fullName: user.fullName,
          email: verified.email,
          role: user.role,
          viaFirebase: true,
          emailVerified: verified.emailVerified,
          authSource: 'firebase',
        },
        viaCookie: false,
      };
    }

    // Legacy opaque session Bearer token (strictly checked against persisted sessionsStore)
    const found = lookupSessionByToken(token);
    if (!found) {
      return { ok: false, status: 401, error: 'Invalid or expired session token.' };
    }
    return {
      ok: true,
      user: found.user,
      session: found.session,
      caller: {
        id: found.user.id,
        fullName: found.user.fullName,
        email: found.user.email,
        role: found.user.role,
        authSource: 'session',
      },
      viaCookie: false,
    };
  }

  // Scoped HttpOnly cookie authentication (CSRF checked on all mutations)
  const active = findActiveSession(req);
  if (!active) {
    return { ok: false, status: 401, error: 'Authentication required. Please sign in.' };
  }
  if (active.viaCookie && !isSameOriginMutation(req)) {
    return { ok: false, status: 403, error: 'Cross-origin mutation blocked.' };
  }
  return {
    ok: true,
    user: active.user,
    session: active.session,
    caller: {
      id: active.user.id,
      fullName: active.user.fullName,
      email: active.user.email,
      role: active.user.role,
      authSource: 'session',
    },
    viaCookie: active.viaCookie,
  };
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const resolved = await authenticateRequest(req);
  if (!resolved.ok) {
    return res.status(resolved.status).json({ error: resolved.error });
  }

  // Client-provided expected-user / expected-role headers are mismatch guards ONLY — never grant permissions.
  const expectedUserId = String(req.headers['x-avelon-expected-user'] || '').trim();
  const expectedRole = String(req.headers['x-avelon-expected-role'] || '').trim();
  if (
    (expectedUserId && expectedUserId !== resolved.user.id) ||
    (expectedRole && expectedRole !== resolved.user.role)
  ) {
    return res.status(409).json({
      error: 'Active session changed in another tab. Please reload or sign in again.',
      sessionMismatch: true,
    });
  }

  req.user = resolved.user;
  req.caller = resolved.caller;
  if (resolved.session) req.session = resolved.session;
  return next();
}

export const requireAdmin = requireRoles('admin');
export const requireStaffOrAdmin = requireRoles('staff', 'admin');
export const requirePartnerOrAdmin = requireRoles('partner', 'admin');

export async function resolveSubmissionCaller(req: AuthedRequest): Promise<CallerIdentity | null> {
  if (req.caller) return req.caller;
  const resolved = await authenticateRequest(req);
  if (!resolved.ok) return null;
  req.user = resolved.user;
  req.caller = resolved.caller;
  if (resolved.session) req.session = resolved.session;
  return resolved.caller;
}

export async function requireFirebaseOrSessionAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
) {
  return requireAuth(req, res, next);
}

export function getOptionalUser(req: Request): ServerUser | undefined {
  return findActiveSession(req)?.user;
}
