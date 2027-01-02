import crypto from 'crypto';
import type { Response } from 'express';
import { canAccessNotification } from '../middleware/authorization.js';
import {
  getAdminPersistenceDiagnostics,
  paginateRecords,
  sortRecordsDescending,
} from '../repositories/persistence.js';
import {
  applicationsStore,
  auditLogStore,
  deletionTombstonesStore,
  flushOperationalStateAsync,
  getPendingMutationCount,
  logAudit,
  markApplicationDirty,
  markNotificationDirty,
  markRuntimeStateDirty,
  markTicketDirty,
  notificationsStore,
  paymentTransactionsStore,
  pushNotification,
  runtimeState,
  ticketsStore,
  usersStore,
  vaultMetaStore,
} from '../repositories/store.js';
import { computeAdminAnalytics } from '../services/adminOpsService.js';
import { decidePartnerApplicant, serializeUser } from '../services/authService.js';
import type {
  AuditAction,
  AuthedRequest,
  ServerSupportTicket,
  SupportTicketMessage,
  SupportTicketStatus,
} from '../types/index.js';
import { buildPayoutRow, displayDate, formatTimeAgo } from '../utils/formatting.js';
import { VALID_TICKET_CATEGORIES } from '../validators/index.js';

const ALLOWED_CLIENT_AUDIT_ACTIONS = new Set<AuditAction>([
  'app_assigned',
  'app_unassigned',
  'status_updated',
  'remark_added',
  'internal_note_added',
  'commission_updated',
  'payout_settled',
  'ticket_updated',
  'ticket_message_added',
  'ticket_internal_note_added',
  'ticket_assigned',
  'broadcast_sent',
]);

const VALID_TICKET_STATUSES = new Set<SupportTicketStatus>([
  'Open',
  'In Progress',
  'Waiting for Customer',
  'Resolved',
  'Closed',
]);

function getRecordTimestampMs(item: { createdAtMs?: number; updatedAtMs?: number }): number {
  return item.updatedAtMs ?? item.createdAtMs ?? 0;
}

export function sanitizeTicketForCustomer(ticket: ServerSupportTicket): ServerSupportTicket {
  const publicMessages = Array.isArray(ticket.messages)
    ? ticket.messages.filter((m) => m.visibility === 'public')
    : [];
  return {
    ...ticket,
    messages: publicMessages,
  };
}

function safePushTicketNotification(params: Parameters<typeof pushNotification>[0]): boolean {
  try {
    pushNotification(params);
    return true;
  } catch {
    return false;
  }
}

export function handleAdminAudit(req: AuthedRequest, res: Response) {
  const sorted = sortRecordsDescending(auditLogStore);
  const limit = Number(req.query.limit ?? 120);
  const offset = Number(req.query.offset ?? 0);
  const page = paginateRecords(sorted, { limit, offset });
  return res.json({
    events: page.items,
    total: page.total,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  });
}

export async function handleAdminAuditEvent(req: AuthedRequest, res: Response) {
  const actionRaw = String(req.body?.action || '').trim() as AuditAction;
  if (!ALLOWED_CLIENT_AUDIT_ACTIONS.has(actionRaw)) {
    return res.status(400).json({ error: 'Unsupported audit event action.' });
  }
  const summary = String(req.body?.targetSummary || '').trim().slice(0, 180);
  if (!summary) return res.status(400).json({ error: 'targetSummary is required.' });
  const event = logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: actionRaw,
    targetSummary: summary,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.status(201).json({ event });
}

