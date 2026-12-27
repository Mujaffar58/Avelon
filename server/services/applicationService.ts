import crypto from 'crypto';
import { getPersistenceBackendMode } from '../config/env.js';
import { resolveServiceFee } from '../repositories/catalogueRepo.js';
import {
  canAccessApplicationThread as canAccessThreadPolicy,
  isPartnerAssignedToApplication,
} from '../middleware/authorization.js';
import {
  applicationsStore,
  flushOperationalState,
  logAudit,
  markApplicationDirty,
  markMessageDirty,
  messagesStore,
  pushNotification,
} from '../repositories/store.js';
import type {
  CallerIdentity,
  ServerAppMessage,
  ServerApplication,
  ServerDocMeta,
  ServerUser,
  WorkflowStatus,
} from '../types/index.js';
import { generateAppRefId, maskIdRef, maskPhone, maskUpiRef } from '../utils/crypto.js';
import { displayDate, shortTimestamp } from '../utils/formatting.js';
import {
  VALID_SERVICE_ROUTES,
  isValidServiceModule,
  normalizeDocMime,
  sanitizeIncomingPanDetails,
  sanitizeIncomingServiceDetails,
} from '../validators/index.js';

export function sanitizeForCustomer(app: ServerApplication) {
  // Strictly strip internalNotes and admin-only internal metadata from customer payloads
  const { internalNotes: _hidden, ...rest } = app;
  return rest;
}

export function sanitizeForTeam(app: ServerApplication) {
  return app;
}

export function isPartnerAuthorizedForApp(user: ServerUser, app: ServerApplication): boolean {
  return isPartnerAssignedToApplication(user, app);
}

export function canAccessApplicationThread(
  user: ServerUser,
  app: ServerApplication
): boolean {
  return canAccessThreadPolicy(user, app);
}

function buildSafeDocs(rawDocs: unknown): ServerDocMeta[] {
  if (!Array.isArray(rawDocs)) return [];
  return rawDocs.slice(0, 15).map((d, idx) => {
    const obj = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
    const fileName = String(obj.fileName || obj.label || `document-${idx + 1}.pdf`).slice(0, 160);
    return {
      id: typeof obj.id === 'string' && obj.id.length <= 64 ? obj.id : `DOC-${idx + 1}`,
      label: String(obj.label || 'Supporting Document').slice(0, 120),
      fileName,
      fileSizeBytes: Math.min(10_000_000, Math.max(0, Number(obj.fileSizeBytes || 0))),
      mimeType: normalizeDocMime(obj.mimeType, fileName),
      verifiedLocal: true,
      uploadedAt: typeof obj.uploadedAt === 'string' ? obj.uploadedAt.slice(0, 64) : displayDate(),
      status: 'Submitted',
      ...(typeof obj.vaultFileId === 'string' ? { vaultFileId: obj.vaultFileId.slice(0, 64) } : {}),
      ...(obj.encrypted === true ? { encrypted: true } : {}),
      ...(typeof obj.sha256Short === 'string' ? { sha256Short: obj.sha256Short.slice(0, 24) } : {}),
    };
  });
}

