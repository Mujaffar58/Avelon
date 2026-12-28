import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  Briefcase,
  Check,
  CheckCircle2,
  Download,
  Eye,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ALL_LEGACY_AND_CURRENT_STATUSES } from '../utils/statusStyles';
import { mergeCanonicalApplications } from '../utils/applicationMerge';
import { useLanguage } from '../i18n/LanguageContext';
import {
  ApplicationRecord,
  ApplicationStatus,
  AuthUser,
  CardStyle,
  SecurityAuditEvent,
} from '../types/avelon';
import {
  decidePartnerApplicant,
  fetchAdminAuditLog,
  fetchPartnerApplicants,
} from '../utils/authApi';
import {
  createNotificationInFirestore,
  loadAllApplicationsFromFirestore,
  subscribeAllApplicationsFromFirestore,
  updateApplicationInFirestore,
} from '../services/firestoreSync';
import { downloadCsvReport } from '../utils/csvExport';
import {
  assignApplicationHandler,
  fetchAdminApplications,
  updateWorkflowStatus,
  verifyApplicationPayment,
} from '../utils/workflowApi';
import { formatINR } from '../utils/security';
import { AdminAnalyticsPanel } from './AdminAnalyticsPanel';
const AdminCatalogueManager = lazy(() =>
  import('./AdminCatalogueManager').then((m) => ({ default: m.AdminCatalogueManager }))
);
const AdminWorkflowManager = lazy(() =>
  import('./AdminWorkflowManager').then((m) => ({ default: m.AdminWorkflowManager }))
);
import { AdminSupportPanel } from './AdminSupportPanel';
import { CaseInspectorDrawer } from './CaseInspectorDrawer';
import { AVELON_SPRING } from './motion/AvelonMotion';
import { useCatalogue } from '../context/CatalogueContext';

export type AdminTab =
  | 'queue'
  | 'catalogue'
  | 'workflows'
  | 'analytics'
  | 'support'
  | 'partners'
  | 'audit';

interface AdminQueueViewProps {
  applications: ApplicationRecord[];
  cardStyle: CardStyle;
  isAuthenticatedAdmin: boolean;
  isFirebaseAdmin?: boolean;
  hasServerAdminSession?: boolean;
  activeTab?: AdminTab;
  onTabChange?: (tab: AdminTab) => void;
  onAssignPartner: (appId: string, partnerName: string, partnerType: string) => void;
  onUpdateStatus: (appId: string, status: ApplicationStatus) => void;
  onOpenAdminLogin: () => void;
  onOpenReceipt: (record: ApplicationRecord) => void;
  onRefreshParent: () => void;
}

const STATUS_FILTERS: ('All' | ApplicationStatus)[] = [
  'All',
  'Submitted',
  'Submitted to AVELON',
  'Eligibility Review',
  'Payment Pending',
  'Under Review',
  'Documents Required',
  'Correction Required',
  'Ready for Official Submission',
  'Approved for Processing',
  'Processing',
  'Submitted to Protean / Authorized Provider',
  'Submitted to Authority / Partner',
  'Appointment / Visit Required',
  'Authority Processing',
  'PAN Allotted',
  'Approved / Issued / Updated',
  'Completed',
  'Rejected',
  'Cancelled',
  'Refund Pending',
  'Refunded',
  'Action Required',
  'Admin Verified',
  'Assigned',
  'In Review',
];

const BASE_SERVICE_FILTERS: { id: string; label: string }[] = [
  { id: 'all', label: 'All Services' },
  { id: 'pan', label: 'PAN (Legacy)' },
];

