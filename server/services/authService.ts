import crypto from 'crypto';
import type { Request } from 'express';
import {
  LOCKOUT_WINDOW_MS,
  MAX_FAILED_MPIN_ATTEMPTS,
  MAX_FAILED_PASSWORD_ATTEMPTS,
  getAdminBootstrapTokenEnv,
  getAdminPasscodeEnv,
  getPersistenceBackendMode,
} from '../config/env.js';
import {
  accountRestrictionsStore,
  applicationsStore,
  applySnapshot,
  auditLogStore,
  buildSnapshot,
  deleteAccountRestrictionDirty,
  deletionTombstonesStore,
  flushOperationalState,
  getUserAuthSecurityVersion,
  isUserDeletionRestricted,
  logAudit,
  markApplicationDirty,
  markPasswordResetTokenDirty,
  markRuntimeStateDirty,
  markSessionDirty,
  markUserDirty,
  passwordResetTokensStore,
  pushNotification,
  resolveAuthoritativeUserByEmail,
  runtimeState,
  sessionsStore,
  ticketsStore,
  usersByEmailStore,
  usersStore,
} from '../repositories/store.js';
import { TERMINAL_APPLICATION_STATUSES } from '../middleware/authorization.js';
import {
  runFirestoreTransaction,
  withLocalJournalTransaction,
} from '../repositories/persistence.js';
import {
  buildPasswordResetLink,
  isTransactionalEmailConfigured,
  sendPasswordResetEmail,
} from './emailService.js';
import type {
  AccountRestrictionRecord,
  AccountRole,
  AuditEvent,
  PasswordResetTokenRecord,
  ServerSession,
  ServerUser,
} from '../types/index.js';
import {
  generateRefId,
  generateSessionToken,
  hashSecret,
  maskPhone,
  sha256Hex,
  verifySecret,
} from '../utils/crypto.js';
import { displayDate, formatTimeAgo, shortTimestamp } from '../utils/formatting.js';
import { isValidEmail } from '../validators/index.js';

function flushIfLocalJournal(): void {
  if (getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }
}

export function serializeUser(user: ServerUser) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phoneMasked: user.phoneMasked,
    city: user.city || '',
    state: user.state || '',
    language: user.language || 'en',
    role: user.role,
    status: user.status,
    hasMpin: Boolean(user.mpinHash),
    consent: user.consent,
    partnerDetails: user.partnerDetails,
    updatedAt: user.updatedAt,
    createdAt: user.createdAt,
  };
}

const ALLOWED_PROFILE_KEYS = new Set(['fullName', 'phone', 'city', 'state', 'language']);
const FORBIDDEN_PROFILE_KEYS = new Set([
  'id',
  'userId',
  'uid',
  'email',
  'role',
  'isAdmin',
  'admin',
  'permissions',
  'status',
  'password',
  'passwordHash',
  'mpin',
  'mpinHash',
  'failedPasswordAttempts',
  'failedMpinAttempts',
  'lockoutCount',
  'lockedUntil',
  'authSecurityVersion',
  'authRevokedBeforeMs',
  'passwordChangedAtMs',
  'consent',
  'partnerDetails',
  'createdAt',
]);

export function applyCustomerProfileUpdate(
  user: ServerUser,
  rawInput: unknown
):
  | { ok: true; user: ServerUser; updatedFields: string[]; prevSnapshot: ServerUser }
  | { ok: false; status: number; error: string } {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { ok: false, status: 400, error: 'Profile update payload must be a JSON object.' };
  }
  const body = rawInput as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length === 0) {
    return { ok: false, status: 400, error: 'Provide at least one profile field to update.' };
  }

  for (const key of keys) {
    if (FORBIDDEN_PROFILE_KEYS.has(key)) {
      return {
        ok: false,
        status: 400,
        error: `Field "${key}" is protected and cannot be modified here.`,
      };
    }
    if (!ALLOWED_PROFILE_KEYS.has(key)) {
      return {
        ok: false,
        status: 400,
        error: `Field "${key}" is not editable in profile settings.`,
      };
    }
  }

  const prevSnapshot = structuredClone(user);
  const updatedFields: string[] = [];
  let nextFullName = user.fullName;
  let nextPhoneMasked = user.phoneMasked;
  let nextCity = user.city || '';
  let nextState = user.state || '';
  let nextLanguage: 'en' | 'hi' = user.language || 'en';

  if (Object.prototype.hasOwnProperty.call(body, 'fullName')) {
    if (typeof body.fullName !== 'string') {
      return { ok: false, status: 400, error: 'Full name must be text.' };
    }
    const trimmed = body.fullName.trim();
    if (trimmed.length < 2 || trimmed.length > 100) {
      return { ok: false, status: 400, error: 'Full name must be between 2 and 100 characters.' };
    }
    nextFullName = trimmed;
    updatedFields.push('fullName');
  }

  if (Object.prototype.hasOwnProperty.call(body, 'phone')) {
    if (typeof body.phone !== 'string') {
      return { ok: false, status: 400, error: 'Mobile number must be text.' };
    }
    const trimmed = body.phone.trim();
    if (trimmed.length > 0) {
      const digits = trimmed.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        return {
          ok: false,
          status: 400,
          error: 'Please enter a valid 10 to 15 digit mobile number.',
        };
      }
      nextPhoneMasked = maskPhone(trimmed);
      updatedFields.push('phone');
    } else {
      nextPhoneMasked = '';
      updatedFields.push('phone');
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'city')) {
    if (typeof body.city !== 'string') {
      return { ok: false, status: 400, error: 'City must be text.' };
    }
    const trimmed = body.city.trim();
    if (trimmed.length > 80) {
      return { ok: false, status: 400, error: 'City must be 80 characters or fewer.' };
    }
    nextCity = trimmed;
    updatedFields.push('city');
  }

  if (Object.prototype.hasOwnProperty.call(body, 'state')) {
    if (typeof body.state !== 'string') {
      return { ok: false, status: 400, error: 'State must be text.' };
    }
    const trimmed = body.state.trim();
    if (trimmed.length > 80) {
      return { ok: false, status: 400, error: 'State must be 80 characters or fewer.' };
    }
    nextState = trimmed;
    updatedFields.push('state');
  }

  if (Object.prototype.hasOwnProperty.call(body, 'language')) {
    if (body.language !== 'en' && body.language !== 'hi') {
      return { ok: false, status: 400, error: 'Language must be "en" or "hi".' };
    }
    nextLanguage = body.language;
    updatedFields.push('language');
  }

  user.fullName = nextFullName;
  user.phoneMasked = nextPhoneMasked;
  user.city = nextCity;
  user.state = nextState;
  user.language = nextLanguage;
  user.updatedAt = new Date().toISOString();

  usersStore.set(user.id, user);
  markUserDirty(user);
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'profile_updated',
    targetSummary: `Updated profile fields: ${updatedFields.join(', ')}`,
    outcome: 'success',
  });

  return { ok: true, user, updatedFields, prevSnapshot };
}

export function deriveDeviceLabel(req: Request): string {
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  const os = ua.includes('android')
    ? 'Android'
    : ua.includes('iphone') || ua.includes('ipad')
      ? 'iOS'
      : ua.includes('mac')
        ? 'macOS'
        : ua.includes('windows')
          ? 'Windows'
          : 'Linux/Web';
  const browser = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('chrome/')
      ? 'Chrome'
      : ua.includes('firefox/')
        ? 'Firefox'
        : ua.includes('safari/')
          ? 'Safari'
          : 'Browser';
  return `${browser} · ${os}`;
}

export function createSessionForUser(
  user: ServerUser,
  req: Request
): { rawToken: string; session: ServerSession } {
  if (user.status === 'deletion_requested' || user.status === 'disabled') {
    throw new Error('Cannot create session for restricted or disabled account.');
  }
  const rawToken = generateSessionToken();
  const now = new Date();
  const securityVersion = getUserAuthSecurityVersion(user);
  const session: ServerSession = {
    id: generateRefId('SES', 4),
    tokenHash: sha256Hex(rawToken),
    userId: user.id,
    deviceLabel: deriveDeviceLabel(req),
    regionLabel: 'India · Verified Session',
    createdAt: formatTimeAgo(now),
    createdAtMs: now.getTime(),
    lastActiveAt: 'Just now',
    revoked: false,
    securityVersion,
  };
  sessionsStore.set(session.id, session);
  markSessionDirty(session);
  flushIfLocalJournal();
  return { rawToken, session };
}

export function countActiveAdmins(): number {
  let count = 0;
  for (const u of usersStore.values()) {
    if (u.role === 'admin') count += 1;
  }
  return count;
}

export function getAdminSetupStatus() {
  const envConfigured = Boolean(getAdminPasscodeEnv());
  const bootstrapTokenConfigured = Boolean(getAdminBootstrapTokenEnv());
  const claimed = Boolean(runtimeState.provisioningLocked || runtimeState.claimedAdminPasskeyHash);
  const adminCount = countActiveAdmins();
  const needsFirstRunClaim = !envConfigured && !claimed && bootstrapTokenConfigured;
  return {
    // Canonical fields
    adminExists: envConfigured || claimed || adminCount > 0,
    envConfigured,
    claimed,
    claimRequired: needsFirstRunClaim,
    bootstrapTokenRequired: bootstrapTokenConfigured && !envConfigured && !claimed,
    provisioningLocked: envConfigured || claimed,
    // Compatibility fields matching AdminPortalGate UI types
    usingEnvPasscode: envConfigured,
    needsFirstRunClaim,
    adminCount,
  };
}

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Controlled one-time administrator provisioning.
 * - Disabled permanently if ADMIN_PASSCODE is configured in env.
 * - Rejected permanently if already provisioned (persisted across server restarts).
 * - Requires a valid operator-supplied ADMIN_BOOTSTRAP_TOKEN (never public self-service).
 */
