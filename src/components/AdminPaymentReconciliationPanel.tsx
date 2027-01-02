import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Eye,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  AdminPaymentLedgerRow,
  AdminPaymentRefundRequest,
} from '../types/avelon';
import { formatINR } from '../utils/security';
import {
  fetchAdminPayments,
  initiateAdminRefund,
  reconcileAdminRefund,
} from '../utils/workflowApi';

interface AdminPaymentReconciliationPanelProps {
  cardSurface: string;
  hasServerAdminSession: boolean;
  onRefreshParent?: () => void;
}

const PAGE_LIMIT = 20;

function formatPaiseINR(paise: number): string {
  const inr = Math.round((Number.isFinite(paise) ? paise : 0) / 100);
  return formatINR(inr);
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusBadgeTone(status: string): string {
  const s = status.toLowerCase();
  if (s === 'verified' || s === 'successful' || s === 'processed' || s === 'reconciled' || s === 'full_refund_reconciled') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900';
  }
  if (s === 'unknown_outcome' || s === 'reconciliation_required' || s === 'manual_review_required') {
    return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900';
  }
  if (
    s === 'pending' ||
    s === 'created' ||
    s === 'submitting' ||
    s === 'partial_refund_pending' ||
    s === 'partial_pending_reconciliation' ||
    s === 'refund_initiated'
  ) {
    return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900';
  }
  if (s === 'failed' || s === 'refund_failed' || s === 'cancelled') {
    return 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
  return 'bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-700';
}

function createIdempotencyKey(orderId: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `rreq_${orderId.slice(-8)}_${rand}`;
}

export function AdminPaymentReconciliationPanel({
  cardSurface,
  hasServerAdminSession,
  onRefreshParent,
}: AdminPaymentReconciliationPanelProps) {
  const [rows, setRows] = useState<AdminPaymentLedgerRow[]>([]);
  const [summary, setSummary] = useState({
    totalTransactions: 0,
    grossCapturedAmountPaise: 0,
    refundedAmountPaise: 0,
    netRealizedAmountPaise: 0,
    pendingReconciliationAmountPaise: 0,
    uncertainRefundCount: 0,
    unmatchedWebhookCount: 0,
  });
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);

  // Filter controls
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('all');
  const [refundStatus, setRefundStatus] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  // Details drawer
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const selectedRow = rows.find((r) => r.orderId === selectedOrderId) || null;

  // Refund form state (authoritative backend validation drives eligibility)
  const [refundMode, setRefundMode] = useState<'full' | 'partial'>('partial');
  const [refundAmountInr, setRefundAmountInr] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundConfirmOpen, setRefundConfirmOpen] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);
  const [pendingIdemKey, setPendingIdemKey] = useState('');

  // Reconciliation form state for uncertain refund requests
  const [reconcilingReq, setReconcilingReq] = useState<AdminPaymentRefundRequest | null>(null);
  const [reconcileOutcome, setReconcileOutcome] = useState<'processed' | 'failed'>('processed');
  const [reconcileProviderId, setReconcileProviderId] = useState('');
  const [reconcileNote, setReconcileNote] = useState('');
  const [reconcileBusy, setReconcileBusy] = useState(false);

  const loadPayments = useCallback(
    async (targetOffset = offset) => {
      if (!hasServerAdminSession) {
        setRows([]);
        setTotal(0);
        setHasMore(false);
        setLoadError('Sign in with a verified Server Admin session to access the payment reconciliation ledger.');
        return;
      }
      setLoading(true);
      setLoadError('');
      const res = await fetchAdminPayments({
        search: appliedSearch || undefined,
        paymentStatus: paymentStatus !== 'all' ? paymentStatus : undefined,
        refundStatus: refundStatus !== 'all' ? refundStatus : undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        minAmount: minAmount !== '' ? minAmount : undefined,
        maxAmount: maxAmount !== '' ? maxAmount : undefined,
        limit: PAGE_LIMIT,
        offset: targetOffset,
      });
      setLoading(false);
      if (!res.ok) {
        setLoadError(res.err.error || 'Could not load payment ledger from server.');
        return;
      }
      setRows(res.data.payments || []);
      setSummary(res.data.summary);
      setTotal(res.data.pagination?.total ?? res.data.total ?? 0);
      setHasMore(Boolean(res.data.pagination?.hasMore ?? res.data.hasMore));
      setOffset(targetOffset);
    },
    [hasServerAdminSession, appliedSearch, paymentStatus, refundStatus, dateFrom, dateTo, minAmount, maxAmount, offset]
  );

  useEffect(() => {
    void loadPayments(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasServerAdminSession, appliedSearch, paymentStatus, refundStatus, dateFrom, dateTo, minAmount, maxAmount]);

  const handleApplySearch = (e: FormEvent) => {
    e.preventDefault();
    setAppliedSearch(searchInput.trim());
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setPaymentStatus('all');
    setRefundStatus('all');
    setDateFrom('');
    setDateTo('');
    setMinAmount('');
    setMaxAmount('');
  };

  const openDetails = (row: AdminPaymentLedgerRow) => {
    setSelectedOrderId(row.orderId);
    setRefundConfirmOpen(false);
    setRefundReason('');
    setRefundMode(row.refundedAmountPaise === 0 ? 'partial' : 'full');
    setRefundAmountInr(
      row.remainingRefundableAmount > 0 ? String(row.remainingRefundableAmount) : ''
    );
    setPendingIdemKey(createIdempotencyKey(row.orderId));
    setReconcilingReq(null);
    setFeedback(null);
  };

  const handleRequestRefundSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRow) return;
    if (!selectedRow.canInitiateRefund) {
      setFeedback({
        kind: 'err',
        text: selectedRow.blockingRefundReason || 'Refund is blocked on this payment.',
      });
      return;
    }
    const targetInr =
      refundMode === 'full'
        ? selectedRow.remainingRefundableAmount
        : Number(refundAmountInr);
    if (!Number.isFinite(targetInr) || targetInr <= 0) {
      setFeedback({ kind: 'err', text: 'Enter a valid refund amount greater than ₹0.' });
      return;
    }
    if (Math.round(targetInr * 100) > selectedRow.remainingRefundablePaise) {
      setFeedback({
        kind: 'err',
        text: `Requested amount exceeds backend-verified refundable balance (${formatPaiseINR(selectedRow.remainingRefundablePaise)}).`,
      });
      return;
    }
    if (refundReason.trim().length < 4) {
      setFeedback({ kind: 'err', text: 'Enter a clear refund reason (minimum 4 characters).' });
      return;
    }
    setFeedback(null);
    setRefundConfirmOpen(true);
  };

  const handleConfirmRefund = async () => {
    if (!selectedRow) return;
    setRefundBusy(true);
    setFeedback(null);
    const amountPaise =
      refundMode === 'full'
        ? selectedRow.remainingRefundablePaise
        : Math.round(Number(refundAmountInr) * 100);
    const idemKey = pendingIdemKey || createIdempotencyKey(selectedRow.orderId);
    const res = await initiateAdminRefund(selectedRow.orderId, {
      amountPaise,
      reason: refundReason.trim(),
      idempotencyKey: idemKey,
    });
    setRefundBusy(false);
    setRefundConfirmOpen(false);
    setPendingIdemKey(createIdempotencyKey(selectedRow.orderId));

    if (!res.ok) {
      const isUncertain =
        res.err.error.toLowerCase().includes('unknown') ||
        res.err.error.toLowerCase().includes('locked') ||
        res.err.error.toLowerCase().includes('reconcile');
      setFeedback({
        kind: isUncertain ? 'warn' : 'err',
        text: res.err.error || 'Refund request could not be completed.',
      });
      void loadPayments(offset);
      return;
    }

    const reqStatus = res.data.refundRequest.status;
    if (reqStatus === 'processed') {
      setFeedback({
        kind: 'ok',
        text: `Provider confirmed refund ${res.data.refundRequest.providerRefundId || res.data.refundRequest.id} as processed.`,
      });
    } else {
      setFeedback({
        kind: 'warn',
        text: `Refund request ${res.data.refundRequest.id} recorded in "${reqStatus}" state. Awaiting verified provider confirmation — do not assume completed yet.`,
      });
    }
    setRefundReason('');
    await loadPayments(offset);
    onRefreshParent?.();
  };

  const handleReconcileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRow || !reconcilingReq) return;
    if (reconcileNote.trim().length < 8) {
      setFeedback({
        kind: 'err',
        text: 'Enter a provider verification note (at least 8 characters).',
      });
      return;
    }
    if (reconcileOutcome === 'processed' && reconcileProviderId.trim().length < 6) {
      setFeedback({
        kind: 'err',
        text: 'Enter the verified provider refund ID (e.g. rfnd_...) to reconcile as processed.',
      });
      return;
    }
    setReconcileBusy(true);
    setFeedback(null);
    const res = await reconcileAdminRefund(selectedRow.orderId, reconcilingReq.id, {
      outcome: reconcileOutcome,
      providerRefundId: reconcileOutcome === 'processed' ? reconcileProviderId.trim() : undefined,
      note: reconcileNote.trim(),
    });
    setReconcileBusy(false);
    if (!res.ok) {
      setFeedback({ kind: 'err', text: res.err.error || 'Could not reconcile refund request.' });
      return;
    }
    setFeedback({
      kind: 'ok',
      text: `Refund request ${reconcilingReq.id} reconciled as "${reconcileOutcome}". Ledger totals refreshed.`,
    });
    setReconcilingReq(null);
    setReconcileProviderId('');
    setReconcileNote('');
    await loadPayments(offset);
    onRefreshParent?.();
  };

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(total, offset + rows.length);

  return (
    <div className="space-y-4">
      {/* Header & Summary KPIs (backend-authoritative reconciled figures) */}
      <section className={`${cardSurface} p-5 space-y-4`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-accent" />
              Payment Reconciliation Ledger
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Backend-authoritative Razorpay TEST-mode ledger. Totals reflect verified captures and deduplicated refunds only.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadPayments(offset)}
            disabled={loading}
            className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <p className="text-slate-500">Gross Captured</p>
            <p className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {formatPaiseINR(summary.grossCapturedAmountPaise)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <p className="text-slate-500">Refunded Total</p>
            <p className="font-mono text-base font-bold text-rose-700 dark:text-rose-400 tabular-nums mt-0.5">
              {formatPaiseINR(summary.refundedAmountPaise)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <p className="text-slate-500">Net Realized</p>
            <p className="font-mono text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
              {formatPaiseINR(summary.netRealizedAmountPaise)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <p className="text-slate-500">Pending Reconciliation</p>
            <p className="font-mono text-base font-bold text-amber-700 dark:text-amber-400 tabular-nums mt-0.5">
              {formatPaiseINR(summary.pendingReconciliationAmountPaise)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <p className="text-slate-500">Review Alerts</p>
            <p className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {summary.uncertainRefundCount + summary.unmatchedWebhookCount}
            </p>
            <p className="text-[10px] text-slate-500 mt-0.5">
              {summary.uncertainRefundCount} uncertain · {summary.unmatchedWebhookCount} unmatched
            </p>
          </div>
        </div>

        {/* Search & Filters */}
        <form onSubmit={handleApplySearch} className="space-y-3 pt-1">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search App ID, Order ID, Payment ID, Receipt, or Customer..."
                className="w-full min-h-[38px] pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <button
              type="submit"
              className="min-h-[38px] px-4 rounded-lg bg-accent text-white text-xs font-semibold cursor-pointer"
            >
              Search
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Reset
            </button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
            <select
              aria-label="Filter by payment status"
              value={paymentStatus}
              onChange={(e) => setPaymentStatus(e.target.value)}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="all">All Payment Statuses</option>
              <option value="initiated">Initiated</option>
              <option value="pending">Pending</option>
              <option value="successful">Successful</option>
              <option value="verified">Verified</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
              <option value="refund_initiated">Refund Initiated</option>
              <option value="refund_completed">Refund Completed</option>
            </select>

            <select
              aria-label="Filter by refund or reconciliation status"
              value={refundStatus}
              onChange={(e) => setRefundStatus(e.target.value)}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="all">All Refund States</option>
              <option value="none">No Refund</option>
              <option value="partial_pending_reconciliation">Partial Pending</option>
              <option value="full_refunded">Full Refunded</option>
              <option value="unknown_outcome">Unknown Outcome</option>
              <option value="reconciliation_required">Reconciliation Required</option>
              <option value="pending">Request Pending</option>
              <option value="failed">Request Failed</option>
            </select>

            <input
              type="date"
              aria-label="Date from"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="date"
              aria-label="Date to"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="number"
              min="0"
              aria-label="Minimum amount INR"
              value={minAmount}
              onChange={(e) => setMinAmount(e.target.value)}
              placeholder="Min ₹"
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="number"
              min="0"
              aria-label="Maximum amount INR"
              value={maxAmount}
              onChange={(e) => setMaxAmount(e.target.value)}
              placeholder="Max ₹"
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
        </form>
      </section>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
              : feedback.kind === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
            className="cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Ledger Table */}
      <section className={`${cardSurface} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[920px]">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-[11px] uppercase tracking-wide text-slate-500">
                <th className="py-3 px-3.5 font-semibold">Application / Service</th>
                <th className="py-3 px-3.5 font-semibold">Customer</th>
                <th className="py-3 px-3.5 font-semibold">Order / Payment ID</th>
                <th className="py-3 px-3.5 font-semibold">Mode / Status</th>
                <th className="py-3 px-3.5 font-semibold text-right">Captured / Refunded / Net</th>
                <th className="py-3 px-3.5 font-semibold">Reconciliation</th>
                <th className="py-3 px-3.5 font-semibold">Updated</th>
                <th className="py-3 px-3.5 font-semibold text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                    Loading payment ledger...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    No payment transactions match your current filters.
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr
                    key={row.orderId}
                    className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-3 px-3.5 align-top">
                      <p className="font-mono font-semibold text-slate-900 dark:text-white">
                        {row.applicationId || 'Unlinked'}
                      </p>
                      <p className="text-slate-600 dark:text-slate-300 mt-0.5 line-clamp-1">
                        {row.serviceTitle}
                      </p>
                      {row.serviceOption && (
                        <p className="text-[11px] text-slate-500">{row.serviceOption}</p>
                      )}
                    </td>
                    <td className="py-3 px-3.5 align-top">
                      <p className="font-medium text-slate-900 dark:text-white">
                        {row.customer.fullName}
                      </p>
                      <p className="text-[11px] text-slate-500">{row.customer.email}</p>
                    </td>
                    <td className="py-3 px-3.5 align-top font-mono text-[11px]">
                      <p className="text-slate-900 dark:text-white">{row.orderId}</p>
                      <p className="text-slate-500 mt-0.5">{row.paymentId || 'No payment ID'}</p>
                    </td>
                    <td className="py-3 px-3.5 align-top space-y-1">
                      <span className="inline-block px-2 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 mr-1">
                        {row.mode}
                      </span>
                      <span
                        className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold capitalize ${statusBadgeTone(row.paymentStatus)}`}
                      >
                        {row.paymentStatus.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-3.5 align-top text-right font-mono tabular-nums">
                      <p className="text-slate-900 dark:text-white font-semibold">
                        {formatPaiseINR(row.capturedAmountPaise)}
                      </p>
                      <p className="text-rose-700 dark:text-rose-400 text-[11px]">
                        -{formatPaiseINR(row.refundedAmountPaise)}
                      </p>
                      <p className="text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold">
                        Net {formatPaiseINR(row.netRealizedAmountPaise)}
                      </p>
                    </td>
                    <td className="py-3 px-3.5 align-top space-y-1">
                      <span
                        className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold capitalize ${statusBadgeTone(row.reconciliationStatus)}`}
                      >
                        {row.reconciliationStatus.replace(/_/g, ' ')}
                      </span>
                      {row.hasUncertainRefund && (
                        <p className="text-[10px] text-rose-700 dark:text-rose-400 font-semibold flex items-center gap-1">
                          <ShieldAlert className="w-3 h-3" />
                          Action required
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-3.5 align-top text-[11px] text-slate-500 whitespace-nowrap">
                      {formatDateTime(row.updatedAtIso)}
                    </td>
                    <td className="py-3 px-3.5 align-top text-right">
                      <button
                        type="button"
                        onClick={() => openDetails(row)}
                        className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-accent inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Details
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Server-Side Pagination Controls */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-xs">
          <p className="text-slate-500">
            Showing <span className="font-semibold text-slate-900 dark:text-white">{pageStart}–{pageEnd}</span> of{' '}
            <span className="font-semibold text-slate-900 dark:text-white">{total}</span>
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => void loadPayments(Math.max(0, offset - PAGE_LIMIT))}
              className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={!hasMore || loading}
              onClick={() => void loadPayments(offset + PAGE_LIMIT)}
              className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Details & Refund Drawer Modal */}
      {selectedRow && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]">
          <div className="w-full max-w-2xl h-full overflow-y-auto bg-white dark:bg-slate-950 border-l border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-5 text-xs">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                  {selectedRow.orderId}
                </p>
                <p className="text-slate-500 mt-0.5">
                  {selectedRow.serviceTitle} · {selectedRow.applicationId || 'Unlinked application'}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close payment details"
                onClick={() => setSelectedOrderId(null)}
                className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 dark:border-slate-700 inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Transaction Overview */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <p className="text-slate-500">Captured</p>
                <p className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {formatPaiseINR(selectedRow.capturedAmountPaise)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <p className="text-slate-500">Refunded</p>
                <p className="font-mono font-bold text-rose-700 dark:text-rose-400 mt-0.5">
                  {formatPaiseINR(selectedRow.refundedAmountPaise)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <p className="text-slate-500">Reserved / Locked</p>
                <p className="font-mono font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                  {formatPaiseINR(selectedRow.pendingReservedRefundPaise)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <p className="text-slate-500">Available Refund</p>
                <p className="font-mono font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {formatPaiseINR(selectedRow.remainingRefundablePaise)}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-1.5">
              <p className="font-semibold text-slate-900 dark:text-white">References &amp; Verification</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                <p>Payment ID: <span className="font-mono text-slate-900 dark:text-white">{selectedRow.paymentId || '—'}</span></p>
                <p>Receipt: <span className="font-mono text-slate-900 dark:text-white">{selectedRow.receipt}</span></p>
                <p>Mode: <span className="font-semibold uppercase">{selectedRow.mode}</span></p>
                <p>Source: <span className="font-semibold uppercase">{selectedRow.paymentVerificationSource || '—'}</span></p>
                <p>Created: <span>{formatDateTime(selectedRow.createdAtIso)}</span></p>
                <p>Verified: <span>{formatDateTime(selectedRow.verifiedAtIso)}</span></p>
              </div>
            </div>

            {/* Unmatched Webhook Events Alert */}
            {selectedRow.unmatchedRefundEvents.length > 0 && (
              <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/30 p-3.5 space-y-2">
                <p className="font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" />
                  Unmatched / Ambiguous Refund Webhook Events
                </p>
                {selectedRow.unmatchedRefundEvents.map((um) => (
                  <div key={um.id} className="rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 p-2.5 text-[11px] space-y-0.5">
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {um.eventType} · {um.providerRefundId} ({um.resolved ? 'Resolved' : 'Unresolved'})
                    </p>
                    <p className="text-rose-700 dark:text-rose-300">Reason: {um.reason}</p>
                    <p className="text-slate-600 dark:text-slate-400">{um.detail}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Admin TEST-Mode Refund Control */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <RotateCcw className="w-3.5 h-3.5 text-accent" />
                  Initiate TEST-Mode Refund
                </p>
                <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800">
                  TEST mode only
                </span>
              </div>

              {!selectedRow.canInitiateRefund ? (
                <div className="rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 text-slate-600 dark:text-slate-300">
                  {selectedRow.blockingRefundReason || 'Refund cannot be initiated for this transaction.'}
                </div>
              ) : (
                <form onSubmit={handleRequestRefundSubmit} className="space-y-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setRefundMode('partial');
                        setRefundConfirmOpen(false);
                      }}
                      className={`min-h-[32px] px-3 rounded-lg border font-semibold cursor-pointer ${
                        refundMode === 'partial'
                          ? 'bg-accent text-white border-accent'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Partial Refund
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRefundMode('full');
                        setRefundAmountInr(String(selectedRow.remainingRefundableAmount));
                        setRefundConfirmOpen(false);
                      }}
                      className={`min-h-[32px] px-3 rounded-lg border font-semibold cursor-pointer ${
                        refundMode === 'full'
                          ? 'bg-accent text-white border-accent'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Full Remaining ({formatPaiseINR(selectedRow.remainingRefundablePaise)})
                    </button>
                  </div>

                  {refundMode === 'partial' && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Amount in INR (max {formatPaiseINR(selectedRow.remainingRefundablePaise)})
                      </label>
                      <input
                        type="number"
                        min="1"
                        max={selectedRow.remainingRefundableAmount}
                        step="1"
                        value={refundAmountInr}
                        onChange={(e) => {
                          setRefundAmountInr(e.target.value);
                          setRefundConfirmOpen(false);
                        }}
                        className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Reason (mandatory audit record)
                    </label>
                    <textarea
                      rows={2}
                      value={refundReason}
                      onChange={(e) => {
                        setRefundReason(e.target.value);
                        setRefundConfirmOpen(false);
                      }}
                      placeholder="Explain reason for refund (e.g., duplicate order, service cancelled prior to filing)"
                      className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>

                  {!refundConfirmOpen ? (
                    <button
                      type="submit"
                      className="min-h-[36px] px-4 rounded-lg bg-accent text-white font-semibold cursor-pointer"
                    >
                      Review Refund
                    </button>
                  ) : (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
                      <p className="font-semibold text-amber-900 dark:text-amber-200">
                        Confirm {refundMode === 'full' ? 'full remaining' : 'partial'} TEST refund of{' '}
                        <span className="font-mono">
                          {refundMode === 'full'
                            ? formatPaiseINR(selectedRow.remainingRefundablePaise)
                            : formatINR(Number(refundAmountInr))}
                        </span>
                      </p>
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        Submission reserves funds first and awaits verified provider confirmation. Network timeouts will lock the balance in <span className="font-mono">unknown_outcome</span> until reconciled.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={refundBusy}
                          onClick={() => void handleConfirmRefund()}
                          className="min-h-[34px] px-3.5 rounded-lg bg-rose-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          {refundBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Confirm &amp; Submit
                        </button>
                        <button
                          type="button"
                          disabled={refundBusy}
                          onClick={() => setRefundConfirmOpen(false)}
                          className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </form>
              )}
            </div>

            {/* Refund Requests & State Machine History */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-accent" />
                Refund Request History ({selectedRow.refundRequests.length})
              </p>
              {selectedRow.refundRequests.length === 0 ? (
                <p className="text-slate-500">No admin-initiated refund requests recorded.</p>
              ) : (
                <div className="space-y-2.5">
                  {selectedRow.refundRequests.map((req) => {
                    const needsReconcile =
                      req.status === 'unknown_outcome' ||
                      req.status === 'reconciliation_required' ||
                      req.status === 'submitting' ||
                      req.status === 'pending' ||
                      req.status === 'created';
                    return (
                      <div key={req.id} className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-900 dark:text-white">
                            {req.id} · {formatPaiseINR(req.amountPaise)} ({req.kind})
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase ${statusBadgeTone(req.status)}`}
                          >
                            {req.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-300">Reason: {req.reason}</p>
                        <p className="text-[11px] text-slate-500">
                          Requested by {req.requestedByLabel} · {formatDateTime(req.requestedAtIso)}
                          {req.providerRefundId ? ` · Provider Ref: ${req.providerRefundId}` : ''}
                        </p>
                        {req.failureReason && (
                          <p className="text-[11px] text-rose-700 dark:text-rose-400">{req.failureReason}</p>
                        )}
                        {req.reconciliationNote && (
                          <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                            Reconciled by {req.reconciledByLabel}: {req.reconciliationNote}
                          </p>
                        )}
                        {needsReconcile && (
                          <button
                            type="button"
                            onClick={() => {
                              setReconcilingReq(req);
                              setReconcileOutcome('processed');
                              setReconcileProviderId(req.providerRefundId || '');
                              setReconcileNote('');
                            }}
                            className="mt-1 min-h-[30px] px-2.5 rounded-lg border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 font-semibold text-[11px] cursor-pointer"
                          >
                            Reconcile Outcome
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {reconcilingReq && (
                <form
                  onSubmit={handleReconcileSubmit}
                  className="rounded-lg border border-accent/40 bg-accent-soft/40 p-3 space-y-2.5"
                >
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Reconcile {reconcilingReq.id} ({formatPaiseINR(reconcilingReq.amountPaise)})
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setReconcileOutcome('processed')}
                      className={`min-h-[30px] px-2.5 rounded border font-semibold cursor-pointer ${
                        reconcileOutcome === 'processed'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      Confirmed Processed
                    </button>
                    <button
                      type="button"
                      onClick={() => setReconcileOutcome('failed')}
                      className={`min-h-[30px] px-2.5 rounded border font-semibold cursor-pointer ${
                        reconcileOutcome === 'failed'
                          ? 'bg-slate-700 text-white border-slate-700'
                          : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      Confirmed Not Executed
                    </button>
                  </div>
                  {reconcileOutcome === 'processed' && (
                    <input
                      type="text"
                      value={reconcileProviderId}
                      onChange={(e) => setReconcileProviderId(e.target.value)}
                      placeholder="Verified Razorpay Refund ID (rfnd_...)"
                      className="w-full min-h-[34px] px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                    />
                  )}
                  <textarea
                    rows={2}
                    value={reconcileNote}
                    onChange={(e) => setReconcileNote(e.target.value)}
                    placeholder="Document provider dashboard verification (min 8 chars)"
                    className="w-full p-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={reconcileBusy}
                      className="min-h-[32px] px-3 rounded-lg bg-accent text-white font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {reconcileBusy ? 'Saving...' : 'Save Reconciliation'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setReconcilingReq(null)}
                      className="min-h-[32px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Verified Refund Events */}
            {selectedRow.refundEvents.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Verified Refund Events ({selectedRow.refundEvents.length})
                </p>
                {selectedRow.refundEvents.map((ev) => (
                  <div key={ev.refundId} className="flex items-center justify-between text-[11px] py-1 border-b last:border-b-0 border-slate-100 dark:border-slate-800">
                    <span className="font-mono">{ev.refundId} ({ev.kind})</span>
                    <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                      -{formatPaiseINR(ev.amountPaise)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Audit History */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
              <p className="font-semibold text-slate-900 dark:text-white">
                Audit History ({selectedRow.auditHistory.length})
              </p>
              {selectedRow.auditHistory.length === 0 ? (
                <p className="text-slate-500">No audit entries linked to this transaction yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {selectedRow.auditHistory.map((ev) => (
                    <div key={ev.id} className="text-[11px] py-1 border-b last:border-b-0 border-slate-100 dark:border-slate-800">
                      <p className="font-medium text-slate-900 dark:text-white">
                        {ev.action} <span className="text-slate-500 font-normal">· {ev.actorLabel} · {ev.timestamp}</span>
                      </p>
                      <p className="text-slate-600 dark:text-slate-400">{ev.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