export function AdminQueueView({
  applications,
  cardStyle,
  isAuthenticatedAdmin,
  isFirebaseAdmin = false,
  hasServerAdminSession = false,
  activeTab,
  onTabChange,
  onAssignPartner,
  onUpdateStatus,
  onOpenAdminLogin,
  onOpenReceipt,
  onRefreshParent,
}: AdminQueueViewProps) {
  const { t } = useLanguage();
  const { services: catalogueServices } = useCatalogue();
  const serviceFilterOptions = useMemo(() => {
    const base = new Map<string, string>();
    for (const f of BASE_SERVICE_FILTERS) base.set(f.id, f.label);
    for (const svc of catalogueServices) {
      if (!base.has(svc.id)) {
        base.set(svc.id, svc.shortName);
      }
    }
    for (const app of applications) {
      if (app.serviceModule && !base.has(app.serviceModule)) {
        base.set(app.serviceModule, app.serviceTitle || app.serviceModule);
      }
    }
    return Array.from(base.entries()).map(([id, label]) => ({ id, label }));
  }, [catalogueServices, applications]);
  const [internalTab, setInternalTab] = useState<AdminTab>('queue');
  const tab = activeTab ?? internalTab;
  const setTab = (next: AdminTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [statusFilter, setStatusFilter] = useState<'All' | ApplicationStatus>('All');
  const [serviceFilter, setServiceFilter] = useState<string>('all');
  const [serverApps, setServerApps] = useState<ApplicationRecord[]>([]);
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const [cloudApps, setCloudApps] = useState<ApplicationRecord[]>([]);
  const [cloudError, setCloudError] = useState<string>('');
  const [hasLoadedQueue, setHasLoadedQueue] = useState(false);
  const [approvedPartners, setApprovedPartners] = useState<
    { id: string; fullName: string; businessName: string; specialty: string; city?: string }[]
  >([]);
  const [inspectedApp, setInspectedApp] = useState<ApplicationRecord | null>(null);
  const [auditEvents, setAuditEvents] = useState<SecurityAuditEvent[]>([]);
  const [auditFilter, setAuditFilter] = useState<'all' | 'auth' | 'roles' | 'privacy'>('all');
  const [partnerApps, setPartnerApps] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState('');

  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  const loadAdminQueue = useCallback(async () => {
    if (!isAuthenticatedAdmin) {
      setServerApps([]);
      setCloudApps([]);
      setCloudError('');
      setHasLoadedQueue(false);
      return;
    }
    setLoading(true);
    setCloudError('');

    if (hasServerAdminSession) {
      const res = await fetchAdminApplications();
      if (res.ok) {
        setServerApps(res.data.applications);
        setDeletedIds(res.data.deletedIds || []);
        setApprovedPartners(res.data.approvedPartners);
      } else {
        setCloudError(res.err.error || 'Unable to sync applications from the server queue.');
      }
    } else {
      setServerApps([]);
      setDeletedIds([]);
      setApprovedPartners([]);
    }

    if (isFirebaseAdmin) {
      try {
        const fetched = await loadAllApplicationsFromFirestore();
        setCloudApps(fetched);
      } catch (err) {
        const raw = err instanceof Error ? err.message : '';
        console.error('Admin queue Firestore load failed:', err);
        if (raw.toLowerCase().includes('permission') || raw.toLowerCase().includes('insufficient')) {
          setCloudError(
            'Database permission denied while reading applications. Please sign in with a verified Authorized Google Admin account.'
          );
        } else {
          setCloudError('Could not load applications from the cloud database. Please click Refresh to retry.');
        }
      }
    }

    setHasLoadedQueue(true);
    setLoading(false);
  }, [isAuthenticatedAdmin, hasServerAdminSession, isFirebaseAdmin]);

  // Real-time Firestore listener so newly submitted customer applications appear immediately
  useEffect(() => {
    if (!isAuthenticatedAdmin || !isFirebaseAdmin) {
      setCloudApps([]);
      return;
    }
    setCloudError('');
    const unsubscribe = subscribeAllApplicationsFromFirestore(
      (apps) => {
        setCloudApps(apps);
        setCloudError('');
        setHasLoadedQueue(true);
      },
      (msg) => {
        setCloudError(msg);
        setHasLoadedQueue(true);
      }
    );
    return () => {
      unsubscribe();
    };
  }, [isAuthenticatedAdmin, isFirebaseAdmin]);

  const activeList = useMemo(() => {
    if (!isAuthenticatedAdmin) return applications;
    if (hasServerAdminSession) {
      const merged = mergeCanonicalApplications(serverApps, cloudApps, { deletedIds });
      if (merged.length === 0 && !hasLoadedQueue && applications.length > 0) {
        return applications;
      }
      return merged;
    }
    const cloudOnly = mergeCanonicalApplications([], cloudApps, { deletedIds });
    if (cloudOnly.length === 0 && !hasLoadedQueue && applications.length > 0) {
      return applications;
    }
    return cloudOnly;
  }, [isAuthenticatedAdmin, hasServerAdminSession, serverApps, cloudApps, deletedIds, hasLoadedQueue, applications]);

  useEffect(() => {
    setInspectedApp((prev) =>
      prev ? activeList.find((a) => a.id === prev.id) ?? null : null
    );
  }, [activeList]);

  const loadProtectedData = useCallback(async () => {
    if (!hasServerAdminSession) return;
    setLoading(true);
    const [auditRes, partnerRes] = await Promise.all([
      fetchAdminAuditLog(),
      fetchPartnerApplicants(),
    ]);
    setLoading(false);
    if (auditRes.ok) setAuditEvents(auditRes.data.events);
    if (partnerRes.ok) setPartnerApps(partnerRes.data.partners);
  }, [hasServerAdminSession]);

  useEffect(() => {
    if (tab === 'queue') {
      void loadAdminQueue();
    } else if (tab === 'partners' || tab === 'audit') {
      void loadProtectedData();
    }
  }, [tab, loadAdminQueue, loadProtectedData]);

  // Keep passkey-only Admin Queue fresh when returning to the tab or every 20s while visible
  useEffect(() => {
    if (!isAuthenticatedAdmin || !hasServerAdminSession || isFirebaseAdmin || tab !== 'queue') {
      return;
    }
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        void loadAdminQueue();
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAdminQueue();
      }
    }, 20000);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
      window.clearInterval(timer);
    };
  }, [isAuthenticatedAdmin, hasServerAdminSession, isFirebaseAdmin, tab, loadAdminQueue]);

  const visibleApps = activeList.filter((a) => {
    const statusOk = statusFilter === 'All' || a.status === statusFilter;
    if (!statusOk) return false;
    if (serviceFilter === 'all') return true;
    if (serviceFilter === 'pan') return a.serviceId.startsWith('pan-') || Boolean(a.panServiceType);
    return a.serviceModule === serviceFilter;
  });

  const handleAssignSelect = async (appId: string, selectedName: string) => {
    setCloudError('');
    setFeedback('');
    const targetApp = activeList.find((a) => a.id === appId);
    const isUnassign = selectedName === 'Unassigned';
    const isInternalOps = selectedName === 'Internal Ops';
    const approvedMatch = approvedPartners.find(
      (p) => `${p.businessName} (${p.fullName})` === selectedName
    );
    if (!isUnassign && !isInternalOps && !approvedMatch) {
      setCloudError(
        'Only active, Admin-approved partner accounts, "Internal Ops", or "Unassigned" can be assigned.'
      );
      return;
    }
    const assignedTeamType = isUnassign
      ? 'Unassigned'
      : isInternalOps
        ? 'Internal Ops'
        : approvedMatch?.specialty || 'Partner';

    let saved = false;
    if (hasServerAdminSession) {
      const res = await assignApplicationHandler(appId, {
        assignedTo: selectedName,
        assignedTeamType,
        ...(approvedMatch?.id ? { partnerUserId: approvedMatch.id } : {}),
      });
      if (res.ok) {
        saved = true;
      } else {
        setCloudError(res.err.error || `Failed to assign ${appId}.`);
        return;
      }
    }

    if (isFirebaseAdmin) {
      try {
        await updateApplicationInFirestore(appId, {
          assignedTo: selectedName,
          assignedTeamType,
          status:
            !isUnassign && targetApp?.status === 'Submitted'
              ? 'Assigned'
              : targetApp?.status,
          ...(approvedMatch?.id
            ? { assignedPartnerUserId: approvedMatch.id }
            : { assignedPartnerUserId: '' }),
        });
        if (targetApp?.ownerId) {
          void createNotificationInFirestore(targetApp.ownerId, {
            kind: 'assignment',
            title: isUnassign
              ? `Application ${appId} Unassigned`
              : `Application ${appId} Assigned`,
            message: isUnassign
              ? 'Your application returned to the Avelon Admin queue.'
              : `Assigned to ${selectedName} (${assignedTeamType}).`,
            targetScreen: 'applications',
          }).catch(() => undefined);
        }
        saved = true;
      } catch (err) {
        console.error(err);
        if (!saved) {
          setCloudError(`Cloud sync failed while assigning ${appId}. Please retry.`);
          return;
        }
      }
    }

    if (saved) {
      setFeedback(
        isUnassign ? `Unassigned ${appId}.` : `Assigned ${appId} to ${selectedName}.`
      );
      onAssignPartner(appId, selectedName, assignedTeamType);
      void loadAdminQueue();
      onRefreshParent();
    }
  };

  const handleQuickStatus = async (appId: string, nextStatus: ApplicationStatus) => {
    const targetApp = activeList.find((a) => a.id === appId);
    let saved = false;
    if (hasServerAdminSession) {
      const res = await updateWorkflowStatus('admin', appId, {
        status: nextStatus,
      });
      if (res.ok) saved = true;
    }
    if (isFirebaseAdmin) {
      try {
        await updateApplicationInFirestore(appId, { status: nextStatus });
        if (targetApp?.ownerId) {
          void createNotificationInFirestore(targetApp.ownerId, {
            kind: nextStatus === 'Action Required' ? 'action_required' : 'status',
            title: `Status Updated: ${appId}`,
            message: `${targetApp.serviceTitle} is now "${nextStatus}".`,
            targetScreen: 'applications',
          }).catch(() => undefined);
        }
        saved = true;
      } catch (err) {
        console.error(err);
      }
    }
    if (saved) {
      setFeedback(`Updated ${appId} to ${nextStatus}.`);
      onUpdateStatus(appId, nextStatus);
      void loadAdminQueue();
      onRefreshParent();
      return;
    }
    onUpdateStatus(appId, nextStatus);
  };

  const handleQuickVerifyPayment = async (appId: string) => {
    const targetApp = activeList.find((a) => a.id === appId);
    if (!isAuthenticatedAdmin) {
      setFeedback('Sign in as Admin to verify UPI payment references.');
      return;
    }
    let saved = false;
    if (hasServerAdminSession) {
      const res = await verifyApplicationPayment(appId, 'verify');
      if (res.ok) saved = true;
    }
    if (isFirebaseAdmin) {
      try {
        await updateApplicationInFirestore(appId, { paymentStatus: 'verified' });
        if (targetApp?.ownerId) {
          void createNotificationInFirestore(targetApp.ownerId, {
            kind: 'payment',
            title: `Payment Verified: ${appId}`,
            message: `Your payment reference for ${targetApp.serviceTitle} has been verified.`,
            targetScreen: 'applications',
          }).catch(() => undefined);
        }
        saved = true;
      } catch (err) {
        console.error(err);
      }
    }
    if (saved) {
      setFeedback(`Payment verified for ${appId}.`);
      void loadAdminQueue();
      onRefreshParent();
    } else {
      setFeedback('Unable to verify payment right now.');
    }
  };

  const handleDecision = async (userId: string, decision: 'approve' | 'reject') => {
    setFeedback('');
    const res = await decidePartnerApplicant(userId, decision);
    if (!res.ok) {
      setFeedback(res.err.error);
      return;
    }
    setFeedback(
      decision === 'approve'
        ? 'Partner approved and granted Partner Desk access.'
        : 'Partner application rejected.'
    );
    void loadProtectedData();
    void loadAdminQueue();
  };

  const handleDrawerUpdated = (updated: ApplicationRecord) => {
    setInspectedApp(updated);
    setCloudApps((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    setServerApps((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    onRefreshParent();
  };

  const totalGovtFees = activeList.reduce((sum, a) => sum + a.govtFee, 0);
  const totalServiceFees = activeList.reduce((sum, a) => sum + a.serviceFee, 0);
  const unassignedCount = activeList.filter((a) => a.assignedTo === 'Unassigned').length;
  const pendingVerifyCount = activeList.filter(
    (a) => a.paymentStatus === 'upi_pending_verify'
  ).length;

  const filteredAudit = auditEvents.filter((evt) => {
    if (auditFilter === 'all') return true;
    if (auditFilter === 'auth') {
      return [
        'register',
        'login_success',
        'login_failed',
        'lockout_triggered',
        'mpin_set',
        'mpin_unlocked',
        'mpin_failed',
        'session_revoked',
      ].includes(evt.action);
    }
    if (auditFilter === 'roles') {
      return [
        'admin_claimed',
        'partner_applied',
        'partner_approved',
        'partner_rejected',
        'app_submitted',
        'app_assigned',
        'payment_verified',
        'status_updated',
        'remark_added',
        'internal_note_added',
        'doc_reuploaded',
        'ticket_created',
        'ticket_updated',
        'broadcast_sent',
        'vault_file_uploaded',
        'vault_file_deleted',
      ].includes(evt.action);
    }
    return ['data_exported', 'deletion_requested', 'deletion_cancelled'].includes(
      evt.action
    );
  });

  const outcomeBadge = (outcome: SecurityAuditEvent['outcome']) => {
    if (outcome === 'blocked')
      return 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300';
    if (outcome === 'warning')
      return 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300';
    return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300';
  };

  return (
    <div className="w-full max-w-full min-w-0 overflow-x-clip space-y-6 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-accent mb-1">Admin Governance Desk</p>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {t.adminDeskTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.adminDeskSubtitle}
          </p>
        </div>

        {/* Inline Tab Switcher shown only when not controlled by external Admin Dock */}
        {!onTabChange && (
          <div className="overflow-x-auto -mx-1 px-1 pb-1">
            <div className="inline-flex items-center gap-1 p-1 rounded-full avelon-surface border shrink-0 min-w-max">
              {(
                [
                  { id: 'queue', label: t.adminTabQueue },
                  { id: 'catalogue', label: 'Catalogue' },
                  { id: 'workflows', label: 'Workflows' },
                  { id: 'analytics', label: t.adminTabAnalytics },
                  { id: 'support', label: 'Support & Alerts' },
                  { id: 'partners', label: t.adminTabPartners },
                  { id: 'audit', label: t.adminTabAudit },
                ] as const
              ).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`relative min-h-[36px] px-3.5 rounded-full text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      active
                        ? 'text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="admin-tab-pill"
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
        )}
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-accent-soft px-4 py-2.5 text-xs font-medium text-accent flex items-center justify-between gap-2"
        >
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback('')}
            aria-label="Dismiss notice"
            className="cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Queue Tab */}
      {tab === 'queue' && (
        <>
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className={`${cardSurface} rounded-2xl p-4 sm:p-5`}>
              <p className="text-xs text-slate-500 dark:text-slate-400">Awaiting Assignment</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
                {unassignedCount}
              </p>
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                {pendingVerifyCount > 0
                  ? `${pendingVerifyCount} UPI ref pending verify`
                  : `Out of ${activeList.length} total requests`}
              </p>
            </div>
            <div className={`${cardSurface} rounded-2xl p-4 sm:p-5`}>
              <p className="text-xs text-slate-500 dark:text-slate-400">Govt Fees (Pass-through)</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
                {formatINR(totalGovtFees)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Server-verified ledger</p>
            </div>
            <div className={`${cardSurface} rounded-2xl p-4 sm:p-5`}>
              <p className="text-xs text-slate-500 dark:text-slate-400">Service Fees (Revenue)</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-accent tabular-nums">
                {formatINR(totalServiceFees)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Before GST &amp; partner share</p>
            </div>
          </section>

          {cloudError && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-800 dark:text-rose-200"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{cloudError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadAdminQueue()}
                className="min-h-[34px] px-3 rounded-lg bg-rose-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
              >
                Retry Sync
              </button>
            </div>
          )}

          {hasServerAdminSession && !isFirebaseAdmin && !cloudError && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 px-4 py-3 text-xs text-slate-600 dark:text-slate-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                Passkey-only Admin Console: applications sync securely whenever customers submit or open their account. Older Firestore-only records from customers who haven&apos;t signed in since the last server restart are not readable by the server without direct database IAM access.
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                Auto-refresh: 20s
              </span>
            </div>
          )}

          {/* Status Filter Row */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="overflow-x-auto -mx-1 px-1 pb-1">
              <div className="inline-flex items-center gap-1.5 min-w-max">
                <select
                  aria-label="Filter by service"
                  value={serviceFilter}
                  onChange={(e) => setServiceFilter(e.target.value)}
                  className="min-h-[32px] px-3 rounded-full text-xs font-semibold avelon-surface border text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  {serviceFilterOptions.map((sf) => (
                    <option key={sf.id} value={sf.id}>
                      {sf.label}
                    </option>
                  ))}
                </select>
                {STATUS_FILTERS.map((st) => {
                  const active = statusFilter === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`min-h-[32px] px-3 rounded-full text-xs font-semibold cursor-pointer transition-colors ${
                        active
                          ? 'bg-accent text-white'
                          : 'avelon-surface border text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  downloadCsvReport(
                    'avelon-applications-queue',
                    [
                      'ID',
                      'Service',
                      'Category',
                      'Applicant',
                      'City',
                      'Status',
                      'SLA',
                      'Handler',
                      'Govt Fee',
                      'Service Fee',
                      'GST',
                      'Total',
                      'Payment Status',
                      'Submitted',
                    ],
                    visibleApps.map((a) => [
                      a.id,
                      a.serviceTitle,
                      a.categoryLabel,
                      a.applicantName,
                      a.stateCity,
                      a.status,
                      a.slaState || 'on_track',
                      a.assignedTo,
                      a.govtFee,
                      a.serviceFee,
                      a.gstAmount,
                      a.totalAmount,
                      a.paymentStatus || 'pending',
                      a.submittedAt,
                    ])
                  )
                }
                className="min-h-[32px] px-3 rounded-full bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {t.exportCsv}
              </button>

              {isAuthenticatedAdmin && (
                <button
                  type="button"
                  onClick={() => void loadAdminQueue()}
                  className="text-xs font-semibold text-accent inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  Refresh Live Queue
                </button>
              )}
            </div>
          </div>

          <section className={`${cardSurface} rounded-2xl overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[820px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                    <th className="py-3 px-4">Application</th>
                    <th className="py-3 px-4">Applicant</th>
                    <th className="py-3 px-4">Payment</th>
                    <th className="py-3 px-4">Assign Handler</th>
                    <th className="py-3 px-4">Workflow Status</th>
                    <th className="py-3 px-4 text-right">Case</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {visibleApps.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400"
                      >
                        {loading ? (
                          'Loading applications from database…'
                        ) : statusFilter !== 'All' ? (
                          <div className="space-y-2">
                            <p>No applications with status &ldquo;{statusFilter}&rdquo;.</p>
                            <button
                              type="button"
                              onClick={() => setStatusFilter('All')}
                              className="text-accent font-semibold hover:underline cursor-pointer"
                            >
                              Show all applications
                            </button>
                          </div>
                        ) : (
                          'No submitted applications found in the queue yet.'
                        )}
                      </td>
                    </tr>
                  ) : (
                    visibleApps.map((app) => (
                      <tr key={app.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/20">
                        <td className="py-3.5 px-4 align-middle">
                          <p className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                            {app.id}
                          </p>
                          <p className="text-slate-600 dark:text-slate-400 mt-0.5">{app.serviceTitle}</p>
                          {(app.panFormType || app.panAckNumber) && (
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {app.panFormType ? `Form ${app.panFormType}` : ''}
                              {app.panProcessingMethod
                                ? ` · ${app.panProcessingMethod === 'integrated' ? 'Option B' : 'Option A'}`
                                : ''}
                              {app.panAckNumber ? ` · Ack ${app.panAckNumber}` : ''}
                            </p>
                          )}
                          {app.slaState === 'overdue' && (
                            <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                              <AlertTriangle className="w-3 h-3" />
                              SLA Overdue
                            </p>
                          )}
                          {app.slaState === 'due_soon' && (
                            <p className="mt-1 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                              SLA Due Soon
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 align-middle">
                          <p className="font-medium text-slate-900 dark:text-white">{app.applicantName}</p>
                          <p className="text-slate-500 dark:text-slate-400 mt-0.5">{app.stateCity}</p>
                        </td>
                        <td className="py-3.5 px-4 align-middle">
                          <p className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                            {formatINR(app.totalAmount)}
                          </p>
                          {app.paymentStatus === 'upi_pending_verify' ? (
                            <button
                              type="button"
                              onClick={() => void handleQuickVerifyPayment(app.id)}
                              className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Verify UPI {app.upiRefMasked ? `(${app.upiRefMasked})` : ''}
                            </button>
                          ) : app.paymentStatus === 'verified' || app.paymentStatus === 'successful' ? (
                            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 mt-0.5">
                              Verified
                            </p>
                          ) : app.paymentStatus === 'failed' || app.paymentStatus === 'cancelled' ? (
                            <p className="text-[11px] font-medium text-rose-700 dark:text-rose-400 mt-0.5">
                              {app.paymentStatus === 'cancelled' ? 'Cancelled' : 'Failed'}
                            </p>
                          ) : app.paymentStatus === 'refund_initiated' ? (
                            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400 mt-0.5">
                              Refund Pending
                            </p>
                          ) : app.paymentStatus === 'refund_completed' ? (
                            <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mt-0.5">
                              Refunded
                            </p>
                          ) : app.paymentStatus === 'sandbox_confirmed' ? (
                            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 mt-0.5">
                              Sandbox OK
                            </p>
                          ) : (
                            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400 mt-0.5">
                              Pending
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 align-middle">
                          <select
                            aria-label={`Assign handler for ${app.id}`}
                            value={app.assignedTo}
                            onChange={(e) => {
                              void handleAssignSelect(app.id, e.target.value);
                            }}
                            className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                          >
                            <option value="Unassigned">Unassigned</option>
                            <option value="Internal Ops">Internal Ops</option>
                            {app.assignedTo &&
                              app.assignedTo !== 'Unassigned' &&
                              app.assignedTo !== 'Internal Ops' &&
                              !approvedPartners.some(
                                (p) => `${p.businessName} (${p.fullName})` === app.assignedTo
                              ) && (
                                <option value={app.assignedTo} disabled>
                                  {app.assignedTo} (Historical)
                                </option>
                              )}
                            {approvedPartners.map((p) => {
                              const label = `${p.businessName} (${p.fullName})`;
                              return (
                                <option key={p.id} value={label}>
                                  {label} — {p.specialty}
                                </option>
                              );
                            })}
                          </select>
                          {approvedPartners.length === 0 && (
                            <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                              No approved active partners yet.
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 align-middle">
                          <select
                            aria-label={`Status for ${app.id}`}
                            value={app.status}
                            onChange={(e) =>
                              void handleQuickStatus(app.id, e.target.value as ApplicationStatus)
                            }
                            className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                          >
                            {ALL_LEGACY_AND_CURRENT_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-3.5 px-4 align-middle text-right">
                          <button
                            type="button"
                            onClick={() => setInspectedApp(app)}
                            className="min-h-[34px] px-3 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {!isAuthenticatedAdmin && (
            <div className={`${cardSurface} p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs`}>
              <span className="text-slate-600 dark:text-slate-400">
                Showing sanitized read-only queue preview. Private team notes, UPI verification, and live assignments require a verified Admin session.
              </span>
              <button
                type="button"
                onClick={onOpenAdminLogin}
                className="min-h-[36px] px-4 rounded-full bg-accent font-semibold shrink-0 cursor-pointer"
              >
                Admin Sign In
              </button>
            </div>
          )}
        </>
      )}

      {/* Analytics & Payouts Tab */}
      {tab === 'analytics' && (
        <AdminAnalyticsPanel
          applications={activeList}
          cardSurface={cardSurface}
          isAuthenticatedAdmin={isAuthenticatedAdmin}
          isFirebaseAdmin={isFirebaseAdmin}
          hasServerAdminSession={hasServerAdminSession}
          onOpenAdminLogin={onOpenAdminLogin}
        />
      )}

      {/* Protected Notice if viewing without real Admin session */}
      {(tab === 'support' || tab === 'partners' || tab === 'audit') && !isAuthenticatedAdmin && (
        <div className={`${cardSurface} p-8 text-center space-y-3`}>
          <ShieldAlert className="w-8 h-8 text-accent mx-auto" />
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Verified Admin Session Required
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            Security audit logs and partner approvals are protected. Sign in through the Admin Portal to view and manage live records.
          </p>
          <button
            type="button"
            onClick={onOpenAdminLogin}
            className="min-h-[42px] px-5 rounded-full bg-accent text-xs font-semibold cursor-pointer"
          >
            Open Admin Portal
          </button>
        </div>
      )}

      {/* Support & Broadcast Alerts Tab */}
      {tab === 'support' && isAuthenticatedAdmin && (
        <AdminSupportPanel
          cardSurface={cardSurface}
          isFirebaseAdmin={isFirebaseAdmin}
          hasServerAdminSession={hasServerAdminSession}
          onRefreshParent={onRefreshParent}
        />
      )}

      {/* Partner Requests Tab */}
      {tab === 'partners' && isAuthenticatedAdmin && (
        <section className={`${cardSurface} p-5 space-y-4`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Briefcase className="w-4 h-4 text-accent" />
              Partner Onboarding Queue
            </h2>
            <button
              type="button"
              onClick={() => void loadProtectedData()}
              className="text-xs font-semibold text-accent inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {partnerApps.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No partner onboarding requests submitted yet. Submit one from the Partner tab on the Sign In screen to test approval flow.
            </p>
          ) : (
            <div className="divide-y divide-slate-200/70 dark:divide-slate-800">
              {partnerApps.map((p) => (
                <div
                  key={p.id}
                  className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white">
                      {p.partnerDetails?.businessName} — {p.fullName}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      {p.partnerDetails?.specialty} · {p.partnerDetails?.city} · {p.email}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {p.partnerDetails?.status === 'pending' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleDecision(p.id, 'approve')}
                          className="min-h-[34px] px-3 rounded-full bg-emerald-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDecision(p.id, 'reject')}
                          className="min-h-[34px] px-3 rounded-full border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </>
                    ) : (
                      <span className="font-semibold uppercase text-[11px] text-accent">
                        {p.partnerDetails?.status}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Security Audit Trail Tab */}
      {tab === 'audit' && isAuthenticatedAdmin && (
        <section className={`${cardSurface} p-5 space-y-4`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-accent" />
              Append-Only Security Audit Trail
            </h2>
            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'auth', label: 'Auth & MPIN' },
                  { id: 'roles', label: 'Workflow & Roles' },
                  { id: 'privacy', label: 'DPDP' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setAuditFilter(f.id)}
                  className={`min-h-[30px] px-3 rounded-full text-[11px] font-semibold cursor-pointer ${
                    auditFilter === f.id
                      ? 'bg-accent text-white'
                      : 'border avelon-border text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void loadProtectedData()}
                aria-label="Refresh audit log"
                className="min-h-[30px] px-2.5 rounded-full border avelon-border text-slate-500 hover:text-accent cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-200/70 dark:divide-slate-800">
            {filteredAudit.map((evt) => (
              <div
                key={evt.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${outcomeBadge(
                        evt.outcome
                      )}`}
                    >
                      {evt.action.replace(/_/g, ' ')}
                    </span>
                    <span className="font-medium text-slate-900 dark:text-white truncate">
                      {evt.actorLabel}
                    </span>
                    <span className="text-slate-400">· {evt.actorRole}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 mt-1">
                    {evt.targetSummary}
                  </p>
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                  {new Date(evt.timestamp).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Admin Service Catalogue Management Tab */}
      {tab === 'catalogue' && (
        <Suspense
          fallback={
            <div className={`${cardStyle} p-8 text-center text-xs text-slate-500`}>
              Loading Service Studio…
            </div>
          }
        >
          <AdminCatalogueManager cardStyle={cardStyle} />
        </Suspense>
      )}

      {/* Simplified Service Workflow Manager Tab */}
      {tab === 'workflows' && (
        <Suspense
          fallback={
            <div className={`${cardStyle} p-8 text-center text-xs text-slate-500`}>
              Loading Workflow Manager…
            </div>
          }
        >
          <AdminWorkflowManager cardStyle={cardStyle} />
        </Suspense>
      )}

      <CaseInspectorDrawer
        application={inspectedApp}
        roleScope="admin"
        isServerAuthed={hasServerAdminSession}
        isFirebaseAdmin={isFirebaseAdmin}
        onClose={() => setInspectedApp(null)}
        onApplicationUpdated={handleDrawerUpdated}
        onOpenReceipt={onOpenReceipt}
        onRequireAuth={onOpenAdminLogin}
      />
    </div>
  );
}