export function claimFirstRunAdmin(
  input: {
    fullName?: string;
    passcode?: string;
    confirmPasscode?: string;
    bootstrapToken?: string;
    consentAccepted?: boolean;
  },
  req: Request
) {
  if (getAdminPasscodeEnv()) {
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Admin Provisioning',
      actorRole: 'anonymous',
      action: 'admin_provision_rejected',
      targetSummary: 'Blocked: ADMIN_PASSCODE already governs administrator access',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Admin access is managed by server secret ADMIN_PASSCODE.',
    };
  }

  if (runtimeState.provisioningLocked || runtimeState.claimedAdminPasskeyHash) {
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Admin Provisioning',
      actorRole: 'anonymous',
      action: 'admin_provision_rejected',
      targetSummary: 'Blocked: duplicate administrator provisioning attempt',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Administrator provisioning is already completed and permanently locked.',
    };
  }

  const configuredBootstrap = getAdminBootstrapTokenEnv();
  if (!configuredBootstrap) {
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Admin Provisioning',
      actorRole: 'anonymous',
      action: 'admin_provision_rejected',
      targetSummary: 'Blocked: public claim attempted without ADMIN_BOOTSTRAP_TOKEN configured',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error:
        'Public administrator claiming is disabled. Configure ADMIN_PASSCODE (recommended) or a one-time ADMIN_BOOTSTRAP_TOKEN in Settings -> Secrets.',
    };
  }

  const providedToken = String(
    input.bootstrapToken || req.headers['x-admin-bootstrap-token'] || ''
  ).trim();
  if (!providedToken || !timingSafeMatch(providedToken, configuredBootstrap)) {
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Admin Provisioning',
      actorRole: 'anonymous',
      action: 'admin_provision_rejected',
      targetSummary: 'Blocked: invalid administrator bootstrap token',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Invalid or missing administrator setup token.',
    };
  }

  const fullName = (input.fullName || 'Primary Admin').trim().slice(0, 80);
  const passcode = (input.passcode || '').trim();
  const confirmPasscode = (input.confirmPasscode || '').trim();
  if (input.consentAccepted === false) {
    return { ok: false as const, status: 400, error: 'Please accept the admin security policy.' };
  }
  if (passcode.length < 10) {
    return {
      ok: false as const,
      status: 400,
      error: 'Admin passkey must be at least 10 characters.',
    };
  }
  if (confirmPasscode && passcode !== confirmPasscode) {
    return { ok: false as const, status: 400, error: 'Passkeys do not match.' };
  }

  const adminId = 'ADMIN-PRIMARY';
  const nowIso = new Date().toISOString();
  const passkeyHash = hashSecret(passcode);

  runtimeState.claimedAdminPasskeyHash = passkeyHash;
  runtimeState.claimedAdminAt = nowIso;
  runtimeState.claimedAdminByLabel = fullName;
  runtimeState.claimedAdminId = adminId;
  runtimeState.provisioningLocked = true;
  runtimeState.adminFailedAttempts = 0;
  runtimeState.adminLockedUntil = 0;

  const user: ServerUser = {
    id: adminId,
    fullName,
    email: 'admin@avelon.local',
    phoneMasked: '+91 •••••• 0000',
    role: 'admin',
    status: 'active',
    passwordHash: passkeyHash,
    mpinHash: null,
    failedPasswordAttempts: 0,
    failedMpinAttempts: 0,
    lockoutCount: 0,
    lockedUntil: 0,
    consent: {
      policyVersion: '2026.1',
      purposes: ['admin_operations', 'security_audit'],
      acceptedAt: nowIso,
    },
    createdAt: formatTimeAgo(new Date()),
  };
  usersStore.set(adminId, user);
  usersByEmailStore.set(user.email, adminId);
  markRuntimeStateDirty();
  markUserDirty(user);

  // Persist lock + admin user atomically before returning success
  flushIfLocalJournal();
  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: adminId,
    actorLabel: fullName,
    actorRole: 'admin',
    action: 'admin_claimed',
    targetSummary: 'Controlled one-time administrator provisioning completed and locked',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

