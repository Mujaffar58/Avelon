import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import type { NextFunction, Request, Response } from 'express';
import {
  FIREBASE_CONFIG,
  IS_PRODUCTION,
  SESSION_TTL_MS,
  shouldCheckFirebaseRevocation,
} from '../config/env.js';
import {
  getUserAuthSecurityVersion,
  logAudit,
  persistSessionRevocationAuthoritative,
  resolveAuthoritativeSession,
  resolveAuthoritativeUserRecord,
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
  authTimeMs?: number;
  iatMs?: number;
  issuer?: string;
  audience?: string;
}

type FirebaseTokenVerifierFn = (idToken: string) => Promise<VerifiedFirebaseToken | null>;
let testFirebaseTokenVerifier: FirebaseTokenVerifierFn | null = null;

/** Strictly for automated tests when NODE_ENV=test or AVELON_TEST_MODE=1. Never active in production. */
export function setFirebaseTokenVerifierForTest(verifier: FirebaseTokenVerifierFn | null): void {
  if (process.env.NODE_ENV !== 'test' && process.env.AVELON_TEST_MODE !== '1') {
    return;
  }
  testFirebaseTokenVerifier = verifier;
}

/**
 * Verifies a Firebase ID token strictly against Google public keys via firebase-admin.
 * Explicitly verifies issuer, audience/projectId, expiry, and extracts `auth_time`/`iat`
 * for backend revocation-boundary enforcement.
 * Roles are derived ONLY from trusted server-controlled custom claims (verified emails only)
 * or the authoritative persisted server-side role record keyed by verified `uid` — NEVER from
 * process-local caches or hardcoded emails.
 */
