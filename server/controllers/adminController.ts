import crypto from 'crypto';
import type { Response } from 'express';
import { canAccessNotification } from '../middleware/authorization.js';
import {
  getAdminPersistenceDiagnostics,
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
  pushNotification,
  runtimeState,
  ticketsStore,
  usersStore,
  vaultMetaStore,
} from '../repositories/store.js';
import { computeAdminAnalytics } from '../services/adminOpsService.js';
import { decidePartnerApplicant, serializeUser } from '../services/authService.js';
import type { AuditAction, AuthedRequest, ServerSupportTicket } from '../types/index.js';
import { buildPayoutRow, displayDate, formatTimeAgo } from '../utils/formatting.js';
import { VALID_TICKET_CATEGORIES } from '../validators/index.js';

const ALLOWED_CLIENT_AUDIT_ACTIONS = new Set<AuditAction>([
  'app_assigned',
  'status_updated',
  'remark_added',
  'internal_note_added',
  'commission_updated',
  'payout_settled',
  'ticket_updated',
  'broadcast_sent',
]);

export function handleAdminAudit(_req: AuthedRequest, res: Response) {
  return res.json({ events: auditLogStore.slice(0, 120) });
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
  const partners = Array.from(usersStore.values())
    .filter((u) => u.partnerDetails || u.role === 'partner' || u.role === 'partner_pending')
    .map(serializeUser);
  return res.json({ partners });
}

export async function handleAdminPartnerDecision(req: AuthedRequest, res: Response) {
  const decision = req.body?.decision === 'approve' ? 'approve' : 'reject';
  const result = decidePartnerApplicant(req.user!, String(req.params.userId || ''), decision);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  await flushOperationalStateAsync();
  return res.json({ partner: result.partner });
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
  const rows = Array.from(applicationsStore.values())
    .filter((a) =>
      req.user!.role === 'admin'
        ? Boolean(a.assignedPartnerUserId)
        : a.assignedPartnerUserId === req.user!.id
    )
    .map((a) => buildPayoutRow(a, runtimeState.commissionRatePercent));
  const settledAmount = rows
    .filter((r) => r.payoutStatus === 'settled')
    .reduce((sum, r) => sum + r.partnerShare, 0);
  const pendingAmount = rows
    .filter((r) => r.payoutStatus === 'pending' || r.payoutStatus === 'on_hold')
    .reduce((sum, r) => sum + r.partnerShare, 0);
  const totalEarned = settledAmount + pendingAmount;
  return res.json({
    commissionRatePercent: runtimeState.commissionRatePercent,
    totalEarned,
    settledAmount,
    pendingAmount,
    settledTotal: settledAmount,
    pendingTotal: pendingAmount,
    rows,
  });
}

export function handleListNotifications(req: AuthedRequest, res: Response) {
  const user = req.user!;
  const visible = notificationsStore
    .filter((n) => canAccessNotification(user, n))
    .slice(0, 50)
    .map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      message: n.message,
      targetScreen: n.targetScreen,
      timestamp: n.timestamp,
      read: n.readBy.has(user.id),
    }));
  const unreadCount = visible.filter((n) => !n.read).length;
  return res.json({ notifications: visible, unreadCount });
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

export function handleListTickets(req: AuthedRequest, res: Response) {
  const mine = Array.from(ticketsStore.values()).filter((t) => t.ownerId === req.user!.id);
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
  const now = formatTimeAgo(new Date());
  const ticket: ServerSupportTicket = {
    id: `TKT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    ownerId: req.user!.id,
    ownerName: req.user!.fullName,
    ownerEmail: req.user!.email,
    subject,
    category,
    relatedAppId:
      typeof req.body?.relatedAppId === 'string'
        ? req.body.relatedAppId.trim().slice(0, 64)
        : undefined,
    message,
    status: 'Open',
    createdAt: now,
    updatedAt: now,
  };
  ticketsStore.set(ticket.id, ticket);
  markTicketDirty(ticket);
  pushNotification({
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
  return res.status(201).json({ ticket });
}

export function handleAdminListTickets(_req: AuthedRequest, res: Response) {
  const tickets = Array.from(ticketsStore.values());
  const counts = {
    open: tickets.filter((t) => t.status === 'Open').length,
    inProgress: tickets.filter((t) => t.status === 'In Progress').length,
    resolved: tickets.filter((t) => t.status === 'Resolved').length,
    total: tickets.length,
  };
  return res.json({ tickets, counts });
}

export async function handleAdminUpdateTicketStatus(req: AuthedRequest, res: Response) {
  const ticket = ticketsStore.get(String(req.params.id || ''));
  if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
  const status = String(req.body?.status || '') as ServerSupportTicket['status'];
  if (status !== 'Open' && status !== 'In Progress' && status !== 'Resolved') {
    return res.status(400).json({ error: 'Invalid ticket status.' });
  }
  ticket.status = status;
  if (typeof req.body?.adminReply === 'string') {
    ticket.adminReply = req.body.adminReply.trim().slice(0, 600);
  }
  ticket.updatedAt = formatTimeAgo(new Date());
  markTicketDirty(ticket);
  pushNotification({
    recipientScope: `user:${ticket.ownerId}`,
    kind: 'status',
    title: `Ticket ${ticket.id} · ${status}`,
    message: ticket.adminReply || `Your support ticket status changed to ${status}.`,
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