export function handleAdminListPartners(_req: AuthedRequest, res: Response) {
  const allApps = Array.from(applicationsStore.values());
  const partners = Array.from(usersStore.values())
    .filter((u) => u.partnerDetails || u.role === 'partner' || u.role === 'partner_pending')
    .map((u) => {
      const assigned = allApps.filter((a) => a.assignedPartnerUserId === u.id);
      const openApps = assigned.filter(
        (a) =>
          a.status !== 'Completed' &&
          a.status !== 'Rejected' &&
          a.status !== 'Cancelled' &&
          a.status !== 'Refunded' &&
          a.status !== 'PAN Allotted' &&
          a.status !== 'Approved / Issued / Updated'
      );
      const payoutSummary = {
        pending: assigned.filter((a) => a.payoutStatus === 'pending').length,
        onHold: assigned.filter((a) => a.payoutStatus === 'on_hold').length,
        settled: assigned.filter((a) => a.payoutStatus === 'settled').length,
        notApplicable: assigned.filter((a) => !a.payoutStatus || a.payoutStatus === 'not_applicable').length,
      };
      return {
        ...serializeUser(u),
        assignmentCount: assigned.length,
        openAssignmentCount: openApps.length,
        openAssignmentIds: openApps.slice(0, 20).map((a) => a.id),
        payoutSummary,
      };
    });
  return res.json({ partners });
}

const ALLOWED_PARTNER_DECISIONS = new Set([
  'approve',
  'reject',
  'activate',
  'suspend',
  'reactivate',
]);

export async function handleAdminPartnerDecision(req: AuthedRequest, res: Response) {
  const rawDecision = typeof req.body?.decision === 'string' ? req.body.decision.trim().toLowerCase() : '';
  if (!ALLOWED_PARTNER_DECISIONS.has(rawDecision)) {
    return res.status(400).json({
      error: 'Decision must be one of: "approve", "reject", "activate", "suspend", or "reactivate".',
    });
  }
  const reassignTo =
    req.body?.reassignTo === 'Unassigned' || req.body?.reassignTo === 'Internal Ops'
      ? req.body.reassignTo
      : undefined;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
  const result = decidePartnerApplicant(
    req.user!,
    String(req.params.userId || ''),
    rawDecision as 'approve' | 'reject' | 'activate' | 'suspend' | 'reactivate',
    { reason, reassignTo }
  );
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  await flushOperationalStateAsync();
  return res.json({
    partner: result.partner,
    openAssignmentIds: result.openAssignmentIds,
    reassignedAppIds: result.reassignedAppIds,
    revokedSessionsCount: result.revokedSessionsCount,
    ...(result.assignmentPolicy ? { assignmentPolicy: result.assignmentPolicy } : {}),
  });
}

export function handleAdminAnalytics(_req: AuthedRequest, res: Response) {
  return res.json(computeAdminAnalytics());
}

export async function handleAdminPersistenceDiagnostics(_req: AuthedRequest, res: Response) {
  const diagnostics = await getAdminPersistenceDiagnostics();
  return res.json({
    ...diagnostics,
    pendingMutations: getPendingMutationCount(),
    recordCounts: {
      users: usersStore.size,
      applications: applicationsStore.size,
      tickets: ticketsStore.size,
      notifications: notificationsStore.length,
      vaultMeta: vaultMetaStore.size,
      auditLogs: auditLogStore.length,
      deletionTombstones: deletionTombstonesStore.length,
    },
  });
}

export async function handleUpdateCommissionRate(req: AuthedRequest, res: Response) {
  const rate = Number(req.body?.commissionRatePercent);
  if (!Number.isFinite(rate) || rate < 10 || rate > 90) {
    return res.status(400).json({ error: 'Commission rate must be between 10% and 90%.' });
  }
  runtimeState.commissionRatePercent = Math.round(rate);
  markRuntimeStateDirty();
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: 'admin',
    action: 'commission_updated',
    targetSummary: `Partner share updated to ${runtimeState.commissionRatePercent}%`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ commissionRatePercent: runtimeState.commissionRatePercent });
}

const PAYOUT_COMPLETED_APP_STATUSES = new Set([
  'Completed',
  'PAN Allotted',
  'Approved / Issued / Updated',
]);