export async function verifyFirebaseIdToken(
  idToken: string
): Promise<VerifiedFirebaseToken | null> {
  if (!idToken || !JWT_LIKE_RE.test(idToken)) return null;
  if (testFirebaseTokenVerifier) {
    return testFirebaseTokenVerifier(idToken);
  }
  if (!firebaseAdminApp) return null;
  try {
    const checkRevoked = shouldCheckFirebaseRevocation();
    const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(idToken, checkRevoked);
    const expectedProjectId = FIREBASE_CONFIG.projectId;
    if (expectedProjectId) {
      if (decoded.aud !== expectedProjectId) return null;
      if (decoded.iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
    }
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

    const authTimeMs =
      typeof decoded.auth_time === 'number' && Number.isFinite(decoded.auth_time)
        ? decoded.auth_time * 1000
        : undefined;
    const iatMs =
      typeof decoded.iat === 'number' && Number.isFinite(decoded.iat)
        ? decoded.iat * 1000
        : undefined;

    return {
      uid: decoded.uid,
      email,
      name: typeof decoded.name === 'string' ? decoded.name : email.split('@')[0] || 'Citizen',
      emailVerified,
      claimsRole,
      authTimeMs,
      iatMs,
      issuer: typeof decoded.iss === 'string' ? decoded.iss : undefined,
      audience: typeof decoded.aud === 'string' ? decoded.aud : undefined,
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

type AuthoritativeSessionCheckResult =
  | { ok: true; user: ServerUser; session: ServerSession }
  | { ok: false; status: 401 | 403 | 503; error: string };

/**
 * Authoritative cross-instance opaque-session validation.
 * 1. Hashes the presented raw token with SHA-256 (never logs raw tokens).
 * 2. Reads the durable session record and authoritative user + restriction state directly
 *    from persistent storage (Firestore or shared local_journal). NEVER relies on process-local
 *    `sessionsStore` or `usersStore`.
 * 3. Fails closed with HTTP 503 on database outage without falling back to stale caches.
 * 4. Performs ZERO database writes on healthy authenticated requests to avoid write amplification.
 */
async function validateSessionTokenAuthoritative(
  rawToken: string
): Promise<AuthoritativeSessionCheckResult> {
  if (!rawToken) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }
  const tokenHash = sha256Hex(rawToken);
  const resolved = await resolveAuthoritativeSession(tokenHash);
  if (!resolved.ok) {
    logger.error('session_authoritative_lookup_failed', {
      reason: 'persistence_unavailable',
    });
    return {
      ok: false,
      status: 503,
      error: 'Authentication service is temporarily unavailable. Please try again.',
    };
  }

  const { session, user, restriction, deletedTombstone } = resolved;
  if (!session || session.revoked) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  if (Date.now() - session.createdAtMs > SESSION_TTL_MS) {
    // Best-effort durable expiry cleanup; never blocks rejection
    persistSessionRevocationAuthoritative(session.id, session.userId, 'expired').catch(() => undefined);
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  if (!user) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  if (
    deletedTombstone ||
    restriction?.status === 'deletion_requested' ||
    user.status === 'deletion_requested'
  ) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  // Primary cross-instance revocation guard: monotonic server-controlled security version
  const currentSecurityVersion = getUserAuthSecurityVersion(user);
  const sessionSecurityVersion =
    typeof session.securityVersion === 'number' && Number.isFinite(session.securityVersion)
      ? Math.max(0, Math.floor(session.securityVersion))
      : 0;
  if (sessionSecurityVersion !== currentSecurityVersion) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  // Defense-in-depth timestamp revocation boundaries
  if (
    typeof user.passwordChangedAtMs === 'number' &&
    user.passwordChangedAtMs > 0 &&
    session.createdAtMs < user.passwordChangedAtMs
  ) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }
  if (
    typeof user.authRevokedBeforeMs === 'number' &&
    user.authRevokedBeforeMs > 0 &&
    session.createdAtMs < user.authRevokedBeforeMs
  ) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  if (user.status === 'disabled' || restriction?.status === 'disabled') {
    return {
      ok: false,
      status: 403,
      error: 'Account access is disabled. Please contact support.',
    };
  }
  if (user.status === 'locked' || restriction?.status === 'locked') {
    return {
      ok: false,
      status: 403,
      error: 'Account access is temporarily restricted. Please contact support.',
    };
  }

  return { ok: true, user, session };
}

function extractRawOpaqueToken(req: Request): { rawToken: string; viaCookie: boolean } | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    const authType = String(req.headers['x-avelon-auth-type'] || '').trim().toLowerCase();
    // Never treat a Firebase JWT as a legacy opaque session token
    if (authType === 'firebase' || JWT_LIKE_RE.test(token)) {
      return null;
    }
    return token ? { rawToken: token, viaCookie: false } : null;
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
  return rawToken ? { rawToken, viaCookie: true } : null;
}

/**
 * Authoritative cross-instance lookup used by logout and explicit session termination paths.
 * Returns `unavailable: true` on persistence outage so callers fail closed with HTTP 503.
 */
export async function findActiveSessionAuthoritative(req: Request): Promise<
  | { ok: true; active: { user: ServerUser; session: ServerSession; viaCookie: boolean } | null }
  | { ok: false; status: 503; error: string }
> {
  const extracted = extractRawOpaqueToken(req);
  if (!extracted) return { ok: true, active: null };
  const check = await validateSessionTokenAuthoritative(extracted.rawToken);
  if (!check.ok) {
    if (check.status === 503) {
      return { ok: false, status: 503, error: check.error };
    }
    return { ok: true, active: null };
  }
  return {
    ok: true,
    active: {
      user: check.user,
      session: check.session,
      viaCookie: extracted.viaCookie,
    },
  };
}

/**
 * Legacy synchronous helper kept strictly for non-security optional display contexts.
 * Protected routes and logout MUST use `authenticateRequest()` / `findActiveSessionAuthoritative()`.
 */
export function findActiveSession(
  req: Request
): { user: ServerUser; session: ServerSession; viaCookie: boolean } | null {
  const extracted = extractRawOpaqueToken(req);
  if (!extracted) return null;
  const tokenHash = sha256Hex(extracted.rawToken);
  for (const s of sessionsStore.values()) {
    if (s.tokenHash === tokenHash && !s.revoked) {
      if (Date.now() - s.createdAtMs > SESSION_TTL_MS) return null;
      const user = usersStore.get(s.userId);
      if (!user) return null;
      if (
        user.status === 'deletion_requested' ||
        user.status === 'disabled' ||
        user.status === 'locked'
      ) {
        return null;
      }
      const currentVer = getUserAuthSecurityVersion(user);
      const sessVer = typeof s.securityVersion === 'number' ? s.securityVersion : 0;
      if (sessVer !== currentVer) return null;
      if (
        typeof user.passwordChangedAtMs === 'number' &&
        user.passwordChangedAtMs > 0 &&
        s.createdAtMs < user.passwordChangedAtMs
      ) {
        return null;
      }
      if (
        typeof user.authRevokedBeforeMs === 'number' &&
        user.authRevokedBeforeMs > 0 &&
        s.createdAtMs < user.authRevokedBeforeMs
      ) {
        return null;
      }
      return { user, session: s, viaCookie: extracted.viaCookie };
    }
  }
  return null;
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
        logger.error('firebase_account_status_lookup_failed', { reason: 'persistence_unavailable' });
        return {
          ok: false,
          status: 503,
          error: 'Authentication service is temporarily unavailable. Please try again.',
        };
      }
      if (
        authoritative.deletedTombstone ||
        authoritative.restriction?.status === 'deletion_requested' ||
        authoritative.user?.status === 'deletion_requested'
      ) {
        return {
          ok: false,
          status: 403,
          error: 'Account deletion request is pending. Use the cancellation flow to restore access.',
        };
      }
      if (
        authoritative.user?.status === 'disabled' ||
        authoritative.restriction?.status === 'disabled'
      ) {
        return {
          ok: false,
          status: 403,
          error: 'Account access is disabled. Please contact support.',
        };
      }
      if (
        authoritative.user?.status === 'locked' ||
        authoritative.restriction?.status === 'locked'
      ) {
        return {
          ok: false,
          status: 403,
          error: 'Account access is temporarily restricted. Please contact support.',
        };
      }

      // Enforce authoritative AVELON revocation boundary against Firebase auth_time / iat
      const revocationBoundaryMs = Math.max(
        typeof authoritative.user?.passwordChangedAtMs === 'number'
          ? authoritative.user.passwordChangedAtMs
          : 0,
        typeof authoritative.user?.authRevokedBeforeMs === 'number'
          ? authoritative.user.authRevokedBeforeMs
          : 0
      );
      if (revocationBoundaryMs > 0) {
        const tokenAuthMs = verified.authTimeMs ?? verified.iatMs ?? 0;
        if (tokenAuthMs <= 0 || tokenAuthMs < revocationBoundaryMs) {
          logAudit({
            actorId: verified.uid,
            actorLabel: 'Bearer Auth Gate',
            actorRole: authoritative.user?.role || 'customer',
            action: 'auth_token_invalid',
            targetSummary: `Rejected Firebase ID token predating revocation boundary on ${req.method} ${req.path}`,
            outcome: 'blocked',
          });
          return {
            ok: false,
            status: 401,
            error: 'Your session has expired after a security update. Please sign in again.',
          };
        }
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

    // Opaque session Bearer token (strictly checked against durable persistence)
    const checked = await validateSessionTokenAuthoritative(token);
    if (!checked.ok) {
      return { ok: false, status: checked.status, error: checked.error };
    }
    return {
      ok: true,
      user: checked.user,
      session: checked.session,
      caller: {
        id: checked.user.id,
        fullName: checked.user.fullName,
        email: checked.user.email,
        role: checked.user.role,
        authSource: 'session',
      },
      viaCookie: false,
    };
  }

  // Scoped HttpOnly cookie authentication (authoritative durable check + CSRF on mutations)
  const extracted = extractRawOpaqueToken(req);
  if (!extracted) {
    return { ok: false, status: 401, error: 'Authentication required. Please sign in.' };
  }
  const checked = await validateSessionTokenAuthoritative(extracted.rawToken);
  if (!checked.ok) {
    return { ok: false, status: checked.status, error: checked.error };
  }
  if (extracted.viaCookie && !isSameOriginMutation(req)) {
    return { ok: false, status: 403, error: 'Cross-origin mutation blocked.' };
  }
  return {
    ok: true,
    user: checked.user,
    session: checked.session,
    caller: {
      id: checked.user.id,
      fullName: checked.user.fullName,
      email: checked.user.email,
      role: checked.user.role,
      authSource: 'session',
    },
    viaCookie: extracted.viaCookie,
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
export function requirePartnerOrAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  const actor = req.user;
  if (!actor) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  if (actor.role === 'admin') {
    return next();
  }
  if (actor.role !== 'partner') {
    logAudit({
      actorId: actor.id,
      actorLabel: actor.fullName,
      actorRole: actor.role,
      action: 'rbac_denied',
      targetSummary: `${req.method} ${req.path}: Partner or admin role required`,
      outcome: 'blocked',
    });
    return res.status(403).json({ error: 'You do not have permission to access this resource.' });
  }
  if (actor.partnerDetails?.status === 'suspended') {
    logAudit({
      actorId: actor.id,
      actorLabel: actor.fullName,
      actorRole: actor.role,
      action: 'rbac_denied',
      targetSummary: `${req.method} ${req.path}: Suspended partner blocked`,
      outcome: 'blocked',
    });
    return res.status(403).json({
      error: 'Your partner account is currently suspended. Please contact AVELON Admin.',
    });
  }
  if (actor.partnerDetails?.status !== 'approved') {
    return res.status(403).json({
      error: 'Partner account is not approved for operational access.',
    });
  }
  return next();
}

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