export function submitApplication(caller: CallerIdentity, body: Record<string, unknown>) {
  const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
  const serviceOption =
    typeof body.serviceOption === 'string' ? body.serviceOption.trim() : undefined;

  if (!body.consentAccepted) {
    return {
      ok: false as const,
      status: 400,
      error: 'Consent is required before submitting a service request.',
    };
  }

  // Validate dynamically against ALL 31 categories / 33+ services in the active catalogue
  const fee = resolveServiceFee(serviceId, serviceOption);
  if (!fee) {
    return {
      ok: false as const,
      status: 400,
      error: 'Selected service or option is unavailable or not found in the active catalogue.',
    };
  }

  const applicantName = String(body.applicantName || '').trim().slice(0, 120);
  if (applicantName.length < 2) {
    return { ok: false as const, status: 400, error: 'Please provide the applicant name.' };
  }

  // Duplicate submission prevention via explicit applicationId
  const requestedAppId =
    typeof body.applicationId === 'string' && /^AVL-[A-Z0-9-]{4,32}$/i.test(body.applicationId.trim())
      ? body.applicationId.trim()
      : '';
  if (requestedAppId && applicationsStore.has(requestedAppId)) {
    const existing = applicationsStore.get(requestedAppId)!;
    if (existing.ownerId === caller.id || caller.role === 'admin') {
      return {
        ok: true as const,
        duplicate: true,
        application: sanitizeForCustomer(existing),
      };
    }
    return {
      ok: false as const,
      status: 409,
      error: 'An application with this reference ID already exists.',
    };
  }

  let id = requestedAppId;
  if (!id) {
    do {
      id = generateAppRefId();
    } while (applicationsStore.has(id));
  }
  const now = new Date();
  const serviceModule = isValidServiceModule(body.serviceModule)
    ? body.serviceModule
    : fee.serviceId;
  const serviceRoute =
    typeof body.serviceRoute === 'string' && VALID_SERVICE_ROUTES.has(body.serviceRoute)
      ? (body.serviceRoute as ServerApplication['serviceRoute'])
      : fee.serviceRoute;

  const docs = buildSafeDocs(body.documents);
  const upiRefRaw = typeof body.upiRef === 'string' ? body.upiRef : undefined;
  const paymentStatus: ServerApplication['paymentStatus'] = upiRefRaw
    ? 'upi_pending_verify'
    : 'pending';

  const record: ServerApplication = {
    id,
    ownerId: caller.id,
    serviceId: fee.serviceId,
    serviceTitle: fee.title,
    categoryLabel: fee.categoryLabel,
    applicantName,
    mobileMasked: maskPhone(String(body.phone || '')),
    email: String(body.email || caller.email || '').trim().slice(0, 180),
    stateCity: String(body.stateCity || 'India').trim().slice(0, 120),
    idReferenceMasked: maskIdRef(String(body.idRef || '')),
    govtFee: fee.govtFee,
    serviceFee: fee.serviceFee,
    gstAmount: fee.gstAmount,
    totalAmount: fee.totalAmount,
    status: 'Submitted',
    paymentStatus,
    paymentMode: upiRefRaw ? 'UPI Ref (Pending Verification)' : 'Pay Now / Consult Later',
    ...(upiRefRaw ? { upiRefMasked: maskUpiRef(upiRefRaw) } : {}),
    assignedTo: 'Unassigned',
    assignedTeamType: `Recommended: ${fee.recommendedAssignee}`,
    notes: typeof body.notes === 'string' ? body.notes.slice(0, 600) : undefined,
    submittedAt: displayDate(),
    updatedAt: displayDate(),
    createdAtIso: now.toISOString(),
    createdAtMs: now.getTime(),
    documents: docs,
    publicTimeline: [
      {
        id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        authorRole: 'customer',
        authorLabel: applicantName,
        statusTag: 'Submitted',
        message: `Service request submitted for ${fee.optionLabel}.`,
        timestamp: shortTimestamp(),
      },
    ],
    internalNotes: [],
    payoutStatus: 'not_applicable',
    escalated: false,
    panDetails: sanitizeIncomingPanDetails(body.panDetails),
    serviceModule,
    serviceOption: fee.optionId,
    serviceRoute,
    serviceDetails: sanitizeIncomingServiceDetails(body.serviceDetails),
    catalogueVersion: fee.catalogueVersion ?? 1,
    serviceConfigSnapshot: {
      versionNumber: fee.catalogueVersion ?? 1,
      serviceId: fee.serviceId,
      optionId: fee.optionId,
      title: fee.title,
      optionLabel: fee.optionLabel,
      categoryLabel: fee.categoryLabel,
      govtFee: fee.govtFee,
      serviceFee: fee.serviceFee,
      gstAmount: fee.gstAmount,
      totalAmount: fee.totalAmount,
      serviceRoute: serviceRoute || fee.serviceRoute || 'assisted',
      recommendedAssignee: fee.recommendedAssignee,
      capturedAtIso: now.toISOString(),
    },
  };

  applicationsStore.set(id, record);
  markApplicationDirty(record);
  if (getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }
  pushNotification({
    recipientScope: 'role:admin',
    kind: 'status',
    title: `New request · ${record.id}`,
    message: `${record.serviceTitle} submitted by ${record.applicantName}.`,
    targetScreen: 'admin',
  });
  logAudit({
    actorId: caller.id,
    actorLabel: caller.fullName,
    actorRole: caller.role,
    action: 'app_submitted',
    targetSummary: `${record.id} · ${record.serviceId} (₹${record.totalAmount})`,
    outcome: 'success',
  });

  return {
    ok: true as const,
    duplicate: false,
    application: sanitizeForCustomer(record),
  };
}