export function loginAdminWithPasscode(passcodeRaw: string, req: Request) {
  const passcode = (passcodeRaw || '').trim();
  if (!passcode) {
    return { ok: false as const, status: 400, error: 'Please enter the admin passkey.' };
  }

  if (runtimeState.adminLockedUntil && Date.now() < runtimeState.adminLockedUntil) {
    const retryAfterSeconds = Math.ceil((runtimeState.adminLockedUntil - Date.now()) / 1000);
    return {
      ok: false as const,
      status: 423,
      error: `Admin portal temporarily locked due to repeated failed attempts. Retry in ${retryAfterSeconds}s.`,
      retryAfterSeconds,
    };
  }

  const envPass = getAdminPasscodeEnv();
  let matched = false;
  if (envPass) {
    matched = timingSafeMatch(passcode, envPass);
  } else if (runtimeState.claimedAdminPasskeyHash) {
    matched = verifySecret(passcode, runtimeState.claimedAdminPasskeyHash);
  } else {
    return {
      ok: false as const,
      status: 409,
      error: 'Administrator access is not configured yet. Set ADMIN_PASSCODE in Settings -> Secrets.',
    };
  }

  if (!matched) {
    runtimeState.adminFailedAttempts += 1;
    let retryAfterSeconds: number | undefined;
    if (runtimeState.adminFailedAttempts >= MAX_FAILED_PASSWORD_ATTEMPTS) {
      runtimeState.adminLockedUntil = Date.now() + LOCKOUT_WINDOW_MS;
      runtimeState.adminFailedAttempts = 0;
      retryAfterSeconds = Math.ceil(LOCKOUT_WINDOW_MS / 1000);
      markRuntimeStateDirty();
      flushIfLocalJournal();
      logAudit({
        actorId: 'anonymous',
        actorLabel: 'Admin Gate',
        actorRole: 'anonymous',
        action: 'lockout_triggered',
        targetSummary: 'Admin passkey lockout activated (15 min)',
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 423,
        error: `Too many invalid admin passkey attempts. Locked for ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      };
    }
    markRuntimeStateDirty();
    flushIfLocalJournal();
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Admin Gate',
      actorRole: 'anonymous',
      action: 'login_failed',
      targetSummary: 'Invalid admin passkey attempt',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 401,
      error: 'Invalid admin passkey.',
      attemptsRemaining: Math.max(0, MAX_FAILED_PASSWORD_ATTEMPTS - runtimeState.adminFailedAttempts),
    };
  }

  runtimeState.adminFailedAttempts = 0;
  runtimeState.adminLockedUntil = 0;

  const adminId = runtimeState.claimedAdminId || 'ADMIN-PRIMARY';
  let user = usersStore.get(adminId);
  if (!user) {
    user = {
      id: adminId,
      fullName: runtimeState.claimedAdminByLabel || 'Primary Admin',
      email: 'admin@avelon.local',
      phoneMasked: '+91 •••••• 0000',
      role: 'admin',
      status: 'active',
      passwordHash: runtimeState.claimedAdminPasskeyHash || hashSecret(passcode),
      mpinHash: null,
      failedPasswordAttempts: 0,
      failedMpinAttempts: 0,
      lockoutCount: 0,
      lockedUntil: 0,
      consent: {
        policyVersion: '2026.1',
        purposes: ['admin_operations', 'security_audit'],
        acceptedAt: new Date().toISOString(),
      },
      createdAt: formatTimeAgo(new Date()),
    };
    usersStore.set(adminId, user);
    usersByEmailStore.set(user.email, adminId);
  }
  markRuntimeStateDirty();
  markUserDirty(user);

  flushIfLocalJournal();
  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: 'admin',
    action: 'login_success',
    targetSummary: 'Admin passkey sign-in',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

export function registerCustomer(
  input: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    consentAccepted: boolean;
  },
  req: Request
) {
  const fullName = (input.fullName || '').trim().slice(0, 100);
  const email = (input.email || '').trim().toLowerCase();
  const phone = (input.phone || '').trim();
  const password = String(input.password || '');

  if (fullName.length < 2) {
    return { ok: false as const, status: 400, error: 'Please enter your full name.' };
  }
  if (!isValidEmail(email)) {
    return { ok: false as const, status: 400, error: 'Please enter a valid email address.' };
  }
  if (password.length < 8) {
    return { ok: false as const, status: 400, error: 'Password must be at least 8 characters.' };
  }
  if (!input.consentAccepted) {
    return { ok: false as const, status: 400, error: 'Please accept the privacy and terms notice.' };
  }
  if (usersByEmailStore.has(email)) {
    return {
      ok: false as const,
      status: 409,
      error: 'An account with this email already exists. Please sign in instead.',
    };
  }

  const id = generateRefId('USR', 5);
  const user: ServerUser = {
    id,
    fullName,
    email,
    phoneMasked: maskPhone(phone),
    role: 'customer', // Strictly least privilege — never trust client role
    status: 'active',
    passwordHash: hashSecret(password),
    mpinHash: null,
    failedPasswordAttempts: 0,
    failedMpinAttempts: 0,
    lockoutCount: 0,
    lockedUntil: 0,
    consent: {
      policyVersion: '2026.1',
      purposes: ['service_processing', 'notifications', 'vault_metadata'],
      acceptedAt: new Date().toISOString(),
    },
    createdAt: formatTimeAgo(new Date()),
  };
  usersStore.set(id, user);
  usersByEmailStore.set(email, id);
  markUserDirty(user);
  flushIfLocalJournal();

  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: id,
    actorLabel: fullName,
    actorRole: 'customer',
    action: 'register',
    targetSummary: 'Customer account created',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

export function applyAsPartner(
  input: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    businessName: string;
    specialty: 'CA Partner' | 'RTO Specialist' | 'Cyber Cafe Agent' | 'Insurance & Loan Partner';
    city: string;
    consentAccepted: boolean;
  },
  req: Request
) {
  const email = (input.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) {
    return { ok: false as const, status: 400, error: 'Please enter a valid business email.' };
  }
  if ((input.password || '').length < 8) {
    return { ok: false as const, status: 400, error: 'Password must be at least 8 characters.' };
  }
  if (!input.consentAccepted) {
    return { ok: false as const, status: 400, error: 'Please accept the partner onboarding terms.' };
  }
  if (usersByEmailStore.has(email)) {
    return {
      ok: false as const,
      status: 409,
      error: 'An account with this email already exists.',
    };
  }
  const id = generateRefId('PRT', 5);
  const nowIso = new Date().toISOString();
  const user: ServerUser = {
    id,
    fullName: (input.fullName || '').trim().slice(0, 100) || 'Partner Applicant',
    email,
    phoneMasked: maskPhone(input.phone || ''),
    role: 'partner_pending', // Always pending until approved by Admin
    status: 'active',
    passwordHash: hashSecret(input.password),
    mpinHash: null,
    failedPasswordAttempts: 0,
    failedMpinAttempts: 0,
    lockoutCount: 0,
    lockedUntil: 0,
    consent: {
      policyVersion: '2026.1',
      purposes: ['partner_verification', 'case_fulfillment'],
      acceptedAt: nowIso,
    },
    partnerDetails: {
      businessName: (input.businessName || '').trim().slice(0, 120) || 'Partner Agency',
      specialty: input.specialty || 'Cyber Cafe Agent',
      city: (input.city || '').trim().slice(0, 80) || 'India',
      status: 'pending',
      submittedAt: nowIso,
    },
    createdAt: formatTimeAgo(new Date()),
  };
  usersStore.set(id, user);
  usersByEmailStore.set(email, id);
  markUserDirty(user);
  flushIfLocalJournal();

  const { rawToken } = createSessionForUser(user, req);
  pushNotification({
    recipientScope: 'role:admin',
    kind: 'partner',
    title: 'New partner application',
    message: `${user.partnerDetails?.businessName} (${user.partnerDetails?.city}) requested approval.`,
    targetScreen: 'admin',
  });
  logAudit({
    actorId: id,
    actorLabel: user.fullName,
    actorRole: 'partner_pending',
    action: 'partner_applied',
    targetSummary: `${user.partnerDetails?.businessName} awaiting approval`,
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

function finalizePasswordLogin(user: ServerUser, password: string, req: Request, restrictionBlocked: boolean) {
  if (!user || !user.passwordHash) {
    return {
      ok: false as const,
      status: 401,
      error: 'Invalid email or password.',
    };
  }
  if (user.status === 'deletion_requested' || restrictionBlocked || isUserDeletionRestricted(user.id)) {
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'login_failed',
      targetSummary: 'Blocked login for deletion_requested account',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Your account is scheduled for deletion. Cancel the deletion request to restore sign-in access.',
    };
  }
  if (user.status === 'disabled') {
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'login_failed',
      targetSummary: 'Blocked login for disabled account',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Your account is disabled. Please contact support.',
    };
  }
  if (user.lockedUntil && Date.now() < user.lockedUntil) {
    const retryAfterSeconds = Math.ceil((user.lockedUntil - Date.now()) / 1000);
    return {
      ok: false as const,
      status: 423,
      error: `Account temporarily locked due to repeated failed attempts. Retry in ${retryAfterSeconds}s.`,
      retryAfterSeconds,
    };
  }
  if (!verifySecret(password || '', user.passwordHash)) {
    user.failedPasswordAttempts += 1;
    const attemptsRemaining = Math.max(0, MAX_FAILED_PASSWORD_ATTEMPTS - user.failedPasswordAttempts);
    if (user.failedPasswordAttempts >= MAX_FAILED_PASSWORD_ATTEMPTS) {
      user.lockedUntil = Date.now() + LOCKOUT_WINDOW_MS;
      user.status = 'locked';
      user.lockoutCount += 1;
      markUserDirty(user);
      flushIfLocalJournal();
      logAudit({
        actorId: user.id,
        actorLabel: user.fullName,
        actorRole: user.role,
        action: 'lockout_triggered',
        targetSummary: 'Password lockout activated (15 min)',
        outcome: 'blocked',
      });
    } else {
      markUserDirty(user);
      flushIfLocalJournal();
      logAudit({
        actorId: user.id,
        actorLabel: user.fullName,
        actorRole: user.role,
        action: 'login_failed',
        targetSummary: 'Invalid password attempt',
        outcome: 'blocked',
      });
    }
    return {
      ok: false as const,
      status: 401,
      error: 'Invalid email or password.',
      attemptsRemaining,
    };
  }

  user.failedPasswordAttempts = 0;
  user.lockedUntil = 0;
  if (user.status === 'locked') user.status = 'active';
  markUserDirty(user);
  flushIfLocalJournal();
  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'login_success',
    targetSummary: 'Email + password sign-in',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

export function loginWithPassword(emailRaw: string, password: string, req: Request) {
  const email = (emailRaw || '').trim().toLowerCase();
  const userId = usersByEmailStore.get(email);
  const user = userId ? usersStore.get(userId) : undefined;
  if (!user) {
    return { ok: false as const, status: 401, error: 'Invalid email or password.' };
  }
  return finalizePasswordLogin(user, password, req, false);
}

/**
 * Authoritative cross-instance password login.
 * Ensures that after a password reset on Server A, Server B immediately validates against the
 * updated durable passwordHash and binds the new session to the incremented authSecurityVersion.
 */
export async function loginWithPasswordAuthoritative(emailRaw: string, password: string, req: Request) {
  const resolved = await resolveAuthoritativeUserByEmail(emailRaw);
  if (!resolved.ok) {
    return {
      ok: false as const,
      status: 503,
      error: 'Authentication service is temporarily unavailable. Please try again.',
    };
  }
  if (!resolved.user) {
    return { ok: false as const, status: 401, error: 'Invalid email or password.' };
  }
  const restrictionBlocked =
    resolved.deletedTombstone || resolved.restriction?.status === 'deletion_requested';
  if (resolved.restriction?.status === 'disabled') {
    return {
      ok: false as const,
      status: 403,
      error: 'Your account is disabled. Please contact support.',
    };
  }
  usersStore.set(resolved.user.id, resolved.user);
  usersByEmailStore.set(resolved.user.email.trim().toLowerCase(), resolved.user.id);
  return finalizePasswordLogin(resolved.user, password, req, restrictionBlocked);
}

export function setupUserMpin(
  user: ServerUser,
  mpin: string,
  currentPassword?: string,
  currentMpin?: string
) {
  if (!/^\d{4}$/.test(mpin)) {
    return { ok: false as const, status: 400, error: 'MPIN must be exactly 4 digits.' };
  }
  // Never allow resetting an existing MPIN without verifying currentPassword or currentMpin
  if (user.mpinHash) {
    const verifiedByPassword =
      typeof currentPassword === 'string' &&
      currentPassword.length > 0 &&
      Boolean(user.passwordHash) &&
      verifySecret(currentPassword, user.passwordHash);
    const verifiedByMpin =
      typeof currentMpin === 'string' &&
      currentMpin.length > 0 &&
      verifySecret(currentMpin, user.mpinHash);
    if (!verifiedByPassword && !verifiedByMpin) {
      logAudit({
        actorId: user.id,
        actorLabel: user.fullName,
        actorRole: user.role,
        action: 'mpin_failed',
        targetSummary: 'Blocked MPIN reset attempt without current credential verification',
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 401,
        error: 'Current password or current MPIN is required to change your MPIN.',
      };
    }
  }
  user.mpinHash = hashSecret(mpin);
  user.failedMpinAttempts = 0;
  usersStore.set(user.id, user);
  markUserDirty(user);
  flushIfLocalJournal();
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'mpin_set',
    targetSummary: '4-digit MPIN configured',
    outcome: 'success',
  });
  return { ok: true as const };
}

export function verifyUserMpin(user: ServerUser, mpin: string) {
  if (!user.mpinHash) {
    return { ok: false as const, status: 400, error: 'No MPIN configured yet.' };
  }
  if (!verifySecret(mpin, user.mpinHash)) {
    user.failedMpinAttempts += 1;
    const remaining = Math.max(0, MAX_FAILED_MPIN_ATTEMPTS - user.failedMpinAttempts);
    const forceLogout = remaining === 0;
    if (forceLogout) {
      const nowMs = Date.now();
      const nextVer = getUserAuthSecurityVersion(user) + 1;
      user.authSecurityVersion = nextVer;
      user.authRevokedBeforeMs = Math.max(user.authRevokedBeforeMs || 0, nowMs);
      for (const s of sessionsStore.values()) {
        if (s.userId === user.id) {
          s.revoked = true;
          s.revokedAtMs = nowMs;
          s.revokedReason = 'mpin_lockout';
          markSessionDirty(s);
        }
      }
      user.failedMpinAttempts = 0;
    }
    usersStore.set(user.id, user);
    markUserDirty(user);
    flushIfLocalJournal();
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'mpin_failed',
      targetSummary: forceLogout
        ? `MPIN lockout triggered global session revoke (authSecurityVersion=${user.authSecurityVersion})`
        : 'Invalid MPIN',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 401,
      error: forceLogout ? 'Too many incorrect MPIN attempts. Please sign in again.' : 'Incorrect MPIN.',
      attemptsRemaining: remaining,
      forceLogout,
    };
  }
  user.failedMpinAttempts = 0;
  usersStore.set(user.id, user);
  markUserDirty(user);
  flushIfLocalJournal();
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'mpin_unlocked',
    targetSummary: 'Session unlocked via MPIN',
    outcome: 'success',
  });
  return { ok: true as const };
}

export function exportUserPrivacyData(user: ServerUser) {
  const userApps = Array.from(applicationsStore.values())
    .filter((a) => a.ownerId === user.id)
    .map((a) => ({
      id: a.id,
      serviceTitle: a.serviceTitle,
      status: a.status,
      paymentStatus: a.paymentStatus,
      totalAmount: a.totalAmount,
      submittedAt: a.submittedAt,
    }));
  const userTickets = Array.from(ticketsStore.values()).filter((t) => t.ownerId === user.id);

  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'data_exported',
    targetSummary: 'DPDP personal data export generated',
    outcome: 'success',
  });

  return {
    exportedAt: new Date().toISOString(),
    account: serializeUser(user),
    applications: userApps,
    tickets: userTickets,
  };
}

export type PartnerLifecycleDecision =
  | 'approve'
  | 'reject'
  | 'activate'
  | 'suspend'
  | 'reactivate';

export function decidePartnerApplicant(
  admin: ServerUser,
  userId: string,
  decision: PartnerLifecycleDecision,
  options?: { reason?: string; reassignTo?: 'Unassigned' | 'Internal Ops' }
) {
  const target = usersStore.get(userId);
  if (!target || !target.partnerDetails) {
    return { ok: false as const, status: 404, error: 'Partner applicant not found.' };
  }

  const prevStatus = target.partnerDetails.status;
  const reason = typeof options?.reason === 'string' ? options.reason.trim().slice(0, 240) : '';
  const nowIso = new Date().toISOString();

  // Enforce explicit lifecycle transition rules
  if (decision === 'suspend' && prevStatus !== 'approved') {
    return {
      ok: false as const,
      status: 409,
      error: `Only approved active partners can be suspended (current status: ${prevStatus}).`,
    };
  }
  if (decision === 'reactivate' && prevStatus !== 'suspended') {
    return {
      ok: false as const,
      status: 409,
      error: `Only suspended partners can be reactivated (current status: ${prevStatus}).`,
    };
  }
  if (decision === 'activate' && prevStatus !== 'pending' && prevStatus !== 'suspended') {
    return {
      ok: false as const,
      status: 409,
      error: `Cannot activate partner from status "${prevStatus}".`,
    };
  }
  if (decision === 'reject' && prevStatus === 'approved') {
    return {
      ok: false as const,
      status: 409,
      error: 'Approved partners cannot be rejected directly. Suspend the partner instead.',
    };
  }

  let nextStatus: 'pending' | 'approved' | 'rejected' | 'suspended' = prevStatus;
  let newRole: AccountRole = target.role;
  let revokedSessionsCount = 0;
  const reassignedAppIds: string[] = [];
  const openAssignmentIds: string[] = [];

  if (decision === 'approve' || decision === 'activate' || decision === 'reactivate') {
    newRole = 'partner';
    nextStatus = 'approved';
    target.partnerDetails.reviewedAt = nowIso;
    if (decision === 'reactivate' || prevStatus === 'suspended') {
      target.partnerDetails.reactivatedAt = nowIso;
      target.partnerDetails.suspendedReason = undefined;
    }
  } else if (decision === 'reject') {
    newRole = 'customer';
    nextStatus = 'rejected';
    target.partnerDetails.reviewedAt = nowIso;
  } else if (decision === 'suspend') {
    // Keep role as 'partner' so historical attribution remains intact, while partnerDetails.status='suspended'
    // blocks ALL operational access via requirePartnerOrAdmin and authorization helpers.
    newRole = 'partner';
    nextStatus = 'suspended';
    target.partnerDetails.suspendedAt = nowIso;
    target.partnerDetails.suspendedReason = reason || 'Suspended by administrator';

    // Immediately revoke all active sessions for the suspended partner across instances
    const nextVer = getUserAuthSecurityVersion(target) + 1;
    target.authSecurityVersion = nextVer;
    target.authRevokedBeforeMs = Date.now();
    for (const sess of sessionsStore.values()) {
      if (sess.userId === target.id && !sess.revoked) {
        sess.revoked = true;
        markSessionDirty(sess);
        revokedSessionsCount += 1;
      }
    }

    // Explicit auditable policy for existing open assignments:
    // - Preserve settled/historical payout attribution on ALL applications.
    // - Identify open (non-terminal) assignments; if admin passes reassignTo, reassign them audibly.
    for (const app of applicationsStore.values()) {
      if (app.assignedPartnerUserId !== target.id) continue;
      if (TERMINAL_APPLICATION_STATUSES.has(app.status)) continue;
      openAssignmentIds.push(app.id);
      if (options?.reassignTo === 'Unassigned' || options?.reassignTo === 'Internal Ops') {
        const previousAssignedTo = app.assignedTo;
        app.assignedPartnerUserId = undefined;
        app.assignedTo = options.reassignTo;
        app.assignedTeamType = 'Internal Ops';
        if (app.payoutStatus !== 'settled') {
          app.payoutStatus = 'not_applicable';
        }
        app.updatedAt = displayDate();
        if (!Array.isArray(app.assignmentHistory)) app.assignmentHistory = [];
        app.assignmentHistory.push({
          id: `ASN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          action: options.reassignTo === 'Unassigned' ? 'unassigned' : 'reassigned',
          assignedTo: options.reassignTo,
          assignedTeamType: 'Internal Ops',
          previousAssignedTo,
          previousPartnerUserId: target.id,
          assignedById: admin.id,
          assignedByLabel: admin.fullName,
          timestamp: shortTimestamp(),
          atIso: nowIso,
        });
        app.publicTimeline.push({
          id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          authorRole: 'admin',
          authorLabel: admin.fullName,
          statusTag: app.status,
          message: `Case moved to ${options.reassignTo} following partner suspension.`,
          timestamp: shortTimestamp(),
        });
        markApplicationDirty(app);
        reassignedAppIds.push(app.id);
      }
    }
  }

  target.role = newRole;
  target.partnerDetails.status = nextStatus;
  if (!Array.isArray(target.partnerDetails.lifecycleHistory)) {
    target.partnerDetails.lifecycleHistory = [];
  }
  target.partnerDetails.lifecycleHistory.push({
    action: decision,
    previousStatus: prevStatus,
    nextStatus,
    actorId: admin.id,
    actorLabel: admin.fullName,
    ...(reason ? { reason } : {}),
    atIso: nowIso,
  });

  markUserDirty(target);
  flushIfLocalJournal();

  const auditActionMap = {
    approve: 'partner_approved',
    reject: 'partner_rejected',
    activate: 'partner_activated',
    suspend: 'partner_suspended',
    reactivate: 'partner_reactivated',
  } as const;

  const titleMap = {
    approve: 'Partner account approved',
    reject: 'Partner application update',
    activate: 'Partner account activated',
    suspend: 'Partner account suspended',
    reactivate: 'Partner account reactivated',
  };

  const msgMap = {
    approve: 'Your Partner Desk access is now active.',
    reject: 'Your partner application was not approved at this time.',
    activate: 'Your Partner Desk access is now active.',
    suspend: reason
      ? `Your Partner Desk access has been suspended: ${reason}`
      : 'Your Partner Desk access has been suspended by an administrator.',
    reactivate:
      'Your Partner Desk access has been reactivated. Only newly assigned active cases will be accessible.',
  };

  pushNotification({
    recipientScope: `user:${target.id}`,
    kind: 'partner',
    title: titleMap[decision],
    message: msgMap[decision],
    targetScreen: decision === 'reject' || decision === 'suspend' ? 'profile' : 'partner',
  });
  logAudit({
    actorId: admin.id,
    actorLabel: admin.fullName,
    actorRole: 'admin',
    action: auditActionMap[decision],
    targetSummary: `${target.partnerDetails.businessName} (${prevStatus} -> ${nextStatus})${reason ? ` · ${reason}` : ''}${reassignedAppIds.length ? ` · reassigned=${reassignedAppIds.join(',')}` : ''}`,
    outcome: decision === 'suspend' ? 'warning' : 'success',
  });
  return {
    ok: true as const,
    partner: serializeUser(target),
    openAssignmentIds,
    reassignedAppIds,
    revokedSessionsCount,
    assignmentPolicy:
      decision === 'suspend'
        ? options?.reassignTo
          ? `reassigned_to_${options.reassignTo.toLowerCase().replace(/\s+/g, '_')}`
          : openAssignmentIds.length > 0
            ? 'admin_reassignment_required'
            : 'no_open_assignments'
        : undefined,
  };
}

