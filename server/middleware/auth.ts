import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import type { NextFunction, Request, Response } from 'express';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  FIREBASE_CONFIG,
  IS_PRODUCTION,
  SESSION_TTL_MS,
} from '../config/env.js';
import { sessionsStore, usersStore } from '../repositories/store.js';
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

export const LEGACY_SESSION_COOKIE = 'avelon_session';
export const SCOPE_COOKIE_NAMES: Record<SessionScope, string> = {
  customer: 'avelon_session_customer',
  partner: 'avelon_session_partner',
  admin: 'avelon_session_admin',
};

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

export async function verifyFirebaseIdToken(
  idToken: string
): Promise<VerifiedFirebaseToken | null> {
  if (!firebaseAdminApp || !idToken) return null;
  try {
    const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(idToken);
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    const emailVerified = Boolean(decoded.email_verified);
    let claimsRole: AccountRole | undefined;
    if (decoded.admin === true || decoded.role === 'admin') {
      claimsRole = 'admin';
    } else if (decoded.partner === true || decoded.role === 'partner') {
      claimsRole = 'partner';
    } else if (emailVerified && BOOTSTRAPPED_ADMIN_EMAIL && email === BOOTSTRAPPED_ADMIN_EMAIL) {
      claimsRole = 'admin';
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

export function roleToScope(role: AccountRole): SessionScope {
  if (role === 'admin') return 'admin';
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
    if (key) map[key] = decodeURIComponent(val);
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

export function findActiveSession(
  req: Request
): { user: ServerUser; session: ServerSession; viaCookie: boolean } | null {
  const authHeader = String(req.headers.authorization || '');
  let rawToken = '';
  let viaCookie = false;

  if (authHeader.startsWith('Bearer ')) {
    const authType = String(req.headers['x-avelon-auth-type'] || '').trim().toLowerCase();
    if (authType !== 'firebase') {
      rawToken = authHeader.slice('Bearer '.length).trim();
    }
  }

  if (!rawToken) {
    const cookies = parseCookies(req.headers.cookie);
    const scope = extractRequestedScope(req);
    if (scope && cookies[SCOPE_COOKIE_NAMES[scope]]) {
      rawToken = cookies[SCOPE_COOKIE_NAMES[scope]];
      viaCookie = true;
    } else if (!scope) {
      rawToken =
        cookies[SCOPE_COOKIE_NAMES.customer] ||
        cookies[SCOPE_COOKIE_NAMES.partner] ||
        cookies[SCOPE_COOKIE_NAMES.admin] ||
        cookies[LEGACY_SESSION_COOKIE] ||
        '';
      viaCookie = Boolean(rawToken);
    }
  }

  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);

  for (const s of sessionsStore.values()) {
    if (s.tokenHash === tokenHash && !s.revoked) {
      if (Date.now() - s.createdAtMs > SESSION_TTL_MS) {
        s.revoked = true;
        return null;
      }
      const user = usersStore.get(s.userId);
      if (!user) return null;
      s.lastActiveAt = formatTimeAgo(new Date());
      return { user, session: s, viaCookie };
    }
  }
  return null;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const active = findActiveSession(req);
  if (!active) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  if (active.viaCookie && !isSameOriginMutation(req)) {
    return res.status(403).json({ error: 'Cross-origin mutation blocked.' });
  }

  const expectedUserId = String(req.headers['x-avelon-expected-user'] || '').trim();
  const expectedRole = String(req.headers['x-avelon-expected-role'] || '').trim();
  if (
    (expectedUserId && expectedUserId !== active.user.id) ||
    (expectedRole && expectedRole !== active.user.role)
  ) {
    return res.status(409).json({
      error: 'Active session changed in another tab. Please reload or sign in again.',
      sessionMismatch: true,
    });
  }

  req.user = active.user;
  req.session = active.session;
  return next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator permission required.' });
  }
  return next();
}

export function requirePartnerOrAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user || (req.user.role !== 'partner' && req.user.role !== 'admin')) {
    return res.status(403).json({ error: 'Partner or Administrator permission required.' });
  }
  return next();
}

export async function resolveSubmissionCaller(req: AuthedRequest): Promise<CallerIdentity | null> {
  const authType = String(req.headers['x-avelon-auth-type'] || '').trim().toLowerCase();
  const authHeader = String(req.headers.authorization || '');

  if (authType === 'firebase' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    const verified = await verifyFirebaseIdToken(token);
    if (!verified) return null;
    return {
      id: verified.uid,
      fullName: verified.name,
      email: verified.email,
      role: verified.claimsRole || 'customer',
      viaFirebase: true,
    };
  }

  const active = findActiveSession(req);
  if (active) {
    if (active.viaCookie && !isSameOriginMutation(req)) return null;
    return {
      id: active.user.id,
      fullName: active.user.fullName,
      email: active.user.email,
      role: active.user.role,
    };
  }
  return null;
}

export async function requireFirebaseOrSessionAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
) {
  const caller = await resolveSubmissionCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  req.caller = caller;
  return next();
}

export function getOptionalUser(req: Request): ServerUser | undefined {
  return findActiveSession(req)?.user;
}
