import type { Response } from 'express';
import {
  clearScopedSessionCookies,
  findActiveSessionAuthoritative,
  isSameOriginMutation,
  revokeFirebaseRefreshTokensIfSupported,
  roleToScope,
  setScopedSessionCookie,
  verifyFirebaseIdToken,
} from '../middleware/auth.js';
import {
  accountRestrictionsStore,
  assertLocalJournalReadyForAuth,
  deleteAccountRestrictionDirty,
  flushOperationalStateAsync,
  getUserAuthSecurityVersion,
  listActiveSessionsForUserAuthoritative,
  logAudit,
  markAccountRestrictionDirty,
  markUserDirty,
  persistSessionRevocationAuthoritative,
  resolveAuthoritativeUserRecord,
  revokeAllSessionsForUser,
  sessionsStore,
  usersByEmailStore,
  usersStore,
} from '../repositories/store.js';
import { getPublicSupportConfig } from '../config/env.js';
import {
  applyAsPartner,
  applyCustomerProfileUpdate,
  buildDeletionRetentionMap,
  cancelDeletionWithPasswordAuthoritative,
  claimFirstRunAdmin,
  confirmPasswordReset,
  exportUserPrivacyData,
  getAdminSetupStatus,
  loginAdminWithPasscode,
  loginWithPasswordAuthoritative,
  registerCustomer,
  requestPasswordReset,
  revokeAllSessionsAndBumpSecurityVersionGlobal,
  serializeUser,
  setupUserMpin,
  verifyUserMpin,
} from '../services/authService.js';
import type { AuthedRequest, SessionScope } from '../types/index.js';

export function handleAdminStatus(_req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  return res.json(getAdminSetupStatus());
}