export function syncApplicationsBatch(caller: CallerIdentity, rawApps: unknown[]) {
  let synced = 0;
  for (const item of rawApps.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id || !/^AVL-[A-Z0-9-]{4,32}$/i.test(id)) continue;

    // Never allow cross-customer overwrite
    const existing = applicationsStore.get(id);
    if (existing && existing.ownerId !== caller.id && caller.role !== 'admin') {
      continue;
    }

    const serviceId = typeof obj.serviceId === 'string' ? obj.serviceId.trim() : '';
    const serviceOption = typeof obj.serviceOption === 'string' ? obj.serviceOption.trim() : undefined;
    const fee = resolveServiceFee(serviceId, serviceOption);
    if (!existing && !fee) continue;

    if (existing) {
      // Preserve server-owned paymentStatus, internalNotes, and immutable serviceConfigSnapshot during sync
      existing.updatedAt = displayDate();
      if (typeof obj.notes === 'string') existing.notes = obj.notes.slice(0, 600);
      markApplicationDirty(existing);
      synced += 1;
      continue;
    }

    const now = new Date();
    // Non-admin clients can only mirror new applications as 'Submitted' — never self-verify/complete
    const safeStatus: WorkflowStatus =
      caller.role === 'admin' && typeof obj.status === 'string' && obj.status.trim().length > 0
        ? (obj.status.trim() as WorkflowStatus)
        : 'Submitted';

    const record: ServerApplication = {
      id,
      ownerId: caller.id,
      serviceId: fee!.serviceId,
      serviceTitle:
        caller.role === 'admin' && typeof obj.serviceTitle === 'string' && obj.serviceTitle.trim().length > 0
          ? obj.serviceTitle.trim().slice(0, 140)
          : fee!.title,
      categoryLabel: fee!.categoryLabel,
      applicantName: String(obj.applicantName || caller.fullName).slice(0, 120),
      mobileMasked: maskPhone(String(obj.mobileMasked || '')),
      email: String(obj.email || caller.email || '').slice(0, 180),
      stateCity: String(obj.stateCity || 'India').slice(0, 120),
      idReferenceMasked: maskIdRef(String(obj.idReferenceMasked || '')),
      govtFee: fee!.govtFee,
      serviceFee: fee!.serviceFee,
      gstAmount: fee!.gstAmount,
      totalAmount: fee!.totalAmount,
      status: safeStatus,
      paymentStatus: 'pending',
      paymentMode: String(obj.paymentMode || 'Synced from Firestore').slice(0, 120),
      assignedTo: caller.role === 'admin' ? String(obj.assignedTo || 'Unassigned').slice(0, 120) : 'Unassigned',
      assignedTeamType: `Recommended: ${fee!.recommendedAssignee}`,
      notes: typeof obj.notes === 'string' ? obj.notes.slice(0, 600) : undefined,
      submittedAt: typeof obj.submittedAt === 'string' ? obj.submittedAt.slice(0, 64) : displayDate(),
      updatedAt: displayDate(),
      createdAtIso: typeof obj.createdAtIso === 'string' ? obj.createdAtIso : now.toISOString(),
      createdAtMs: now.getTime(),
      documents: buildSafeDocs(obj.documents),
      publicTimeline: [
        {
          id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          authorRole: 'system',
          authorLabel: 'Firestore Sync',
          statusTag: safeStatus,
          message: 'Application mirrored from authenticated citizen record.',
          timestamp: shortTimestamp(),
        },
      ],
      internalNotes: [],
      payoutStatus: 'not_applicable',
      escalated: false,
      serviceModule: fee!.serviceId,
      serviceOption: fee!.optionId,
      serviceRoute: fee!.serviceRoute,
      serviceDetails: sanitizeIncomingServiceDetails(obj.serviceDetails),
      catalogueVersion: fee!.catalogueVersion ?? 1,
      serviceConfigSnapshot: {
        versionNumber: fee!.catalogueVersion ?? 1,
        serviceId: fee!.serviceId,
        optionId: fee!.optionId,
        title: fee!.title,
        optionLabel: fee!.optionLabel,
        categoryLabel: fee!.categoryLabel,
        govtFee: fee!.govtFee,
        serviceFee: fee!.serviceFee,
        gstAmount: fee!.gstAmount,
        totalAmount: fee!.totalAmount,
        serviceRoute: fee!.serviceRoute,
        recommendedAssignee: fee!.recommendedAssignee,
        capturedAtIso: now.toISOString(),
      },
    };
    applicationsStore.set(id, record);
    markApplicationDirty(record);
    synced += 1;
  }

  if (synced > 0 && getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }

  return { ok: true as const, synced };
}

