import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Clock, Download, Printer, ShieldCheck, X } from 'lucide-react';
import { ApplicationRecord } from '../types/avelon';
import { formatFileSize, formatINR } from '../utils/security';
import { downloadAcknowledgementPdf } from '../utils/receiptPdf';
import { AVELON_EASE } from './motion/AvelonMotion';

interface PrintableReceiptModalProps {
  application: ApplicationRecord | null;
  onClose: () => void;
}

export function PrintableReceiptModal({
  application,
  onClose,
}: PrintableReceiptModalProps) {
  const [downloading, setDownloading] = useState(false);

  const handleDownloadPdf = async () => {
    if (!application) return;
    setDownloading(true);
    try {
      await downloadAcknowledgementPdf(application);
    } finally {
      setDownloading(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const pStatus = application?.paymentStatus;
  const paymentMeta = (() => {
    switch (pStatus) {
      case 'verified':
      case 'successful':
        return {
          label: 'Payment Verified',
          tone: 'text-emerald-700 dark:text-emerald-400 print:text-emerald-800',
          icon: 'ok' as const,
        };
      case 'upi_pending_verify':
        return {
          label: 'UPI Pending Verification',
          tone: 'text-amber-700 dark:text-amber-400 print:text-amber-800',
          icon: 'pending' as const,
        };
      case 'pending':
      case 'initiated':
        return {
          label: 'Payment Pending',
          tone: 'text-amber-700 dark:text-amber-400 print:text-amber-800',
          icon: 'pending' as const,
        };
      case 'failed':
      case 'cancelled':
        return {
          label: pStatus === 'cancelled' ? 'Payment Cancelled' : 'Payment Failed',
          tone: 'text-rose-700 dark:text-rose-400 print:text-rose-800',
          icon: 'err' as const,
        };
      case 'refund_initiated':
        return {
          label: 'Refund Pending',
          tone: 'text-amber-700 dark:text-amber-400 print:text-amber-800',
          icon: 'pending' as const,
        };
      case 'refund_completed':
        return {
          label: 'Refunded',
          tone: 'text-slate-700 dark:text-slate-300 print:text-slate-700',
          icon: 'ok' as const,
        };
      case 'sandbox_confirmed':
        return {
          label: 'Sandbox Confirmed (₹0 Charged)',
          tone: 'text-emerald-700 dark:text-emerald-400 print:text-emerald-800',
          icon: 'ok' as const,
        };
      default:
        return (Number(application?.totalAmount) || 0) === 0
          ? {
              label: 'Free / ₹0 Payable',
              tone: 'text-emerald-700 dark:text-emerald-400 print:text-emerald-800',
              icon: 'ok' as const,
            }
          : {
              label: 'Payment Pending',
              tone: 'text-amber-700 dark:text-amber-400 print:text-amber-800',
              icon: 'pending' as const,
            };
    }
  })();

  const docs = Array.isArray(application?.documents) ? application.documents : [];

  return (
    <AnimatePresence>
      {application && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-slate-950/60 backdrop-blur-xs print:static print:inset-auto print:z-auto print:bg-white print:p-0 print:block print:w-full"
          role="dialog"
          aria-modal="true"
          aria-label="Itemized Fee Receipt"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.24, ease: AVELON_EASE }}
            className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl print:max-w-none print:max-h-none print:overflow-visible print:rounded-none print:border-0 print:shadow-none print:bg-white print:text-slate-900 print:w-full print:opacity-100 print:transform-none"
          >
            {/* Sticky Modal Action Bar (hidden when printing) */}
            <div className="sticky top-0 z-10 px-4 sm:px-5 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 print:hidden">
              <p className="font-display text-sm font-bold text-slate-900 dark:text-white min-w-0 truncate">
                Fee Receipt &amp; Acknowledgement
              </p>
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 ml-auto">
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf()}
                  disabled={downloading}
                  className="min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden xs:inline sm:inline">
                    {downloading ? 'Preparing…' : 'PDF'}
                  </span>
                  <span className="hidden md:inline">
                    {downloading ? '' : 'Receipt'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 shrink-0" />
                  <span>Print</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close receipt"
                  className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Printable Receipt Body */}
            <div className="p-4 sm:p-8 space-y-5 sm:space-y-6 print:p-2 print:text-slate-900">
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800 print:flex-row print:border-slate-300">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src="/pwa-192x192.png"
                    alt="Avelon icon"
                    className="w-11 h-11 rounded-xl shadow-sm object-cover shrink-0"
                  />
                  <div className="min-w-0">
                    <h2 className="font-display text-xl font-extrabold text-slate-900 dark:text-white print:text-slate-900">
                      Avelon
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 print:text-slate-600">
                      Unified Citizen &amp; Digital Services
                    </p>
                  </div>
                </div>
                <div className="sm:text-right print:text-right shrink-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-accent print:text-[#7c0b23]">
                    Itemized Fee Receipt
                  </p>
                  <p className="font-mono text-base font-bold text-slate-900 dark:text-white print:text-slate-900 mt-0.5 tabular-nums break-all">
                    {application.id || '—'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 print:text-slate-600 mt-0.5">
                    Submitted {application.submittedAt || '—'}
                  </p>
                </div>
              </div>

              {/* Service & Applicant Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4 text-xs print:grid-cols-2">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 p-4 space-y-1.5 min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 print:text-slate-600">
                    Service Details
                  </p>
                  <p className="font-display text-sm font-bold text-slate-900 dark:text-white print:text-slate-900 break-words">
                    {application.serviceTitle || 'Citizen Service'}
                  </p>
                  <p className="text-slate-600 dark:text-slate-400 print:text-slate-700">
                    {application.categoryLabel || 'Services'}
                  </p>
                  <p className="text-slate-600 dark:text-slate-400 print:text-slate-700">
                    Status:{' '}
                    <strong className="text-accent print:text-[#7c0b23]">
                      {application.status || 'Submitted'}
                    </strong>
                  </p>
                  <p className="text-slate-600 dark:text-slate-400 print:text-slate-700 break-words">
                    Handler: {application.assignedTo || 'Unassigned'}
                  </p>
                  {application.panFormType && (
                    <p className="text-slate-600 dark:text-slate-400 print:text-slate-700">
                      Form: <strong>{application.panFormType}</strong> · Category:{' '}
                      <strong>{application.panCategory || 'Individual'}</strong>
                    </p>
                  )}
                  {application.panProcessingMethod && (
                    <p className="text-slate-600 dark:text-slate-400 print:text-slate-700">
                      Channel:{' '}
                      <strong>
                        {application.panProcessingMethod === 'integrated'
                          ? 'Option B — Integrated Provider'
                          : 'Option A — Basic (Admin Processing)'}
                      </strong>
                    </p>
                  )}
                  {application.panAckNumber && (
                    <p className="font-mono text-slate-700 dark:text-slate-200 print:text-slate-900">
                      Ack #: {application.panAckNumber}
                    </p>
                  )}
                </div>

                <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 p-4 space-y-1.5 min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 print:text-slate-600">
                    Applicant (Masked)
                  </p>
                  <p className="font-semibold text-slate-900 dark:text-white print:text-slate-900 break-words">
                    {application.applicantName || 'Applicant'}
                  </p>
                  <p className="font-mono text-slate-600 dark:text-slate-400 print:text-slate-700 tabular-nums">
                    {application.mobileMasked || 'Not provided'}
                  </p>
                  <p className="text-slate-600 dark:text-slate-400 print:text-slate-700 break-all">
                    {application.email || '—'}
                  </p>
                  <p className="font-mono text-slate-600 dark:text-slate-400 print:text-slate-700 break-all">
                    ID Ref: {application.idReferenceMasked || '—'}
                  </p>
                </div>
              </div>

              {/* Itemized Fee Table */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-300 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 print:bg-slate-100 border-b border-slate-200 dark:border-slate-800 print:border-slate-300 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 print:text-slate-600">
                  <span>Fee Component</span>
                  <span>Amount (INR)</span>
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 print:divide-slate-200 text-xs">
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-white print:text-slate-900">
                        Official Government Fee
                      </p>
                      <p className="text-slate-500 print:text-slate-600">
                        Pass-through statutory charge · GST exempt
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white print:text-slate-900 tabular-nums shrink-0">
                      {formatINR(Number(application.govtFee) || 0)}
                    </span>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-white print:text-slate-900">
                        Avelon Service Fee
                      </p>
                      <p className="text-slate-500 print:text-slate-600">
                        Verification, filing assistance &amp; tracking
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white print:text-slate-900 tabular-nums shrink-0">
                      {formatINR(Number(application.serviceFee) || 0)}
                    </span>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-white print:text-slate-900">
                        GST on Service Fee (18%)
                      </p>
                      <p className="text-slate-500 print:text-slate-600">
                        Computed exclusively on service fee
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white print:text-slate-900 tabular-nums shrink-0">
                      {formatINR(Number(application.gstAmount) || 0)}
                    </span>
                  </div>
                  <div className="px-4 py-3.5 bg-accent-soft print:bg-[#f5eceb] flex items-center justify-between gap-4">
                    <span className="font-display text-sm font-bold text-slate-900 dark:text-white print:text-slate-900">
                      Total Payable
                    </span>
                    <span className="font-mono text-base font-bold text-accent print:text-[#7c0b23] tabular-nums shrink-0">
                      {formatINR(Number(application.totalAmount) || 0)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Payment Status */}
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-300 px-4 py-3">
                <div className={`flex items-center gap-2 font-semibold ${paymentMeta.tone}`}>
                  {paymentMeta.icon === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : paymentMeta.icon === 'err' ? (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  ) : (
                    <Clock className="w-4 h-4 shrink-0" />
                  )}
                  <span>{paymentMeta.label}</span>
                </div>
                <div className="text-slate-500 dark:text-slate-400 print:text-slate-600 font-mono tabular-nums break-all">
                  {application.upiRefMasked
                    ? `UPI Ref: ${application.upiRefMasked}`
                    : application.paymentMode ||
                      ((Number(application.totalAmount) || 0) === 0
                        ? '₹0 Fee / Callback'
                        : 'Awaiting payment confirmation')}
                </div>
              </div>

              {/* Documents List */}
              {docs.length > 0 && (
                <div className="space-y-2 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 print:text-slate-600">
                    Attached Documents ({docs.length})
                  </p>
                  <div className="divide-y divide-slate-200/80 dark:divide-slate-800 print:divide-slate-200 rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-300">
                    {docs.map((d, idx) => (
                      <div key={d.id || `doc-${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-white print:text-slate-900 truncate">
                            {d.label || 'Document'}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500 print:text-slate-600 truncate">
                            {d.fileName || 'file'} · {formatFileSize(Number(d.fileSizeBytes) || 0)}
                          </p>
                        </div>
                        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 print:text-slate-700 shrink-0">
                          {d.status || 'Submitted'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Footer Notice */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 print:border-slate-300 flex items-start gap-2.5 text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-accent print:text-[#7c0b23] shrink-0 mt-0.5" />
                <p>
                  Issued under Avelon zero-billing sandbox workflow. Fees are server-verified and immutable. Sensitive identity fields are masked, and private internal team notes are excluded from this receipt.
                </p>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
