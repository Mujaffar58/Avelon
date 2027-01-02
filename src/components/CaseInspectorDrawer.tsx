import { FormEvent, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  Flag,
  Lock,
  MessageSquare,
  Printer,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  ALL_LEGACY_AND_CURRENT_STATUSES,
  ROUTE_LABELS,
  getStatusBadgeStyle,
} from '../utils/statusStyles';
import { useCatalogue } from '../context/CatalogueContext';
import { ApplicationRecord, ApplicationStatus, UploadedDocMeta } from '../types/avelon';
import { formatFileSize, formatINR } from '../utils/security';
import {
  postInternalNote,
  postPublicRemark,
  revealApplicationContact,
  saveAdminPanDetails,
  updateWorkflowStatus,
  verifyApplicationPayment,
} from '../utils/workflowApi';
import { downloadAcknowledgementPdf } from '../utils/receiptPdf';
import { CaseThreadPanel } from './CaseThreadPanel';
import { VaultScanPreviewModal } from './VaultScanPreviewModal';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';

interface CaseInspectorDrawerProps {
  application: ApplicationRecord | null;
  roleScope: 'admin' | 'partner';
  isServerAuthed: boolean;
  isFirebaseAdmin?: boolean;
  onClose: () => void;
  onApplicationUpdated: (updated: ApplicationRecord) => void;
  onOpenReceipt: (record: ApplicationRecord) => void;
  onRequireAuth?: () => void;
}

const ALL_STATUSES: ApplicationStatus[] = Array.from(
  new Set<ApplicationStatus>(ALL_LEGACY_AND_CURRENT_STATUSES)
);

