import type { Response } from 'express';
import {
  clearScopedSessionCookies,
  findActiveSession,
  isSameOriginMutation,
  revokeFirebaseRefreshTokensIfSupported,
  roleToScope,
  setScopedSessionCookie,
  verifyFirebaseIdToken,
} from '../middleware/auth.js';
import {
  flushOperationalStateAsync,
  logAudit,
  markSessionDirty,
  markUserDirty,
  revokeAllSessionsForUser,
  sessionsStore,
  usersStore,
} from '../repositories/store.js';
import {
  applyAsPartner,
  buildDeletionRetentionMap,
  cancelDeletionWithPassword,
  claimFirstRunAdmin,
  confirmPasswordReset,
  exportUserPrivacyData,
  getAdminSetupStatus,
  loginAdminWithPasscode,
  loginWithPassword,
  registerCustomer,
  requestPasswordReset,
  serializeUser,
  setupUserMpin,
  verifyUserMpin,
} from '../services/authService.js';
import type { AuthedRequest, SessionScope } from '../types/index.js';

export function handleAdminStatus(_req: AuthedRequest, res: Response) {
  return res.json(getAdminSetupStatus());
}

export async function handleAdminClaim(req: AuthedRequest, res: Response) {
  const result = claimFirstRunAdmin(req.body || {}, req);
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.status(201).json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleAdminPasscodeLogin(req: AuthedRequest, res: Response) {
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
  const result = registerCustomer(req.body || {}, req);
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.status(201).json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handlePartnerApply(req: AuthedRequest, res: Response) {
  const result = applyAsPartner(req.body || {}, req);
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.status(201).json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleLogin(req: AuthedRequest, res: Response) {
  const result = loginWithPassword(
    String(req.body?.email || ''),
    String(req.body?.password || ''),
    req
  );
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

export async function handleLogout(req: AuthedRequest, res: Response) {
  const active = findActiveSession(req);
  if (active && active.viaCookie && !isSameOriginMutation(req)) {
    return res.status(403).json({ error: 'Cross-origin logout blocked.' });
  }
  let scope: SessionScope | undefined;
  if (active) {
    active.session.revoked = true;
    markSessionDirty(active.session);
    scope = roleToScope(active.user.role);
    await flushOperationalStateAsync();
  }
  clearScopedSessionCookies(res, req, scope);
  return res.json({ ok: true });
}

export function handleMe(req: AuthedRequest, res: Response) {
  return res.json({ user: serializeUser(req.user!) });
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

export function handleListSessions(req: AuthedRequest, res: Response) {
  const sessions = Array.from(sessionsStore.values())
    .filter((s) => s.userId === req.user!.id && !s.revoked)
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
  const s = sessionsStore.get(sessionId);
  if (!s || s.userId !== req.user!.id) {
    return res.status(404).json({ error: 'Session not found.' });
  }
  s.revoked = true;
  markSessionDirty(s);
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'session_revoked',
    targetSummary: `Session ${sessionId} revoked`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ ok: true, revokedCurrent: s.id === req.session?.id });
}

export async function handleRevokeOtherSessions(req: AuthedRequest, res: Response) {
  let count = 0;
  for (const s of sessionsStore.values()) {
    if (s.userId === req.user!.id && s.id !== req.session?.id && !s.revoked) {
      s.revoked = true;
      markSessionDirty(s);
      count += 1;
    }
  }
  if (count > 0) await flushOperationalStateAsync();
  return res.json({ ok: true, revokedCount: count });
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
  req.user!.status = 'deletion_requested';
  req.user!.consent.deletionRequestedAt = nowIso;
  req.user!.consent.deletionReason = reason;
  req.user!.consent.deletionState = 'pending_retention';
  req.user!.consent.deletionRetentionDays = 30;
  markUserDirty(req.user!);

  const revokedSessions = revokeAllSessionsForUser(req.user!.id);
  const firebaseRevocation = await revokeFirebaseRefreshTokensIfSupported(req.user!.id);
  const dataRetentionSummary = buildDeletionRetentionMap(req.user!.id);

  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'deletion_requested',
    targetSummary: `DPDP deletion requested; ${revokedSessions} session(s) revoked; irreversible purge disabled`,
    outcome: 'warning',
  });
  await flushOperationalStateAsync();
  clearScopedSessionCookies(res, req, roleToScope(req.user!.role));
  return res.json({
    user: serializeUser(req.user!),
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
    const target = usersStore.get(verified.uid);
    if (!target || target.status !== 'deletion_requested') {
      return res.status(409).json({ error: 'No pending deletion request found for this account.' });
    }
    target.status = 'active';
    target.consent.deletionState = 'none';
    target.consent.deletionCancelledAt = new Date().toISOString();
    markUserDirty(target);
    logAudit({
      actorId: target.id,
      actorLabel: target.fullName,
      actorRole: target.role,
      action: 'deletion_cancelled',
      targetSummary: 'DPDP account deletion cancelled via verified Firebase identity',
      outcome: 'success',
    });
    await flushOperationalStateAsync();
    return res.json({ user: serializeUser(target) });
  }

  const email = String(req.body?.email || '').trim();
  const password = String(req.body?.password || '');
  if (!email || !password) {
    return res.status(401).json({
      error: 'Please re-verify your email and password to cancel the pending deletion request.',
    });
  }
  const result = cancelDeletionWithPassword(email, password, req);
  await flushOperationalStateAsync();
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  setScopedSessionCookie(res, req, result.user.role, result.rawToken);
  return res.json({ user: serializeUser(result.user), token: result.rawToken });
}

export async function handleForgotPassword(req: AuthedRequest, res: Response) {
  const result = requestPasswordReset(String(req.body?.email || ''));
  await flushOperationalStateAsync();
  return res.status(200).json(result);
}

export async function handleResetPassword(req: AuthedRequest, res: Response) {
  const result = confirmPasswordReset(
    String(req.body?.token || ''),
    String(req.body?.newPassword || req.body?.password || '')
  );
  await flushOperationalStateAsync();
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  return res.json({
    ok: true,
    message: 'Password updated successfully. Please sign in with your new password.',
  });
}
