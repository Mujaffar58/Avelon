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
  CardStyle,
  EnrichedPartnerUser,
  SecurityAuditEvent,
} from '../types/avelon';
import {
  decidePartnerApplicant,
  fetchAdminAuditLog,
  fetchPartnerApplicants,
} from '../utils/authApi';
import {
  loadAllApplicationsFromFirestore,
  subscribeAllApplicationsFromFirestore,
} from '../services/firestoreSync';
import { downloadCsvReport } from '../utils/csvExport';
import {
  assignApplicationHandler,
  fetchAdminApplications,
  updateWorkflowStatus,
  verifyApplicationPayment,
} from '../utils/workflowApi';
import { formatINR } from '../utils/security';
const AdminAnalyticsPanel = lazy(() =>
  import('./AdminAnalyticsPanel').then((m) => ({ default: m.AdminAnalyticsPanel }))
);
const AdminCatalogueManager = lazy(() =>
  import('./AdminCatalogueManager').then((m) => ({ default: m.AdminCatalogueManager }))
);
const AdminPaymentReconciliationPanel = lazy(() =>
  import('./AdminPaymentReconciliationPanel').then((m) => ({
    default: m.AdminPaymentReconciliationPanel,
  }))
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
  | 'payments'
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
  const [partnerApps, setPartnerApps] = useState<EnrichedPartnerUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState('');

  // Queue server-side pagination state
  const QUEUE_PAGE_LIMIT = 25;
  const [queueOffset, setQueueOffset] = useState(0);
  const [queueTotal, setQueueTotal] = useState(0);
  const [queueHasMore, setQueueHasMore] = useState(false);

  // Manual payment verification modal state (replaces broken parameterless verify!)
  const [manualVerifyApp, setManualVerifyApp] = useState<ApplicationRecord | null>(null);
  const [manualRefInput, setManualRefInput] = useState('');
  const [manualReasonInput, setManualReasonInput] = useState('');
  const [manualEvidenceInput, setManualEvidenceInput] = useState('');
  const [manualVerifyBusy, setManualVerifyBusy] = useState(false);
  const [manualVerifyError, setManualVerifyError] = useState('');

  // Partner lifecycle modal state
  const [suspendTarget, setSuspendTarget] = useState<EnrichedPartnerUser | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [suspendPolicy, setSuspendPolicy] = useState<'hold' | 'Unassigned' | 'Internal Ops'>('hold');
  const [partnerActionBusy, setPartnerActionBusy] = useState(false);
  const [expandedPartnerId, setExpandedPartnerId] = useState<string | null>(null);

  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  const loadAdminQueue = useCallback(async (targetOffset = queueOffset) => {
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
      const res = await fetchAdminApplications({
        limit: QUEUE_PAGE_LIMIT,
        offset: targetOffset,
        status: statusFilter !== 'All' ? statusFilter : undefined,
      });
      if (res.ok) {
        setServerApps(res.data.applications);
        setDeletedIds(res.data.deletedIds || []);
        setApprovedPartners(res.data.approvedPartners);
        setQueueTotal(res.data.total ?? res.data.applications.length);
        setQueueHasMore(Boolean(res.data.hasMore));
        setQueueOffset(targetOffset);
      } else {
        setCloudError(res.err.error || 'Unable to sync applications from the server queue.');
      }
    } else {
      setServerApps([]);
      setDeletedIds([]);
      setApprovedPartners([]);
      setQueueTotal(0);
      setQueueHasMore(false);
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
  }, [isAuthenticatedAdmin, hasServerAdminSession, isFirebaseAdmin, statusFilter, queueOffset]);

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
    // Stage 6.1.1-E: Backend is strictly canonical for Admin Queue operations.
    // Never fall back to editable Firestore-only records when server admin session is missing or expired.
    if (!hasServerAdminSession) {
      return [];
    }
    const merged = mergeCanonicalApplications(serverApps, cloudApps, { deletedIds });
    if (merged.length === 0 && !hasLoadedQueue && applications.length > 0) {
      return applications;
    }
    return merged;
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
    if (!hasServerAdminSession) {
      setCloudError('Server Admin session required to assign applications. Please sign in to the Admin Console.');
      return;
    }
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

    const res = await assignApplicationHandler(appId, {
      assignedTo: selectedName,
      assignedTeamType,
      ...(approvedMatch?.id ? { partnerUserId: approvedMatch.id } : {}),
    });
    if (!res.ok) {
      setCloudError(
        res.err.status === 401 || res.err.status === 403
          ? 'Admin session expired or unauthorized. Please sign in again.'
          : res.err.error || `Failed to assign ${appId}.`
      );
      return;
    }

    setFeedback(
      isUnassign ? `Unassigned ${appId}.` : `Assigned ${appId} to ${selectedName}.`
    );
    onAssignPartner(appId, selectedName, assignedTeamType);
    void loadAdminQueue();
    onRefreshParent();
  };

  const handleQuickStatus = async (appId: string, nextStatus: ApplicationStatus) => {
    setCloudError('');
    setFeedback('');
    if (!hasServerAdminSession) {
      setCloudError('Server Admin session required to update application status. Please sign in to the Admin Console.');
      return;
    }
    const res = await updateWorkflowStatus('admin', appId, {
      status: nextStatus,
    });
    if (!res.ok) {
      setCloudError(
        res.err.status === 401 || res.err.status === 403
          ? 'Admin session expired or unauthorized. Please sign in again.'
          : res.err.error || `Failed to update status for ${appId}.`
      );
      return;
    }
    setFeedback(`Updated ${appId} to ${nextStatus}.`);
    onUpdateStatus(appId, nextStatus);
    void loadAdminQueue();
    onRefreshParent();
  };

  const openManualVerifyModal = (app: ApplicationRecord) => {
    setManualVerifyApp(app);
    setManualRefInput('');
    setManualReasonInput('Verified against bank/UPI statement');
    setManualEvidenceInput('');
    setManualVerifyError('');
  };

  const handleSubmitManualVerify = async () => {
    if (!manualVerifyApp) return;
    if (!isAuthenticatedAdmin || !hasServerAdminSession) {
      setManualVerifyError('Server Admin session required to verify manual payment references.');
      return;
    }
    if (manualRefInput.trim().length < 6) {
      setManualVerifyError('Enter a valid bank/UPI UTR reference number (6–64 alphanumeric characters).');
      return;
    }
    if (manualReasonInput.trim().length < 4) {
      setManualVerifyError('Enter a brief verification reason (minimum 4 characters).');
      return;
    }
    setManualVerifyBusy(true);
    setManualVerifyError('');
    const res = await verifyApplicationPayment(manualVerifyApp.id, 'verify', {
      referenceNumber: manualRefInput.trim(),
      reason: manualReasonInput.trim(),
      ...(manualEvidenceInput.trim() ? { evidenceNote: manualEvidenceInput.trim() } : {}),
    });
    setManualVerifyBusy(false);
    if (!res.ok) {
      setManualVerifyError(
        res.err.status === 401 || res.err.status === 403
          ? 'Admin session expired or unauthorized. Please sign in again.'
          : res.err.error || `Unable to verify payment for ${manualVerifyApp.id}.`
      );
      return;
    }
    const verifiedId = manualVerifyApp.id;
    setManualVerifyApp(null);
    setFeedback(`Payment manually verified for ${verifiedId} with atomic UTR reservation.`);
    void loadAdminQueue(queueOffset);
    onRefreshParent();
  };

  const handleDecision = async (
    userId: string,
    decision: 'approve' | 'reject' | 'activate' | 'suspend' | 'reactivate',
    options?: { reason?: string; reassignTo?: 'Unassigned' | 'Internal Ops' }
  ) => {
    setFeedback('');
    setCloudError('');
    setPartnerActionBusy(true);
    const res = await decidePartnerApplicant(userId, decision, options);
    setPartnerActionBusy(false);
    if (!res.ok) {
      setCloudError(res.err.error || 'Partner lifecycle action failed.');
      return;
    }
    const labelMap: Record<typeof decision, string> = {
      approve: 'Partner approved and granted Partner Desk access.',
      reject: 'Partner application rejected.',
      activate: 'Partner account activated.',
      suspend: `Partner suspended${res.data.reassignedAppIds?.length ? ` (${res.data.reassignedAppIds.length} open assignment(s) reassigned)` : ''}${res.data.revokedSessionsCount ? `, ${res.data.revokedSessionsCount} session(s) revoked` : ''}.`,
      reactivate: 'Partner reactivated and restored to Partner Desk access.',
    };
    setFeedback(labelMap[decision]);
    setSuspendTarget(null);
    setSuspendReason('');
    setSuspendPolicy('hold');
    void loadProtectedData();
    void loadAdminQueue(queueOffset);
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
                  { id: 'payments', label: 'Payments' },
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

          {isAuthenticatedAdmin && !hasServerAdminSession && (
            <div
              role="alert"
              className="rounded-2xl border border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <span>
                Server Admin session is required for Admin Queue management. Editable Firestore-only fallback is disabled so all assignments, status changes, and payment verifications stay backend-verified.
              </span>
              <button
                type="button"
                onClick={onOpenAdminLogin}
                className="min-h-[34px] px-3 rounded-lg bg-amber-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
              >
                Admin Sign In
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
                              disabled={!hasServerAdminSession || Boolean(app.razorpayOrderId)}
                              onClick={() => openManualVerifyModal(app)}
                              className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Manual Verify {app.upiRefMasked ? `(${app.upiRefMasked})` : ''}
                            </button>
                          ) : app.paymentStatus === 'verified' || app.paymentStatus === 'successful' ? (
                            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 mt-0.5">
                              Verified · {app.paymentVerificationSource === 'manual' ? 'Manual' : 'Gateway'}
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
                            disabled={!hasServerAdminSession}
                            onChange={(e) => {
                              void handleAssignSelect(app.id, e.target.value);
                            }}
                            className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white disabled:opacity-50 disabled:cursor-not-allowed"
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
                            disabled={!hasServerAdminSession}
                            onChange={(e) =>
                              void handleQuickStatus(app.id, e.target.value as ApplicationStatus)
                            }
                            className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white disabled:opacity-50 disabled:cursor-not-allowed"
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
            {hasServerAdminSession && (
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                <p className="text-slate-500">
                  Showing{' '}
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {queueTotal === 0 ? 0 : queueOffset + 1}–{Math.min(queueTotal, queueOffset + serverApps.length)}
                  </span>{' '}
                  of <span className="font-semibold text-slate-900 dark:text-white">{queueTotal}</span>
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={queueOffset === 0 || loading}
                    onClick={() => void loadAdminQueue(Math.max(0, queueOffset - QUEUE_PAGE_LIMIT))}
                    className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={!queueHasMore || loading}
                    onClick={() => void loadAdminQueue(queueOffset + QUEUE_PAGE_LIMIT)}
                    className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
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
        <Suspense
          fallback={
            <div className={`${cardSurface} p-8 text-center text-xs text-slate-500`}>
              Loading analytics...
            </div>
          }
        >
          <AdminAnalyticsPanel
            applications={activeList}
            cardSurface={cardSurface}
            isAuthenticatedAdmin={isAuthenticatedAdmin}
            isFirebaseAdmin={isFirebaseAdmin}
            hasServerAdminSession={hasServerAdminSession}
            onOpenAdminLogin={onOpenAdminLogin}
          />
        </Suspense>
      )}

      {/* Payment Reconciliation & Refund Ledger Tab */}
      {tab === 'payments' && isAuthenticatedAdmin && (
        <Suspense
          fallback={
            <div className={`${cardSurface} p-8 text-center text-xs text-slate-500`}>
              Loading payment ledger...
            </div>
          }
        >
          <AdminPaymentReconciliationPanel
            cardSurface={cardSurface}
            hasServerAdminSession={hasServerAdminSession}
            onRefreshParent={() => {
              void loadAdminQueue(queueOffset);
              onRefreshParent();
            }}
          />
        </Suspense>
      )}

      {/* Protected Notice if viewing without real Admin session */}
      {(tab === 'payments' || tab === 'support' || tab === 'partners' || tab === 'audit') && !isAuthenticatedAdmin && (
        <div className={`${cardSurface} p-8 text-center space-y-3`}>
          <ShieldAlert className="w-8 h-8 text-accent mx-auto" />
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Verified Admin Session Required
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            Payment reconciliation, security audit logs, and partner lifecycle controls are protected. Sign in through the Admin Portal to manage live records.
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
              No partner onboarding requests submitted yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-200/70 dark:divide-slate-800">
              {partnerApps.map((p) => {
                const st = p.partnerDetails?.status || 'pending';
                const expanded = expandedPartnerId === p.id;
                const history = p.partnerDetails?.lifecycleHistory || [];
                const payout = p.payoutSummary || { pending: 0, onHold: 0, settled: 0, notApplicable: 0 };
                return (
                  <div key={p.id} className="py-4 space-y-3 text-xs">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-slate-900 dark:text-white">
                            {p.partnerDetails?.businessName} — {p.fullName}
                          </p>
                          <span
                            className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase ${
                              st === 'approved'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                                : st === 'suspended'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900'
                                  : st === 'rejected'
                                    ? 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                                    : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                            }`}
                          >
                            {st}
                          </span>
                        </div>
                        <p className="text-slate-500">
                          {p.partnerDetails?.specialty} · {p.partnerDetails?.city} · {p.email}
                        </p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-300">
                          <span>
                            Assignments:{' '}
                            <strong className="font-mono">{p.openAssignmentCount ?? 0}</strong> open /{' '}
                            <strong className="font-mono">{p.assignmentCount ?? 0}</strong> total
                          </span>
                          <span>
                            Payouts: <strong className="text-emerald-700 dark:text-emerald-400">{payout.settled} settled</strong> ·{' '}
                            <strong className="text-amber-700 dark:text-amber-400">{payout.pending} pending</strong> ·{' '}
                            <strong>{payout.onHold} on hold</strong>
                          </span>
                        </div>
                        {p.partnerDetails?.suspensionReason && st === 'suspended' && (
                          <p className="text-[11px] text-rose-700 dark:text-rose-400 font-medium">
                            Suspension reason: {p.partnerDetails.suspensionReason}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {st === 'pending' && (
                          <>
                            <button
                              type="button"
                              disabled={partnerActionBusy}
                              onClick={() => void handleDecision(p.id, 'approve')}
                              className="min-h-[34px] px-3 rounded-lg bg-emerald-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={partnerActionBusy}
                              onClick={() => void handleDecision(p.id, 'reject')}
                              className="min-h-[34px] px-3 rounded-lg border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                            >
                              <X className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </>
                        )}
                        {st === 'approved' && (
                          <button
                            type="button"
                            disabled={partnerActionBusy}
                            onClick={() => {
                              setSuspendTarget(p);
                              setSuspendReason('');
                              setSuspendPolicy('hold');
                            }}
                            className="min-h-[34px] px-3 rounded-lg border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 font-semibold cursor-pointer disabled:opacity-60"
                          >
                            Suspend
                          </button>
                        )}
                        {st === 'suspended' && (
                          <button
                            type="button"
                            disabled={partnerActionBusy}
                            onClick={() => void handleDecision(p.id, 'reactivate')}
                            className="min-h-[34px] px-3 rounded-lg bg-emerald-600 text-white font-semibold cursor-pointer disabled:opacity-60"
                          >
                            Reactivate
                          </button>
                        )}
                        {st === 'rejected' && (
                          <button
                            type="button"
                            disabled={partnerActionBusy}
                            onClick={() => void handleDecision(p.id, 'activate')}
                            className="min-h-[34px] px-3 rounded-lg border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-semibold cursor-pointer disabled:opacity-60"
                          >
                            Activate
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setExpandedPartnerId(expanded ? null : p.id)}
                          className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold cursor-pointer"
                        >
                          {expanded ? 'Hide History' : 'Lifecycle'}
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-3 space-y-2 text-[11px]">
                        {p.openAssignmentIds && p.openAssignmentIds.length > 0 && (
                          <p className="text-slate-600 dark:text-slate-300">
                            Open Cases: <span className="font-mono">{p.openAssignmentIds.join(', ')}</span>
                          </p>
                        )}
                        <p className="font-semibold text-slate-900 dark:text-white">Lifecycle History</p>
                        {history.length === 0 ? (
                          <p className="text-slate-500">Submitted at {p.partnerDetails?.submittedAt || '—'} (no subsequent lifecycle events).</p>
                        ) : (
                          <div className="space-y-1">
                            {history.map((h, idx) => (
                              <p key={`${h.atIso}-${idx}`} className="text-slate-600 dark:text-slate-300">
                                <span className="font-semibold uppercase">{h.action}</span> → {h.newStatus} by{' '}
                                {h.actorLabel} ({new Date(h.atIso).toLocaleString('en-IN')})
                                {h.reason ? ` · ${h.reason}` : ''}
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Suspend Partner Modal */}
          {suspendTarget && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
              <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs shadow-2xl">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Suspend Partner Account
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  Suspending <strong>{suspendTarget.partnerDetails?.businessName}</strong> revokes active partner sessions immediately and blocks Partner Desk access.
                </p>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Suspension Reason
                  </label>
                  <textarea
                    rows={2}
                    value={suspendReason}
                    onChange={(e) => setSuspendReason(e.target.value)}
                    placeholder="Document compliance or operational reason"
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Open Assignments Policy ({suspendTarget.openAssignmentCount ?? 0} open)
                  </label>
                  <select
                    value={suspendPolicy}
                    onChange={(e) =>
                      setSuspendPolicy(e.target.value as 'hold' | 'Unassigned' | 'Internal Ops')
                    }
                    className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="hold">Hold for manual admin reassignment</option>
                    <option value="Unassigned">Reassign open cases to Unassigned queue</option>
                    <option value="Internal Ops">Reassign open cases to Internal Ops</option>
                  </select>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={partnerActionBusy}
                    onClick={() => setSuspendTarget(null)}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={partnerActionBusy}
                    onClick={() =>
                      void handleDecision(suspendTarget.id, 'suspend', {
                        reason: suspendReason.trim() || undefined,
                        reassignTo: suspendPolicy === 'hold' ? undefined : suspendPolicy,
                      })
                    }
                    className="min-h-[34px] px-3.5 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {partnerActionBusy ? 'Suspending...' : 'Confirm Suspend'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Manual Payment Verification Modal */}
      {manualVerifyApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Manual Payment Verification
                </h3>
                <p className="text-slate-500 mt-0.5">
                  {manualVerifyApp.id} · {formatINR(manualVerifyApp.totalAmount)} · {manualVerifyApp.applicantName}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setManualVerifyApp(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-amber-800 dark:text-amber-300 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-2.5">
              UTR uniqueness is reserved atomically across the backend store. Duplicate references are blocked.
            </p>
            <div>
              <label className="block font-medium mb-1">Bank / UPI UTR Reference Number *</label>
              <input
                type="text"
                value={manualRefInput}
                onChange={(e) => setManualRefInput(e.target.value)}
                placeholder="e.g., UTR1234567890"
                className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Verification Reason *</label>
              <input
                type="text"
                value={manualReasonInput}
                onChange={(e) => setManualReasonInput(e.target.value)}
                placeholder="e.g., Matched bank settlement entry"
                className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Evidence Note (optional)</label>
              <textarea
                rows={2}
                value={manualEvidenceInput}
                onChange={(e) => setManualEvidenceInput(e.target.value)}
                placeholder="Optional statement line or receipt note"
                className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            {manualVerifyError && (
              <p className="text-rose-700 dark:text-rose-400 font-medium">{manualVerifyError}</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={manualVerifyBusy}
                onClick={() => setManualVerifyApp(null)}
                className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={manualVerifyBusy}
                onClick={() => void handleSubmitManualVerify()}
                className="min-h-[34px] px-4 rounded-lg bg-emerald-600 text-white font-semibold cursor-pointer disabled:opacity-60"
              >
                {manualVerifyBusy ? 'Verifying...' : 'Confirm Manual Verify'}
              </button>
            </div>
          </div>
        </div>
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