const ALLOWED_PAYOUT_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  not_applicable: new Set(),
  pending: new Set(['on_hold', 'settled']),
  on_hold: new Set(['pending', 'settled']),
  settled: new Set(),
};

export async function handleSettlePayout(req: AuthedRequest, res: Response) {
  const app = applicationsStore.get(String(req.params.id || ''));
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!app.assignedPartnerUserId) {
    return res.status(400).json({ error: 'No partner is assigned to this request.' });
  }
  const requestedRaw =
    typeof req.body?.payoutStatus === 'string'
      ? req.body.payoutStatus.trim()
      : 'settled';
  if (requestedRaw !== 'pending' && requestedRaw !== 'on_hold' && requestedRaw !== 'settled') {
    return res.status(400).json({
      error: 'Invalid payout status. Allowed values: "pending", "on_hold", or "settled".',
    });
  }
  const currentStatus = app.payoutStatus || 'on_hold';
  if (currentStatus === requestedRaw) {
    if (requestedRaw === 'settled') {
      return res.status(409).json({ error: 'This partner payout has already been settled.' });
    }
    return res.json({ row: buildPayoutRow(app, runtimeState.commissionRatePercent), duplicate: true });
  }
  const allowedNext = ALLOWED_PAYOUT_TRANSITIONS[currentStatus] || new Set();
  if (!allowedNext.has(requestedRaw)) {
    return res.status(409).json({
      error: `Invalid payout status transition from "${currentStatus}" to "${requestedRaw}".`,
    });
  }
  if (requestedRaw === 'settled') {
    if (!PAYOUT_COMPLETED_APP_STATUSES.has(app.status)) {
      return res.status(409).json({
        error: 'Payout can only be settled after the application is completed.',
      });
    }
    if (app.paymentStatus !== 'verified' && app.paymentStatus !== 'successful') {
      return res.status(409).json({
        error: 'Payout can only be settled after customer payment is verified.',
      });
    }
    for (const tx of paymentTransactionsStore.values()) {
      const matchesApp =
        tx.applicationId === app.id ||
        (Boolean(app.razorpayOrderId) && tx.orderId === app.razorpayOrderId);
      if (!matchesApp) continue;
      if (tx.status === 'refund_completed' || tx.refundState === 'full_refunded') {
        return res.status(409).json({
          error: 'Payout cannot be settled for a fully refunded application.',
        });
      }
      if (tx.refundState === 'partial_pending_reconciliation') {
        return res.status(409).json({
          error: 'Payout cannot be settled while a partial refund reconciliation is pending.',
        });
      }
    }
  }
  app.payoutStatus = requestedRaw;
  if (requestedRaw === 'settled') {
    app.settledAt = displayDate();
  }
  markApplicationDirty(app);
  pushNotification({
    recipientScope: `user:${app.assignedPartnerUserId}`,
    kind: 'payout',
    title:
      requestedRaw === 'settled'
        ? `Payout settled · ${app.id}`
        : `Payout updated (${requestedRaw}) · ${app.id}`,
    message:
      requestedRaw === 'settled'
        ? `Partner commission marked settled on ${app.settledAt}.`
        : `Partner commission status updated to ${requestedRaw.replace('_', ' ')}.`,
    targetScreen: 'partner',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: 'admin',
    action: 'payout_settled',
    targetSummary: `${app.id} payout ${currentStatus} -> ${requestedRaw}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ row: buildPayoutRow(app, runtimeState.commissionRatePercent) });
}

export function handlePartnerPayouts(req: AuthedRequest, res: Response) {
  const statusFilter =
    typeof req.query.payoutStatus === 'string' ? req.query.payoutStatus.trim().toLowerCase() : '';
  const searchTerm =
    typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

  const allRows = Array.from(applicationsStore.values())
    .filter((a) =>
      req.user!.role === 'admin'
        ? Boolean(a.assignedPartnerUserId)
        : a.assignedPartnerUserId === req.user!.id
    )
    .sort((a, b) => {
      if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
      return b.id.localeCompare(a.id);
    })
    .map((a) => buildPayoutRow(a, runtimeState.commissionRatePercent))
    .filter((r) => {
      if (statusFilter && statusFilter !== 'all' && r.payoutStatus.toLowerCase() !== statusFilter) {
        return false;
      }
      if (searchTerm) {
        const hay = `${r.appId} ${r.serviceTitle} ${r.assignedTo}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    });

  const settledAmount = allRows
    .filter((r) => r.payoutStatus === 'settled')
    .reduce((sum, r) => sum + r.partnerShare, 0);
  const pendingAmount = allRows
    .filter((r) => r.payoutStatus === 'pending' || r.payoutStatus === 'on_hold')
    .reduce((sum, r) => sum + r.partnerShare, 0);
  const totalEarned = settledAmount + pendingAmount;

  const rawLimit = Number(req.query.limit ?? 50);
  const rawOffset = Number(req.query.offset ?? 0);
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const page = paginateRecords(allRows, { limit, offset });

  return res.json({
    commissionRatePercent: runtimeState.commissionRatePercent,
    totalEarned,
    settledAmount,
    pendingAmount,
    settledTotal: settledAmount,
    pendingTotal: pendingAmount,
    rows: page.items,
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

export function handleListNotifications(req: AuthedRequest, res: Response) {
  const user = req.user!;
  const accessible = sortRecordsDescending(
    notificationsStore.filter((n) => canAccessNotification(user, n))
  );
  const unreadCount = accessible.filter((n) => !n.readBy.has(user.id)).length;
  const limit = Number(req.query.limit ?? 50);
  const offset = Number(req.query.offset ?? 0);
  const page = paginateRecords(accessible, { limit, offset });
  const visible = page.items.map((n) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    message: n.message,
    targetScreen: n.targetScreen,
    timestamp: n.timestamp,
    createdAtMs: n.createdAtMs,
    createdAtIso: n.createdAtIso,
    read: n.readBy.has(user.id),
  }));
  return res.json({
    notifications: visible,
    unreadCount,
    total: page.total,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  });
}

