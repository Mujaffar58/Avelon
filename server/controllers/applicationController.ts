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
import { paginateRecords } from '../repositories/persistence.js';
import {
  applicationsStore,
  flushOperationalStateAsync,
  getDeletedApplicationIds,
  logAudit,
  markApplicationDirty,
  messagesStore,
  pushNotification,
  usersStore,
  vaultMetaStore,
} from '../repositories/store.js';
import { updateEncryptedVaultFileLinkAsync } from '../repositories/vaultRepo.js';
import {
  postApplicationMessage,
  sanitizeForCustomer,
  sanitizeForTeam,
  submitApplication,
  syncApplicationsBatch,
} from '../services/applicationService.js';
import type { AuthedRequest, ContactFollowUpConsent, WorkflowStatus } from '../types/index.js';
import { decryptBuffer, encryptBuffer, maskPhone } from '../utils/crypto.js';
import { displayDate, shortTimestamp } from '../utils/formatting.js';
import {
  VALID_WORKFLOW_STATUSES,
  normalizeDocMime,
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

function parsePaginationQuery(req: AuthedRequest): { limit: number; offset: number } {
  const rawLimit = Number(req.query.limit ?? 50);
  const rawOffset = Number(req.query.offset ?? 0);
  return {
    limit: Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50,
    offset: Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0,
  };
}

export async function handleMyApplications(req: AuthedRequest, res: Response) {
  const caller = getActiveCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  const mine = Array.from(applicationsStore.values())
    .filter((a) => a.ownerId === caller.id)
    .sort((a, b) => {
      if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
      return b.id.localeCompare(a.id);
    })
    .map(sanitizeForCustomer);
  const { limit, offset } = parsePaginationQuery(req);
  const page = paginateRecords(mine, { limit, offset });
  return res.json({
    applications: page.items,
    pagination: {
      total: page.total,
      limit,
      offset,
      hasMore: page.hasMore,
      nextOffset: page.nextOffset,
    },
    total: page.total,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  });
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
  if (app.documents.length >= 15) {
    return res.status(400).json({
      error: 'Maximum of 15 documents per application reached. Please contact support to replace older files.',
    });
  }

  const label = String(req.body?.docLabel || req.body?.label || 'Updated Document').trim().slice(0, 120);
  const fileName = String(req.body?.fileName || 'reupload.pdf').trim().slice(0, 160);
  const note =
    typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 400) : '';
  const requestedVaultFileId =
    typeof req.body?.vaultFileId === 'string' ? req.body.vaultFileId.trim().slice(0, 80) : '';

  let verifiedVaultMeta: { fileId: string; sha256Short: string; fileName: string; mimeType: string; originalSizeBytes: number } | null = null;
  if (requestedVaultFileId) {
    const entry = vaultMetaStore.get(requestedVaultFileId);
    if (!entry) {
      return res.status(404).json({ error: 'Referenced vault file was not found.' });
    }
    if (req.user!.role !== 'admin' && entry.ownerId !== req.user!.id) {
      return res.status(403).json({ error: 'Not authorized to reference this vault file.' });
    }
    await updateEncryptedVaultFileLinkAsync(entry.fileId, app.id);
    verifiedVaultMeta = {
      fileId: entry.fileId,
      sha256Short: entry.sha256Short,
      fileName: entry.fileName,
      mimeType: entry.mimeType,
      originalSizeBytes: entry.originalSizeBytes,
    };
  }

  app.documents.push({
    id: `DOC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    label,
    fileName: verifiedVaultMeta?.fileName || fileName,
    fileSizeBytes:
      verifiedVaultMeta?.originalSizeBytes ??
      Math.min(10_000_000, Math.max(0, Number(req.body?.fileSizeBytes || 0))),
    mimeType:
      verifiedVaultMeta?.mimeType ||
      normalizeDocMime(req.body?.mimeType, fileName),
    verifiedLocal: true,
    uploadedAt: displayDate(),
    status: 'Replaced',
    ...(note ? { reuploadNote: note } : {}),
    ...(verifiedVaultMeta
      ? {
          vaultFileId: verifiedVaultMeta.fileId,
          encrypted: true,
          sha256Short: verifiedVaultMeta.sha256Short,
        }
      : {}),
  });
  app.status = 'Under Review';
  app.updatedAt = displayDate();
  app.publicTimeline.push({
    id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    authorRole: req.user!.role === 'admin' ? 'admin' : 'customer',
    authorLabel: req.user!.fullName,
    statusTag: 'Under Review',
    message: note
      ? `Customer re-uploaded ${label} (${verifiedVaultMeta?.fileName || fileName}): ${note}`
      : `Customer re-uploaded ${label} (${verifiedVaultMeta?.fileName || fileName}).`,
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

export function handleAdminListApplications(req: AuthedRequest, res: Response) {
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const searchTerm =
    typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const paymentStatusFilter =
    typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus.trim().toLowerCase() : '';

  const all = Array.from(applicationsStore.values())
    .sort((a, b) => {
      if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
      return b.id.localeCompare(a.id);
    })
    .filter((a) => {
      if (statusFilter && statusFilter !== 'all' && a.status.toLowerCase() !== statusFilter) {
        return false;
      }
      if (
        paymentStatusFilter &&
        paymentStatusFilter !== 'all' &&
        a.paymentStatus.toLowerCase() !== paymentStatusFilter
      ) {
        return false;
      }
      if (searchTerm) {
        const hay = `${a.id} ${a.applicantName} ${a.email} ${a.serviceTitle} ${a.assignedTo}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    })
    .map(sanitizeForTeam);

  const { limit, offset } = parsePaginationQuery(req);
  const page = paginateRecords(all, { limit, offset });

  // Only return active, approved partner accounts for operational assignment
  const approvedPartners = Array.from(usersStore.values())
    .filter(
      (u) =>
        u.role === 'partner' &&
        u.status === 'active' &&
        u.partnerDetails?.status === 'approved'
    )
    .map((u) => ({
      id: u.id,
      fullName: u.fullName,
      businessName: u.partnerDetails?.businessName || u.fullName,
      specialty: u.partnerDetails?.specialty || 'Cyber Cafe Agent',
      city: u.partnerDetails?.city || 'India',
    }));
  return res.json({
    applications: page.items,
    approvedPartners,
    deletedIds: getDeletedApplicationIds(),
    pagination: {
      total: page.total,
      limit,
      offset,
      hasMore: page.hasMore,
      nextOffset: page.nextOffset,
    },
    total: page.total,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  });
}

