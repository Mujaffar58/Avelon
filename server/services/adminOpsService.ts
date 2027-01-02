import {
  applicationsStore,
  paymentTransactionsStore,
  runtimeState,
} from '../repositories/store.js';
import type { PaymentTransaction } from '../types/index.js';
import { buildPayoutRow } from '../utils/formatting.js';

export function getDeduplicatedRefundedPaise(tx: PaymentTransaction): number {
  const maxPaise = Math.max(0, Math.round(tx.expectedAmountPaise || 0));
  if (Array.isArray(tx.refundEvents) && tx.refundEvents.length > 0) {
    const seen = new Map<string, number>();
    for (const ev of tx.refundEvents) {
      if (!ev || typeof ev.refundId !== 'string' || !ev.refundId.trim()) continue;
      if (typeof ev.amountPaise !== 'number' || !Number.isFinite(ev.amountPaise) || ev.amountPaise <= 0) {
        continue;
      }
      if (!seen.has(ev.refundId)) {
        seen.set(ev.refundId, Math.round(ev.amountPaise));
      }
    }
    let sum = 0;
    for (const val of seen.values()) sum += val;
    return Math.min(maxPaise, sum);
  }
  const fallback =
    typeof tx.refundedTotalPaise === 'number' && Number.isFinite(tx.refundedTotalPaise)
      ? tx.refundedTotalPaise
      : typeof tx.refundAmountPaise === 'number' && Number.isFinite(tx.refundAmountPaise)
        ? tx.refundAmountPaise
        : 0;
  return Math.min(maxPaise, Math.max(0, Math.round(fallback)));
}

function isCapturedTransaction(tx: PaymentTransaction): boolean {
  if (
    tx.status === 'successful' ||
    tx.status === 'verified' ||
    tx.status === 'refund_completed' ||
    tx.status === 'refund_initiated'
  ) {
    return true;
  }
  return getDeduplicatedRefundedPaise(tx) > 0;
}

