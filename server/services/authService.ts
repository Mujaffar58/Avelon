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
  deleteAccountRestrictionDirty,
  flushOperationalState,
  isUserDeletionRestricted,
  logAudit,
  markPasswordResetTokenDirty,
  markRuntimeStateDirty,
  markSessionDirty,
  markUserDirty,
  passwordResetTokensStore,
  pushNotification,
  revokeAllSessionsForUser,
  runtimeState,
  sessionsStore,
  ticketsStore,
  usersByEmailStore,
  usersStore,
} from '../repositories/store.js';
import {
  buildPasswordResetLink,
  isTransactionalEmailConfigured,
  sendPasswordResetEmail,
} from './emailService.js';
import type {
  AccountRole,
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
import { formatTimeAgo } from '../utils/formatting.js';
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
    role: user.role,
    status: user.status,
    hasMpin: Boolean(user.mpinHash),
    consent: user.consent,
    partnerDetails: user.partnerDetails,
    createdAt: user.createdAt,
  };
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
  const rawToken = generateSessionToken();
  const now = new Date();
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

export function loginWithPassword(emailRaw: string, password: string, req: Request) {
  const email = (emailRaw || '').trim().toLowerCase();
  const userId = usersByEmailStore.get(email);
  const user = userId ? usersStore.get(userId) : undefined;

  if (!user || !user.passwordHash) {
    return {
      ok: false as const,
      status: 401,
      error: 'Invalid email or password.',
    };
  }
  if (user.status === 'deletion_requested' || isUserDeletionRestricted(user.id)) {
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
      for (const s of sessionsStore.values()) {
        if (s.userId === user.id) {
          s.revoked = true;
          markSessionDirty(s);
        }
      }
      user.failedMpinAttempts = 0;
    }
    markUserDirty(user);
    flushIfLocalJournal();
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'mpin_failed',
      targetSummary: forceLogout ? 'MPIN lockout triggered session revoke' : 'Invalid MPIN',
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

export function decidePartnerApplicant(
  admin: ServerUser,
  userId: string,
  decision: 'approve' | 'reject'
) {
  const target = usersStore.get(userId);
  if (!target || !target.partnerDetails) {
    return { ok: false as const, status: 404, error: 'Partner applicant not found.' };
  }
  const newRole: AccountRole = decision === 'approve' ? 'partner' : 'customer';
  target.role = newRole;
  target.partnerDetails.status = decision === 'approve' ? 'approved' : 'rejected';
  target.partnerDetails.reviewedAt = new Date().toISOString();
  markUserDirty(target);
  flushIfLocalJournal();

  pushNotification({
    recipientScope: `user:${target.id}`,
    kind: 'partner',
    title: decision === 'approve' ? 'Partner account approved' : 'Partner application update',
    message:
      decision === 'approve'
        ? 'Your Partner Desk access is now active.'
        : 'Your partner application was not approved at this time.',
    targetScreen: decision === 'approve' ? 'partner' : 'profile',
  });
  logAudit({
    actorId: admin.id,
    actorLabel: admin.fullName,
    actorRole: 'admin',
    action: decision === 'approve' ? 'partner_approved' : 'partner_rejected',
    targetSummary: `${target.partnerDetails.businessName} (${decision})`,
    outcome: 'success',
  });
  return { ok: true as const, partner: serializeUser(target) };
}

// ---- Workstream G: Secure Customer Password Recovery (No enumeration, hashed single-use expiring tokens) ----

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes
let lastTestResetToken: { email: string; token: string } | null = null;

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

export function isPasswordResetEmailConfigured(): boolean {
  return isTransactionalEmailConfigured();
}

const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000; // 1 request per minute per email address (non-enumerating)
const resetCooldownByEmailHash = new Map<string, number>();

export function resetPasswordResetCooldownsForTest(): void {
  resetCooldownByEmailHash.clear();
}

export async function requestPasswordReset(emailRaw: string) {
  const email = (emailRaw || '').trim().toLowerCase();
  const genericMessage =
    'If an eligible account matches that email address, password reset instructions will be sent.';
  const recoveryGuidance =
    'Accounts created with Google Sign-In do not have an AVELON password—continue with Google. Firebase email/password accounts may also use the standard Firebase reset email.';
  const providerConfigured = isPasswordResetEmailConfigured();
  const defaultStatus = providerConfigured ? 'sent' : 'provider_unavailable';

  if (!isValidEmail(email)) {
    return {
      ok: true as const,
      message: genericMessage,
      deliveryStatus: defaultStatus,
      recoveryGuidance,
    };
  }

  // Fail closed & non-enumerating: check provider availability BEFORE user lookup so unknown/known emails return identically
  if (!providerConfigured) {
    return {
      ok: true as const,
      message:
        'Backend password reset email delivery is currently unavailable. Please use Google Sign-In or contact support if you need help accessing your account.',
      deliveryStatus: 'provider_unavailable' as const,
      recoveryGuidance,
    };
  }

  // Non-enumerating per-email cooldown to prevent reset-token flooding / email abuse
  const emailHash = sha256Hex(email);
  const nowMs = Date.now();
  const lastAt = resetCooldownByEmailHash.get(emailHash) || 0;
  if (nowMs - lastAt < PASSWORD_RESET_COOLDOWN_MS) {
    return {
      ok: true as const,
      message: genericMessage,
      deliveryStatus: defaultStatus,
      recoveryGuidance,
    };
  }
  resetCooldownByEmailHash.set(emailHash, nowMs);

  const userId = usersByEmailStore.get(email);
  const user = userId ? usersStore.get(userId) : undefined;
  if (!user || !user.passwordHash) {
    // Non-enumerating: identical response even when email does not exist or uses Google/Firebase OAuth only
    return {
      ok: true as const,
      message: genericMessage,
      deliveryStatus: defaultStatus,
      recoveryGuidance,
    };
  }

  if (user.status === 'deletion_requested' || isUserDeletionRestricted(user.id)) {
    // Never let password reset bypass deletion_requested state
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'password_reset_failed',
      targetSummary: 'Ignored password reset for deletion_requested account',
      outcome: 'blocked',
    });
    return {
      ok: true as const,
      message: genericMessage,
      deliveryStatus: defaultStatus,
      recoveryGuidance,
    };
  }

  // Revoke any prior active reset tokens for this user durably
  for (const rec of passwordResetTokensStore.values()) {
    if (rec.userId === user.id && !rec.usedAtMs && !rec.revokedAtMs) {
      rec.revokedAtMs = nowMs;
      rec.status = 'revoked';
      markPasswordResetTokenDirty(rec);
    }
  }

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const recordId = `PWR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const tokenRecord: PasswordResetTokenRecord = {
    id: recordId,
    tokenHash,
    userId: user.id,
    email: user.email,
    status: 'active',
    createdAtMs: nowMs,
    expiresAtMs: nowMs + PASSWORD_RESET_TTL_MS,
  };
  passwordResetTokensStore.set(tokenHash, tokenRecord);
  markPasswordResetTokenDirty(tokenRecord);

  // Dispatch email via real provider adapter; never log raw token or reset URL
  const sendResult = await sendPasswordResetEmail({
    to: user.email,
    resetLink: buildPasswordResetLink(rawToken),
    expiresInMinutes: Math.round(PASSWORD_RESET_TTL_MS / 60_000),
  });

  if (sendResult.status !== 'sent') {
    // Revoke token immediately if outbound delivery failed or provider was unavailable
    tokenRecord.revokedAtMs = Date.now();
    tokenRecord.status = 'revoked';
    markPasswordResetTokenDirty(tokenRecord);
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'password_reset_failed',
      targetSummary: `Reset email delivery failed (${recordId}, status=${sendResult.status})`,
      outcome: 'warning',
    });
    return {
      ok: true as const,
      message:
        sendResult.status === 'provider_unavailable'
          ? 'Backend password reset email delivery is currently unavailable.'
          : 'We could not deliver the password reset email right now. Please try again later.',
      deliveryStatus: sendResult.status,
      recoveryGuidance,
    };
  }

  if (process.env.NODE_ENV === 'test' || process.env.AVELON_TEST_MODE === '1') {
    lastTestResetToken = { email: user.email, token: rawToken };
  }

  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'password_reset_requested',
    targetSummary: `Reset email accepted by provider (${recordId})`,
    outcome: 'success',
  });

  return {
    ok: true as const,
    message: genericMessage,
    deliveryStatus: 'sent' as const,
    recoveryGuidance,
  };
}

export function confirmPasswordReset(rawToken: string, newPassword: string) {
  const token = (rawToken || '').trim();
  const pw = newPassword || '';
  if (token.length < 20) {
    return { ok: false as const, status: 400, error: 'Invalid or expired password reset link.' };
  }
  if (pw.length < 8) {
    return { ok: false as const, status: 400, error: 'New password must be at least 8 characters.' };
  }
  const tokenHash = sha256Hex(token);
  const rec = passwordResetTokensStore.get(tokenHash);
  const nowMs = Date.now();
  if (
    !rec ||
    rec.status === 'used' ||
    rec.status === 'revoked' ||
    rec.usedAtMs ||
    rec.revokedAtMs ||
    nowMs > rec.expiresAtMs
  ) {
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Password Reset',
      actorRole: 'anonymous',
      action: 'password_reset_failed',
      targetSummary: 'Rejected invalid, expired, revoked, or reused reset token',
      outcome: 'blocked',
    });
    return { ok: false as const, status: 400, error: 'Invalid or expired password reset link.' };
  }

  const user = usersStore.get(rec.userId);
  if (!user || user.email.trim().toLowerCase() !== rec.email.trim().toLowerCase()) {
    rec.revokedAtMs = nowMs;
    rec.status = 'revoked';
    markPasswordResetTokenDirty(rec);
    return { ok: false as const, status: 400, error: 'Invalid or expired password reset link.' };
  }
  if (user.status === 'deletion_requested' || isUserDeletionRestricted(user.id)) {
    rec.revokedAtMs = nowMs;
    rec.status = 'revoked';
    markPasswordResetTokenDirty(rec);
    logAudit({
      actorId: user.id,
      actorLabel: user.fullName,
      actorRole: user.role,
      action: 'password_reset_failed',
      targetSummary: 'Blocked reset confirmation on deletion_requested account',
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 403,
      error: 'Account deletion is pending. Cancel deletion before resetting your password.',
    };
  }

  rec.usedAtMs = nowMs;
  rec.status = 'used';
  markPasswordResetTokenDirty(rec);
  user.passwordHash = hashSecret(pw);
  user.failedPasswordAttempts = 0;
  user.lockedUntil = 0;
  if (user.status === 'locked') user.status = 'active';
  revokeAllSessionsForUser(user.id);
  markUserDirty(user);
  flushIfLocalJournal();

  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'password_reset_completed',
    targetSummary: 'Password reset completed and prior sessions revoked',
    outcome: 'success',
  });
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
