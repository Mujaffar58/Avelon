import crypto from 'crypto';
import type { Response } from 'express';
import {
  TERMINAL_APPLICATION_STATUSES,
  canAccessApplicationThread,
  canEscalateApplication,
  canResubmitApplication,
  canUpdateApplicationStatus,
  isPartnerAssignedToApplication,
} from '../middleware/authorization.js';
import {
  applicationsStore,
  flushOperationalStateAsync,
  logAudit,
  markApplicationDirty,
  messagesStore,
  pushNotification,
  usersStore,
} from '../repositories/store.js';
import {
  postApplicationMessage,
  sanitizeForCustomer,
  sanitizeForTeam,
  submitApplication,
  syncApplicationsBatch,
} from '../services/applicationService.js';
import type { AuthedRequest, WorkflowStatus } from '../types/index.js';
import { displayDate, shortTimestamp } from '../utils/formatting.js';
import {
  VALID_WORKFLOW_STATUSES,
  sanitizeIncomingPanDetails,
} from '../validators/index.js';

function getActiveCaller(req: AuthedRequest) {
  if (req.caller) return req.caller;
  if (!req.user) return null;
  return {
    id: req.user.id,
    fullName: req.user.fullName,
    email: req.user.email,
    role: req.user.role,
    authSource: 'session' as const,
  };
}

export function handlePreviewApplications(req: AuthedRequest, res: Response) {
  const mine = Array.from(applicationsStore.values())
    .filter((a) => a.ownerId === req.user!.id)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(sanitizeForCustomer);
  return res.json({ applications: mine });
}

export async function handleSubmitApplication(req: AuthedRequest, res: Response) {
  const caller = getActiveCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'Authentication required to submit an application.' });
  }
  const result = submitApplication(caller, (req.body || {}) as Record<string, unknown>);
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  if (!result.duplicate) {
    await flushOperationalStateAsync();
  }
  return res.status(result.duplicate ? 200 : 201).json({
    application: result.application,
    duplicate: result.duplicate,
  });
}

export async function handleSyncApplications(req: AuthedRequest, res: Response) {
  const caller = getActiveCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'Authentication required to sync applications.' });
  }
  const apps = Array.isArray(req.body?.applications) ? req.body.applications : [];
  const result = syncApplicationsBatch(caller, apps);
  if (result.synced > 0) {
    await flushOperationalStateAsync();
  }
  const mine = Array.from(applicationsStore.values())
    .filter((a) => a.ownerId === caller.id)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(sanitizeForCustomer);
  return res.json({ ok: true, synced: result.synced, syncedCount: result.synced, applications: mine });
}

export async function handleMyApplications(req: AuthedRequest, res: Response) {
  const caller = getActiveCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  const mine = Array.from(applicationsStore.values())
    .filter((a) => a.ownerId === caller.id)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(sanitizeForCustomer);
  return res.json({ applications: mine });
}

export async function handleResubmitDocument(req: AuthedRequest, res: Response) {
  const appId = String(req.params.id || '');
  const app = applicationsStore.get(appId);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  const decision = canResubmitApplication(req.user!, app);
  if (!decision.allowed) {
    const status = app.ownerId !== req.user!.id && req.user!.role !== 'admin' ? 403 : 409;
    return res.status(status).json({ error: decision.reason || 'Not authorized to update this application.' });
  }

  const label = String(req.body?.label || 'Updated Document').slice(0, 120);
  const fileName = String(req.body?.fileName || 'reupload.pdf').slice(0, 160);
  app.documents.push({
    id: `DOC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    label,
    fileName,
    fileSizeBytes: Math.min(10_000_000, Math.max(0, Number(req.body?.fileSizeBytes || 0))),
    mimeType: String(req.body?.mimeType || 'application/pdf').slice(0, 80),
    verifiedLocal: true,
    uploadedAt: displayDate(),
    status: 'Replaced',
  });
  app.status = 'Under Review';
  app.updatedAt = displayDate();
  app.publicTimeline.push({
    id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    authorRole: req.user!.role === 'admin' ? 'admin' : 'customer',
    authorLabel: req.user!.fullName,
    statusTag: 'Under Review',
    message: `Customer re-uploaded ${label} (${fileName}).`,
    timestamp: shortTimestamp(),
  });
  markApplicationDirty(app);
  pushNotification({
    recipientScope: app.assignedPartnerUserId ? `user:${app.assignedPartnerUserId}` : 'role:admin',
    kind: 'status',
    title: `Document re-uploaded · ${app.id}`,
    message: `${label} submitted for review.`,
    targetScreen: app.assignedPartnerUserId ? 'partner' : 'admin',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'doc_reuploaded',
    targetSummary: `${app.id} · ${label}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForCustomer(app) });
}