export function computeAdminAnalytics() {
  const allApps = Array.from(applicationsStore.values());
  const allTx = Array.from(paymentTransactionsStore.values());

  // Index captured transactions by orderId and applicationId (preventing double counting)
  const txByAppId = new Map<string, PaymentTransaction>();
  const txByOrderId = new Map<string, PaymentTransaction>();
  let gatewayCapturedAmountPaise = 0;
  let gatewayRefundedAmountPaise = 0;
  let pendingReconciliationAmountPaise = 0;
  let partialRefundPendingCount = 0;
  let fullRefundCount = 0;
  let failedRefundRequestCount = 0;
  let pendingRefundRequestCount = 0;

  for (const tx of allTx) {
    txByOrderId.set(tx.orderId, tx);
    if (tx.applicationId && !txByAppId.has(tx.applicationId)) {
      txByAppId.set(tx.applicationId, tx);
    }
    if (Array.isArray(tx.refundRequests)) {
      for (const req of tx.refundRequests) {
        if (req.status === 'failed') failedRefundRequestCount += 1;
        else if (req.status === 'pending') pendingRefundRequestCount += 1;
      }
    }
    if (!isCapturedTransaction(tx)) continue;

    const capturedPaise = Math.max(0, Math.round(tx.expectedAmountPaise || 0));
    const refundedPaise = getDeduplicatedRefundedPaise(tx);
    gatewayCapturedAmountPaise += capturedPaise;
    gatewayRefundedAmountPaise += refundedPaise;

    if (
      tx.status === 'refund_completed' ||
      tx.refundState === 'full_refunded' ||
      (capturedPaise > 0 && refundedPaise >= capturedPaise)
    ) {
      fullRefundCount += 1;
    } else if (
      tx.refundState === 'partial_pending_reconciliation' ||
      tx.status === 'refund_initiated' ||
      (refundedPaise > 0 && refundedPaise < capturedPaise)
    ) {
      partialRefundPendingCount += 1;
      pendingReconciliationAmountPaise += Math.max(0, capturedPaise - refundedPaise);
    }
  }

  let totalGovtFees = 0;
  let totalServiceRevenue = 0;
  let totalGst = 0;
  let manualVerifiedAmountPaise = 0;
  let totalPartnerPayouts = 0;
  let settledPayouts = 0;
  let pendingPayouts = 0;
  let pendingOrderValue = 0;
  let pendingPaymentApplications = 0;
  let refundedApplications = 0;
  let partialRefundApplications = 0;
  let cancelledOrRejectedApplications = 0;
  let onTrackCount = 0;
  let dueSoonCount = 0;
  let overdueCount = 0;
  let completedCount = 0;

  const byCategoryMap = new Map<
    string,
    { category: string; applications: number; govtFees: number; serviceRevenue: number }
  >();
  const statusCountMap = new Map<string, number>();

  const payoutLedger = allApps
    .sort((a, b) => b.id.localeCompare(a.id))
    .map((a) => {
      const row = buildPayoutRow(a, runtimeState.commissionRatePercent);
      const linkedTx =
        (a.razorpayOrderId ? txByOrderId.get(a.razorpayOrderId) : undefined) ||
        txByAppId.get(a.id);

      const isCancelledOrRejected = a.status === 'Cancelled' || a.status === 'Rejected';
      const txRefundedPaise = linkedTx ? getDeduplicatedRefundedPaise(linkedTx) : 0;
      const txCapturedPaise = linkedTx ? Math.max(0, Math.round(linkedTx.expectedAmountPaise || 0)) : 0;
      const isFullRefund =
        a.status === 'Refunded' ||
        a.paymentStatus === 'refund_completed' ||
        linkedTx?.status === 'refund_completed' ||
        linkedTx?.refundState === 'full_refunded' ||
        (txCapturedPaise > 0 && txRefundedPaise >= txCapturedPaise);
      const isPartialRefund =
        !isFullRefund &&
        Boolean(
          linkedTx &&
            (linkedTx.refundState === 'partial_pending_reconciliation' ||
              linkedTx.status === 'refund_initiated' ||
              (txRefundedPaise > 0 && txRefundedPaise < txCapturedPaise))
        );
      const isPaid =
        !isCancelledOrRejected &&
        !isFullRefund &&
        (a.paymentStatus === 'verified' || a.paymentStatus === 'successful');

      // Manual verified revenue (applications verified without a gateway PaymentTransaction)
      if (isPaid && !linkedTx && a.paymentVerificationSource !== 'gateway') {
        manualVerifiedAmountPaise += Math.max(0, Math.round((a.totalAmount || 0) * 100));
      }

      if (isFullRefund) {
        refundedApplications += 1;
      } else if (isCancelledOrRejected) {
        cancelledOrRejectedApplications += 1;
      } else if (isPaid) {
        if (isPartialRefund && txCapturedPaise > 0) {
          // Exclude refunded portion proportionally from realized revenue breakdown
          partialRefundApplications += 1;
          const retainedRatio = Math.max(0, (txCapturedPaise - txRefundedPaise) / txCapturedPaise);
          totalGovtFees += Math.round(a.govtFee * retainedRatio);
          totalServiceRevenue += Math.round(a.serviceFee * retainedRatio);
          totalGst += Math.round(a.gstAmount * retainedRatio);
        } else {
          totalGovtFees += a.govtFee;
          totalServiceRevenue += a.serviceFee;
          totalGst += a.gstAmount;
        }
      } else {
        pendingPaymentApplications += 1;
        pendingOrderValue += a.totalAmount;
      }

      if (
        row.payoutStatus === 'settled' ||
        row.payoutStatus === 'pending' ||
        row.payoutStatus === 'on_hold'
      ) {
        totalPartnerPayouts += row.partnerShare;
      }
      if (row.payoutStatus === 'settled') settledPayouts += row.partnerShare;
      if (row.payoutStatus === 'pending' || row.payoutStatus === 'on_hold') {
        pendingPayouts += row.partnerShare;
      }
      if (row.slaState === 'completed') completedCount += 1;
      else if (row.slaState === 'overdue') overdueCount += 1;
      else if (row.slaState === 'due_soon') dueSoonCount += 1;
      else onTrackCount += 1;

      const catEntry = byCategoryMap.get(a.categoryLabel) || {
        category: a.categoryLabel,
        applications: 0,
        govtFees: 0,
        serviceRevenue: 0,
      };
      catEntry.applications += 1;
      if (isPaid && !isFullRefund) {
        if (isPartialRefund && txCapturedPaise > 0) {
          const retainedRatio = Math.max(0, (txCapturedPaise - txRefundedPaise) / txCapturedPaise);
          catEntry.govtFees += Math.round(a.govtFee * retainedRatio);
          catEntry.serviceRevenue += Math.round(a.serviceFee * retainedRatio);
        } else {
          catEntry.govtFees += a.govtFee;
          catEntry.serviceRevenue += a.serviceFee;
        }
      }
      byCategoryMap.set(a.categoryLabel, catEntry);
      statusCountMap.set(a.status, (statusCountMap.get(a.status) || 0) + 1);
      return row;
    });

  const grossCapturedAmountPaise = gatewayCapturedAmountPaise + manualVerifiedAmountPaise;
  const refundedAmountPaise = gatewayRefundedAmountPaise;
  const netRealizedAmountPaise = Math.max(0, grossCapturedAmountPaise - refundedAmountPaise);
  const ledgerReconciled =
    grossCapturedAmountPaise - refundedAmountPaise === netRealizedAmountPaise;

  const grossCapturedRevenue = Math.round(grossCapturedAmountPaise / 100);
  const refundedAmount = Math.round(refundedAmountPaise / 100);
  const netRealizedRevenue = Math.round(netRealizedAmountPaise / 100);
  const pendingReconciliationAmount = Math.round(pendingReconciliationAmountPaise / 100);

  return {
    commissionRatePercent: runtimeState.commissionRatePercent,
    reconciliation: {
      gatewayTransactionCount: allTx.filter(isCapturedTransaction).length,
      gatewayCapturedAmountPaise,
      manualVerifiedAmountPaise,
      grossCapturedAmountPaise,
      refundedAmountPaise,
      netRealizedAmountPaise,
      pendingReconciliationAmountPaise,
      grossCapturedRevenue,
      refundedAmount,
      netRealizedRevenue,
      pendingReconciliationAmount,
      partialRefundPendingCount,
      fullRefundCount,
      pendingRefundRequestCount,
      failedRefundRequestCount,
      ledgerReconciled,
    },
    totals: {
      totalApplications: allApps.length,
      totalGovtFees,
      totalServiceRevenue,
      totalGst,
      totalPartnerPayouts,
      settledPayouts,
      pendingPayouts,
      pendingPaymentApplications,
      pendingOrderValue,
      refundedApplications,
      partialRefundApplications,
      cancelledOrRejectedApplications,
      grossCapturedAmountPaise,
      refundedAmountPaise,
      netRealizedAmountPaise,
      pendingReconciliationAmountPaise,
      grossCapturedRevenue,
      refundedAmount,
      netRealizedRevenue,
      pendingReconciliationAmount,
      ledgerReconciled,
      platformNetRevenue: totalServiceRevenue - settledPayouts,
      onTrackCount,
      dueSoonCount,
      overdueCount,
      completedCount,
    },
    byCategory: Array.from(byCategoryMap.values()),
    byStatus: Array.from(statusCountMap.entries()).map(([status, count]) => ({
      status,
      count,
    })),
    payoutLedger,
  };
}