export async function handleAdminClaim(req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  const result = claimFirstRunAdmin(req.body || {}, req);
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.status(201).json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleAdminPasscodeLogin(req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  const result = loginAdminWithPasscode(String(req.body?.passcode || ''), req);
  await flushOperationalStateAsync();
  if (!result.ok) {
    return res.status(result.status).json({
      error: result.error,
      attemptsRemaining: result.attemptsRemaining,
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleRegister(req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  const result = registerCustomer(req.body || {}, req);
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.status(201).json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handlePartnerApply(req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  const result = applyAsPartner(req.body || {}, req);
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.status(201).json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleLogin(req: AuthedRequest, res: Response) {
  const result = await loginWithPasswordAuthoritative(
    String(req.body?.email || ''),
    String(req.body?.password || ''),
    req
  );
  if (!result.ok) {
    if (result.status !== 503) {
      try {
        await flushOperationalStateAsync();
      } catch {
        // Preserve explicit auth error status
      }
    }
    return res.status(result.status).json({
      error: result.error,
      attemptsRemaining: 'attemptsRemaining' in result ? result.attemptsRemaining : undefined,
      retryAfterSeconds: 'retryAfterSeconds' in result ? result.retryAfterSeconds : undefined,
    });
  }
  await flushOperationalStateAsync();
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleLogout(req: AuthedRequest, res: Response) {
  const lookup = await findActiveSessionAuthoritative(req);
  if (!lookup.ok) {
    return res.status(lookup.status).json({ error: lookup.error });
  }
  const active = lookup.active;
  if (active && active.viaCookie && !isSameOriginMutation(req)) {
    return res.status(403).json({ error: 'Cross-origin logout blocked.' });
  }
  let scope: SessionScope | undefined;
  if (active) {
    const rev = await persistSessionRevocationAuthoritative(
      active.session.id,
      active.user.id,
      'logout'
    );
    if (!rev.ok) {
      return res.status(503).json({ error: rev.error });
    }
    scope = roleToScope(active.user.role);
    if (rev.status === 'revoked') {
      logAudit({
        actorId: active.user.id,
        actorLabel: active.user.fullName,
        actorRole: active.user.role,
        action: 'logout',
        targetSummary: `Session ${active.session.id} logged out durably`,
        outcome: 'success',
      });
      try {
        await flushOperationalStateAsync();
      } catch {
        // Session revocation already committed durably; do not leak secondary audit flush failure
      }
    }
  }
  clearScopedSessionCookies(res, req, scope);
  return res.json({ ok: true });
}

export function handleMe(req: AuthedRequest, res: Response) {
  return res.json({ user: serializeUser(req.user!) });
}

export function handleGetProfile(req: AuthedRequest, res: Response) {
  return res.json({ user: serializeUser(req.user!) });
}

export async function handleUpdateProfile(req: AuthedRequest, res: Response) {
  const uid = req.user!.id;
  const authoritative = await resolveAuthoritativeUserRecord(uid);
  if (!authoritative.ok) {
    return res.status(503).json({ error: authoritative.error });
  }
  const hadUserInMemory = usersStore.has(uid);
  const prevInMemorySnapshot = hadUserInMemory ? structuredClone(usersStore.get(uid)!) : null;
  const baseUser = authoritative.user
    ? structuredClone(authoritative.user)
    : { ...req.user!, consent: { ...req.user!.consent } };
  usersStore.set(uid, baseUser);

  const result = applyCustomerProfileUpdate(baseUser, req.body);
  if (!result.ok) {
    // Restore previous in-memory snapshot if validation failed and we materialized a transient copy
    if (hadUserInMemory && prevInMemorySnapshot) {
      usersStore.set(uid, prevInMemorySnapshot);
    } else if (!hadUserInMemory) {
      usersStore.delete(uid);
    }
    return res.status(result.status).json({ error: result.error });
  }
  try {
    await flushOperationalStateAsync();
  } catch {
    if (hadUserInMemory && prevInMemorySnapshot) {
      usersStore.set(uid, prevInMemorySnapshot);
    } else {
      usersStore.delete(uid);
    }
    return res.status(503).json({
      error: 'Unable to save profile changes right now. Please try again.',
    });
  }
  return res.json({
    ok: true,
    user: serializeUser(result.user),
    updatedFields: result.updatedFields,
  });
}

export function handlePublicSupportConfig(_req: AuthedRequest, res: Response) {
  return res.json(getPublicSupportConfig());
}

export async function handleMpinSetup(req: AuthedRequest, res: Response) {
  const result = setupUserMpin(
    req.user!,
    String(req.body?.mpin || '').trim(),
    typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : undefined,
    typeof req.body?.currentMpin === 'string' ? req.body.currentMpin : undefined
  );
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ user: serializeUser(req.user!) });
}

export async function handleMpinVerify(req: AuthedRequest, res: Response) {
  const result = verifyUserMpin(req.user!, String(req.body?.mpin || '').trim());
  await flushOperationalStateAsync();
  if (!result.ok) {
    if (result.forceLogout) {
      clearScopedSessionCookies(res, req, roleToScope(req.user!.role));
    }
    return res.status(result.status).json({
      error: result.error,
      attemptsRemaining: result.attemptsRemaining,
      forceLogout: result.forceLogout,
    });
  }
  return res.json({ ok: true, unlocked: true, user: serializeUser(req.user!) });
}

export async function handleListSessions(req: AuthedRequest, res: Response) {
  const loaded = await listActiveSessionsForUserAuthoritative(req.user!.id);
  if (!loaded.ok) {
    return res.status(503).json({ error: loaded.error });
  }
  const currentSecVer = getUserAuthSecurityVersion(req.user);
  const sessions = loaded.sessions
    .filter((s) => (typeof s.securityVersion === 'number' ? s.securityVersion : 0) === currentSecVer)
    .map((s) => ({
      id: s.id,
      deviceLabel: s.deviceLabel,
      regionLabel: s.regionLabel,
      createdAt: s.createdAt,
      lastActiveAt: s.lastActiveAt,
      isCurrent: s.id === req.session?.id,
    }));
  return res.json({ sessions });
}

export async function handleRevokeSession(req: AuthedRequest, res: Response) {
  const sessionId = String(req.params.id || '');
  const rev = await persistSessionRevocationAuthoritative(
    sessionId,
    req.user!.id,
    'session_revoked'
  );
  if (!rev.ok) {
    return res.status(503).json({ error: rev.error });
  }
  if (rev.status === 'not_found' || rev.status === 'forbidden') {
    return res.status(404).json({ error: 'Session not found.' });
  }
  if (rev.status === 'revoked') {
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'session_revoked',
      targetSummary: `Session ${sessionId} revoked durably`,
      outcome: 'success',
    });
    try {
      await flushOperationalStateAsync();
    } catch {
      // Primary session revocation already committed durably
    }
  }
  return res.json({ ok: true, revokedCurrent: sessionId === req.session?.id });
}

export async function handleRevokeOtherSessions(req: AuthedRequest, res: Response) {
  const loaded = await listActiveSessionsForUserAuthoritative(req.user!.id);
  if (!loaded.ok) {
    return res.status(503).json({ error: loaded.error });
  }
  let count = 0;
  for (const s of loaded.sessions) {
    if (s.id === req.session?.id) continue;
    const rev = await persistSessionRevocationAuthoritative(s.id, req.user!.id, 'revoke_others');
    if (!rev.ok) {
      return res.status(503).json({ error: rev.error });
    }
    if (rev.status === 'revoked') count += 1;
  }
  if (count > 0) {
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'session_revoked',
      targetSummary: `Revoked ${count} other active session(s)`,
      outcome: 'success',
    });
    try {
      await flushOperationalStateAsync();
    } catch {
      // Revocations already committed durably
    }
  }
  return res.json({ ok: true, revokedCount: count });
}

export async function handleAdminForceLogout(req: AuthedRequest, res: Response) {
  const targetUserId = String(req.params.userId || '').trim();
  if (!targetUserId) {
    return res.status(400).json({ error: 'Target userId is required.' });
  }
  const disable = Boolean(req.body?.disable);
  if (disable && targetUserId === req.user!.id) {
    return res.status(400).json({ error: 'Administrators cannot disable their own active account.' });
  }
  const result = await revokeAllSessionsAndBumpSecurityVersionGlobal({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    targetUserId,
    reason: disable ? 'account_disabled' : 'admin_forced_logout',
    auditAction: disable ? 'account_disabled' : 'admin_forced_logout',
    ...(disable ? { setStatus: 'disabled' as const } : {}),
  });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  return res.json({
    ok: true,
    targetUserId,
    revokedSessions: result.revokedSessions,
    securityVersionAdvanced: true,
    accountDisabled: disable,
  });
}

export async function handlePrivacyExport(req: AuthedRequest, res: Response) {
  const data = exportUserPrivacyData(req.user!);
  await flushOperationalStateAsync();
  return res.json(data);
}

export async function handlePrivacyDeleteRequest(req: AuthedRequest, res: Response) {
  if (req.user!.role === 'admin') {
    return res.status(403).json({
      error: 'Administrator accounts cannot be self-deleted via the customer privacy endpoint.',
    });
  }
  const reason = String(req.body?.reason || 'User requested DPDP deletion').slice(0, 300);
  const nowIso = new Date().toISOString();
  const uid = req.user!.id;

  // Snapshot prior in-memory state so a persistence failure rolls back completely (fail closed, no phantom state)
  const hadUser = usersStore.has(uid);
  const prevUserSnapshot = hadUser ? structuredClone(usersStore.get(uid)!) : null;
  const emailKey = (req.user!.email || '').trim().toLowerCase();
  const hadEmailMapping = emailKey ? usersByEmailStore.has(emailKey) : false;
  const prevEmailMapping = emailKey ? usersByEmailStore.get(emailKey) : undefined;
  const hadRestriction = accountRestrictionsStore.has(uid);
  const prevRestrictionSnapshot = hadRestriction
    ? structuredClone(accountRestrictionsStore.get(uid)!)
    : null;
  const prevSessionRevoked = new Map<string, boolean>();
  for (const s of sessionsStore.values()) {
    if (s.userId === uid) prevSessionRevoked.set(s.id, s.revoked);
  }

  // Ensure Firebase-only synthesized users are materialized into authoritative usersStore before mutation
  const nowMs = Date.now();
  const targetUser: typeof req.user = prevUserSnapshot
    ? usersStore.get(uid)!
    : { ...req.user!, consent: { ...req.user!.consent } };
  const nextSecVer = getUserAuthSecurityVersion(targetUser) + 1;
  targetUser.status = 'deletion_requested';
  targetUser.authSecurityVersion = nextSecVer;
  targetUser.authRevokedBeforeMs = Math.max(targetUser.authRevokedBeforeMs || 0, nowMs);
  targetUser.consent = {
    ...targetUser.consent,
    deletionRequestedAt: nowIso,
    deletionReason: reason,
    deletionState: 'pending_retention',
    deletionRetentionDays: 30,
  };
  usersStore.set(uid, targetUser);
  if (emailKey) {
    usersByEmailStore.set(emailKey, uid);
  }
  markUserDirty(targetUser);

  const restriction = {
    uid,
    ...(emailKey ? { email: emailKey } : {}),
    status: 'deletion_requested' as const,
    requestedAtIso: nowIso,
    reason,
    lifecycleState: 'pending_retention' as const,
    retentionDays: 30,
  };
  accountRestrictionsStore.set(uid, restriction);
  markAccountRestrictionDirty(restriction);

  const revokedSessions = revokeAllSessionsForUser(uid, 'deletion_requested');
  const dataRetentionSummary = buildDeletionRetentionMap(uid);

  logAudit({
    actorId: uid,
    actorLabel: targetUser.fullName,
    actorRole: targetUser.role,
    action: 'deletion_requested',
    targetSummary: `DPDP deletion requested; authSecurityVersion=${nextSecVer}; ${revokedSessions} session(s) revoked; irreversible purge disabled`,
    outcome: 'warning',
  });

  try {
    await flushOperationalStateAsync();
  } catch (err) {
    // Rollback in-memory mutations so caller never sees partial success
    if (hadUser && prevUserSnapshot) {
      usersStore.set(uid, prevUserSnapshot);
    } else {
      usersStore.delete(uid);
    }
    if (emailKey) {
      if (hadEmailMapping && prevEmailMapping !== undefined) {
        usersByEmailStore.set(emailKey, prevEmailMapping);
      } else if (!hadEmailMapping) {
        usersByEmailStore.delete(emailKey);
      }
    }
    if (hadRestriction && prevRestrictionSnapshot) {
      accountRestrictionsStore.set(uid, prevRestrictionSnapshot);
    } else {
      accountRestrictionsStore.delete(uid);
    }
    for (const [sid, wasRevoked] of prevSessionRevoked.entries()) {
      const s = sessionsStore.get(sid);
      if (s) s.revoked = wasRevoked;
    }
    return res.status(503).json({
      error: 'Unable to persist account deletion restriction right now. Please try again.',
    });
  }

  // Best-effort upstream refresh-token revocation (not relied on exclusively; server restriction is authoritative)
  const firebaseRevocation = await revokeFirebaseRefreshTokensIfSupported(uid);
  clearScopedSessionCookies(res, req, roleToScope(targetUser.role));
  return res.json({
    user: serializeUser(targetUser),
    revokedSessions,
    firebaseRevocation,
    lifecycleState: 'pending_retention',
    irreversiblePurgeEnabled: false,
    dataRetentionSummary,
  });
}

export async function handlePrivacyCancelDeletion(req: AuthedRequest, res: Response) {
  // Never rely on a revoked session cookie/bearer token; require fresh identity verification.
  const authHeader = String(req.headers.authorization || '').trim();
  const authType = String(req.headers['x-avelon-auth-type'] || '').trim().toLowerCase();
  if (authHeader.startsWith('Bearer ') && authType === 'firebase') {
    const token = authHeader.slice('Bearer '.length).trim();
    const verified = await verifyFirebaseIdToken(token);
    if (!verified) {
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
    const authoritative = await resolveAuthoritativeUserRecord(verified.uid);
    if (!authoritative.ok) {
      return res.status(503).json({ error: authoritative.error });
    }
    const existingRestriction = authoritative.restriction;
    const target = authoritative.user;
    if (
      !target ||
      (target.status !== 'deletion_requested' &&
        existingRestriction?.status !== 'deletion_requested')
    ) {
      return res.status(409).json({ error: 'No pending deletion request found for this account.' });
    }

    const prevUserSnapshot = structuredClone(target);
    const prevRestrictionSnapshot = existingRestriction
      ? structuredClone(existingRestriction)
      : null;
    const cancelledIso = new Date().toISOString();

    target.status = 'active';
    target.consent = {
      ...target.consent,
      deletionState: 'none',
      deletionCancelledAt: cancelledIso,
    };
    usersStore.set(target.id, target);
    markUserDirty(target);
    accountRestrictionsStore.delete(target.id);
    deleteAccountRestrictionDirty(target.id);

    logAudit({
      actorId: target.id,
      actorLabel: target.fullName,
      actorRole: target.role,
      action: 'deletion_cancelled',
      targetSummary: 'DPDP account deletion cancelled via verified Firebase identity',
      outcome: 'success',
    });

    try {
      await flushOperationalStateAsync();
    } catch {
      usersStore.set(target.id, prevUserSnapshot);
      if (prevRestrictionSnapshot) {
        accountRestrictionsStore.set(target.id, prevRestrictionSnapshot);
      }
      return res.status(503).json({
        error: 'Unable to persist account restoration right now. Please try again.',
      });
    }
    return res.json({ user: serializeUser(target) });
  }

  const email = String(req.body?.email || '').trim();
  const password = String(req.body?.password || '');
  if (!email || !password) {
    return res.status(401).json({
      error: 'Please re-verify your email and password to cancel the pending deletion request.',
    });
  }
  const result = await cancelDeletionWithPasswordAuthoritative(email, password, req);
  if (!result.ok) {
    if (result.status !== 503) {
      await flushOperationalStateAsync();
    }
    return res.status(result.status).json({ error: result.error });
  }
  try {
    await flushOperationalStateAsync();
  } catch {
    return res.status(503).json({
      error: 'Unable to persist account restoration right now. Please try again.',
    });
  }
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleForgotPassword(req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  const result = await requestPasswordReset(String(req.body?.email || ''));
  try {
    await flushOperationalStateAsync();
  } catch {
    // Do not expose internal persistence failure status on the public password-reset endpoint
  }
  return res.status(200).json(result);
}

export async function handleResetPassword(req: AuthedRequest, res: Response) {
  const journalCheck = assertLocalJournalReadyForAuth();
  if (!journalCheck.ok) return res.status(503).json({ error: journalCheck.error });
  const result = await confirmPasswordReset(
    String(req.body?.token || ''),
    String(req.body?.newPassword || req.body?.password || '')
  );
  if (!result.ok) {
    if (result.status !== 503) {
      try {
        await flushOperationalStateAsync();
      } catch {
        // Preserve explicit error status returned by confirmPasswordReset
      }
    }
    return res.status(result.status).json({ error: result.error });
  }
  try {
    await flushOperationalStateAsync();
  } catch {
    // Core reset transaction already committed atomically; secondary audit/overflow cleanup logged by store
  }
  return res.json({
    ok: true,
    message: 'Password updated successfully. Please sign in with your new password.',
  });
}