export function handleAdminListApplications(_req: AuthedRequest, res: Response) {
  const all = Array.from(applicationsStore.values())
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(sanitizeForTeam);
  const approvedPartners = Array.from(usersStore.values())
    .filter((u) => u.role === 'partner')
    .map((u) => ({
      id: u.id,
      fullName: u.fullName,
      businessName: u.partnerDetails?.businessName || u.fullName,
      specialty: u.partnerDetails?.specialty || 'Cyber Cafe Agent',
    }));
  return res.json({ applications: all, approvedPartners });
}

export async function handleAdminAssignApplication(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (TERMINAL_APPLICATION_STATUSES.has(app.status)) {
    return res.status(409).json({ error: 'Closed applications cannot be reassigned.' });
  }

  const partnerUserId =
    typeof req.body?.partnerUserId === 'string' ? req.body.partnerUserId.trim() : '';
  const assignedTo = String(req.body?.assignedTo || '').trim().slice(0, 120);

  if (partnerUserId) {
    const partner = usersStore.get(partnerUserId);
    if (!partner || partner.role !== 'partner') {
      return res.status(400).json({ error: 'Selected user is not an approved partner.' });
    }
    app.assignedPartnerUserId = partner.id;
    app.assignedTo = assignedTo || partner.partnerDetails?.businessName || partner.fullName;
    app.payoutStatus = 'on_hold';
  } else {
    app.assignedPartnerUserId = undefined;
    app.assignedTo = assignedTo || 'Internal Ops';
    app.payoutStatus = 'not_applicable';
  }

  app.status = app.status === 'Submitted' ? 'Assigned' : app.status;
  app.updatedAt = displayDate();
  app.publicTimeline.push({
    id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    authorRole: 'admin',
    authorLabel: req.user!.fullName,
    statusTag: app.status,
    message: `Assigned to ${app.assignedTo}.`,
    timestamp: shortTimestamp(),
  });
  markApplicationDirty(app);
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: 'admin',
    action: 'app_assigned',
    targetSummary: `${app.id} -> ${app.assignedTo}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForTeam(app) });
}

export async function handleAdminVerifyManualPayment(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  const decision = typeof req.body?.decision === 'string' ? req.body.decision : '';
  const approved = decision === 'verify' || req.body?.verified === true;
  if (decision === 'reject') {
    app.paymentStatus = 'failed';
    app.updatedAt = displayDate();
    app.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: 'admin',
      authorLabel: req.user!.fullName,
      statusTag: app.status,
      message: 'Payment reference could not be verified. Please contact support.',
      timestamp: shortTimestamp(),
    });
    markApplicationDirty(app);
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'payment_failed',
      targetSummary: `${app.id} manual payment rejected`,
      outcome: 'warning',
    });
    await flushOperationalStateAsync();
    return res.json({ application: sanitizeForTeam(app) });
  }
  if (!approved) {
    return res.status(400).json({ error: 'Explicit admin confirmation required.' });
  }
  app.paymentStatus = 'verified';
  app.updatedAt = displayDate();
  app.publicTimeline.push({
    id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    authorRole: 'admin',
    authorLabel: req.user!.fullName,
    statusTag: app.status,
    message: 'Payment reference manually verified by administrator.',
    timestamp: shortTimestamp(),
  });
  markApplicationDirty(app);
  pushNotification({
    recipientScope: `user:${app.ownerId}`,
    kind: 'payment',
    title: `Payment verified · ${app.id}`,
    message: `Payment for ${app.serviceTitle} is confirmed.`,
    targetScreen: 'applications',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: 'admin',
    action: 'payment_verified',
    targetSummary: `${app.id} manually verified`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForTeam(app) });
}

export async function handleAdminPanDetails(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  const clean = sanitizeIncomingPanDetails(req.body?.panDetails);
  if (clean) app.panDetails = clean;
  if (typeof req.body?.panAckNumber === 'string') {
    app.panAckNumber = req.body.panAckNumber.trim().slice(0, 64);
  }
  if (typeof req.body?.adminRemarks === 'string') {
    app.adminRemarks = req.body.adminRemarks.trim().slice(0, 1000);
  }
  app.updatedAt = displayDate();
  markApplicationDirty(app);
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForTeam(app) });
}

export function createTeamStatusHandler(roleScope: 'admin' | 'partner') {
  return async (req: AuthedRequest, res: Response) => {
    const app = applicationsStore.get(String(req.params.id || ''));
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    const nextStatus = String(req.body?.status || '').trim() as WorkflowStatus;
    if (!VALID_WORKFLOW_STATUSES.has(nextStatus)) {
      return res.status(400).json({ error: 'Invalid workflow status.' });
    }
    if (roleScope === 'partner') {
      const check = canUpdateApplicationStatus(req.user!, app, nextStatus);
      if (!check.allowed) {
        const statusCode =
          TERMINAL_APPLICATION_STATUSES.has(app.status) &&
          isPartnerAssignedToApplication(req.user!, app)
            ? 409
            : 403;
        return res
          .status(statusCode)
          .json({ error: check.reason || 'Not authorized to update status.' });
      }
    }
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    app.status = nextStatus;
    app.updatedAt = displayDate();
    if (typeof req.body?.actionRequiredDocLabel === 'string') {
      app.actionRequiredDocLabel = req.body.actionRequiredDocLabel.trim().slice(0, 140);
    }
    if (
      app.assignedPartnerUserId &&
      app.payoutStatus !== 'settled' &&
      (nextStatus === 'Completed' ||
        nextStatus === 'PAN Allotted' ||
        nextStatus === 'Approved / Issued / Updated')
    ) {
      app.payoutStatus = 'pending';
    }
    app.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: roleScope,
      authorLabel: req.user!.fullName,
      statusTag: nextStatus,
      message: note || `Status updated to ${nextStatus}.`,
      timestamp: shortTimestamp(),
    });
    markApplicationDirty(app);
    pushNotification({
      recipientScope: `user:${app.ownerId}`,
      kind:
        nextStatus === 'Action Required' || nextStatus === 'Documents Required'
          ? 'action_required'
          : 'status',
      title: `${app.id} · ${nextStatus}`,
      message: note || `Your ${app.serviceTitle} request is now ${nextStatus}.`,
      targetScreen: 'applications',
    });
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'status_updated',
      targetSummary: `${app.id} -> ${nextStatus}`,
      outcome: 'success',
    });
    await flushOperationalStateAsync();
    return res.json({ application: sanitizeForTeam(app) });
  };
}

export function createTeamRemarkHandler(roleScope: 'admin' | 'partner') {
  return async (req: AuthedRequest, res: Response) => {
    const app = applicationsStore.get(String(req.params.id || ''));
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    if (roleScope === 'partner' && !isPartnerAssignedToApplication(req.user!, app)) {
      return res.status(403).json({ error: 'Not assigned to this application.' });
    }
    const message = String(req.body?.message || '').trim().slice(0, 800);
    if (!message) return res.status(400).json({ error: 'Remark cannot be empty.' });
    app.updatedAt = displayDate();
    app.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: roleScope,
      authorLabel: req.user!.fullName,
      message,
      timestamp: shortTimestamp(),
    });
    markApplicationDirty(app);
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'remark_added',
      targetSummary: `${app.id} public remark`,
      outcome: 'success',
    });
    await flushOperationalStateAsync();
    return res.json({ application: sanitizeForTeam(app) });
  };
}

export function createInternalNoteHandler(roleScope: 'admin' | 'partner') {
  return async (req: AuthedRequest, res: Response) => {
    const app = applicationsStore.get(String(req.params.id || ''));
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    if (roleScope === 'partner' && !isPartnerAssignedToApplication(req.user!, app)) {
      return res.status(403).json({ error: 'Not assigned to this application.' });
    }
    const message = String(req.body?.message || '').trim().slice(0, 800);
    if (!message) return res.status(400).json({ error: 'Internal note cannot be empty.' });
    app.internalNotes.push({
      id: `INT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorName: req.user!.fullName,
      authorRole: roleScope,
      message,
      timestamp: shortTimestamp(),
    });
    markApplicationDirty(app);
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'internal_note_added',
      targetSummary: `${app.id} internal note`,
      outcome: 'success',
    });
    await flushOperationalStateAsync();
    return res.json({ application: sanitizeForTeam(app) });
  };
}