export function postApplicationMessage(
  user: ServerUser,
  appId: string,
  bodyRaw: string
) {
  const app = applicationsStore.get(appId);
  if (!app) return { ok: false as const, status: 404, error: 'Application not found.' };
  if (!canAccessApplicationThread(user, app)) {
    return { ok: false as const, status: 403, error: 'Not authorized to access this conversation.' };
  }
  const body = (bodyRaw || '').trim().slice(0, 1000);
  if (!body) {
    return { ok: false as const, status: 400, error: 'Message cannot be empty.' };
  }
  const msg: ServerAppMessage = {
    id: `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    appId,
    senderId: user.id,
    senderName: user.fullName,
    senderRole:
      user.role === 'admin' || user.role === 'staff'
        ? 'admin'
        : user.role === 'partner'
          ? 'partner'
          : 'customer',
    body,
    timestamp: shortTimestamp(),
  };
  const thread = messagesStore.get(appId) || [];
  thread.push(msg);
  messagesStore.set(appId, thread);
  markMessageDirty(appId, msg);
  if (getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }

  if (user.role === 'customer') {
    pushNotification({
      recipientScope: app.assignedPartnerUserId ? `user:${app.assignedPartnerUserId}` : 'role:admin',
      kind: 'message',
      title: `New message · ${app.id}`,
      message: `${user.fullName} replied on ${app.serviceTitle}.`,
      targetScreen: app.assignedPartnerUserId ? 'partner' : 'admin',
    });
  } else {
    pushNotification({
      recipientScope: `user:${app.ownerId}`,
      kind: 'message',
      title: `Update from Avelon · ${app.id}`,
      message: `A new message was posted on your ${app.serviceTitle} request.`,
      targetScreen: 'applications',
    });
  }

  logAudit({
    actorId: user.id,
    actorLabel: user.fullName,
    actorRole: user.role,
    action: 'message_sent',
    targetSummary: `${appId} (${msg.senderRole})`,
    outcome: 'success',
  });
  return { ok: true as const, message: msg };
}