function downloadDocMetadataSummary(app: ApplicationRecord, doc: UploadedDocMeta) {
  const lines = [
    'AVELON — DOCUMENT RECORD SUMMARY',
    `Application ID: ${app.id}`,
    `Service: ${app.serviceTitle}`,
    `Applicant: ${app.applicantName}`,
    '---',
    `Document Label: ${doc.label}`,
    `Category: ${doc.docCategory || 'Supporting'}`,
    `File Name: ${doc.fileName}`,
    `Size: ${formatFileSize(doc.fileSizeBytes)}`,
    `MIME Type: ${doc.mimeType}`,
    `Uploaded At: ${doc.uploadedAt}`,
    `Status: ${doc.status || 'Submitted'}`,
    doc.sha256Short ? `SHA-256 (short): ${doc.sha256Short}` : '',
    doc.vaultFileId
      ? 'Note: Encrypted file scan is available via "View Encrypted Scan" inside the active Express session.'
      : 'Note: Cloud binary storage (Firebase Storage) is not yet configured; this file records verified metadata only.',
  ].filter(Boolean);
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${app.id}-${doc.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}-info.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function CaseInspectorDrawer({
  application,
  roleScope,
  isServerAuthed,
  isFirebaseAdmin: _isFirebaseAdmin = false,
  onClose,
  onApplicationUpdated,
  onOpenReceipt,
  onRequireAuth,
}: CaseInspectorDrawerProps) {
  const canEdit = isServerAuthed;
  const [tab, setTab] = useState<'timeline' | 'internal'>('timeline');
  const { getServiceById } = useCatalogue();
  const [statusDraft, setStatusDraft] = useState<ApplicationStatus>('Submitted');
  const [actionDocLabel, setActionDocLabel] = useState('');
  const [statusRemark, setStatusRemark] = useState('');
  const [panAckDraft, setPanAckDraft] = useState('');
  const [adminRemarksDraft, setAdminRemarksDraft] = useState('');
  const [correctionNoteDraft, setCorrectionNoteDraft] = useState('');
  const [ackDocDraft, setAckDocDraft] = useState('');
  const [finalPanDocDraft, setFinalPanDocDraft] = useState('');
  const [officialRefDraft, setOfficialRefDraft] = useState('');
  const [appointmentDraft, setAppointmentDraft] = useState('');
  const [messageDraft, setMessageDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<{
    fileId: string;
    title: string;
    sha256Short?: string;
  } | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [revealPurpose, setRevealPurpose] = useState('Manual application follow-up via Avelon Services');
  const [revealedContact, setRevealedContact] = useState<{
    phone: string;
    channel: string;
    displayName: string;
    revealedAt: string;
  } | null>(null);
  const [revealError, setRevealError] = useState('');
  const [revealBusy, setRevealBusy] = useState(false);

  useEffect(() => {
    setRevealedContact(null);
    setRevealError('');
    if (application) {
      setStatusDraft(application.status);
      setActionDocLabel(
        application.actionRequiredDocLabel ||
          application.documents[0]?.label ||
          'Supporting Document'
      );
      setStatusRemark('');
      setPanAckDraft(application.panAckNumber || '');
      setAdminRemarksDraft(application.adminRemarks || '');
      setCorrectionNoteDraft(application.correctionRequestNote || '');
      setAckDocDraft(application.ackDocName || '');
      setFinalPanDocDraft(application.finalPanDocName || '');
      setOfficialRefDraft(application.officialRefNumber || '');
      setAppointmentDraft(application.appointmentDetails || '');
      setMessageDraft('');
      setFeedback(null);
    }
  }, [application]);

  const handleRevealContact = async () => {
    if (!application) return;
    setRevealBusy(true);
    setRevealError('');
    setRevealedContact(null);
    const res = await revealApplicationContact(
      application.id,
      revealPurpose.trim(),
      roleScope
    );
    setRevealBusy(false);
    if (!res.ok) {
      setRevealError(res.err.error);
      return;
    }
    setRevealedContact({
      phone: res.data.phone,
      channel: res.data.channel,
      displayName: res.data.deskDisplayName,
      revealedAt: res.data.consentedAtIso || new Date().toISOString(),
    });
  };

  const handleStatusSave = async () => {
    if (!application) return;
    if (!canEdit) {
      setFeedback({
        kind: 'err',
        text: 'Sign in with a verified Admin or Partner account to save live workflow updates.',
      });
      return;
    }
    const needsDocLabel =
      statusDraft === 'Action Required' || statusDraft === 'Documents Required';
    setBusy(true);
    setFeedback(null);
    let updated: ApplicationRecord = {
      ...application,
      status: statusDraft,
      actionRequiredDocLabel: needsDocLabel ? actionDocLabel.trim() : application.actionRequiredDocLabel,
      adminRemarks: adminRemarksDraft.trim() || application.adminRemarks,
      correctionRequestNote:
        statusDraft === 'Correction Required'
          ? correctionNoteDraft.trim() || statusRemark.trim()
          : application.correctionRequestNote,
      panAckNumber: panAckDraft.trim() || application.panAckNumber,
      ackDocName: ackDocDraft.trim() || application.ackDocName,
      finalPanDocName: finalPanDocDraft.trim() || application.finalPanDocName,
      officialRefNumber: officialRefDraft.trim() || application.officialRefNumber,
      appointmentDetails: appointmentDraft.trim() || application.appointmentDetails,
      updatedAt: 'Today',
    };

    const res = await updateWorkflowStatus(roleScope, application.id, {
      status: statusDraft,
      remark: statusRemark.trim() || adminRemarksDraft.trim() || undefined,
      actionRequiredDocLabel: needsDocLabel ? actionDocLabel.trim() : undefined,
      ...(roleScope === 'admin'
        ? {
            panAckNumber: panAckDraft.trim() || undefined,
            adminRemarks: adminRemarksDraft.trim() || undefined,
            correctionRequestNote: correctionNoteDraft.trim() || undefined,
            ackDocName: ackDocDraft.trim() || undefined,
            finalPanDocName: finalPanDocDraft.trim() || undefined,
            officialRefNumber: officialRefDraft.trim() || undefined,
            appointmentDetails: appointmentDraft.trim() || undefined,
          }
        : {}),
    });

    setBusy(false);
    if (!res.ok) {
      setFeedback({
        kind: 'err',
        text:
          res.err.status === 401 || res.err.status === 403
            ? 'Server session expired or unauthorized. Please sign in again.'
            : res.err.error || 'Could not save status update. Please retry.',
      });
      return;
    }
    const nextApp = { ...updated, ...res.data.application, status: statusDraft };
    setStatusRemark('');
    onApplicationUpdated(nextApp);
    setFeedback({ kind: 'ok', text: `Saved update — Status is now "${statusDraft}".` });
  };

  const handleSavePanDetails = async () => {
    if (!application || roleScope !== 'admin') return;
    if (!canEdit) {
      setFeedback({ kind: 'err', text: 'Sign in as Admin to save PAN processing records.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    const updated: ApplicationRecord = {
      ...application,
      panAckNumber: panAckDraft.trim() || undefined,
      adminRemarks: adminRemarksDraft.trim() || undefined,
      correctionRequestNote: correctionNoteDraft.trim() || undefined,
      actionRequiredDocLabel: actionDocLabel.trim() || undefined,
      ackDocName: ackDocDraft.trim() || undefined,
      finalPanDocName: finalPanDocDraft.trim() || undefined,
      officialRefNumber: officialRefDraft.trim() || undefined,
      appointmentDetails: appointmentDraft.trim() || undefined,
      updatedAt: 'Today',
    };
    const res = await saveAdminPanDetails(application.id, {
      panAckNumber: panAckDraft.trim(),
      adminRemarks: adminRemarksDraft.trim(),
      correctionRequestNote: correctionNoteDraft.trim(),
      actionRequiredDocLabel: actionDocLabel.trim(),
      ackDocName: ackDocDraft.trim(),
      finalPanDocName: finalPanDocDraft.trim(),
      officialRefNumber: officialRefDraft.trim(),
      appointmentDetails: appointmentDraft.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      setFeedback({
        kind: 'err',
        text:
          res.err.status === 401 || res.err.status === 403
            ? 'Server session expired or unauthorized. Please sign in again.'
            : res.err.error || 'Could not save PAN processing details. Please retry.',
      });
      return;
    }
    onApplicationUpdated(res.data.application || updated);
    setFeedback({ kind: 'ok', text: 'PAN acknowledgement, remarks & document references saved.' });
  };

  const [manualVerifyOpen, setManualVerifyOpen] = useState(false);
  const [manualRefDraft, setManualRefDraft] = useState('');
  const [manualReasonDraft, setManualReasonDraft] = useState('');
  const [manualEvidenceDraft, setManualEvidenceDraft] = useState('');

  const handlePaymentToggle = async (decision: 'verified' | 'pending') => {
    if (!application || roleScope !== 'admin') return;
    if (!canEdit) {
      setFeedback({
        kind: 'err',
        text: 'Sign in with a verified Server Admin session to verify UPI payment references.',
      });
      return;
    }
    if (decision === 'verified') {
      if (manualRefDraft.trim().length < 6) {
        setFeedback({
          kind: 'err',
          text: 'Enter a valid bank/UPI UTR or reference number (6–64 chars).',
        });
        return;
      }
      if (manualReasonDraft.trim().length < 4) {
        setFeedback({
          kind: 'err',
          text: 'Enter a brief verification reason (minimum 4 chars).',
        });
        return;
      }
    }
    setBusy(true);
    setFeedback(null);
    const apiDecision = decision === 'verified' ? 'verify' : 'reject';
    const res = await verifyApplicationPayment(
      application.id,
      apiDecision,
      decision === 'verified'
        ? {
            referenceNumber: manualRefDraft.trim(),
            reason: manualReasonDraft.trim(),
            ...(manualEvidenceDraft.trim() ? { evidenceNote: manualEvidenceDraft.trim() } : {}),
          }
        : undefined
    );
    setBusy(false);
    if (!res.ok) {
      setFeedback({
        kind: 'err',
        text:
          res.err.status === 401 || res.err.status === 403
            ? 'Server session expired or unauthorized. Please sign in again.'
            : res.err.error || 'Could not update payment status.',
      });
      return;
    }
    setManualVerifyOpen(false);
    setManualRefDraft('');
    setManualReasonDraft('');
    setManualEvidenceDraft('');
    onApplicationUpdated(res.data.application);
    setFeedback({
      kind: 'ok',
      text:
        decision === 'verified'
          ? 'Payment manually verified and UTR reserved on ledger.'
          : 'Payment marked failed / pending verification.',
    });
  };

  const handleSendMessage = async (e: FormEvent) => {
    e.preventDefault();
    if (!application || !messageDraft.trim()) return;
    if (!isServerAuthed) {
      setFeedback({
        kind: 'err',
        text: 'Sign in with a verified Admin or Partner account to post remarks or private notes.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    const res =
      tab === 'timeline'
        ? await postPublicRemark(roleScope, application.id, messageDraft.trim())
        : await postInternalNote(roleScope, application.id, messageDraft.trim());
    setBusy(false);
    if (!res.ok) {
      setFeedback({ kind: 'err', text: res.err.error });
      return;
    }
    setMessageDraft('');
    onApplicationUpdated(res.data.application);
    setFeedback({
      kind: 'ok',
      text:
        tab === 'timeline'
          ? 'Customer-visible remark posted to timeline.'
          : 'Private internal note saved (hidden from customer).',
    });
  };

  const publicTimeline = application?.publicTimeline ?? [];
  const internalNotes = application?.internalNotes ?? [];

  return (
    <AnimatePresence>
      {application && (
        <div
          className="fixed inset-0 z-50 flex justify-end items-end sm:items-stretch bg-slate-950/55 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={`Case inspector for ${application.id}`}
        >
          <motion.button
            type="button"
            aria-label="Close inspector backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 cursor-default"
          />

          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.28, ease: AVELON_EASE }}
            className="relative z-10 w-full sm:max-w-xl h-[92vh] sm:h-full bg-white dark:bg-slate-900 border-t sm:border-t-0 sm:border-l border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-none shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                    {application.id}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="font-semibold text-accent">{application.status}</span>
                  {application.escalated && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 text-[10px] font-bold inline-flex items-center gap-1">
                      <Flag className="w-3 h-3" />
                      Escalated
                    </span>
                  )}
                </div>
                <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white mt-0.5 truncate">
                  {application.serviceTitle}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {application.applicantName} · {application.stateCity} · ID {application.idReferenceMasked}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close case inspector"
                className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 flex items-center justify-center hover:text-slate-900 dark:hover:text-white shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Quick Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void downloadAcknowledgementPdf(application)}
                  className="min-h-[36px] px-3 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Acknowledgement PDF
                </button>
                <button
                  type="button"
                  onClick={() => onOpenReceipt(application)}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Printable Receipt
                </button>
              </div>

              {!canEdit && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <span>
                    Read-only preview. Sign in as {roleScope === 'admin' ? 'Admin' : 'Partner'} to save remarks, private notes, or status changes.
                  </span>
                  {onRequireAuth && (
                    <button
                      type="button"
                      onClick={onRequireAuth}
                      className="px-3 py-1.5 rounded-lg bg-amber-700 text-white font-semibold shrink-0 cursor-pointer"
                    >
                      Sign In
                    </button>
                  )}
                </div>
              )}

              {feedback && (
                <p
                  role="status"
                  className={`text-xs font-medium rounded-lg px-3 py-2 ${
                    feedback.kind === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {feedback.text}
                </p>
              )}

              {/* Fee & Payment Verification */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Fee Ledger &amp; Payment Status
                    </p>
                    <p className="text-slate-500 mt-0.5 font-mono tabular-nums">
                      Govt {formatINR(application.govtFee)} + Service {formatINR(application.serviceFee)} + GST {formatINR(application.gstAmount)} = <strong className="text-accent">{formatINR(application.totalAmount)}</strong>
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="space-y-0.5">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                      <ShieldCheck className="w-3.5 h-3.5 text-accent" />
                      {application.paymentStatus === 'verified' ||
                      application.paymentStatus === 'successful'
                        ? 'Payment Verified'
                        : application.paymentStatus === 'upi_pending_verify'
                          ? 'UPI Pending Verify'
                          : application.paymentStatus === 'failed'
                            ? 'Payment Failed'
                            : application.paymentStatus === 'cancelled'
                              ? 'Payment Cancelled'
                              : application.paymentStatus === 'refund_initiated'
                                ? 'Refund Pending'
                                : application.paymentStatus === 'refund_completed'
                                  ? 'Refunded'
                                  : application.paymentStatus === 'sandbox_confirmed'
                                    ? 'Sandbox Confirmed'
                                    : 'Payment Pending'}
                    </span>
                    {application.upiRefMasked && (
                      <p className="font-mono text-[11px] text-slate-500">
                        Ref: {application.upiRefMasked}
                        {application.paymentVerificationSource
                          ? ` · Source: ${application.paymentVerificationSource.toUpperCase()}`
                          : ''}
                      </p>
                    )}
                    {application.manualPaymentVerification && (
                      <p className="text-[11px] text-slate-500">
                        Manually verified by {application.manualPaymentVerification.verifiedByLabel} ·{' '}
                        {new Date(application.manualPaymentVerification.verifiedAtIso).toLocaleString('en-IN')}
                      </p>
                    )}
                  </div>

                  {roleScope === 'admin' && (
                    <div className="flex items-center gap-2">
                      {application.paymentStatus === 'verified' ||
                      application.paymentStatus === 'successful' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verified ({application.paymentVerificationSource || 'gateway'})
                        </span>
                      ) : !application.razorpayOrderId ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setManualVerifyOpen((v) => !v)}
                          className="min-h-[32px] px-3 rounded-lg bg-emerald-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {manualVerifyOpen ? 'Close Form' : 'Manual Verify'}
                        </button>
                      ) : (
                        <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                          Razorpay Order — Reconcile via Webhook
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {roleScope === 'admin' && manualVerifyOpen && !application.razorpayOrderId && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700 space-y-2">
                    <p className="font-semibold text-slate-900 dark:text-white text-[11px]">
                      Manual Bank / UPI Payment Verification
                    </p>
                    <input
                      type="text"
                      value={manualRefDraft}
                      onChange={(e) => setManualRefDraft(e.target.value)}
                      placeholder="Bank / UPI UTR reference number (required, 6–64 chars)"
                      className="w-full min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
                    />
                    <input
                      type="text"
                      value={manualReasonDraft}
                      onChange={(e) => setManualReasonDraft(e.target.value)}
                      placeholder="Verification reason (required, e.g., Verified in bank statement)"
                      className="w-full min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                    <input
                      type="text"
                      value={manualEvidenceDraft}
                      onChange={(e) => setManualEvidenceDraft(e.target.value)}
                      placeholder="Optional evidence note or bank statement ref"
                      className="w-full min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePaymentToggle('verified')}
                        className="min-h-[32px] px-3 rounded-lg bg-emerald-600 text-white font-semibold cursor-pointer disabled:opacity-60"
                      >
                        Confirm Manual Verify
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePaymentToggle('pending')}
                        className="min-h-[32px] px-3 rounded-lg border border-rose-300 dark:border-rose-900 text-rose-700 dark:text-rose-400 font-semibold cursor-pointer disabled:opacity-60"
                      >
                        Reject Ref
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Status Update Control */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                <p className="font-semibold text-slate-900 dark:text-white">
                  Update Workflow Status
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <select
                    aria-label="Workflow status"
                    value={statusDraft}
                    onChange={(e) => setStatusDraft(e.target.value as ApplicationStatus)}
                    className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                  >
                    {ALL_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStatusSave()}
                    className="min-h-[38px] px-4 rounded-lg bg-accent text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    Save Status Update
                  </button>
                </div>

                {(statusDraft === 'Action Required' || statusDraft === 'Documents Required') && (
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 p-3 space-y-1.5">
                    <label className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Document(s) Required from Customer
                    </label>
                    <input
                      type="text"
                      value={actionDocLabel}
                      onChange={(e) => setActionDocLabel(e.target.value)}
                      placeholder="e.g. Proof of Date of Birth / Clear Signature Scan"
                      className="w-full min-h-[36px] px-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                )}

                {statusDraft === 'Correction Required' && (
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 p-3 space-y-1.5">
                    <label className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Correction Instructions for Customer
                    </label>
                    <textarea
                      rows={2}
                      value={correctionNoteDraft}
                      onChange={(e) => setCorrectionNoteDraft(e.target.value)}
                      placeholder="Specify which form field(s) need correction…"
                      className="w-full p-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                )}

                <input
                  type="text"
                  value={statusRemark}
                  onChange={(e) => setStatusRemark(e.target.value)}
                  placeholder="Optional customer-visible remark for this status change"
                  className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                />
              </div>

              {/* Structured PAN Application Details & Admin Processing Panel */}
              {(application.panDetails || application.panServiceType) && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Protean PAN Application Details
                    </p>
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-bold ${getStatusBadgeStyle(
                        application.status
                      )}`}
                    >
                      Form {application.panFormType || '49A'} ·{' '}
                      {application.panProcessingMethod === 'integrated'
                        ? 'Integrated'
                        : 'Basic (Admin)'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    <p>
                      <span className="text-slate-500">Service:</span>{' '}
                      <strong className="uppercase">{application.panServiceType || 'new'}</strong>
                    </p>
                    <p>
                      <span className="text-slate-500">Category:</span>{' '}
                      <strong>{application.panCategory || 'Individual'}</strong>
                    </p>
                    <p>
                      <span className="text-slate-500">Applicant Type:</span>{' '}
                      <strong>{(application.panApplicantType || '').replace(/_/g, ' ') || '—'}</strong>
                    </p>
                    <p>
                      <span className="text-slate-500">Dispatch:</span>{' '}
                      <strong>{application.panDispatchMode || 'india'}</strong>
                    </p>
                    {application.panDetails?.existingPanNumber && (
                      <p>
                        <span className="text-slate-500">Existing PAN:</span>{' '}
                        <strong className="font-mono">{application.panDetails.existingPanNumber}</strong>
                      </p>
                    )}
                    {application.panDetails?.correctionFields?.length ? (
                      <p className="sm:col-span-2">
                        <span className="text-slate-500">Correction Fields:</span>{' '}
                        <strong>{application.panDetails.correctionFields.join(', ')}</strong>
                      </p>
                    ) : null}
                    {application.panDetails?.nameOnCard && (
                      <p>
                        <span className="text-slate-500">Name on PAN:</span>{' '}
                        <strong>{application.panDetails.nameOnCard}</strong>
                      </p>
                    )}
                    {application.panDetails?.dobOrIncorpDate && (
                      <p>
                        <span className="text-slate-500">DOB / Incorp:</span>{' '}
                        <strong>{application.panDetails.dobOrIncorpDate}</strong>
                      </p>
                    )}
                    {application.panDetails?.gender && (
                      <p>
                        <span className="text-slate-500">Gender:</span>{' '}
                        <strong>{application.panDetails.gender}</strong>
                      </p>
                    )}
                    {application.panDetails?.aadhaarLast4 && (
                      <p>
                        <span className="text-slate-500">Aadhaar (Masked):</span>{' '}
                        <strong className="font-mono">XXXX XXXX {application.panDetails.aadhaarLast4}</strong>
                      </p>
                    )}
                    {application.panDetails?.fatherLastName && (
                      <p>
                        <span className="text-slate-500">Father:</span>{' '}
                        <strong>
                          {[
                            application.panDetails.fatherFirstName,
                            application.panDetails.fatherMiddleName,
                            application.panDetails.fatherLastName,
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        </strong>
                      </p>
                    )}
                    {application.panDetails?.motherLastName && (
                      <p>
                        <span className="text-slate-500">Mother:</span>{' '}
                        <strong>
                          {[
                            application.panDetails.motherFirstName,
                            application.panDetails.motherMiddleName,
                            application.panDetails.motherLastName,
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        </strong>
                      </p>
                    )}
                    {application.panDetails?.registrationNumber && (
                      <p>
                        <span className="text-slate-500">Reg. No.:</span>{' '}
                        <strong>{application.panDetails.registrationNumber}</strong>
                      </p>
                    )}
                    {application.panDetails?.authorizedSignatoryName && (
                      <p>
                        <span className="text-slate-500">Signatory:</span>{' '}
                        <strong>
                          {application.panDetails.authorizedSignatoryName}
                          {application.panDetails.authorizedSignatoryDesignation
                            ? ` (${application.panDetails.authorizedSignatoryDesignation})`
                            : ''}
                        </strong>
                      </p>
                    )}
                    {application.panDetails?.sourceOfIncome?.length ? (
                      <p className="sm:col-span-2">
                        <span className="text-slate-500">Income Source:</span>{' '}
                        <strong>{application.panDetails.sourceOfIncome.join(', ')}</strong>
                      </p>
                    ) : null}
                    {application.panDetails?.residenceAddress?.townCityDistrict && (
                      <p className="sm:col-span-2">
                        <span className="text-slate-500">Address ({application.panDetails.communicationAddress}):</span>{' '}
                        <strong>
                          {[
                            application.panDetails.residenceAddress.flatRoomBlock,
                            application.panDetails.residenceAddress.premisesBuilding,
                            application.panDetails.residenceAddress.roadStreet,
                            application.panDetails.residenceAddress.areaLocality,
                            application.panDetails.residenceAddress.townCityDistrict,
                            application.panDetails.residenceAddress.stateUT,
                            application.panDetails.residenceAddress.pincode,
                            application.panDetails.residenceAddress.country,
                          ]
                            .filter(Boolean)
                            .join(', ')}
                        </strong>
                      </p>
                    )}
                    {application.panDetails?.representativeAssessee?.applicable && (
                      <p className="sm:col-span-2">
                        <span className="text-slate-500">Representative Assessee:</span>{' '}
                        <strong>
                          {[
                            application.panDetails.representativeAssessee.firstName,
                            application.panDetails.representativeAssessee.lastName,
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        </strong>
                      </p>
                    )}
                    {application.panDetails?.declarationPlace && (
                      <p className="sm:col-span-2">
                        <span className="text-slate-500">Declaration:</span>{' '}
                        <strong>
                          {application.panDetails.verifierName} ({application.panDetails.declarationCapacity}) —{' '}
                          {application.panDetails.declarationPlace}, {application.panDetails.declarationDate}
                        </strong>
                      </p>
                    )}
                    </div>
                  </div>
                )}

              {/* Structured Details & Processing Stages */}
              {application.serviceModule && (() => {
                const catSvc = getServiceById(application.serviceModule);
                const checklistItems = catSvc?.processingStages?.length
                  ? catSvc.processingStages
                  : [];
                const detailsObj = application.serviceDetails || {};
                const submittedFields =
                  detailsObj.basicInfo && typeof detailsObj.basicInfo === 'object'
                    ? (detailsObj.basicInfo as Record<string, unknown>)
                    : detailsObj.fields && typeof detailsObj.fields === 'object'
                      ? (detailsObj.fields as Record<string, unknown>)
                      : {};
                const resolvedMode =
                  typeof detailsObj.requestMode === 'string'
                    ? detailsObj.requestMode
                    : typeof detailsObj.proceedMode === 'string'
                      ? detailsObj.proceedMode
                      : undefined;
                return (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {catSvc?.name || application.serviceTitle} — Submitted Snapshot
                      </p>
                      <div className="flex items-center gap-1.5">
                        {typeof application.serviceConfigSnapshot?.versionNumber === 'number' && (
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                            v{application.serviceConfigSnapshot.versionNumber}
                          </span>
                        )}
                        {application.serviceRoute && (
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                            {ROUTE_LABELS[application.serviceRoute]?.short || 'Assisted'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      {typeof detailsObj.optionLabel === 'string' && (
                        <p className="sm:col-span-2">
                          <span className="text-slate-500">Service Option:</span>{' '}
                          <strong>{detailsObj.optionLabel}</strong>
                        </p>
                      )}
                      {resolvedMode && (
                        <p className="sm:col-span-2">
                          <span className="text-slate-500">Proceed Mode:</span>{' '}
                          <strong className="capitalize">
                            {resolvedMode === 'consult_first'
                              ? 'Consult First – Talk to Team'
                              : 'Pay Now – Get Started'}
                          </strong>
                        </p>
                      )}
                      {typeof detailsObj.officialFeeIndicative === 'number' && detailsObj.officialFeeIndicative > 0 && (
                        <p className="sm:col-span-2 text-amber-700 dark:text-amber-300">
                          Indicative Official Fee: ₹{detailsObj.officialFeeIndicative}{' '}
                          {detailsObj.officialFeePaidOutside ? '(payable directly on official portal)' : ''}
                        </p>
                      )}
                      {Object.entries(submittedFields).map(([k, v]) => (
                        <p key={k} className="break-words">
                          <span className="text-slate-500">{k.replace(/([A-Z])/g, ' $1').trim()}:</span>{' '}
                          <strong>{Array.isArray(v) ? v.join(', ') : String(v)}</strong>
                        </p>
                      ))}
                    </div>
                    {checklistItems.length > 0 ? (
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                        <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                          Processing Stages
                        </p>
                        <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-400 list-disc pl-4">
                          {checklistItems.map((chk, idx) => (
                            <li key={idx}>{chk}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                );
              })()}

              {/* Admin Processing Records (Ack / Official Ref, Appointment, Remarks, Doc Refs) */}
              {roleScope === 'admin' && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {application.serviceModule
                      ? 'Official Reference, Appointment, Remarks & Deliverables'
                      : 'PAN Acknowledgement, Remarks & Completion Docs'}
                  </p>
                  {application.serviceModule && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="space-y-1">
                        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          Official Reference Number
                        </span>
                        <input
                          type="text"
                          value={officialRefDraft}
                          onChange={(e) => setOfficialRefDraft(e.target.value)}
                          placeholder="URN / SRN / ARN / File No. / Entry No."
                          className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          Appointment / Centre Visit Details
                        </span>
                        <input
                          type="text"
                          value={appointmentDraft}
                          onChange={(e) => setAppointmentDraft(e.target.value)}
                          placeholder="e.g. PSK Ahmedabad · 14 Jan, 10:30 AM"
                          className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                        />
                      </label>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        Protean / Provider Ack Number
                      </span>
                      <input
                        type="text"
                        value={panAckDraft}
                        onChange={(e) => setPanAckDraft(e.target.value)}
                        placeholder="e.g. 881023456789012"
                        className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        Ack Document Filename / Ref
                      </span>
                      <input
                        type="text"
                        value={ackDocDraft}
                        onChange={(e) => setAckDocDraft(e.target.value)}
                        placeholder="e.g. Official-Ack-881023.pdf"
                        className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      />
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Final Output / Completion Document Ref (when legally permitted)
                    </span>
                    <input
                      type="text"
                      value={finalPanDocDraft}
                      onChange={(e) => setFinalPanDocDraft(e.target.value)}
                      placeholder="e.g. Official-Certificate-or-Extract.pdf"
                      className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Customer-Visible Admin Remarks
                    </span>
                    <textarea
                      rows={2}
                      value={adminRemarksDraft}
                      onChange={(e) => setAdminRemarksDraft(e.target.value)}
                      placeholder="Share verification status, next step, or dispatch details…"
                      className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !canEdit}
                    onClick={() => void handleSavePanDetails()}
                    className="min-h-[36px] px-4 rounded-lg bg-accent-soft text-accent font-semibold cursor-pointer disabled:opacity-60"
                  >
                    Save Ref #, Appointment, Remarks &amp; Docs
                  </button>
                </div>
              )}

              {/* Audited Manual Follow-Up Contact Reveal (Avelon Services) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-accent" />
                    Manual Follow-Up Contact · Avelon Services
                  </p>
                  <span
                    className={`text-[10px] font-semibold uppercase tracking-wide ${
                      application.contactConsent?.status === 'granted'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-500'
                    }`}
                  >
                    Consent: {application.contactConsent?.status || 'none'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Every contact reveal is audit-logged. Numbers are never stored in browser storage, URLs, or logs. Manual WhatsApp Business follow-up only (no automated messaging).
                </p>
                {application.contactConsent?.status === 'granted' && application.hasRevealableContact ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="text"
                        value={revealPurpose}
                        onChange={(e) => setRevealPurpose(e.target.value)}
                        placeholder="Reason for revealing contact"
                        maxLength={200}
                        className="flex-1 min-w-[180px] min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        disabled={revealBusy || !isServerAuthed || revealPurpose.trim().length < 5}
                        onClick={() => void handleRevealContact()}
                        className="min-h-[34px] px-3.5 rounded-lg bg-accent text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {revealBusy ? 'Verifying…' : 'Reveal Contact'}
                      </button>
                    </div>
                    {revealError && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400" role="alert">
                        {revealError}
                      </p>
                    )}
                    {revealedContact && (
                      <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 p-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            Authorized for {revealedContact.displayName} ({revealedContact.channel.replace('_', ' ')})
                          </p>
                          <p className="font-mono text-sm font-bold text-slate-900 dark:text-white select-all">
                            +91 {revealedContact.phone}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setRevealedContact(null)}
                          className="min-h-[28px] px-2.5 rounded-md border border-emerald-300 dark:border-emerald-800 text-[10px] font-semibold text-emerald-800 dark:text-emerald-200 cursor-pointer"
                        >
                          Hide
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 italic">
                    Customer has not opted in or no encrypted contact number is stored for reveal.
                  </p>
                )}
              </div>

              {/* Assignment History */}
              {Array.isArray(application.assignmentHistory) && application.assignmentHistory.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 text-xs">
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Assignment History ({application.assignmentHistory.length})
                  </p>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {application.assignmentHistory.map((h) => (
                      <div
                        key={h.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-b last:border-b-0 border-slate-100 dark:border-slate-800 pb-1.5 last:pb-0"
                      >
                        <span className="text-slate-700 dark:text-slate-300">
                          <strong className="uppercase">{h.action}</strong>: {h.previousAssignedTo || 'Unassigned'} → <strong>{h.assignedTo}</strong>
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {h.assignedByLabel} · {new Date(h.atIso).toLocaleDateString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Document Checklist */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 text-xs">
                <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-accent" />
                  Submitted Documents ({application.documents.length})
                </p>
                {application.documents.length === 0 ? (
                  <p className="text-slate-500">No documents attached yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {application.documents.map((doc) => (
                      <div key={doc.id} className="py-2 flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-slate-900 dark:text-white">{doc.label}</p>
                          <p className="font-mono text-[11px] text-slate-500 truncate">
                            {doc.fileName} · {formatFileSize(doc.fileSizeBytes)}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-2">
                            {doc.vaultFileId && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewDoc({
                                    fileId: doc.vaultFileId!,
                                    title: `${doc.label} — ${doc.fileName}`,
                                    sha256Short: doc.sha256Short,
                                  })
                                }
                                className="min-h-[26px] px-2.5 rounded-full bg-accent-soft text-accent text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Lock className="w-3 h-3" />
                                View Encrypted Scan
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => downloadDocMetadataSummary(application, doc)}
                              className="min-h-[26px] px-2.5 rounded-full border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              Download Record
                            </button>
                            {doc.sha256Short && (
                              <span className="font-mono text-[10px] text-slate-400">
                                sha256:{doc.sha256Short}
                              </span>
                            )}
                          </div>
                          {doc.reuploadNote && (
                            <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                              Note: {doc.reuploadNote}
                            </p>
                          )}
                        </div>
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                            doc.status === 'Re-upload Requested'
                              ? 'text-amber-700 dark:text-amber-400'
                              : doc.status === 'Replaced'
                                ? 'text-accent'
                                : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {doc.status || 'Submitted'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Public Timeline vs Private Internal Notes Tabs */}
              <div className="space-y-3">
                <div className="max-w-full overflow-x-auto pb-0.5">
                  <div className="inline-flex items-center gap-1 p-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 min-w-max">
                    {(
                      [
                        { id: 'timeline', label: `Customer Timeline (${publicTimeline.length})`, icon: MessageSquare },
                        { id: 'internal', label: `Private Notes (${internalNotes.length})`, icon: Lock },
                      ] as const
                    ).map((item) => {
                      const active = tab === item.id;
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setTab(item.id)}
                          className={`relative min-h-[34px] px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'text-white'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                        {active && (
                          <motion.span
                            layoutId="inspector-msg-tab"
                            transition={AVELON_SPRING}
                            className="absolute inset-0 rounded-full bg-accent"
                          />
                        )}
                        <Icon className="w-3.5 h-3.5 relative z-10" />
                        <span className="relative z-10">{item.label}</span>
                      </button>
                    );
                  })}
                  </div>
                </div>

                {tab === 'internal' && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    Strictly private to Admin &amp; assigned Partner. Server strips these notes from all customer responses.
                  </p>
                )}

                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {tab === 'timeline' ? (
                    publicTimeline.length === 0 ? (
                      <p className="text-xs text-slate-500 py-4 text-center">
                        No timeline remarks yet.
                      </p>
                    ) : (
                      publicTimeline.map((evt) => (
                        <div
                          key={evt.id}
                          className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 p-3 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {evt.authorLabel}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">
                              {new Date(evt.timestamp).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                            {evt.message}
                          </p>
                        </div>
                      ))
                    )
                  ) : internalNotes.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center">
                      {isServerAuthed
                        ? 'No private team notes recorded yet.'
                        : 'Private notes are hidden in unauthenticated preview.'}
                    </p>
                  ) : (
                    internalNotes.map((note) => (
                      <div
                        key={note.id}
                        className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 p-3 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-amber-900 dark:text-amber-200">
                            {note.authorName} · {note.authorRole}
                          </span>
                          <span className="font-mono text-[10px] text-amber-700/80 dark:text-amber-400">
                            {new Date(note.timestamp).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-amber-950 dark:text-amber-100 leading-relaxed">
                          {note.message}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                {/* Composer */}
                <form onSubmit={(e) => void handleSendMessage(e)} className="flex gap-2">
                  <input
                    type="text"
                    value={messageDraft}
                    onChange={(e) => setMessageDraft(e.target.value)}
                    placeholder={
                      tab === 'timeline'
                        ? 'Write a customer-visible remark…'
                        : 'Write a private Admin/Partner note…'
                    }
                    className="flex-1 min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                  />
                  <button
                    type="submit"
                    disabled={busy || !messageDraft.trim()}
                    className="min-h-[40px] px-4 rounded-xl bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Post
                  </button>
                </form>
              </div>

              <CaseThreadPanel applicationId={application.id} compact />
            </div>
          </motion.aside>
        </div>
      )}

      <VaultScanPreviewModal
        fileId={previewDoc?.fileId || null}
        title={previewDoc?.title}
        sha256Short={previewDoc?.sha256Short}
        onClose={() => setPreviewDoc(null)}
      />
    </AnimatePresence>
  );
}