export function handlePartnerListApplications(req: AuthedRequest, res: Response) {
  const assigned = Array.from(applicationsStore.values())
    .filter((a) => isPartnerAssignedToApplication(req.user!, a))
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(sanitizeForTeam);
  return res.json({ applications: assigned });
}

export function handleGetMessages(req: AuthedRequest, res: Response) {
  const appId = String(req.params.id || '');
  const app = applicationsStore.get(appId);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!canAccessApplicationThread(req.user!, app)) {
    return res.status(403).json({ error: 'Not authorized to view this conversation.' });
  }
  return res.json({ messages: messagesStore.get(appId) || [] });
}

export async function handlePostMessage(req: AuthedRequest, res: Response) {
  const result = postApplicationMessage(
    req.user!,
    String(req.params.id || ''),
    String(req.body?.body || '')
  );
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  await flushOperationalStateAsync();
  return res.status(201).json({ message: result.message });
}

export async function handleEscalateApplication(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  const check = canEscalateApplication(req.user!, app);
  if (!check.allowed) {
    const statusCode = app.ownerId !== req.user!.id && req.user!.role !== 'admin' ? 403 : 409;
    return res
      .status(statusCode)
      .json({ error: check.reason || 'Not authorized to escalate this application.' });
  }
  app.escalated = true;
  app.escalationReason = String(req.body?.reason || 'Delayed processing escalation').slice(0, 300);
  app.updatedAt = displayDate();
  markApplicationDirty(app);
  pushNotification({
    recipientScope: 'role:admin',
    kind: 'escalation',
    title: `SLA escalation · ${app.id}`,
    message: `${app.serviceTitle}: ${app.escalationReason}`,
    targetScreen: 'admin',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'case_escalated',
    targetSummary: `${app.id} escalated`,
    outcome: 'warning',
  });
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForCustomer(app) });
}
