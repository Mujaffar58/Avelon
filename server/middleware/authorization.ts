import type { NextFunction, Response } from 'express';
import type {
  AccountRole,
  AuthedRequest,
  CallerIdentity,
  EncryptedVaultFile,
  PaymentTransaction,
  ServerApplication,
  ServerNotification,
  ServerSupportTicket,
  WorkflowStatus,
} from '../types/index.js';
import { logAudit, usersStore } from '../repositories/store.js';

function isPartnerAccountEligible(actor: { id: string; role: AccountRole }): boolean {
  if (actor.role !== 'partner') return true;
  const user = usersStore.get(actor.id);
  if (!user) return true;
  if (user.status !== 'active') return false;
  if (user.partnerDetails?.status && user.partnerDetails.status !== 'approved') return false;
  return true;
}

export type Permission =
  | 'admin:console'
  | 'admin:catalogue:manage'
  | 'admin:partners:manage'
  | 'admin:payouts:settle'
  | 'admin:commission:manage'
  | 'admin:applications:read_all'
  | 'admin:applications:assign'
  | 'admin:applications:verify_payment'
  | 'admin:applications:update_status'
  | 'admin:applications:pan_details'
  | 'admin:tickets:manage'
  | 'admin:broadcast'
  | 'admin:audit:read'
  | 'admin:audit:write'
  | 'partner:applications:read_assigned'
  | 'partner:applications:update_assigned'
  | 'partner:payouts:read_own'
  | 'staff:applications:read_all'
  | 'staff:applications:remark'
  | 'staff:tickets:read_all';

/**
 * Single authoritative RBAC permission matrix.
 * 'staff' is explicitly restricted to least-privilege support/review duties
 * (no catalogue editing, no partner approvals, no payout settlements, no payment overrides).
 */
export const ROLE_PERMISSIONS: Readonly<Record<AccountRole, ReadonlySet<Permission>>> = {
  customer: new Set<Permission>(),
  partner_pending: new Set<Permission>(),
  partner: new Set<Permission>([
    'partner:applications:read_assigned',
    'partner:applications:update_assigned',
    'partner:payouts:read_own',
  ]),
  staff: new Set<Permission>([
    'staff:applications:read_all',
    'staff:applications:remark',
    'staff:tickets:read_all',
    'admin:applications:read_all',
    'admin:tickets:manage',
    'admin:audit:read',
  ]),
  admin: new Set<Permission>([
    'admin:console',
    'admin:catalogue:manage',
    'admin:partners:manage',
    'admin:payouts:settle',
    'admin:commission:manage',
    'admin:applications:read_all',
    'admin:applications:assign',
    'admin:applications:verify_payment',
    'admin:applications:update_status',
    'admin:applications:pan_details',
    'admin:tickets:manage',
    'admin:broadcast',
    'admin:audit:read',
    'admin:audit:write',
    'partner:applications:read_assigned',
    'partner:applications:update_assigned',
    'partner:payouts:read_own',
    'staff:applications:read_all',
    'staff:applications:remark',
    'staff:tickets:read_all',
  ]),
};

export const TERMINAL_APPLICATION_STATUSES = new Set<WorkflowStatus>([
  'Completed',
  'Rejected',
  'Cancelled',
]);

/**
 * Synchronized with firestore.rules partner update branch.
 * Partners may NOT set payment/refund/rejection/cancellation/admin-verified statuses.
 */
export const ALLOWED_PARTNER_STATUSES = new Set<WorkflowStatus>([
  'In Review',
  'Action Required',
  'Under Review',
  'Documents Required',
  'Correction Required',
  'Ready for Official Submission',
  'Appointment / Visit Required',
  'Authority Processing',
  'Processing',
  'Completed',
]);

export const CUSTOMER_RESUBMITTABLE_STATUSES = new Set<WorkflowStatus>([
  'Documents Required',
  'Correction Required',
  'Action Required',
]);

export function hasPermission(role: AccountRole | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

function getActor(req: AuthedRequest): { id: string; fullName: string; role: AccountRole } | null {
  if (req.user) return { id: req.user.id, fullName: req.user.fullName, role: req.user.role };
  if (req.caller) return { id: req.caller.id, fullName: req.caller.fullName, role: req.caller.role };
  return null;
}

function deny(
  req: AuthedRequest,
  res: Response,
  reason: string
) {
  const actor = getActor(req);
  logAudit({
    actorId: actor?.id || 'anonymous',
    actorLabel: actor?.fullName || 'Unauthenticated',
    actorRole: actor?.role || 'anonymous',
    action: 'rbac_denied',
    targetSummary: `${req.method} ${req.path}: ${reason}`,
    outcome: 'blocked',
  });
  return res.status(403).json({ error: reason });
}

export function requireRoles(...allowedRoles: AccountRole[]) {
  const allowed = new Set<AccountRole>(allowedRoles);
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const actor = getActor(req);
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    if (!allowed.has(actor.role)) {
      return deny(req, res, 'You do not have permission to access this resource.');
    }
    return next();
  };
}

export function requirePermission(permission: Permission) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const actor = getActor(req);
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    if (!hasPermission(actor.role, permission)) {
      return deny(req, res, 'Insufficient permissions for this action.');
    }
    return next();
  };
}