export async function handleAdminAssignApplication(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (TERMINAL_APPLICATION_STATUSES.has(app.status)) {
    return res.status(409).json({ error: 'Closed applications cannot be reassigned.' });
  }

  const rawPartnerId =
    typeof req.body?.partnerUserId === 'string'
      ? req.body.partnerUserId.trim()
      : typeof req.body?.assignedPartnerUserId === 'string'
        ? req.body.assignedPartnerUserId.trim()
        : '';
  const requestedAssignedTo = String(req.body?.assignedTo || '').trim().slice(0, 120);
  const assignedTeamType =
    typeof req.body?.assignedTeamType === 'string' && req.body.assignedTeamType.trim()
      ? req.body.assignedTeamType.trim().slice(0, 80)
      : '';

  const previousAssignedTo = app.assignedTo;
  const previousPartnerUserId = app.assignedPartnerUserId;
  const isUnassign =
    !rawPartnerId &&
    (!requestedAssignedTo || requestedAssignedTo.toLowerCase() === 'unassigned');
  const isInternalOps =
    !rawPartnerId && requestedAssignedTo.toLowerCase() === 'internal ops';

  let historyAction: 'assigned' | 'reassigned' | 'unassigned' = 'assigned';

  if (rawPartnerId) {
    const partner = usersStore.get(rawPartnerId);
    if (!partner) {
      return res.status(400).json({ error: 'Selected partner account does not exist.' });
    }
    if (partner.role !== 'partner') {
      return res.status(400).json({ error: 'Selected user is not an approved partner account.' });
    }
    if (partner.status !== 'active') {
      return res.status(400).json({
        error: 'Selected partner account is not active and cannot receive new assignments.',
      });
    }
    if (partner.partnerDetails?.status !== 'approved') {
      return res.status(400).json({
        error: 'Selected partner is not approved by Admin yet.',
      });
    }
    historyAction = previousPartnerUserId || (previousAssignedTo && previousAssignedTo !== 'Unassigned')
      ? 'reassigned'
      : 'assigned';
    app.assignedPartnerUserId = partner.id;
    app.assignedTo =
      requestedAssignedTo || `${partner.partnerDetails?.businessName || partner.fullName} (${partner.fullName})`;
    app.assignedTeamType = assignedTeamType || partner.partnerDetails?.specialty || 'partner';
    if (app.payoutStatus !== 'settled') {
      app.payoutStatus = 'on_hold';
    }
  } else if (isUnassign) {
    historyAction = 'unassigned';
    app.assignedPartnerUserId = undefined;
    app.assignedTo = 'Unassigned';
    app.assignedTeamType = assignedTeamType || app.assignedTeamType || 'Internal Ops';
    if (app.payoutStatus !== 'settled') {
      app.payoutStatus = 'not_applicable';
    }
  } else if (isInternalOps) {
    historyAction = previousAssignedTo && previousAssignedTo !== 'Unassigned' ? 'reassigned' : 'assigned';
    app.assignedPartnerUserId = undefined;
    app.assignedTo = 'Internal Ops';
    app.assignedTeamType = assignedTeamType || 'Internal Ops';
    if (app.payoutStatus !== 'settled') {
      app.payoutStatus = 'not_applicable';
    }
  } else {
    return res.status(400).json({
      error: 'Partner assignment requires a valid approved partnerUserId. Use "Unassigned" or "Internal Ops" otherwise.',
    });
  }

  if (historyAction !== 'unassigned' && app.status === 'Submitted') {
    app.status = 'Assigned';
  }
  const nowIso = new Date().toISOString();
  app.updatedAt = displayDate();
  if (!Array.isArray(app.assignmentHistory)) app.assignmentHistory = [];
  app.assignmentHistory.push({
    id: `ASN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    action: historyAction,
    assignedTo: app.assignedTo,
    assignedTeamType: app.assignedTeamType,
    ...(app.assignedPartnerUserId ? { partnerUserId: app.assignedPartnerUserId } : {}),
    previousAssignedTo,
    ...(previousPartnerUserId ? { previousPartnerUserId } : {}),
    assignedById: req.user!.id,
    assignedByLabel: req.user!.fullName,
    timestamp: shortTimestamp(),
    atIso: nowIso,
  });
  app.publicTimeline.push({
    id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    authorRole: 'admin',
    authorLabel: req.user!.fullName,
    statusTag: app.status,
    message:
      historyAction === 'unassigned'
        ? 'Case returned to Unassigned queue.'
        : `Assigned to ${app.assignedTo}.`,
    timestamp: shortTimestamp(),
  });
  markApplicationDirty(app);
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: 'admin',
    action: historyAction === 'unassigned' ? 'app_unassigned' : 'app_assigned',
    targetSummary: `${app.id} ${previousAssignedTo} -> ${app.assignedTo}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForTeam(app) });
}