// ---- Stage 6.1.2-B/C: Non-enumerating, persist-before-send, globally atomic password recovery ----

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes
const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000; // 1 request per minute per email address
const MAX_FIRESTORE_TX_SESSION_REVOCATIONS = 390; // Leave headroom under Firestore 500-op transaction cap

let lastTestResetToken: { email: string; token: string } | null = null;
const resetCooldownByEmailHash = new Map<string, number>();

export const UNIFORM_PASSWORD_RESET_RESPONSE = {
  ok: true as const,
  status: 'request_received' as const,
  message:
    'If an eligible account matches that email address, a password reset request will be processed.',
  recoveryGuidance:
    'Accounts created with Google Sign-In do not have an AVELON password—continue with Google. Firebase email/password accounts may also use the standard Firebase reset email.',
};

function makeUniformResetResponse() {
  return { ...UNIFORM_PASSWORD_RESET_RESPONSE };
}

/** Strictly for automated test assertions when NODE_ENV=test or AVELON_TEST_MODE=1. Never exposed via HTTP. */
export function getLastResetTokenForTest(email: string): string | null {
  if (process.env.NODE_ENV !== 'test' && process.env.AVELON_TEST_MODE !== '1') {
    return null;
  }
  if (!lastTestResetToken) return null;
  return lastTestResetToken.email === email.trim().toLowerCase()
    ? lastTestResetToken.token
    : null;
}

