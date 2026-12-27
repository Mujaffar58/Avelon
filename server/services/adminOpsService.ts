import {
  applicationsStore,
  runtimeState,
} from '../repositories/store.js';
import { buildPayoutRow } from '../utils/formatting.js';

export function computeAdminAnalytics() {
  const allApps = Array.from(applicationsStore.values());
  let totalGovtFees = 0;
  let totalServiceRevenue = 0;
  let totalGst = 0;
  let totalPartnerPayouts = 0;
  let settledPayouts = 0;
  let pendingPayouts = 0;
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
      totalGovtFees += a.govtFee;
      totalServiceRevenue += a.serviceFee;
      totalGst += a.gstAmount;
      totalPartnerPayouts += row.partnerShare;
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
      catEntry.govtFees += a.govtFee;
      catEntry.serviceRevenue += a.serviceFee;
      byCategoryMap.set(a.categoryLabel, catEntry);
      statusCountMap.set(a.status, (statusCountMap.get(a.status) || 0) + 1);
      return row;
    });

  return {
    commissionRatePercent: runtimeState.commissionRatePercent,
    totals: {
      totalApplications: allApps.length,
      totalGovtFees,
      totalServiceRevenue,
      totalGst,
      totalPartnerPayouts,
      settledPayouts,
      pendingPayouts,
      platformNetRevenue: totalServiceRevenue - totalPartnerPayouts,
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
