import crypto from 'crypto';
import type { Request } from 'express';
import {
  LOCKOUT_WINDOW_MS,
  MAX_FAILED_MPIN_ATTEMPTS,
  MAX_FAILED_PASSWORD_ATTEMPTS,
  getAdminPasscodeEnv,
} from '../config/env.js';
import {
  applicationsStore,
  logAudit,
  pushNotification,
  runtimeState,
  sessionsStore,
  ticketsStore,
  usersByEmailStore,
  usersStore,
} from '../repositories/store.js';
import type {
  AccountRole,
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
  const claimed = Boolean(runtimeState.claimedAdminPasskeyHash);
  return {
    adminExists: envConfigured || claimed || countActiveAdmins() > 0,
    envConfigured,
    claimed,
    claimRequired: !envConfigured && !claimed,
  };
}

export function claimFirstRunAdmin(input: {
  fullName: string;
  passcode: string;
  confirmPasscode: string;
  consentAccepted: boolean;
}, req: Request) {
  if (getAdminPasscodeEnv()) {
    return {
      ok: false as const,
      status: 403,
      error: 'Admin access is managed by server secret ADMIN_PASSCODE.',
    };
  }
  if (runtimeState.claimedAdminPasskeyHash) {
    return {
      ok: false as const,
      status: 403,
      error: 'First-run admin claim is already locked.',
    };
  }
  const fullName = (input.fullName || 'Primary Admin').trim().slice(0, 80);
  const passcode = (input.passcode || '').trim();
  const confirmPasscode = (input.confirmPasscode || '').trim();
  if (!input.consentAccepted) {
    return { ok: false as const, status: 400, error: 'Please accept the admin security policy.' };
  }
  if (passcode.length < 8) {
    return {
      ok: false as const,
      status: 400,
      error: 'Admin passkey must be at least 8 characters.',
    };
  }
  if (confirmPasscode && passcode !== confirmPasscode) {
    return { ok: false as const, status: 400, error: 'Passkeys do not match.' };
  }

  runtimeState.claimedAdminPasskeyHash = hashSecret(passcode);
  runtimeState.claimedAdminAt = new Date().toISOString();
  runtimeState.claimedAdminByLabel = fullName;

  const adminId = 'ADMIN-PRIMARY';
  const nowIso = new Date().toISOString();
  const user: ServerUser = {
    id: adminId,
    fullName,
    email: 'admin@avelon.local',
    phoneMasked: '+91 •••••• 0000',
    role: 'admin',
    status: 'active',
    passwordHash: runtimeState.claimedAdminPasskeyHash,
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

  const { rawToken } = createSessionForUser(user, req);
  logAudit({
    actorId: adminId,
    actorLabel: fullName,
    actorRole: 'admin',
    action: 'admin_claimed',
    targetSummary: 'First-run admin passkey claimed and locked',
    outcome: 'success',
  });
  return { ok: true as const, user, rawToken };
}

export function loginAdminWithPasscode(passcodeRaw: string, req: Request) {
  const passcode = (passcodeRaw || '').trim();
  if (!passcode) {
    return { ok: false as const, status: 400, error: 'Please enter the admin passkey.' };
  }
  const envPass = getAdminPasscodeEnv();
  let matched = false;
  if (envPass) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPass);
    matched = a.length === b.length && crypto.timingSafeEqual(a, b);
  } else if (runtimeState.claimedAdminPasskeyHash) {
    matched = verifySecret(passcode, runtimeState.claimedAdminPasskeyHash);
  } else {
    return {
      ok: false as const,
      status: 409,
      error: 'No admin passkey is configured yet. Complete first-run setup or set ADMIN_PASSCODE.',
    };
  }

  if (!matched) {
    logAudit({
      actorId: 'anonymous',
      actorLabel: 'Admin Gate',
      actorRole: 'anonymous',
      action: 'login_failed',
      targetSummary: 'Invalid admin passkey attempt',
      outcome: 'blocked',
    });
    return { ok: false as const, status: 401, error: 'Invalid admin passkey.' };
  }

  const adminId = 'ADMIN-PRIMARY';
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

export function registerCustomer(input: {
  fullName: string;
  email: string;
  phone: string;
  password: string;
  consentAccepted: boolean;
}, req: Request) {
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
    role: 'customer', // Never allow public registration to elevate role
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

export function applyAsPartner(input: {
  fullName: string;
  email: string;
  phone: string;
  password: string;
  businessName: string;
  specialty: 'CA Partner' | 'RTO Specialist' | 'Cyber Cafe Agent' | 'Insurance & Loan Partner';
  city: string;
  consentAccepted: boolean;
}, req: Request) {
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

  if (!user) {
    return {
      ok: false as const,
      status: 401,
      error: 'Invalid email or password.',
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
      logAudit({
        actorId: user.id,
        actorLabel: user.fullName,
        actorRole: user.role,
        action: 'lockout_triggered',
        targetSummary: 'Password lockout activated (15 min)',
        outcome: 'blocked',
      });
    } else {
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

export function setupUserMpin(user: ServerUser, mpin: string, currentPassword?: string) {
  if (!/^\d{4}$/.test(mpin)) {
    return { ok: false as const, status: 400, error: 'MPIN must be exactly 4 digits.' };
  }
  if (user.mpinHash && currentPassword !== undefined) {
    if (!verifySecret(currentPassword, user.passwordHash)) {
      return { ok: false as const, status: 401, error: 'Current password is incorrect.' };
    }
  }
  user.mpinHash = hashSecret(mpin);
  user.failedMpinAttempts = 0;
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
        if (s.userId === user.id) s.revoked = true;
      }
      user.failedMpinAttempts = 0;
    }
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
