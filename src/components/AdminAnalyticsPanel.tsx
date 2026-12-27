import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import {
  AdminAnalyticsPayload,
  ApplicationRecord,
  PayoutStatus,
} from '../types/avelon';
import { updateApplicationInFirestore } from '../services/firestoreSync';
import { downloadCsvReport } from '../utils/csvExport';
import { formatINR } from '../utils/security';
import {
  fetchAdminAnalytics,
  settlePartnerPayout,
  updateCommissionRate,
} from '../utils/workflowApi';

interface AdminAnalyticsPanelProps {
  applications: ApplicationRecord[];
  cardSurface: string;
  isAuthenticatedAdmin: boolean;
  isFirebaseAdmin?: boolean;
  hasServerAdminSession?: boolean;
  onOpenAdminLogin: () => void;
}

function buildPreviewAnalytics(apps: ApplicationRecord[], rate: number): AdminAnalyticsPayload {
  const byCategoryMap = new Map<
    string,
    { category: string; applications: number; govtFees: number; serviceRevenue: number }
  >();
  const byStatusMap = new Map<string, number>();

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

  const payoutLedger = apps.map((a) => {
    const isPartner =
      a.assignedTo !== 'Unassigned' &&
      !a.assignedTo.toLowerCase().includes('internal ops');
    const partnerShare = isPartner ? Math.round((a.serviceFee * rate) / 100) : 0;
    const payoutStatus: PayoutStatus = isPartner
      ? a.payoutStatus || (a.status === 'Completed' ? 'settled' : 'pending')
      : 'not_applicable';
    const slaState =
      a.slaState || (a.status === 'Completed' ? 'completed' : 'on_track');

    totalGovtFees += a.govtFee;
    totalServiceRevenue += a.serviceFee;
    totalGst += a.gstAmount;
    totalPartnerPayouts += partnerShare;
    if (payoutStatus === 'settled') settledPayouts += partnerShare;
    if (payoutStatus === 'pending' || payoutStatus === 'on_hold') {
      pendingPayouts += partnerShare;
    }

    if (slaState === 'completed') completedCount += 1;
    else if (slaState === 'overdue') overdueCount += 1;
    else if (slaState === 'due_soon') dueSoonCount += 1;
    else onTrackCount += 1;

    const c = byCategoryMap.get(a.categoryLabel) || {
      category: a.categoryLabel,
      applications: 0,
      govtFees: 0,
      serviceRevenue: 0,
    };
    c.applications += 1;
    c.govtFees += a.govtFee;
    c.serviceRevenue += a.serviceFee;
    byCategoryMap.set(a.categoryLabel, c);
    byStatusMap.set(a.status, (byStatusMap.get(a.status) || 0) + 1);

    return {
      appId: a.id,
      serviceTitle: a.serviceTitle,
      categoryLabel: a.categoryLabel,
      assignedTo: a.assignedTo,
      assignedTeamType: a.assignedTeamType,
      status: a.status,
      govtFee: a.govtFee,
      serviceFee: a.serviceFee,
      gstAmount: a.gstAmount,
      commissionRatePercent: isPartner ? rate : 0,
      partnerShare,
      platformNet: a.serviceFee - partnerShare,
      payoutStatus,
      settledAt: a.settledAt,
      submittedAt: a.submittedAt,
      slaState,
    };
  });

  return {
    commissionRatePercent: rate,
    totals: {
      totalApplications: apps.length,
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
    byStatus: Array.from(byStatusMap.entries()).map(([status, count]) => ({
      status,
      count,
    })),
    payoutLedger,
  };
}

export function AdminAnalyticsPanel({
  applications,
  cardSurface,
  isAuthenticatedAdmin,
  isFirebaseAdmin = false,
  hasServerAdminSession = false,
  onOpenAdminLogin,
}: AdminAnalyticsPanelProps) {
  const [serverData, setServerData] = useState<AdminAnalyticsPayload | null>(null);
  const [previewRate, setPreviewRate] = useState(60);
  const [rateDraft, setRateDraft] = useState(60);
  const [loading, setLoading] = useState(false);
  const [savingRate, setSavingRate] = useState(false);
  const [feedback, setFeedback] = useState('');

  const loadAnalytics = useCallback(async () => {
    if (!hasServerAdminSession) {
      setServerData(null);
      return;
    }
    setLoading(true);
    const res = await fetchAdminAnalytics();
    setLoading(false);
    if (res.ok) {
      setServerData(res.data);
      setRateDraft(res.data.commissionRatePercent);
    }
  }, [hasServerAdminSession]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const data = useMemo(() => {
    if (hasServerAdminSession && serverData) return serverData;
    return buildPreviewAnalytics(applications, previewRate);
  }, [hasServerAdminSession, serverData, applications, previewRate]);

  const handleSaveCommission = async () => {
    setFeedback('');
    if (!hasServerAdminSession) {
      setPreviewRate(rateDraft);
      setFeedback(`Commission split applied to view (${rateDraft}%).`);
      return;
    }
    setSavingRate(true);
    const res = await updateCommissionRate(rateDraft);
    setSavingRate(false);
    if (!res.ok) {
      setFeedback(res.err.error);
      return;
    }
    setFeedback(`Partner commission split updated to ${res.data.commissionRatePercent}%.`);
    void loadAnalytics();
  };

  const handlePayoutChange = async (
    appId: string,
    status: Exclude<PayoutStatus, 'not_applicable'>
  ) => {
    setFeedback('');
    if (!isAuthenticatedAdmin) {
      setFeedback('Sign in as Admin to update live payout settlement statuses.');
      return;
    }
    let saved = false;
    if (hasServerAdminSession) {
      const res = await settlePartnerPayout(appId, status);
      if (res.ok) saved = true;
    }
    if (isFirebaseAdmin) {
      try {
        await updateApplicationInFirestore(appId, {
          payoutStatus: status,
          settledAt:
            status === 'settled'
              ? new Date().toLocaleDateString('en-IN', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric',
                })
              : '',
        });
        saved = true;
      } catch (err) {
        console.error(err);
      }
    }
    if (saved) {
      setFeedback(`Payout for ${appId} marked ${status.replace('_', ' ')}.`);
      void loadAnalytics();
    } else {
      setFeedback('Unable to update payout status right now.');
    }
  };

  const handleExportLedgerCsv = () => {
    downloadCsvReport(
      'avelon-payout-ledger',
      [
        'Application ID',
        'Service',
        'Category',
        'Assigned Handler',
        'Status',
        'SLA',
        'Govt Fee (INR)',
        'Service Fee (INR)',
        'GST (INR)',
        'Commission %',
        'Partner Share (INR)',
        'Platform Net (INR)',
        'Payout Status',
        'Settled Date',
      ],
      data.payoutLedger.map((r) => [
        r.appId,
        r.serviceTitle,
        r.categoryLabel,
        r.assignedTo,
        r.status,
        r.slaState,
        r.govtFee,
        r.serviceFee,
        r.gstAmount,
        r.commissionRatePercent,
        r.partnerShare,
        r.platformNet,
        r.payoutStatus,
        r.settledAt || '',
      ])
    );
  };

  return (
    <div className="space-y-5">
      {!isAuthenticatedAdmin && (
        <div className={`${cardSurface} p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs`}>
          <span className="text-slate-600 dark:text-slate-400">
            Showing preview analytics computed from queue snapshot. Sign in as Admin to save commission changes and settle live partner payouts.
          </span>
          <button
            type="button"
            onClick={onOpenAdminLogin}
            className="min-h-[34px] px-4 rounded-full bg-accent font-semibold shrink-0 cursor-pointer"
          >
            Admin Sign In
          </button>
        </div>
      )}

      {feedback && (
        <p
          role="status"
          className="rounded-xl bg-accent-soft px-4 py-2.5 text-xs font-medium text-accent"
        >
          {feedback}
        </p>
      )}

      {/* KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Service Revenue</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 dark:text-white tabular-nums">
            {formatINR(data.totals.totalServiceRevenue)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            GST collected: {formatINR(data.totals.totalGst)}
          </p>
        </div>

        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Platform Net</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-accent tabular-nums">
            {formatINR(data.totals.platformNetRevenue)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            After {data.commissionRatePercent}% partner split
          </p>
        </div>

        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Partner Payouts</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatINR(data.totals.totalPartnerPayouts)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Pending: {formatINR(data.totals.pendingPayouts)}
          </p>
        </div>

        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-accent" />
            SLA Health
          </p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="font-mono text-xl font-bold text-rose-600 dark:text-rose-400 tabular-nums">
              {data.totals.overdueCount}
            </span>
            <span className="text-[11px] text-slate-500">overdue</span>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {data.totals.dueSoonCount} due soon · {data.totals.onTrackCount} on track
          </p>
        </div>
      </section>

      {/* Charts Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={`${cardSurface} rounded-2xl p-5 min-w-0`}>
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Revenue by Category (INR)
            </h3>
            {hasServerAdminSession && (
              <button
                type="button"
                onClick={() => void loadAnalytics()}
                aria-label="Refresh analytics"
                className="text-slate-500 hover:text-accent cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
          <div className="h-[220px] w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.byCategory} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                <XAxis dataKey="category" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="serviceRevenue" name="Service Revenue" fill="#7C0B23" radius={[6, 6, 0, 0]} />
                <Bar dataKey="govtFees" name="Govt Fees" fill="#94A3B8" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className={`${cardSurface} rounded-2xl p-5 min-w-0`}>
          <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white mb-4">
            Applications by Status
          </h3>
          <div className="h-[220px] w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.byStatus} margin={{ top: 4, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                <XAxis dataKey="status" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" name="Cases" fill="#420714" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Commission Split Control */}
      <section className={`${cardSurface} rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4`}>
        <div className="space-y-1">
          <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-accent" />
            Default Partner Commission Split
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Applies only to Avelon service fees (government pass-through fees remain 100% exempt).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <input
            type="range"
            min={30}
            max={80}
            step={5}
            aria-label="Partner commission percentage"
            value={rateDraft}
            onChange={(e) => setRateDraft(Number(e.target.value))}
            className="w-32 accent-[#7C0B23]"
          />
          <span className="font-mono text-sm font-bold text-accent w-12 tabular-nums">
            {rateDraft}%
          </span>
          <button
            type="button"
            disabled={savingRate}
            onClick={() => void handleSaveCommission()}
            className="min-h-[36px] px-4 rounded-lg bg-accent text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {savingRate ? 'Saving…' : 'Apply Split'}
          </button>
        </div>
      </section>

      {/* Payout Settlement Ledger */}
      <section className={`${cardSurface} rounded-2xl overflow-hidden`}>
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Partner Payout Settlement Ledger
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Track partner commissions, SLA state, and mark settlements cleanly.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExportLedgerCsv}
            className="min-h-[36px] px-3.5 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Ledger CSV
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[780px] text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 bg-slate-50/70 dark:bg-slate-800/40">
                <th className="py-3 px-4">Application</th>
                <th className="py-3 px-4">Handler</th>
                <th className="py-3 px-4">SLA</th>
                <th className="py-3 px-4 text-right">Service Fee</th>
                <th className="py-3 px-4 text-right">Partner Share</th>
                <th className="py-3 px-4 text-right">Platform Net</th>
                <th className="py-3 px-4">Settlement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.payoutLedger.map((row, idx) => {
                const legacyRow = row as typeof row & { applicationId?: string; platformShare?: number };
                const rowId = row.appId || legacyRow.applicationId || `ledger-${idx}`;
                const platformNet =
                  typeof row.platformNet === 'number'
                    ? row.platformNet
                    : typeof legacyRow.platformShare === 'number'
                      ? legacyRow.platformShare
                      : Math.max(0, row.serviceFee - row.partnerShare);
                return (
                <tr key={rowId}>
                  <td className="py-3 px-4">
                    <p className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                      {rowId}
                    </p>
                    <p className="text-slate-500">{row.serviceTitle}</p>
                  </td>
                  <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                    {row.assignedTo}
                  </td>
                  <td className="py-3 px-4">
                    {row.slaState === 'overdue' ? (
                      <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Overdue
                      </span>
                    ) : row.slaState === 'due_soon' ? (
                      <span className="text-amber-700 dark:text-amber-400 font-semibold">
                        Due Soon
                      </span>
                    ) : row.slaState === 'completed' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Done
                      </span>
                    ) : (
                      <span className="text-slate-600 dark:text-slate-400">On Track</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {formatINR(row.serviceFee)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-semibold text-accent tabular-nums">
                    {formatINR(row.partnerShare)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {formatINR(platformNet)}
                  </td>
                  <td className="py-3 px-4">
                    {row.payoutStatus === 'not_applicable' ? (
                      <span className="text-slate-400">Internal Ops</span>
                    ) : (
                      <select
                        aria-label={`Payout status for ${rowId}`}
                        value={row.payoutStatus}
                        onChange={(e) =>
                          void handlePayoutChange(
                            rowId,
                            e.target.value as Exclude<PayoutStatus, 'not_applicable'>
                          )
                        }
                        className="min-h-[32px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      >
                        <option value="pending">Pending</option>
                        <option value="on_hold">On Hold</option>
                        <option value="settled">Settled</option>
                      </select>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