export function clearLastResetTokenForTest(): void {
  if (process.env.NODE_ENV !== 'test' && process.env.AVELON_TEST_MODE !== '1') return;
  lastTestResetToken = null;
}

export function isPasswordResetEmailConfigured(): boolean {
  return isTransactionalEmailConfigured();
}

export function resetPasswordResetCooldownsForTest(): void {
  resetCooldownByEmailHash.clear();
}

function logInternalResetEvent(params: {
  actorId?: string;
  actorLabel?: string;
  actorRole?: ServerUser['role'] | 'anonymous';
  action: 'password_reset_requested' | 'password_reset_failed' | 'password_reset_completed';
  outcomeCode: string;
  recordId?: string;
  outcome: AuditEvent['outcome'];
}): void {
  // Never log raw tokens, passwords, reset URLs, or email addresses here.
  const detail = params.recordId
    ? `${params.outcomeCode} (${params.recordId})`
    : params.outcomeCode;
  logAudit({
    actorId: params.actorId || 'anonymous',
    actorLabel: params.actorLabel || 'Password Reset',
    actorRole: params.actorRole || 'anonymous',
    action: params.action,
    targetSummary: detail,
    outcome: params.outcome,
  });
}

function hasUserDeletionTombstone(uid: string): boolean {
  return deletionTombstonesStore.some(
    (tb) => tb.collectionPath === 'users' && tb.docId === uid
  );
}

type PersistResetOutcome =
  | {
      outcome: 'persisted';
      user: ServerUser;
      tokenRecord: PasswordResetTokenRecord;
    }
  | { outcome: 'account_ineligible' }
  | { outcome: 'deletion_restricted'; user: ServerUser }
  | { outcome: 'cooldown_active'; user: ServerUser };

async function persistResetTokenBeforeSend(
  email: string,
  tokenRecord: PasswordResetTokenRecord,
  nowMs: number
): Promise<PersistResetOutcome> {
  const mode = getPersistenceBackendMode();
  const nowIso = new Date(nowMs).toISOString();

  if (mode === 'firestore') {
    const txRes = await runFirestoreTransaction<
      | {
          outcome: 'persisted';
          user: ServerUser;
          tokenRecord: PasswordResetTokenRecord;
          revokedTokens: PasswordResetTokenRecord[];
        }
      | { outcome: 'account_ineligible' }
      | { outcome: 'deletion_restricted'; user: ServerUser }
      | { outcome: 'cooldown_active'; user: ServerUser }
    >(async (tx) => {
      // --- READ PHASE (strictly before any writes) ---
      const matches = await tx.queryByFieldEquals('users', 'email', email);
      let userData: Record<string, unknown> | null = matches[0]?.data ?? null;
      if (!userData) {
        const cachedUid = usersByEmailStore.get(email);
        if (cachedUid) {
          userData = await tx.get({ collectionPath: 'users', docId: cachedUid });
        }
      }
      const user = userData ? (userData as unknown as ServerUser) : null;
      if (!user || !user.id || !user.passwordHash) {
        return { outcome: 'account_ineligible' as const };
      }

      const [restrictionData, existingTokenDocs] = await Promise.all([
        tx.get({ collectionPath: 'accountRestrictions', docId: user.id }),
        tx.queryByFieldEquals('passwordResetTokens', 'userId', user.id),
      ]);
      const restriction = restrictionData
        ? (restrictionData as unknown as AccountRestrictionRecord)
        : null;

      if (
        user.status === 'deletion_requested' ||
        restriction?.status === 'deletion_requested' ||
        hasUserDeletionTombstone(user.id)
      ) {
        return { outcome: 'deletion_restricted' as const, user };
      }

      // Multi-instance durable cooldown check
      for (const docItem of existingTokenDocs) {
        const rec = docItem.data as unknown as PasswordResetTokenRecord;
        if (
          typeof rec.createdAtMs === 'number' &&
          nowMs - rec.createdAtMs < PASSWORD_RESET_COOLDOWN_MS &&
          rec.deliveryState !== 'provider_rejected' &&
          rec.deliveryState !== 'provider_unavailable'
        ) {
          return { outcome: 'cooldown_active' as const, user };
        }
      }

      // --- WRITE PHASE ---
      const revokedTokens: PasswordResetTokenRecord[] = [];
      for (const docItem of existingTokenDocs) {
        const rec = docItem.data as unknown as PasswordResetTokenRecord;
        if (!rec.usedAtMs && !rec.revokedAtMs && rec.status !== 'used' && rec.status !== 'revoked') {
          const updated: PasswordResetTokenRecord = {
            ...rec,
            status: 'revoked',
            revokedAtMs: nowMs,
            updatedAtIso: nowIso,
          };
          tx.set(
            { collectionPath: 'passwordResetTokens', docId: rec.tokenHash || docItem.id },
            updated as unknown as Record<string, unknown>,
            { merge: false }
          );
          revokedTokens.push(updated);
        }
      }

      const finalRecord: PasswordResetTokenRecord = {
        ...tokenRecord,
        userId: user.id,
        email: user.email,
        status: 'active',
        deliveryState: 'persisted',
        updatedAtIso: nowIso,
      };
      tx.set(
        { collectionPath: 'passwordResetTokens', docId: finalRecord.tokenHash },
        finalRecord as unknown as Record<string, unknown>,
        { merge: false }
      );
      return {
        outcome: 'persisted' as const,
        user,
        tokenRecord: finalRecord,
        revokedTokens,
      };
    });

    // Mirror committed state into process-local cache strictly AFTER commit succeeded
    if (txRes.outcome === 'persisted') {
      usersStore.set(txRes.user.id, txRes.user);
      usersByEmailStore.set(txRes.user.email.trim().toLowerCase(), txRes.user.id);
      for (const r of txRes.revokedTokens) {
        passwordResetTokensStore.set(r.tokenHash, r);
      }
      passwordResetTokensStore.set(txRes.tokenRecord.tokenHash, txRes.tokenRecord);
      return {
        outcome: 'persisted',
        user: txRes.user,
        tokenRecord: txRes.tokenRecord,
      };
    }
    return txRes;
  }

  // local_journal mode: cross-process locked reload -> validate -> atomic write -> sync memory
  const localRes = await withLocalJournalTransaction<PersistResetOutcome>(
    buildSnapshot,
    (snapshot) => {
      const user = (snapshot.users || []).find(
        (u) => (u.email || '').trim().toLowerCase() === email
      );
      if (!user || !user.id || !user.passwordHash) {
        return { result: { outcome: 'account_ineligible' }, persist: false };
      }
      const restriction = (snapshot.accountRestrictions || []).find(
        (r) => r.uid === user.id
      );
      const hasTb = (snapshot.deletionTombstones || []).some(
        (tb) => tb.collectionPath === 'users' && tb.docId === user.id
      );
      if (
        user.status === 'deletion_requested' ||
        restriction?.status === 'deletion_requested' ||
        hasTb
      ) {
        return { result: { outcome: 'deletion_restricted', user }, persist: false };
      }

      const tokens = snapshot.passwordResetTokens || [];
      for (const rec of tokens) {
        if (
          rec.userId === user.id &&
          typeof rec.createdAtMs === 'number' &&
          nowMs - rec.createdAtMs < PASSWORD_RESET_COOLDOWN_MS &&
          rec.deliveryState !== 'provider_rejected' &&
          rec.deliveryState !== 'provider_unavailable'
        ) {
          return { result: { outcome: 'cooldown_active', user }, persist: false };
        }
      }

      for (const rec of tokens) {
        if (
          rec.userId === user.id &&
          !rec.usedAtMs &&
          !rec.revokedAtMs &&
          rec.status !== 'used' &&
          rec.status !== 'revoked'
        ) {
          rec.status = 'revoked';
          rec.revokedAtMs = nowMs;
          rec.updatedAtIso = nowIso;
        }
      }

      const finalRecord: PasswordResetTokenRecord = {
        ...tokenRecord,
        userId: user.id,
        email: user.email,
        status: 'active',
        deliveryState: 'persisted',
        updatedAtIso: nowIso,
      };
      tokens.push(finalRecord);
      snapshot.passwordResetTokens = tokens;

      return {
        result: { outcome: 'persisted', user, tokenRecord: finalRecord },
        persist: true,
      };
    }
  );

  if (localRes.persisted) {
    applySnapshot(localRes.snapshot);
  }
  return localRes.result;
}

