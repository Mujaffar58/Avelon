import type { ServerApplication, SlaState, PayoutStatus } from '../types/index.js';

export function displayDate(): string {
  return new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function shortTimestamp(): string {
  return new Date().toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatTimeAgo(date: Date): string {
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function computeSlaInfo(app: ServerApplication): { slaState: SlaState; ageHours: number } {
  const terminal =
    app.status === 'Completed' ||
    app.status === 'PAN Allotted' ||
    app.status === 'Approved / Issued / Updated' ||
    app.status === 'Rejected' ||
    app.status === 'Cancelled' ||
    app.status === 'Refunded';
  const ageHours = Math.max(0, Math.round((Date.now() - app.createdAtMs) / (1000 * 60 * 60)));
  if (terminal) {
    return { slaState: 'completed', ageHours };
  }
  if (ageHours >= 48 || app.escalated) {
    return { slaState: 'overdue', ageHours };
  }
  if (ageHours >= 24) {
    return { slaState: 'due_soon', ageHours };
  }
  return { slaState: 'on_track', ageHours };
}

export function buildPayoutRow(app: ServerApplication, commissionRatePercent: number) {
  const { slaState, ageHours } = computeSlaInfo(app);
  const isPartnerAssigned = Boolean(app.assignedPartnerUserId);
  const isVoidedCase =
    app.status === 'Cancelled' ||
    app.status === 'Rejected' ||
    app.status === 'Refunded' ||
    app.paymentStatus === 'refund_completed' ||
    app.paymentStatus === 'failed' ||
    app.paymentStatus === 'cancelled';
  const isPaymentVerified =
    app.paymentStatus === 'verified' || app.paymentStatus === 'successful';
  const isSettled = app.payoutStatus === 'settled';
  const partnerShare =
    isPartnerAssigned && (!isVoidedCase || isSettled)
      ? Math.round((app.serviceFee * commissionRatePercent) / 100)
      : 0;
  const platformShare = Math.max(0, app.serviceFee - partnerShare);

  let derivedPayoutStatus: PayoutStatus = app.payoutStatus;
  if (!isPartnerAssigned) {
    derivedPayoutStatus = 'not_applicable';
  } else if (isSettled) {
    derivedPayoutStatus = 'settled';
  } else if (isVoidedCase) {
    derivedPayoutStatus = 'not_applicable';
  } else if (
    isPaymentVerified &&
    (app.status === 'Completed' ||
      app.status === 'PAN Allotted' ||
      app.status === 'Approved / Issued / Updated')
  ) {
    derivedPayoutStatus = 'pending';
  } else {
    derivedPayoutStatus = 'on_hold';
  }

  return {
    appId: app.id,
    applicationId: app.id,
    serviceTitle: app.serviceTitle,
    categoryLabel: app.categoryLabel,
    status: app.status,
    assignedTo: app.assignedTo,
    assignedTeamType: app.assignedTeamType,
    assignedPartnerUserId: app.assignedPartnerUserId,
    govtFee: app.govtFee,
    serviceFee: app.serviceFee,
    gstAmount: app.gstAmount,
    totalAmount: app.totalAmount,
    commissionRatePercent: isPartnerAssigned ? commissionRatePercent : 0,
    partnerShare,
    platformNet: platformShare,
    platformShare,
    payoutStatus: derivedPayoutStatus,
    settledAt: app.settledAt,
    slaState,
    ageHours,
    escalated: app.escalated,
    submittedAt: app.submittedAt,
  };
}