export async function handleMarkNotificationRead(req: AuthedRequest, res: Response) {
  const n = notificationsStore.find((item) => item.id === req.params.id);
  if (!n) return res.status(404).json({ error: 'Notification not found.' });
  if (!canAccessNotification(req.user!, n)) {
    return res.status(403).json({ error: 'Not authorized to access this notification.' });
  }
  n.readBy.add(req.user!.id);
  markNotificationDirty(n);
  await flushOperationalStateAsync();
  return res.json({ ok: true });
}

export async function handleMarkAllNotificationsRead(req: AuthedRequest, res: Response) {
  let updated = 0;
  for (const n of notificationsStore) {
    if (canAccessNotification(req.user!, n) && !n.readBy.has(req.user!.id)) {
      n.readBy.add(req.user!.id);
      markNotificationDirty(n);
      updated += 1;
    }
  }
  if (updated > 0) await flushOperationalStateAsync();
  return res.json({ ok: true });
}

function ensureTicketMessages(ticket: ServerSupportTicket): SupportTicketMessage[] {
  if (Array.isArray(ticket.messages) && ticket.messages.length > 0) {
    return ticket.messages;
  }
  const seeded: SupportTicketMessage[] = [];
  const baseMs = ticket.createdAtMs ?? Date.now();
  if (ticket.message) {
    seeded.push({
      id: `${ticket.id}-MSG-1`,
      ticketId: ticket.id,
      senderId: ticket.ownerId,
      senderName: ticket.ownerName,
      senderRole: 'customer',
      visibility: 'public',
      body: ticket.message,
      createdAt: ticket.createdAt,
      createdAtMs: baseMs,
    });
  }
  if (ticket.adminReply) {
    seeded.push({
      id: `${ticket.id}-MSG-2`,
      ticketId: ticket.id,
      senderId: ticket.assignedStaffId || 'admin',
      senderName: ticket.assignedStaffName || 'Avelon Support',
      senderRole: 'admin',
      visibility: 'public',
      body: ticket.adminReply,
      createdAt: ticket.updatedAt,
      createdAtMs: ticket.updatedAtMs ?? baseMs + 1,
    });
  }
  ticket.messages = seeded;
  return seeded;
}