async function updateResetTokenAfterDelivery(
  tokenRecord: PasswordResetTokenRecord,
  patch: {
    status?: 'active' | 'revoked';
    deliveryState: NonNullable<PasswordResetTokenRecord['deliveryState']>;
    providerMessageId?: string;
    revokedAtMs?: number;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const mode = getPersistenceBackendMode();

  if (mode === 'firestore') {
    const updated = await runFirestoreTransaction<PasswordResetTokenRecord | null>(async (tx) => {
      const ref = { collectionPath: 'passwordResetTokens', docId: tokenRecord.tokenHash };
      const existing = await tx.get(ref);
      if (!existing) return null;
      const rec = existing as unknown as PasswordResetTokenRecord;
      if (rec.status === 'used' || rec.usedAtMs) {
        // Never overwrite an already-consumed token
        return rec;
      }
      const next: PasswordResetTokenRecord = {
        ...rec,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.revokedAtMs ? { revokedAtMs: patch.revokedAtMs } : {}),
        ...(patch.providerMessageId ? { providerMessageId: patch.providerMessageId } : {}),
        deliveryState: patch.deliveryState,
        updatedAtIso: nowIso,
      };
      tx.set(ref, next as unknown as Record<string, unknown>, { merge: false });
      return next;
    });
    if (updated) {
      passwordResetTokensStore.set(updated.tokenHash, updated);
    }
    return;
  }

  const localRes = await withLocalJournalTransaction<PasswordResetTokenRecord | null>(
    buildSnapshot,
    (snapshot) => {
      const tokens = snapshot.passwordResetTokens || [];
      const idx = tokens.findIndex((t) => t.tokenHash === tokenRecord.tokenHash);
      if (idx === -1) return { result: null, persist: false };
      const rec = tokens[idx];
      if (rec.status === 'used' || rec.usedAtMs) {
        return { result: rec, persist: false };
      }
      rec.deliveryState = patch.deliveryState;
      rec.updatedAtIso = nowIso;
      if (patch.status) rec.status = patch.status;
      if (patch.revokedAtMs) rec.revokedAtMs = patch.revokedAtMs;
      if (patch.providerMessageId) rec.providerMessageId = patch.providerMessageId;
      return { result: rec, persist: true };
    }
  );
  if (localRes.persisted) {
    applySnapshot(localRes.snapshot);
  }
}