export async function handleAdminVerifyManualPayment(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  const decisionRaw = typeof req.body?.decision === 'string' ? req.body.decision.trim().toLowerCase() : '';
  const isVerify = decisionRaw === 'verify' || req.body?.verified === true;
  const isReject = decisionRaw === 'reject';
  if (!isVerify && !isReject) {
    return res.status(400).json({
      error: 'Invalid payment verification decision. Allowed values: "verify" or "reject".',
    });
  }
  if (TERMINAL_APPLICATION_STATUSES.has(app.status)) {
    return res.status(409).json({
      error: 'Payment verification cannot be changed on closed or terminal applications.',
    });
  }
  if (isReject) {
    if (app.paymentStatus === 'verified' || app.paymentStatus === 'successful') {
      return res.status(409).json({
        error: 'Verified payments cannot be marked failed via manual rejection.',
      });
    }
    const rejectReason =
      typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';
    app.paymentStatus = 'failed';
    app.updatedAt = displayDate();
    app.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: 'admin',
      authorLabel: req.user!.fullName,
      statusTag: app.status,
      message: rejectReason
        ? `Payment reference could not be verified: ${rejectReason}`
        : 'Payment reference could not be verified. Please contact support.',
      timestamp: shortTimestamp(),
    });
    markApplicationDirty(app);
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'payment_failed',
      targetSummary: `${app.id} manual payment rejected${rejectReason ? ` · ${rejectReason}` : ''}`,
      outcome: 'warning',
    });
    await flushOperationalStateAsync();
    return res.json({ application: sanitizeForTeam(app) });
  }
  if (app.paymentStatus === 'verified' || app.paymentStatus === 'successful') {
    return res.json({ application: sanitizeForTeam(app), duplicate: true });
  }
  if (app.razorpayOrderId) {
    return res.status(409).json({
      error: 'Razorpay-bound orders cannot be manually verified. Reconcile via Razorpay signature verification or webhook.',
    });
  }

  // Stage 6.3.1 OPS-01: Enforce auditable UTR/reference number + verification reason + duplicate reference prevention
  const rawRef =
    typeof req.body?.referenceNumber === 'string'
      ? req.body.referenceNumber.trim()
      : typeof req.body?.utrNumber === 'string'
        ? req.body.utrNumber.trim()
        : '';
  const referenceNormalized = rawRef.toUpperCase().replace(/\s+/g, '');
  if (referenceNormalized.length < 6 || referenceNormalized.length > 64 || !/^[A-Z0-9/_-]+$/.test(referenceNormalized)) {
    return res.status(400).json({
      error: 'A valid bank/UPI UTR or payment reference number (6–64 alphanumeric characters) is required for manual verification.',
    });
  }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';
  if (reason.length < 4) {
    return res.status(400).json({
      error: 'A brief verification reason (at least 4 characters) is required.',
    });
  }
  const evidenceNote =
    typeof req.body?.evidenceNote === 'string'
      ? req.body.evidenceNote.trim().slice(0, 400) || undefined
      : undefined;
  const evidenceVaultFileId =
    typeof req.body?.evidenceVaultFileId === 'string'
      ? req.body.evidenceVaultFileId.trim().slice(0, 80) || undefined
      : undefined;
  if (evidenceVaultFileId && !vaultMetaStore.has(evidenceVaultFileId)) {
    return res.status(404).json({
      error: 'Referenced evidence vault file was not found.',
    });
  }

  // Prevent duplicate reuse of the same normalized UTR/reference across different applications
  for (const otherApp of applicationsStore.values()) {
    if (otherApp.id === app.id) continue;
    const otherRef = otherApp.manualPaymentVerification?.referenceNormalized;
    if (otherRef && otherRef === referenceNormalized) {
      logAudit({
        actorId: req.user!.id,
        actorLabel: req.user!.fullName,
        actorRole: 'admin',
        action: 'manual_payment_duplicate_ref_blocked',
        targetSummary: `${app.id} blocked duplicate manual ref already used on ${otherApp.id}`,
        outcome: 'blocked',
      });
      await flushOperationalStateAsync();
      return res.status(409).json({
        error: `This payment reference (${rawRef}) has already been used to verify application ${otherApp.id}.`,
      });
    }
  }

  const nowIso = new Date().toISOString();
  app.paymentStatus = 'verified';
  app.paymentVerificationSource = 'manual';
  app.upiRefMasked =
    referenceNormalized.length > 4
      ? `••••${referenceNormalized.slice(-4)}`
      : referenceNormalized;
  app.manualPaymentVerification = {
    method: 'manual',
    referenceNumber: rawRef.slice(0, 64),
    referenceNormalized,
    ...(evidenceNote ? { evidenceNote } : {}),
    ...(evidenceVaultFileId ? { evidenceVaultFileId } : {}),
    reason,
    verifiedById: req.user!.id,
    verifiedByLabel: req.user!.fullName,
    verifiedAtIso: nowIso,
  };
  app.updatedAt = displayDate();
  app.publicTimeline.push({
    id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    authorRole: 'admin',
    authorLabel: req.user!.fullName,
    statusTag: app.status,
    message: `Payment manually verified by administrator (ref ${app.upiRefMasked}).`,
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
    targetSummary: `${app.id} manually verified (ref ${app.upiRefMasked}) · ${reason}`,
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
    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 500)
        : typeof req.body?.remark === 'string'
          ? req.body.remark.trim().slice(0, 500)
          : '';
    app.status = nextStatus;
    app.updatedAt = displayDate();
    if (typeof req.body?.actionRequiredDocLabel === 'string') {
      app.actionRequiredDocLabel = req.body.actionRequiredDocLabel.trim().slice(0, 140);
    }
    if (typeof req.body?.correctionRequestNote === 'string') {
      app.correctionRequestNote = req.body.correctionRequestNote.trim().slice(0, 500);
    }
    if (typeof req.body?.officialRefNumber === 'string') {
      app.officialRefNumber = req.body.officialRefNumber.trim().slice(0, 80);
    }
    if (typeof req.body?.appointmentDetails === 'string') {
      app.appointmentDetails = req.body.appointmentDetails.trim().slice(0, 300);
    }
    // Admin-only operational fields (never writable by partners)
    if (roleScope === 'admin') {
      if (typeof req.body?.panAckNumber === 'string') {
        app.panAckNumber = req.body.panAckNumber.trim().slice(0, 64);
      }
      if (typeof req.body?.adminRemarks === 'string') {
        app.adminRemarks = req.body.adminRemarks.trim().slice(0, 1000);
      }
      if (typeof req.body?.ackDocName === 'string') {
        app.ackDocName = req.body.ackDocName.trim().slice(0, 200);
      }
      if (typeof req.body?.finalPanDocName === 'string') {
        app.finalPanDocName = req.body.finalPanDocName.trim().slice(0, 200);
      }
    }
    if (
      app.assignedPartnerUserId &&
      app.payoutStatus !== 'settled' &&
      (nextStatus === 'Completed' ||
        nextStatus === 'PAN Allotted' ||
        nextStatus === 'Approved / Issued / Updated')
    ) {
      const isPaid =
        app.paymentStatus === 'verified' || app.paymentStatus === 'successful';
      if (app.paymentStatus === 'refund_completed' || app.paymentStatus === 'cancelled' || app.paymentStatus === 'failed') {
        app.payoutStatus = 'not_applicable';
      } else {
        app.payoutStatus = isPaid ? 'pending' : 'on_hold';
      }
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
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const searchTerm =
    typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

  const assigned = Array.from(applicationsStore.values())
    .filter((a) => isPartnerAssignedToApplication(req.user!, a))
    .sort((a, b) => {
      if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
      return b.id.localeCompare(a.id);
    })
    .filter((a) => {
      if (statusFilter && statusFilter !== 'all' && a.status.toLowerCase() !== statusFilter) {
        return false;
      }
      if (searchTerm) {
        const hay = `${a.id} ${a.applicantName} ${a.serviceTitle}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    })
    .map(sanitizeForTeam);

  const { limit, offset } = parsePaginationQuery(req);
  const page = paginateRecords(assigned, { limit, offset });

  return res.json({
    applications: page.items,
    pagination: {
      total: page.total,
      limit,
      offset,
      hasMore: page.hasMore,
      nextOffset: page.nextOffset,
    },
    total: page.total,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  });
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

export async function handleUpdateContactConsent(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  // Stage 6.1.1-C: strictly owner-only — admins, staff, partners, and unrelated customers MUST NOT grant/modify customer consent.
  if (app.ownerId !== req.user!.id) {
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'rbac_denied',
      targetSummary: `${app.id} blocked non-owner contact consent update attempt`,
      outcome: 'blocked',
    });
    await flushOperationalStateAsync();
    return res.status(403).json({ error: 'Only the applicant can grant or withdraw follow-up contact consent.' });
  }
  if (typeof req.body?.granted !== 'boolean') {
    return res.status(400).json({ error: 'Field "granted" must be an explicit boolean (true or false).' });
  }
  const granted = req.body.granted;
  const channel: ContactFollowUpConsent['channel'] =
    req.body?.channel === 'phone_manual' ? 'phone_manual' : 'whatsapp_manual';
  const source = typeof req.body?.source === 'string' && req.body.source.trim()
    ? req.body.source.trim().slice(0, 64)
    : 'applications_view';
  const consentPurpose = 'Application status follow-up via Avelon Services manual desk';
  const consentVersion = '2026.1-followup';
  const nowIso = new Date().toISOString();

  if (granted) {
    const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const digits = rawPhone.replace(/\D/g, '');
    if (rawPhone) {
      if (digits.length < 10 || digits.length > 15) {
        return res.status(400).json({ error: 'Please provide a valid 10-digit mobile number for follow-up.' });
      }
      const enc = encryptBuffer(Buffer.from(rawPhone.slice(0, 20), 'utf8'));
      app.encryptedContactPhone = {
        iv: enc.iv.toString('base64'),
        authTag: enc.authTag.toString('base64'),
        ciphertext: enc.ciphertext.toString('base64'),
        updatedAtIso: nowIso,
      };
      app.mobileMasked = maskPhone(rawPhone);
    } else if (!app.encryptedContactPhone) {
      return res.status(400).json({
        error: 'Please provide a valid 10-digit mobile number to enable follow-up contact.',
      });
    }
    app.contactConsent = {
      granted: true,
      status: 'granted',
      customerId: app.ownerId,
      consentVersion,
      purpose: consentPurpose,
      channel,
      consentedAtIso: nowIso,
      source,
    };
  } else {
    // Clean withdrawal: stop optional follow-up and drop encrypted revealable phone while preserving required legal/service records
    app.contactConsent = {
      granted: false,
      status: 'withdrawn',
      customerId: app.ownerId,
      consentVersion,
      purpose: consentPurpose,
      channel,
      consentedAtIso: app.contactConsent?.consentedAtIso,
      withdrawnAtIso: nowIso,
      source,
    };
    delete app.encryptedContactPhone;
  }

  // Append-only immutable consent history separating every grant and withdrawal event
  const prevHistory = Array.isArray(app.contactConsentHistory) ? app.contactConsentHistory : [];
  app.contactConsentHistory = [
    ...prevHistory,
    {
      id: `CON-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      customerId: app.ownerId,
      purpose: consentPurpose,
      status: granted ? ('granted' as const) : ('withdrawn' as const),
      channel,
      consentVersion,
      source,
      timestampIso: nowIso,
    },
  ].slice(-100);

  app.updatedAt = displayDate();
  markApplicationDirty(app);
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'contact_consent_updated',
    targetSummary: `${app.id} follow-up consent ${granted ? 'granted' : 'withdrawn'} by customer`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ application: sanitizeForCustomer(app) });
}