// ---- Centralized Resource-Ownership Policy Helpers ----

export type PolicyActor = Pick<CallerIdentity, 'id' | 'role'>;

export function canReadApplication(actor: PolicyActor, app: ServerApplication): boolean {
  if (actor.role === 'admin' || actor.role === 'staff') return true;
  if (app.ownerId === actor.id) return true;
  if (actor.role === 'partner' && app.assignedPartnerUserId === actor.id) {
    return isPartnerAccountEligible(actor);
  }
  return false;
}

export function isPartnerAssignedToApplication(actor: PolicyActor, app: ServerApplication): boolean {
  if (actor.role === 'admin') return true;
  if (actor.role !== 'partner') return false;
  if (!isPartnerAccountEligible(actor)) return false;
  return app.assignedPartnerUserId === actor.id;
}

export function canUpdateApplicationStatus(
  actor: PolicyActor,
  app: ServerApplication,
  nextStatus: WorkflowStatus
): { allowed: boolean; reason?: string } {
  if (actor.role === 'admin') {
    return { allowed: true };
  }
  if (TERMINAL_APPLICATION_STATUSES.has(app.status)) {
    return { allowed: false, reason: 'Application is in a terminal state and cannot be modified.' };
  }
  if (actor.role === 'partner') {
    if (!isPartnerAccountEligible(actor)) {
      return { allowed: false, reason: 'Suspended or unapproved partner accounts cannot update applications.' };
    }
    if (app.assignedPartnerUserId !== actor.id) {
      return { allowed: false, reason: 'Not assigned to this application.' };
    }
    if (!ALLOWED_PARTNER_STATUSES.has(nextStatus)) {
      return { allowed: false, reason: 'Partners cannot assign this workflow status.' };
    }
    return { allowed: true };
  }
  return { allowed: false, reason: 'Not authorized to change application status.' };
}

export function canResubmitApplication(
  actor: PolicyActor,
  app: ServerApplication
): { allowed: boolean; reason?: string } {
  if (actor.role === 'admin') return { allowed: true };
  if (app.ownerId !== actor.id) {
    return { allowed: false, reason: 'Not authorized to update this application.' };
  }
  if (TERMINAL_APPLICATION_STATUSES.has(app.status)) {
    return { allowed: false, reason: 'Completed, rejected, or cancelled applications cannot be resubmitted.' };
  }
  if (!CUSTOMER_RESUBMITTABLE_STATUSES.has(app.status)) {
    return { allowed: false, reason: 'Document resubmission is only allowed when requested by the desk.' };
  }
  return { allowed: true };
}

export function canEscalateApplication(
  actor: PolicyActor,
  app: ServerApplication
): { allowed: boolean; reason?: string } {
  if (actor.role === 'admin') return { allowed: true };
  if (app.ownerId !== actor.id) {
    return { allowed: false, reason: 'Not authorized to escalate this application.' };
  }
  if (TERMINAL_APPLICATION_STATUSES.has(app.status)) {
    return { allowed: false, reason: 'Closed applications cannot be escalated.' };
  }
  return { allowed: true };
}

export function canAccessApplicationThread(actor: PolicyActor, app: ServerApplication): boolean {
  if (actor.role === 'admin' || actor.role === 'staff') return true;
  if (app.ownerId === actor.id) return true;
  if (actor.role === 'partner' && app.assignedPartnerUserId === actor.id) {
    return isPartnerAccountEligible(actor);
  }
  return false;
}

export function canAccessPayment(actor: PolicyActor, tx: PaymentTransaction): boolean {
  if (actor.role === 'admin') return true;
  return tx.ownerId === actor.id;
}

export function canAccessVaultFile(
  actor: PolicyActor,
  entry: EncryptedVaultFile,
  lookupApp: (appId: string) => ServerApplication | undefined
): boolean {
  if (actor.role === 'admin') return true;
  if (entry.ownerId === actor.id) return true;
  if (actor.role === 'partner' && entry.linkedAppId) {
    if (!isPartnerAccountEligible(actor)) return false;
    const app = lookupApp(entry.linkedAppId);
    return Boolean(app && app.assignedPartnerUserId === actor.id);
  }
  return false;
}

export function canDeleteVaultFile(actor: PolicyActor, entry: EncryptedVaultFile): boolean {
  return actor.role === 'admin' || entry.ownerId === actor.id;
}

export function canAccessNotification(actor: PolicyActor, notif: ServerNotification): boolean {
  if (notif.recipientScope === 'all') return true;
  if (notif.recipientScope === 'role:customer') {
    return actor.role === 'customer' || actor.role === 'partner_pending';
  }
  if (notif.recipientScope === 'role:admin' && (actor.role === 'admin' || actor.role === 'staff')) {
    return true;
  }
  if (
    notif.recipientScope === 'role:partner' &&
    (actor.role === 'partner' || actor.role === 'admin')
  ) {
    return true;
  }
  return notif.recipientScope === `user:${actor.id}`;
}

export function canModifyTicket(actor: PolicyActor, ticket: ServerSupportTicket): boolean {
  return actor.role === 'admin' || actor.role === 'staff' || ticket.ownerId === actor.id;
}