export function handleListTickets(req: AuthedRequest, res: Response) {
  const mine = Array.from(ticketsStore.values())
    .filter((t) => t.ownerId === req.user!.id)
    .sort((a, b) => getRecordTimestampMs(b) - getRecordTimestampMs(a))
    .map((t) => sanitizeTicketForCustomer(t));
  return res.json({ tickets: mine });
}

export async function handleCreateTicket(req: AuthedRequest, res: Response) {
  const subject = String(req.body?.subject || '').trim().slice(0, 140);
  const message = String(req.body?.message || '').trim().slice(0, 1500);
  const categoryRaw = String(req.body?.category || 'Other');
  const category = (
    VALID_TICKET_CATEGORIES.has(categoryRaw) ? categoryRaw : 'Other'
  ) as ServerSupportTicket['category'];
  if (subject.length < 3 || message.length < 5) {
    return res.status(400).json({ error: 'Please provide a clear subject and message.' });
  }
  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const now = formatTimeAgo(nowDate);
  const ticketId = `TKT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const firstMessage: SupportTicketMessage = {
    id: `TMSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    ticketId,
    senderId: req.user!.id,
    senderName: req.user!.fullName,
    senderRole: 'customer',
    visibility: 'public',
    body: message,
    createdAt: now,
    createdAtMs: nowMs,
  };
  const ticket: ServerSupportTicket = {
    id: ticketId,
    ownerId: req.user!.id,
    ownerName: req.user!.fullName,
    ownerEmail: req.user!.email,
    subject,
    category,
    relatedAppId:
      typeof req.body?.relatedAppId === 'string'
        ? req.body.relatedAppId.trim().slice(0, 64) || undefined
        : undefined,
    message,
    status: 'Open',
    messages: [firstMessage],
    createdAt: now,
    updatedAt: now,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
  ticketsStore.set(ticket.id, ticket);
  markTicketDirty(ticket);
  safePushTicketNotification({
    recipientScope: 'role:admin',
    kind: 'status',
    title: `Support ticket · ${ticket.id}`,
    message: `${subject} (${category})`,
    targetScreen: 'admin',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'ticket_created',
    targetSummary: `${ticket.id} · ${category}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.status(201).json({ ticket: sanitizeTicketForCustomer(ticket) });
}

export function handleAdminListTickets(req: AuthedRequest, res: Response) {
  const allTickets = Array.from(ticketsStore.values()).sort((a, b) => {
    const tb = getRecordTimestampMs(b);
    const ta = getRecordTimestampMs(a);
    if (tb !== ta) return tb - ta;
    return b.id.localeCompare(a.id);
  });
  const counts = {
    open: allTickets.filter((t) => t.status === 'Open').length,
    inProgress: allTickets.filter((t) => t.status === 'In Progress').length,
    waitingForCustomer: allTickets.filter((t) => t.status === 'Waiting for Customer').length,
    resolved: allTickets.filter((t) => t.status === 'Resolved').length,
    closed: allTickets.filter((t) => t.status === 'Closed').length,
    total: allTickets.length,
  };
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const searchTerm =
    typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const filtered = allTickets.filter((t) => {
    if (statusFilter && statusFilter !== 'all' && t.status.toLowerCase() !== statusFilter) {
      return false;
    }
    if (searchTerm) {
      const hay = `${t.id} ${t.subject} ${t.ownerName} ${t.ownerEmail} ${t.relatedAppId || ''}`.toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  const rawLimit = Number(req.query.limit ?? 50);
  const rawOffset = Number(req.query.offset ?? 0);
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const page = paginateRecords(filtered, { limit, offset });

  return res.json({
    tickets: page.items,
    counts,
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

export async function handleAdminUpdateTicketStatus(req: AuthedRequest, res: Response) {
  const ticket = ticketsStore.get(String(req.params.id || ''));
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const status = String(req.body?.status || '') as SupportTicketStatus;
  if (!VALID_TICKET_STATUSES.has(status)) {
    return res.status(400).json({
      error:
        'Invalid ticket status. Allowed values: Open, In Progress, Waiting for Customer, Resolved, Closed.',
    });
  }
  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const now = formatTimeAgo(nowDate);
  ticket.status = status;

  const assignedStaffIdRaw =
    typeof req.body?.assignedStaffId === 'string' ? req.body.assignedStaffId.trim() : undefined;
  if (assignedStaffIdRaw !== undefined) {
    if (!assignedStaffIdRaw) {
      ticket.assignedStaffId = undefined;
      ticket.assignedStaffName = undefined;
    } else {
      const staffUser = usersStore.get(assignedStaffIdRaw);
      if (
        !staffUser ||
        staffUser.status !== 'active' ||
        (staffUser.role !== 'admin' && staffUser.role !== 'staff')
      ) {
        return res.status(400).json({ error: 'Assigned staff member must be an active admin or staff account.' });
      }
      ticket.assignedStaffId = staffUser.id;
      ticket.assignedStaffName = staffUser.fullName;
    }
  }

  let notificationSent = true;
  if (typeof req.body?.adminReply === 'string') {
    const trimmedReply = req.body.adminReply.trim().slice(0, 1500);
    if (trimmedReply) {
      ticket.adminReply = trimmedReply.slice(0, 600);
      const msgs = ensureTicketMessages(ticket);
      const lastMsg = msgs[msgs.length - 1];
      if (!lastMsg || lastMsg.body !== trimmedReply || lastMsg.visibility !== 'public') {
        msgs.push({
          id: `TMSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          ticketId: ticket.id,
          senderId: req.user!.id,
          senderName: req.user!.fullName,
          senderRole: req.user!.role === 'staff' ? 'staff' : 'admin',
          visibility: 'public',
          body: trimmedReply,
          createdAt: now,
          createdAtMs: nowMs,
        });
      }
    }
  }
  ticket.updatedAt = now;
  ticket.updatedAtMs = nowMs;
  markTicketDirty(ticket);
  notificationSent = safePushTicketNotification({
    recipientScope: `user:${ticket.ownerId}`,
    kind: 'status',
    title: `Ticket ${ticket.id} · ${status}`,
    message:
      typeof req.body?.adminReply === 'string' && req.body.adminReply.trim()
        ? req.body.adminReply.trim().slice(0, 200)
        : `Your support ticket status changed to ${status}.`,
    targetScreen: 'help',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'ticket_updated',
    targetSummary: `${ticket.id} -> ${status}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ ticket, notificationSent });
}

export async function handlePostCustomerTicketMessage(req: AuthedRequest, res: Response) {
  const ticket = ticketsStore.get(String(req.params.id || ''));
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  if (ticket.ownerId !== req.user!.id) {
    return res.status(403).json({ error: 'Not authorized to reply to this support ticket.' });
  }
  if (req.body?.visibility === 'internal') {
    return res.status(403).json({ error: 'Customers cannot create internal admin notes.' });
  }
  if (ticket.status === 'Closed') {
    return res.status(409).json({
      error: 'This support ticket is closed. Please open a new support ticket for further help.',
    });
  }
  const body = String(req.body?.body ?? req.body?.message ?? '').trim().slice(0, 1500);
  if (body.length < 2) {
    return res.status(400).json({ error: 'Reply message cannot be empty.' });
  }
  const idempotencyKey =
    typeof req.body?.idempotencyKey === 'string'
      ? req.body.idempotencyKey.trim().slice(0, 100)
      : undefined;

  const msgs = ensureTicketMessages(ticket);
  if (idempotencyKey) {
    const duplicate = msgs.find((m) => m.idempotencyKey === idempotencyKey);
    if (duplicate) {
      return res.json({
        ticket: sanitizeTicketForCustomer(ticket),
        message: duplicate,
        duplicate: true,
      });
    }
  }

  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const now = formatTimeAgo(nowDate);
  const msg: SupportTicketMessage = {
    id: `TMSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    ticketId: ticket.id,
    senderId: req.user!.id,
    senderName: req.user!.fullName,
    senderRole: 'customer',
    visibility: 'public',
    body,
    idempotencyKey,
    createdAt: now,
    createdAtMs: nowMs,
  };
  msgs.push(msg);
  if (ticket.status === 'Waiting for Customer') {
    ticket.status = 'In Progress';
  }
  ticket.updatedAt = now;
  ticket.updatedAtMs = nowMs;
  markTicketDirty(ticket);

  const notificationSent = safePushTicketNotification({
    recipientScope: 'role:admin',
    kind: 'status',
    title: `Customer reply · ${ticket.id}`,
    message: `${req.user!.fullName}: ${body.slice(0, 120)}`,
    targetScreen: 'admin',
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'ticket_message_added',
    targetSummary: `${ticket.id} customer reply`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.status(201).json({
    ticket: sanitizeTicketForCustomer(ticket),
    message: msg,
    notificationSent,
  });
}

export async function handlePostAdminTicketMessage(req: AuthedRequest, res: Response) {
  const ticket = ticketsStore.get(String(req.params.id || ''));
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const visibility: 'public' | 'internal' =
    req.body?.visibility === 'internal' ? 'internal' : 'public';
  const body = String(req.body?.body ?? req.body?.message ?? '').trim().slice(0, 1500);
  if (body.length < 2) {
    return res.status(400).json({ error: 'Message cannot be empty.' });
  }
  const idempotencyKey =
    typeof req.body?.idempotencyKey === 'string'
      ? req.body.idempotencyKey.trim().slice(0, 100)
      : undefined;

  const msgs = ensureTicketMessages(ticket);
  if (idempotencyKey) {
    const duplicate = msgs.find((m) => m.idempotencyKey === idempotencyKey);
    if (duplicate) {
      return res.json({ ticket, message: duplicate, duplicate: true });
    }
  }

  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const now = formatTimeAgo(nowDate);
  const msg: SupportTicketMessage = {
    id: `TMSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    ticketId: ticket.id,
    senderId: req.user!.id,
    senderName: req.user!.fullName,
    senderRole: req.user!.role === 'staff' ? 'staff' : 'admin',
    visibility,
    body,
    idempotencyKey,
    createdAt: now,
    createdAtMs: nowMs,
  };
  msgs.push(msg);
  if (visibility === 'public') {
    ticket.adminReply = body.slice(0, 600);
  }
  const requestedStatus =
    typeof req.body?.status === 'string' ? (req.body.status as SupportTicketStatus) : undefined;
  if (requestedStatus && VALID_TICKET_STATUSES.has(requestedStatus)) {
    ticket.status = requestedStatus;
  }
  ticket.updatedAt = now;
  ticket.updatedAtMs = nowMs;
  markTicketDirty(ticket);

  let notificationSent = false;
  if (visibility === 'public') {
    // Internal admin notes MUST NEVER trigger customer notifications.
    notificationSent = safePushTicketNotification({
      recipientScope: `user:${ticket.ownerId}`,
      kind: 'status',
      title: `Support reply · ${ticket.id}`,
      message: body.slice(0, 160),
      targetScreen: 'help',
    });
  }
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: visibility === 'internal' ? 'ticket_internal_note_added' : 'ticket_message_added',
    targetSummary:
      visibility === 'internal'
        ? `${ticket.id} internal note added`
        : `${ticket.id} public support reply`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.status(201).json({ ticket, message: msg, notificationSent });
}

export async function handleAdminAssignTicket(req: AuthedRequest, res: Response) {
  const ticket = ticketsStore.get(String(req.params.id || ''));
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const staffId = String(req.body?.assignedStaffId || '').trim();
  if (!staffId) {
    ticket.assignedStaffId = undefined;
    ticket.assignedStaffName = undefined;
  } else {
    const staffUser = usersStore.get(staffId);
    if (
      !staffUser ||
      staffUser.status !== 'active' ||
      (staffUser.role !== 'admin' && staffUser.role !== 'staff')
    ) {
      return res.status(400).json({
        error: 'Assigned staff member must be an active admin or staff account.',
      });
    }
    ticket.assignedStaffId = staffUser.id;
    ticket.assignedStaffName = staffUser.fullName;
  }
  ticket.updatedAt = formatTimeAgo(new Date());
  ticket.updatedAtMs = Date.now();
  markTicketDirty(ticket);
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: req.user!.role,
    action: 'ticket_assigned',
    targetSummary: `${ticket.id} -> ${ticket.assignedStaffName || 'Unassigned'}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.json({ ticket });
}

const ALLOWED_BROADCAST_AUDIENCES = new Set<'all' | 'customer' | 'partner' | 'admin'>([
  'all',
  'customer',
  'partner',
  'admin',
]);

export async function handleAdminBroadcast(req: AuthedRequest, res: Response) {
  const title = String(req.body?.title || '').trim().slice(0, 140);
  const message = String(req.body?.message || '').trim().slice(0, 400);
  const rawAudience = req.body?.audience;
  if (typeof rawAudience !== 'string' || !rawAudience.trim()) {
    return res.status(400).json({
      error: 'Broadcast audience is required. Allowed values: all, customer, partner, admin.',
    });
  }
  const audienceRaw = rawAudience.trim().toLowerCase();
  if (
    !ALLOWED_BROADCAST_AUDIENCES.has(
      audienceRaw as 'all' | 'customer' | 'partner' | 'admin'
    )
  ) {
    return res.status(400).json({
      error: `Invalid broadcast audience "${audienceRaw.slice(0, 40)}". Allowed values: all, customer, partner, admin.`,
    });
  }
  const audience = audienceRaw as 'all' | 'customer' | 'partner' | 'admin';
  if (title.length < 3 || message.length < 5) {
    return res.status(400).json({ error: 'Broadcast title and message are required.' });
  }
  const allowedScreens = new Set(['home', 'services', 'applications', 'profile', 'admin', 'partner', 'help']);
  const requestedScreen = String(req.body?.targetScreen || '').trim();
  const targetScreen = (
    allowedScreens.has(requestedScreen)
      ? requestedScreen
      : audience === 'partner'
        ? 'partner'
        : audience === 'admin'
          ? 'admin'
          : 'home'
  ) as 'home' | 'services' | 'applications' | 'profile' | 'admin' | 'partner' | 'help';
  const recipientScope =
    audience === 'customer'
      ? 'role:customer'
      : audience === 'partner'
        ? 'role:partner'
        : audience === 'admin'
          ? 'role:admin'
          : 'all';
  const item = pushNotification({
    recipientScope,
    kind: 'status',
    title,
    message,
    targetScreen,
  });
  logAudit({
    actorId: req.user!.id,
    actorLabel: req.user!.fullName,
    actorRole: 'admin',
    action: 'broadcast_sent',
    targetSummary: `${audience}: ${title}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return res.status(201).json({
    notificationId: item.id,
    notification: {
      id: item.id,
      title: item.title,
      message: item.message,
      audience,
      recipientScope: item.recipientScope,
      targetScreen: item.targetScreen,
      timestamp: item.timestamp,
    },
  });
}
