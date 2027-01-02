import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  RefreshCw,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import {
  ApplicationRecord,
  ApplicationStatus,
  CardStyle,
  PayoutLedgerRow,
} from '../types/avelon';
import { downloadCsvReport } from '../utils/csvExport';
import {
  fetchPartnerApplications,
  fetchPartnerPayouts,
  updateWorkflowStatus,
} from '../utils/workflowApi';
import { formatINR } from '../utils/security';
import { CaseInspectorDrawer } from './CaseInspectorDrawer';
import { AVELON_SPRING } from './motion/AvelonMotion';

interface PartnerDeskViewProps {
  applications: ApplicationRecord[];
  cardStyle: CardStyle;
  isAuthenticatedPartner: boolean;
  onUpdateStatus: (appId: string, status: ApplicationStatus) => void;
  onOpenReceipt: (record: ApplicationRecord) => void;
  onOpenLogin: () => void;
  onRefreshParent: () => void;
}

export function PartnerDeskView({
  applications,
  cardStyle,
  isAuthenticatedPartner,
  onUpdateStatus,
  onOpenReceipt,
  onOpenLogin,
  onRefreshParent,
}: PartnerDeskViewProps) {
  const { t } = useLanguage();
  const [tab, setTab] = useState<'tasks' | 'payouts'>('tasks');
  const [serverApps, setServerApps] = useState<ApplicationRecord[] | null>(null);
  const [payoutData, setPayoutData] = useState<{
    commissionRatePercent: number;
    totalEarned: number;
    settledAmount: number;
    pendingAmount: number;
    rows: PayoutLedgerRow[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [inspectedApp, setInspectedApp] = useState<ApplicationRecord | null>(null);
  const [feedback, setFeedback] = useState('');

  const PARTNER_PAGE_LIMIT = 20;
  const [appsOffset, setAppsOffset] = useState(0);
  const [appsTotal, setAppsTotal] = useState(0);
  const [appsHasMore, setAppsHasMore] = useState(false);
  const [payoutsOffset, setPayoutsOffset] = useState(0);
  const [payoutsTotal, setPayoutsTotal] = useState(0);
  const [payoutsHasMore, setPayoutsHasMore] = useState(false);
  const [loadError, setLoadError] = useState('');

  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  const loadPartnerQueue = useCallback(
    async (targetAppsOffset = appsOffset, targetPayoutsOffset = payoutsOffset) => {
      if (!isAuthenticatedPartner) {
        setServerApps(null);
        setPayoutData(null);
        setLoadError('');
        return;
      }
      setLoading(true);
      setLoadError('');
      const [appsRes, payRes] = await Promise.all([
        fetchPartnerApplications({ limit: PARTNER_PAGE_LIMIT, offset: targetAppsOffset }),
        fetchPartnerPayouts({ limit: PARTNER_PAGE_LIMIT, offset: targetPayoutsOffset }),
      ]);
      setLoading(false);
      if (appsRes.ok) {
        setServerApps(appsRes.data.applications);
        setAppsTotal(appsRes.data.total ?? appsRes.data.applications.length);
        setAppsHasMore(Boolean(appsRes.data.hasMore));
        setAppsOffset(targetAppsOffset);
        setInspectedApp((prev) =>
          prev ? appsRes.data.applications.find((a) => a.id === prev.id) ?? null : null
        );
      } else {
        setLoadError(appsRes.err.error || 'Could not load partner tasks.');
      }
      if (payRes.ok) {
        setPayoutData(payRes.data);
        setPayoutsTotal(payRes.data.total ?? payRes.data.rows.length);
        setPayoutsHasMore(Boolean(payRes.data.hasMore));
        setPayoutsOffset(targetPayoutsOffset);
      } else if (!loadError) {
        setLoadError(payRes.err.error || 'Could not load payout ledger.');
      }
    },
    [isAuthenticatedPartner, appsOffset, payoutsOffset, loadError]
  );

  useEffect(() => {
    void loadPartnerQueue(0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticatedPartner]);

  const assigned =
    isAuthenticatedPartner && serverApps
      ? serverApps
      : applications.filter((a) => a.assignedTo !== 'Unassigned');

  const commissionRate = payoutData?.commissionRatePercent ?? 60;
  const payoutRows: PayoutLedgerRow[] = payoutData
    ? payoutData.rows
    : assigned.map((a) => {
        const partnerShare = Math.round((a.serviceFee * commissionRate) / 100);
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
          commissionRatePercent: commissionRate,
          partnerShare,
          platformNet: a.serviceFee - partnerShare,
          payoutStatus: a.payoutStatus || (a.status === 'Completed' ? 'settled' : 'pending'),
          settledAt: a.settledAt,
          submittedAt: a.submittedAt,
          slaState: a.slaState || (a.status === 'Completed' ? 'completed' : 'on_track'),
        };
      });

  const estPayout =
    payoutData?.totalEarned ??
    payoutRows.reduce((sum, r) => sum + r.partnerShare, 0);
  const settledTotal =
    payoutData?.settledAmount ??
    payoutRows
      .filter((r) => r.payoutStatus === 'settled')
      .reduce((sum, r) => sum + r.partnerShare, 0);
  const pendingTotal =
    payoutData?.pendingAmount ??
    payoutRows
      .filter((r) => r.payoutStatus === 'pending' || r.payoutStatus === 'on_hold')
      .reduce((sum, r) => sum + r.partnerShare, 0);

  const handleQuickAction = async (app: ApplicationRecord, status: ApplicationStatus) => {
    setFeedback('');
    if (isAuthenticatedPartner) {
      const res = await updateWorkflowStatus('partner', app.id, {
        status,
        actionRequiredDocLabel:
          status === 'Action Required'
            ? app.documents[0]?.label || 'Supporting Document'
            : undefined,
      });
      if (res.ok) {
        setFeedback(`${app.id} updated to ${status}.`);
        void loadPartnerQueue();
        onRefreshParent();
      } else {
        setFeedback(res.err.error);
      }
      return;
    }
    onUpdateStatus(app.id, status);
  };

  const handleDrawerUpdated = (updated: ApplicationRecord) => {
    setInspectedApp(updated);
    setServerApps((prev) =>
      prev ? prev.map((a) => (a.id === updated.id ? updated : a)) : [updated]
    );
    onRefreshParent();
  };

  const handleExportCsv = () => {
    downloadCsvReport(
      'avelon-partner-payouts',
      ['App ID', 'Service', 'Status', 'SLA', 'Service Fee', 'Commission %', 'Your Share', 'Settlement', 'Settled Date'],
      payoutRows.map((r) => [
        r.appId,
        r.serviceTitle,
        r.status,
        r.slaState,
        r.serviceFee,
        r.commissionRatePercent,
        r.partnerShare,
        r.payoutStatus,
        r.settledAt || '',
      ])
    );
  };

  return (
    <div className="avelon-enter space-y-6 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-accent mb-1">Partner Fulfillment Desk</p>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {t.partnerDeskTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.partnerDeskSubtitle}
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-full avelon-surface border shrink-0">
          {(
            [
              { id: 'tasks', label: t.partnerTabTasks },
              { id: 'payouts', label: t.partnerTabPayouts },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative min-h-[36px] px-3.5 rounded-full text-xs font-semibold whitespace-nowrap cursor-pointer ${
                  active ? 'text-white' : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="partner-tab-pill"
                    transition={AVELON_SPRING}
                    className="absolute inset-0 rounded-full bg-accent"
                  />
                )}
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {feedback && (
        <p
          role="status"
          className="rounded-xl bg-accent-soft px-4 py-2.5 text-xs font-medium text-accent"
        >
          {feedback}
        </p>
      )}

      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className={`${cardSurface} rounded-2xl p-5`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Assigned Tasks</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
            {assigned.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Commission split: {commissionRate}%
          </p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-5`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Settled Earnings</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatINR(settledTotal)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Total share: {formatINR(estPayout)}
          </p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-5`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Pending Settlement</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-accent tabular-nums">
            {formatINR(pendingTotal)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Zero-billing sandbox ledger
          </p>
        </div>
      </section>

      {tab === 'tasks' ? (
        <div className="space-y-3">
          {isAuthenticatedPartner && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void loadPartnerQueue()}
                className="text-xs font-semibold text-accent inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh Tasks
              </button>
            </div>
          )}

          {assigned.length === 0 ? (
            <div className={`${cardSurface} rounded-2xl p-10 text-center text-sm text-slate-500`}>
              No assigned tasks yet. Assign an application from the Admin Queue.
            </div>
          ) : (
            assigned.map((app) => (
              <div
                key={app.id}
                className={`${cardSurface} rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>{app.id} · {app.assignedTo} · {app.status}</span>
                    {app.slaState === 'overdue' && (
                      <span className="font-sans font-semibold text-rose-600 dark:text-rose-400 inline-flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Overdue
                      </span>
                    )}
                    {app.slaState === 'due_soon' && (
                      <span className="font-sans font-semibold text-amber-700 dark:text-amber-400">
                        Due Soon
                      </span>
                    )}
                  </div>
                  <h2 className="mt-1 font-display text-base font-bold text-slate-900 dark:text-white">
                    {app.serviceTitle}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Applicant: {app.applicantName} ({app.stateCity}) · Masked ID {app.idReferenceMasked}
                  </p>
                  {(app.status === 'Action Required' ||
                    app.status === 'Documents Required' ||
                    app.status === 'Correction Required') &&
                    (app.actionRequiredDocLabel || app.correctionRequestNote) && (
                      <p className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {app.status === 'Correction Required'
                          ? `Awaiting customer correction: ${app.correctionRequestNote || app.actionRequiredDocLabel}`
                          : `Awaiting customer re-upload: ${app.actionRequiredDocLabel}`}
                      </p>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setInspectedApp(app)}
                    className="min-h-[38px] px-3.5 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Inspect &amp; Notes
                  </button>
                  {app.status === 'Completed' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 px-2">
                      <CheckCircle2 className="w-4 h-4" />
                      Completed
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleQuickAction(app, 'Action Required')}
                        className="min-h-[38px] px-3.5 rounded-lg border border-amber-300 dark:border-amber-800 text-xs font-medium text-amber-800 dark:text-amber-300 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Request Doc
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickAction(app, 'In Review')}
                        className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        In Review
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickAction(app, 'Completed')}
                        className="min-h-[38px] px-3.5 rounded-lg bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Complete
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
          {loadError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300">
              {loadError}
            </div>
          )}
          {isAuthenticatedPartner && serverApps && (
            <div className="flex items-center justify-between gap-3 pt-2 text-xs">
              <p className="text-slate-500">
                Showing{' '}
                <span className="font-semibold text-slate-900 dark:text-white">
                  {appsTotal === 0 ? 0 : appsOffset + 1}–{Math.min(appsTotal, appsOffset + assigned.length)}
                </span>{' '}
                of <span className="font-semibold text-slate-900 dark:text-white">{appsTotal}</span>
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={appsOffset === 0 || loading}
                  onClick={() => void loadPartnerQueue(Math.max(0, appsOffset - PARTNER_PAGE_LIMIT), payoutsOffset)}
                  className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={!appsHasMore || loading}
                  onClick={() => void loadPartnerQueue(appsOffset + PARTNER_PAGE_LIMIT, payoutsOffset)}
                  className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <section className={`${cardSurface} rounded-2xl overflow-hidden`}>
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Partner Commission Ledger ({commissionRate}%)
            </h2>
            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[34px] px-3.5 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {t.exportCsv}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[680px] text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 bg-slate-50/70 dark:bg-slate-800/40">
                  <th className="py-3 px-4">Application</th>
                  <th className="py-3 px-4">Case Status</th>
                  <th className="py-3 px-4 text-right">Service Fee</th>
                  <th className="py-3 px-4 text-right">Your Share</th>
                  <th className="py-3 px-4">Settlement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {payoutRows.map((row) => (
                  <tr key={row.appId}>
                    <td className="py-3 px-4">
                      <p className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                        {row.appId}
                      </p>
                      <p className="text-slate-500">{row.serviceTitle}</p>
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{row.status}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      {formatINR(row.serviceFee)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-semibold text-accent tabular-nums">
                      {formatINR(row.partnerShare)}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-[11px] font-semibold uppercase tracking-wide ${
                          row.payoutStatus === 'settled'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : row.payoutStatus === 'on_hold'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {row.payoutStatus.replace('_', ' ')}
                      </span>
                      {row.settledAt && (
                        <p className="text-[10px] text-slate-400">{row.settledAt}</p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isAuthenticatedPartner && payoutData && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-xs">
              <p className="text-slate-500">
                Showing{' '}
                <span className="font-semibold text-slate-900 dark:text-white">
                  {payoutsTotal === 0 ? 0 : payoutsOffset + 1}–{Math.min(payoutsTotal, payoutsOffset + payoutRows.length)}
                </span>{' '}
                of <span className="font-semibold text-slate-900 dark:text-white">{payoutsTotal}</span>
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={payoutsOffset === 0 || loading}
                  onClick={() => void loadPartnerQueue(appsOffset, Math.max(0, payoutsOffset - PARTNER_PAGE_LIMIT))}
                  className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={!payoutsHasMore || loading}
                  onClick={() => void loadPartnerQueue(appsOffset, payoutsOffset + PARTNER_PAGE_LIMIT)}
                  className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {!isAuthenticatedPartner && (
        <div className={`${cardSurface} p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs`}>
          <span className="text-slate-600 dark:text-slate-400">
            Showing sanitized preview tasks. Private internal notes and live status changes require a verified Partner or Admin sign-in.
          </span>
          <button
            type="button"
            onClick={onOpenLogin}
            className="min-h-[36px] px-4 rounded-full bg-accent font-semibold shrink-0 cursor-pointer"
          >
            Partner Sign In
          </button>
        </div>
      )}

      <CaseInspectorDrawer
        application={inspectedApp}
        roleScope="partner"
        isServerAuthed={isAuthenticatedPartner}
        onClose={() => setInspectedApp(null)}
        onApplicationUpdated={handleDrawerUpdated}
        onOpenReceipt={onOpenReceipt}
        onRequireAuth={onOpenLogin}
      />
    </div>
  );
}