export async function handleRevealContact(req: AuthedRequest, res: Response) {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');

  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });

  const isAdminUser = req.user!.role === 'admin';
  const isAssignedActivePartner =
    req.user!.role === 'partner' &&
    req.user!.status === 'active' &&
    req.user!.partnerDetails?.status === 'approved' &&
    isPartnerAssignedToApplication(req.user!, app);

  if (!isAdminUser && !isAssignedActivePartner) {
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'contact_reveal_denied',
      targetSummary: `${app.id} unauthorized contact reveal attempt`,
      outcome: 'blocked',
    });
    await flushOperationalStateAsync();
    return res.status(403).json({
      error: 'Only Admin or the assigned active approved partner may access follow-up contact details.',
    });
  }

  const purpose = String(req.body?.purpose || '').trim().slice(0, 160);
  if (purpose.length < 4) {
    return res.status(400).json({
      error: 'Please enter a brief operational reason (min 4 characters) before revealing customer contact details.',
    });
  }

  if (!app.contactConsent?.granted || app.contactConsent.status !== 'granted') {
    logAudit({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: req.user!.role,
      action: 'contact_reveal_denied',
      targetSummary: `${app.id} follow-up consent not granted or withdrawn`,
      outcome: 'blocked',
    });
    await flushOperationalStateAsync();
    return res.status(403).json({
      error: 'Customer has not granted or has withdrawn manual follow-up contact consent.',
    });
  }

  if (!app.encryptedContactPhone) {
    return res.status(404).json({
      error: 'No revealable mobile number is stored for this application.',
    });
  }

  let phone: string;
  try {
    const plainBuf = decryptBuffer(
      Buffer.from(app.encryptedContactPhone.iv, 'base64'),
      Buffer.from(app.encryptedContactPhone.authTag, 'base64'),
      Buffer.from(app.encryptedContactPhone.ciphertext, 'base64')
    );
    phone = plainBuf.toString('utf8');
  } catch {
    return res.status(500).json({
      error: 'Unable to decrypt stored contact number with the active encryption key.',
    });
  }

  // Strictly NEVER log the actual phone number in audit logs or server logs!
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'contact_revealed',
    targetSummary: `${app.id} revealed for manual follow-up (${purpose.slice(0, 80)})`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({
    applicationId: app.id,
    phone,
    channel: app.contactConsent.channel,
    deskDisplayName: 'Avelon Services',
    consentedAtIso: app.contactConsent.consentedAtIso,
  });
}