export async function requestPasswordReset(emailRaw: string) {
  const email = (emailRaw || '').trim().toLowerCase();

  if (!isValidEmail(email)) {
    logInternalResetEvent({
      action: 'password_reset_failed',
      outcomeCode: 'invalid_email',
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  // Check provider availability BEFORE user lookup so unknown/known emails behave identically
  if (!isPasswordResetEmailConfigured()) {
    logInternalResetEvent({
      action: 'password_reset_failed',
      outcomeCode: 'provider_unavailable',
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  // Fast per-process cooldown check (durable multi-instance check also executes inside transaction)
  const emailHash = sha256Hex(email);
  const nowMs = Date.now();
  const lastAt = resetCooldownByEmailHash.get(emailHash) || 0;
  if (nowMs - lastAt < PASSWORD_RESET_COOLDOWN_MS) {
    logInternalResetEvent({
      action: 'password_reset_failed',
      outcomeCode: 'cooldown_active',
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const recordId = `PWR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const draftRecord: PasswordResetTokenRecord = {
    id: recordId,
    tokenHash,
    userId: '',
    email,
    status: 'active',
    deliveryState: 'persisted',
    createdAtMs: nowMs,
    expiresAtMs: nowMs + PASSWORD_RESET_TTL_MS,
  };

  // STEP 1 (STRICT ORDERING): Durably persist hashed token BEFORE sending email.
  let persisted: PersistResetOutcome;
  try {
    persisted = await persistResetTokenBeforeSend(email, draftRecord, nowMs);
  } catch {
    // Persistence failed -> NEVER send email, NEVER claim delivery, return uniform public response
    logInternalResetEvent({
      action: 'password_reset_failed',
      outcomeCode: 'persistence_failed',
      recordId,
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  if (persisted.outcome === 'account_ineligible') {
    logInternalResetEvent({
      action: 'password_reset_failed',
      outcomeCode: 'account_ineligible',
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  if (persisted.outcome === 'deletion_restricted') {
    logInternalResetEvent({
      actorId: persisted.user.id,
      actorLabel: persisted.user.fullName,
      actorRole: persisted.user.role,
      action: 'password_reset_failed',
      outcomeCode: 'deletion_restricted',
      outcome: 'blocked',
    });
    return makeUniformResetResponse();
  }

  if (persisted.outcome === 'cooldown_active') {
    resetCooldownByEmailHash.set(emailHash, nowMs);
    logInternalResetEvent({
      actorId: persisted.user.id,
      actorLabel: persisted.user.fullName,
      actorRole: persisted.user.role,
      action: 'password_reset_failed',
      outcomeCode: 'cooldown_active',
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  const { user, tokenRecord } = persisted;

  // STEP 2: Dispatch email ONLY after durable persistence succeeded.
  let sendResult: Awaited<ReturnType<typeof sendPasswordResetEmail>>;
  try {
    sendResult = await sendPasswordResetEmail({
      to: user.email,
      resetLink: buildPasswordResetLink(rawToken),
      expiresInMinutes: Math.round(PASSWORD_RESET_TTL_MS / 60_000),
    });
  } catch {
    sendResult = {
      status: 'delivery_failed',
      provider: 'resend',
      errorCode: 'EMAIL_ADAPTER_EXCEPTION',
    };
  }

  if (sendResult.status !== 'sent') {
    const failureState =
      sendResult.status === 'provider_unavailable'
        ? 'provider_unavailable'
        : 'provider_rejected';
    try {
      await updateResetTokenAfterDelivery(tokenRecord, {
        status: 'revoked',
        deliveryState: failureState,
        revokedAtMs: Date.now(),
      });
    } catch {
      // Token was never emailed; log internal warning without leaking to caller
      logInternalResetEvent({
        actorId: user.id,
        actorLabel: user.fullName,
        actorRole: user.role,
        action: 'password_reset_failed',
        outcomeCode: 'post_delivery_revoke_failed',
        recordId,
        outcome: 'warning',
      });
    }
    logInternalResetEvent({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'password_reset_failed',
      outcomeCode: failureState,
      recordId,
      outcome: 'warning',
    });
    return makeUniformResetResponse();
  }

  // Provider accepted the email -> record cooldown & durable delivery metadata
  resetCooldownByEmailHash.set(emailHash, nowMs);
  try {
    await updateResetTokenAfterDelivery(tokenRecord, {
      deliveryState: 'provider_accepted',
      ...(sendResult.messageId ? { providerMessageId: sendResult.messageId } : {}),
    });
  } catch {
    // Non-fatal: token itself is already durably persisted as active
    logInternalResetEvent({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'password_reset_failed',
      outcomeCode: 'post_delivery_metadata_update_failed',
      recordId,
      outcome: 'warning',
    });
  }

  if (process.env.NODE_ENV === 'test' || process.env.AVELON_TEST_MODE === '1') {
    lastTestResetToken = { email: user.email, token: rawToken };
  }

  logInternalResetEvent({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'password_reset_requested',
    outcomeCode: 'provider_accepted',
    recordId,
    outcome: 'success',
  });

  return makeUniformResetResponse();
}

export async function confirmPasswordReset(rawToken: string, newPassword: string) {
  const token = (rawToken || '').trim();
  const pw = newPassword || '';
  if (token.length < 20) {
    return { ok: false as const, status: 400, error: 'Invalid or expired password reset link.' };
  }
  if (pw.length < 8) {
    return { ok: false as const, status: 400, error: 'New password must be at least 8 characters.' };
  }

  const tokenHash = sha256Hex(token);
  const newPasswordHash = hashSecret(pw); // Compute scrypt hash outside DB transaction
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const mode = getPersistenceBackendMode();

  if (mode === 'firestore') {
    type TxOutcome =
      | { kind: 'invalid'; revokedToken?: PasswordResetTokenRecord }
      | { kind: 'deletion_restricted'; user: ServerUser; revokedToken: PasswordResetTokenRecord }
      | {
          kind: 'completed';
          user: ServerUser;
          tokenRecord: PasswordResetTokenRecord;
          revokedSessions: ServerSession[];
          overflowSessions: ServerSession[];
          auditEvent: AuditEvent;
        };

    let txOutcome: TxOutcome;
    try {
      txOutcome = await runFirestoreTransaction<TxOutcome>(async (tx) => {
        // --- READ PHASE (strictly all reads before any writes) ---
        const tokenRef = { collectionPath: 'passwordResetTokens', docId: tokenHash };
        const rawTok = await tx.get(tokenRef);
        const rec = rawTok ? (rawTok as unknown as PasswordResetTokenRecord) : null;
        if (
          !rec ||
          rec.status === 'used' ||
          rec.status === 'revoked' ||
          rec.usedAtMs ||
          rec.revokedAtMs ||
          nowMs > rec.expiresAtMs ||
          !rec.userId
        ) {
          return { kind: 'invalid' };
        }

        const [rawUser, rawRestriction, userSessionDocs] = await Promise.all([
          tx.get({ collectionPath: 'users', docId: rec.userId }),
          tx.get({ collectionPath: 'accountRestrictions', docId: rec.userId }),
          tx.queryByFieldEquals('serverSessions', 'userId', rec.userId),
        ]);

        const user = rawUser ? (rawUser as unknown as ServerUser) : null;
        const restriction = rawRestriction
          ? (rawRestriction as unknown as AccountRestrictionRecord)
          : null;

        if (!user || (user.email || '').trim().toLowerCase() !== (rec.email || '').trim().toLowerCase()) {
          const revokedToken: PasswordResetTokenRecord = {
            ...rec,
            status: 'revoked',
            revokedAtMs: nowMs,
            updatedAtIso: nowIso,
          };
          tx.set(tokenRef, revokedToken as unknown as Record<string, unknown>, { merge: false });
          return { kind: 'invalid', revokedToken };
        }

        if (
          user.status === 'deletion_requested' ||
          restriction?.status === 'deletion_requested' ||
          hasUserDeletionTombstone(user.id)
        ) {
          const revokedToken: PasswordResetTokenRecord = {
            ...rec,
            status: 'revoked',
            revokedAtMs: nowMs,
            updatedAtIso: nowIso,
          };
          tx.set(tokenRef, revokedToken as unknown as Record<string, unknown>, { merge: false });
          return { kind: 'deletion_restricted', user, revokedToken };
        }

        // --- WRITE PHASE (SINGLE ATOMIC COMMIT) ---
        const nextSecurityVersion = getUserAuthSecurityVersion(user) + 1;
        const usedToken: PasswordResetTokenRecord = {
          ...rec,
          status: 'used',
          usedAtMs: nowMs,
          updatedAtIso: nowIso,
        };
        const updatedUser: ServerUser = {
          ...user,
          passwordHash: newPasswordHash,
          failedPasswordAttempts: 0,
          lockedUntil: 0,
          status: user.status === 'locked' ? 'active' : user.status,
          passwordChangedAtMs: nowMs,
          authSecurityVersion: nextSecurityVersion,
          authRevokedBeforeMs: Math.max(user.authRevokedBeforeMs || 0, nowMs),
        };

        tx.set(tokenRef, usedToken as unknown as Record<string, unknown>, { merge: false });
        tx.set(
          { collectionPath: 'users', docId: updatedUser.id },
          updatedUser as unknown as Record<string, unknown>,
          { merge: false }
        );

        const activeSessions = userSessionDocs
          .map((d) => d.data as unknown as ServerSession)
          .filter((s) => s && s.id && !s.revoked);
        const revokedInTx = activeSessions.slice(0, MAX_FIRESTORE_TX_SESSION_REVOCATIONS);
        const overflowSessions = activeSessions.slice(MAX_FIRESTORE_TX_SESSION_REVOCATIONS);
        const revokedSessions: ServerSession[] = [];
        for (const sess of revokedInTx) {
          const updatedSess: ServerSession = {
            ...sess,
            revoked: true,
            revokedAtMs: nowMs,
            revokedReason: 'password_reset',
          };
          tx.set(
            { collectionPath: 'serverSessions', docId: updatedSess.id },
            updatedSess as unknown as Record<string, unknown>,
            { merge: false }
          );
          revokedSessions.push(updatedSess);
        }

        const auditEvent: AuditEvent = {
          id: generateRefId('AUD', 4),
          actorId: updatedUser.id,
          actorLabel: updatedUser.fullName,
          actorRole: updatedUser.role,
          action: 'password_reset_completed',
          targetSummary: `Password reset completed atomically; authSecurityVersion=${nextSecurityVersion}; ${activeSessions.length} session(s) invalidated`,
          outcome: 'success',
          timestamp: formatTimeAgo(new Date(nowMs)),
          createdAtMs: nowMs,
          createdAtIso: nowIso,
        };
        tx.set(
          { collectionPath: 'auditLogs', docId: auditEvent.id },
          auditEvent as unknown as Record<string, unknown>,
          { merge: false }
        );

        return {
          kind: 'completed',
          user: updatedUser,
          tokenRecord: usedToken,
          revokedSessions,
          overflowSessions,
          auditEvent,
        };
      });
    } catch {
      // Transaction aborted/failed/conflicted -> ZERO in-memory mutations, never report success
      return {
        ok: false as const,
        status: 503,
        error: 'Unable to complete password reset right now. Please try again.',
      };
    }

    if (txOutcome.kind === 'invalid') {
      if (txOutcome.revokedToken) {
        passwordResetTokensStore.set(txOutcome.revokedToken.tokenHash, txOutcome.revokedToken);
      }
      logInternalResetEvent({
        action: 'password_reset_failed',
        outcomeCode: 'invalid_or_replayed_token',
        outcome: 'blocked',
      });
      return { ok: false as const, status: 400, error: 'Invalid or expired password reset link.' };
    }

    if (txOutcome.kind === 'deletion_restricted') {
      passwordResetTokensStore.set(txOutcome.revokedToken.tokenHash, txOutcome.revokedToken);
      logInternalResetEvent({
        actorId: txOutcome.user.id,
        actorLabel: txOutcome.user.fullName,
        actorRole: txOutcome.user.role,
        action: 'password_reset_failed',
        outcomeCode: 'deletion_restricted_confirm',
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 403,
        error: 'Account deletion is pending. Cancel deletion before resetting your password.',
      };
    }

    // Sync local caches strictly AFTER durable ACID commit succeeded
    passwordResetTokensStore.set(txOutcome.tokenRecord.tokenHash, txOutcome.tokenRecord);
    usersStore.set(txOutcome.user.id, txOutcome.user);
    usersByEmailStore.set(txOutcome.user.email.trim().toLowerCase(), txOutcome.user.id);
    for (const s of txOutcome.revokedSessions) {
      sessionsStore.set(s.id, s);
    }
    // Any overflow sessions (>390) are already rejected by passwordChangedAtMs cutoff; queue cleanup
    for (const s of txOutcome.overflowSessions) {
      const updatedSess: ServerSession = { ...s, revoked: true };
      sessionsStore.set(updatedSess.id, updatedSess);
      markSessionDirty(updatedSess);
    }
    auditLogStore.unshift(txOutcome.auditEvent);
    if (auditLogStore.length > 500) auditLogStore.length = 500;
    return { ok: true as const };
  }

  // local_journal mode: cross-process locked atomic reload -> validate -> mutate -> fsync+rename
  type LocalConfirmOutcome =
    | { kind: 'invalid' }
    | { kind: 'deletion_restricted'; user: ServerUser }
    | { kind: 'completed'; user: ServerUser };

  let localOutcome: {
    result: LocalConfirmOutcome;
    snapshot: ReturnType<typeof buildSnapshot>;
    persisted: boolean;
  };
  try {
    localOutcome = await withLocalJournalTransaction<LocalConfirmOutcome>(
      buildSnapshot,
      (snapshot) => {
        const tokens = snapshot.passwordResetTokens || [];
        const rec = tokens.find((t) => t.tokenHash === tokenHash);
        if (
          !rec ||
          rec.status === 'used' ||
          rec.status === 'revoked' ||
          rec.usedAtMs ||
          rec.revokedAtMs ||
          nowMs > rec.expiresAtMs ||
          !rec.userId
        ) {
          return { result: { kind: 'invalid' }, persist: false };
        }

        const user = (snapshot.users || []).find((u) => u.id === rec.userId);
        if (
          !user ||
          (user.email || '').trim().toLowerCase() !== (rec.email || '').trim().toLowerCase()
        ) {
          rec.revokedAtMs = nowMs;
          rec.status = 'revoked';
          rec.updatedAtIso = nowIso;
          return { result: { kind: 'invalid' }, persist: true };
        }

        const restriction = (snapshot.accountRestrictions || []).find(
          (r) => r.uid === user.id
        );
        const hasTb = (snapshot.deletionTombstones || []).some(
          (tb) => tb.collectionPath === 'users' && tb.docId === user.id
        );
        if (
          user.status === 'deletion_requested' ||
          restriction?.status === 'deletion_requested' ||
          hasTb
        ) {
          rec.revokedAtMs = nowMs;
          rec.status = 'revoked';
          rec.updatedAtIso = nowIso;
          return { result: { kind: 'deletion_restricted', user }, persist: true };
        }

        const nextSecurityVersion = getUserAuthSecurityVersion(user) + 1;
        rec.usedAtMs = nowMs;
        rec.status = 'used';
        rec.updatedAtIso = nowIso;
        user.passwordHash = newPasswordHash;
        user.failedPasswordAttempts = 0;
        user.lockedUntil = 0;
        if (user.status === 'locked') user.status = 'active';
        user.passwordChangedAtMs = nowMs;
        user.authSecurityVersion = nextSecurityVersion;
        user.authRevokedBeforeMs = Math.max(user.authRevokedBeforeMs || 0, nowMs);

        let revokedCount = 0;
        for (const s of snapshot.sessions || []) {
          if (s.userId === user.id && !s.revoked) {
            s.revoked = true;
            s.revokedAtMs = nowMs;
            s.revokedReason = 'password_reset';
            revokedCount += 1;
          }
        }

        const auditEvent: AuditEvent = {
          id: generateRefId('AUD', 4),
          actorId: user.id,
          actorLabel: user.fullName,
          actorRole: user.role,
          action: 'password_reset_completed',
          targetSummary: `Password reset completed atomically; authSecurityVersion=${nextSecurityVersion}; ${revokedCount} session(s) invalidated`,
          outcome: 'success',
          timestamp: formatTimeAgo(new Date(nowMs)),
          createdAtMs: nowMs,
          createdAtIso: nowIso,
        };
        snapshot.auditLogs = [auditEvent, ...(snapshot.auditLogs || [])].slice(0, 500);
        return { result: { kind: 'completed', user }, persist: true };
      }
    );
  } catch {
    return {
      ok: false as const,
      status: 503,
      error: 'Unable to complete password reset right now. Please try again.',
    };
  }

  if (localOutcome.persisted) {
    applySnapshot(localOutcome.snapshot);
  }

  if (localOutcome.result.kind === 'invalid') {
    logInternalResetEvent({
      action: 'password_reset_failed',
      outcomeCode: 'invalid_or_replayed_token',
      outcome: 'blocked',
    });
    return { ok: false as const, status: 400, error: 'Invalid or expired password reset link.' };
  }

  if (localOutcome.result.kind === 'deletion_restricted') {
    logInternalResetEvent({
      actorId: localOutcome.result.user.id,
      actorLabel: localOutcome.result.user.fullName,
      actorRole: localOutcome.result.user.role,
      action: 'password_reset_failed',
      outcomeCode: 'deletion_restricted_confirm',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Account deletion is pending. Cancel deletion before resetting your password.',
    };
  }

  return { ok: true as const };
}

export function buildDeletionRetentionMap(userId: string) {
  return {
    applications: Array.from(applicationsStore.values()).filter((a) => a.ownerId === userId).length,
    tickets: Array.from(ticketsStore.values()).filter((t) => t.ownerId === userId).length,
    activeSessions: Array.from(sessionsStore.values()).filter((s) => s.userId === userId && !s.revoked).length,
    partnerAssignments: Array.from(applicationsStore.values()).filter(
      (a) => a.assignedPartnerUserId === userId
    ).length,
    retentionPolicy: {
      financialAndPaymentRecords: 'retained_for_statutory_compliance',
      auditLogs: 'retained_append_only',
      applications: 'retained_until_legal_approval',
      vaultDocuments: 'retained_encrypted_until_purge_approved',
      sessions: 'revoked_immediately',
      irreversiblePurgeEnabled: false,
    },
  };
}

export function cancelDeletionWithPassword(emailRaw: string, password: string, req: Request) {
  const email = (emailRaw || '').trim().toLowerCase();
  const userId = usersByEmailStore.get(email);
  const user = userId ? usersStore.get(userId) : undefined;
  if (!user || !user.passwordHash || !verifySecret(password || '', user.passwordHash)) {
    return { ok: false as const, status: 401, error: 'Invalid email or password.' };
  }
  const hasRestriction = accountRestrictionsStore.get(user.id)?.status === 'deletion_requested';
  if (user.status !== 'deletion_requested' && !hasRestriction) {
    return { ok: false as const, status: 409, error: 'No pending deletion request found for this account.' };
  }
  user.status = 'active';
  user.consent.deletionState = 'none';
  user.consent.deletionCancelledAt = new Date().toISOString();
  markUserDirty(user);
  accountRestrictionsStore.delete(user.id);
  deleteAccountRestrictionDirty(user.id);
  flushIfLocalJournal();
  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'deletion_cancelled',
    targetSummary: 'DPDP account deletion cancelled after credential re-verification',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

export async function cancelDeletionWithPasswordAuthoritative(
  emailRaw: string,
  password: string,
  req: Request
) {
  const resolved = await resolveAuthoritativeUserByEmail(emailRaw);
  if (!resolved.ok) {
    return {
      ok: false as const,
      status: 503,
      error: 'Authentication service is temporarily unavailable. Please try again.',
    };
  }
  const user = resolved.user;
  if (!user || !user.passwordHash || !verifySecret(password || '', user.passwordHash)) {
    return { ok: false as const, status: 401, error: 'Invalid email or password.' };
  }
  const hasRestriction = resolved.restriction?.status === 'deletion_requested';
  if (user.status !== 'deletion_requested' && !hasRestriction) {
    return { ok: false as const, status: 409, error: 'No pending deletion request found for this account.' };
  }
  usersStore.set(user.id, user);
  if (user.email) usersByEmailStore.set(user.email.trim().toLowerCase(), user.id);
  user.status = 'active';
  user.consent.deletionState = 'none';
  user.consent.deletionCancelledAt = new Date().toISOString();
  markUserDirty(user);
  accountRestrictionsStore.delete(user.id);
  deleteAccountRestrictionDirty(user.id);
  flushIfLocalJournal();
  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'deletion_cancelled',
    targetSummary: 'DPDP account deletion cancelled after credential re-verification',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

/**
 * Atomically bumps `authSecurityVersion`, sets `authRevokedBeforeMs`, revokes all active
 * durable sessions (up to Firestore tx cap; overflow still blocked immediately by version
 * and cutoff timestamp), and records an audit event across all backend instances.
 */
export async function revokeAllSessionsAndBumpSecurityVersionGlobal(params: {
  actorId: string;
  actorLabel: string;
  actorRole: AccountRole | 'system';
  targetUserId: string;
  reason: string;
  auditAction: AuditEvent['action'];
  setStatus?: ServerUser['status'];
  keepSessionId?: string;
}): Promise<
  | { ok: true; newSecurityVersion: number; revokedSessions: number; user: ServerUser }
  | { ok: false; status: 404 | 503; error: string }
> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const mode = getPersistenceBackendMode();

  if (mode === 'firestore') {
    try {
      const txRes = await runFirestoreTransaction<
        | { kind: 'not_found' }
        | {
            kind: 'ok';
            user: ServerUser;
            newSecurityVersion: number;
            revokedSessions: ServerSession[];
            overflowSessions: ServerSession[];
            totalActive: number;
            auditEvent: AuditEvent;
          }
      >(async (tx) => {
        const userRef = { collectionPath: 'users', docId: params.targetUserId };
        const [rawUser, sessDocs] = await Promise.all([
          tx.get(userRef),
          tx.queryByFieldEquals('serverSessions', 'userId', params.targetUserId),
        ]);
        if (!rawUser) return { kind: 'not_found' };
        const user = rawUser as unknown as ServerUser;
        const newSecurityVersion = getUserAuthSecurityVersion(user) + 1;
        const updatedUser: ServerUser = {
          ...user,
          ...(params.setStatus ? { status: params.setStatus } : {}),
          authSecurityVersion: newSecurityVersion,
          authRevokedBeforeMs: Math.max(user.authRevokedBeforeMs || 0, nowMs),
        };
        tx.set(userRef, updatedUser as unknown as Record<string, unknown>, { merge: false });

        const targets = sessDocs
          .map((d) => d.data as unknown as ServerSession)
          .filter((s) => s && s.id && !s.revoked && s.id !== params.keepSessionId);
        const inTx = targets.slice(0, MAX_FIRESTORE_TX_SESSION_REVOCATIONS);
        const overflowSessions = targets.slice(MAX_FIRESTORE_TX_SESSION_REVOCATIONS);
        const revokedSessions: ServerSession[] = [];
        for (const sess of inTx) {
          const nextSess: ServerSession = {
            ...sess,
            revoked: true,
            revokedAtMs: nowMs,
            revokedReason: params.reason,
          };
          tx.set(
            { collectionPath: 'serverSessions', docId: nextSess.id },
            nextSess as unknown as Record<string, unknown>,
            { merge: false }
          );
          revokedSessions.push(nextSess);
        }

        const auditEvent: AuditEvent = {
          id: generateRefId('AUD', 4),
          actorId: params.actorId,
          actorLabel: params.actorLabel,
          actorRole: params.actorRole,
          action: params.auditAction,
          targetSummary: `Global revocation (${params.reason}) on ${params.targetUserId}; authSecurityVersion=${newSecurityVersion}; ${targets.length} session(s) invalidated`,
          outcome: 'warning',
          timestamp: formatTimeAgo(new Date(nowMs)),
          createdAtMs: nowMs,
          createdAtIso: nowIso,
        };
        tx.set(
          { collectionPath: 'auditLogs', docId: auditEvent.id },
          auditEvent as unknown as Record<string, unknown>,
          { merge: false }
        );

        return {
          kind: 'ok',
          user: updatedUser,
          newSecurityVersion,
          revokedSessions,
          overflowSessions,
          totalActive: targets.length,
          auditEvent,
        };
      });

      if (txRes.kind === 'not_found') {
        return { ok: false, status: 404, error: 'Account not found.' };
      }
      usersStore.set(txRes.user.id, txRes.user);
      for (const s of txRes.revokedSessions) sessionsStore.set(s.id, s);
      for (const s of txRes.overflowSessions) {
        const nextSess: ServerSession = {
          ...s,
          revoked: true,
          revokedAtMs: nowMs,
          revokedReason: params.reason,
        };
        sessionsStore.set(nextSess.id, nextSess);
        markSessionDirty(nextSess);
      }
      auditLogStore.unshift(txRes.auditEvent);
      if (auditLogStore.length > 500) auditLogStore.length = 500;
      return {
        ok: true,
        newSecurityVersion: txRes.newSecurityVersion,
        revokedSessions: txRes.totalActive,
        user: txRes.user,
      };
    } catch {
      return {
        ok: false,
        status: 503,
        error: 'Unable to apply global session revocation right now. Please try again.',
      };
    }
  }

  try {
    const localRes = await withLocalJournalTransaction<
      | { kind: 'not_found' }
      | { kind: 'ok'; user: ServerUser; newSecurityVersion: number; revokedCount: number }
    >(buildSnapshot, (snapshot) => {
      const user = (snapshot.users || []).find((u) => u.id === params.targetUserId);
      if (!user) return { result: { kind: 'not_found' }, persist: false };
      const newSecurityVersion = getUserAuthSecurityVersion(user) + 1;
      user.authSecurityVersion = newSecurityVersion;
      user.authRevokedBeforeMs = Math.max(user.authRevokedBeforeMs || 0, nowMs);
      if (params.setStatus) user.status = params.setStatus;

      let revokedCount = 0;
      for (const s of snapshot.sessions || []) {
        if (s.userId === user.id && !s.revoked && s.id !== params.keepSessionId) {
          s.revoked = true;
          s.revokedAtMs = nowMs;
          s.revokedReason = params.reason;
          revokedCount += 1;
        }
      }

      const auditEvent: AuditEvent = {
        id: generateRefId('AUD', 4),
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        actorRole: params.actorRole,
        action: params.auditAction,
        targetSummary: `Global revocation (${params.reason}) on ${params.targetUserId}; authSecurityVersion=${newSecurityVersion}; ${revokedCount} session(s) invalidated`,
        outcome: 'warning',
        timestamp: formatTimeAgo(new Date(nowMs)),
        createdAtMs: nowMs,
        createdAtIso: nowIso,
      };
      snapshot.auditLogs = [auditEvent, ...(snapshot.auditLogs || [])].slice(0, 500);
      return {
        result: { kind: 'ok', user: { ...user }, newSecurityVersion, revokedCount },
        persist: true,
      };
    });

    if (localRes.persisted) {
      applySnapshot(localRes.snapshot);
    }
    if (localRes.result.kind === 'not_found') {
      return { ok: false, status: 404, error: 'Account not found.' };
    }
    return {
      ok: true,
      newSecurityVersion: localRes.result.newSecurityVersion,
      revokedSessions: localRes.result.revokedCount,
      user: localRes.result.user,
    };
  } catch {
    return {
      ok: false,
      status: 503,
      error: 'Unable to apply global session revocation right now. Please try again.',
    };
  }
}
