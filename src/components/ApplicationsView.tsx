import { ChangeEvent, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ChevronDown,
  Download,
  FileText,
  FileUp,
  Flag,
  MessageSquare,
  Printer,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { translateStatusLabel } from '../i18n/translations';
import { useFirebase } from '../context/FirebaseProvider';
import {
  PROGRESS_SEQUENCE_DEFAULT,
  ROUTE_LABELS,
  getStatusBadgeStyle,
  getStatusDescription,
} from '../utils/statusStyles';
import {
  escalateApplicationInFirestore,
  resubmitPanApplicationInFirestore,
} from '../services/firestoreSync';
import {
  ApplicationRecord,
  ApplicationStatus,
  CardStyle,
  VaultDocument,
} from '../types/avelon';
import { formatFileSize, formatINR, validateUploadFile } from '../utils/security';
import {
  escalateApplication,
  resubmitApplicationDocument,
  updateContactConsent,
  uploadEncryptedVaultFile,
} from '../utils/workflowApi';
import { downloadAcknowledgementPdf } from '../utils/receiptPdf';
import { CaseThreadPanel } from './CaseThreadPanel';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';

interface ApplicationsViewProps {
  applications: ApplicationRecord[];
  vaultDocs: VaultDocument[];
  cardStyle: CardStyle;
  isSignedIn: boolean;
  onStartNewService: () => void;
  onOpenReceipt: (record: ApplicationRecord) => void;
  onApplicationUpdated: (record: ApplicationRecord) => void;
  onOpenLogin: () => void;
}

const FILTERS: ('All' | ApplicationStatus)[] = [
  'All',
  'Submitted',
  'Under Review',
  'Documents Required',
  'Correction Required',
  'Ready for Official Submission',
  'Appointment / Visit Required',
  'Processing',
  'Submitted to Protean / Authorized Provider',
  'Submitted to Authority / Partner',
  'Authority Processing',
  'PAN Allotted',
  'Approved / Issued / Updated',
  'Completed',
  'Action Required',
  'Rejected',
  'Cancelled',
];

export function ApplicationsView({
  applications,
  vaultDocs,
  cardStyle,
  isSignedIn,
  onStartNewService,
  onOpenReceipt,
  onApplicationUpdated,
  onOpenLogin,
}: ApplicationsViewProps) {
  const { t } = useLanguage();
  const { firebaseUser } = useFirebase();
  const [filter, setFilter] = useState<'All' | ApplicationStatus>('All');
  const [expandedId, setExpandedId] = useState<string | null>(applications[0]?.id ?? null);
  const [reuploadOpenId, setReuploadOpenId] = useState<string | null>(null);
  const [reuploadNote, setReuploadNote] = useState('');
  const [reuploadFileMeta, setReuploadFileMeta] = useState<{
    file?: File;
    fileName: string;
    fileSizeBytes: number;
    mimeType: string;
    vaultFileId?: string;
    sha256Short?: string;
  } | null>(null);
  const [reuploadError, setReuploadError] = useState('');
  const [reuploadSuccess, setReuploadSuccess] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [consentPhoneDrafts, setConsentPhoneDrafts] = useState<Record<string, string>>({});
  const [consentNotice, setConsentNotice] = useState<Record<string, string>>({});

  const handleToggleContactConsent = async (
    app: ApplicationRecord,
    grant: boolean
  ) => {
    setBusyId(app.id);
    setConsentNotice((prev) => ({ ...prev, [app.id]: '' }));
    const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;
    const phoneInput = (consentPhoneDrafts[app.id] || '').replace(/\D/g, '').slice(-10);
    const res = await updateContactConsent(
      app.id,
      grant
        ? {
            granted: true,
            channel: app.contactConsent?.channel || 'whatsapp_manual',
            ...(phoneInput.length >= 10 ? { phone: phoneInput } : {}),
          }
        : { granted: false },
      idToken ? { firebaseIdToken: idToken } : undefined
    );
    setBusyId(null);
    if (!res.ok) {
      setConsentNotice((prev) => ({ ...prev, [app.id]: res.err.error }));
      return;
    }
    onApplicationUpdated(res.data.application);
    setConsentPhoneDrafts((prev) => ({ ...prev, [app.id]: '' }));
    setConsentNotice((prev) => ({
      ...prev,
      [app.id]: grant
        ? 'Manual follow-up consent granted for Avelon Services.'
        : 'Follow-up consent withdrawn. Stored contact number removed.',
    }));
  };

  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  const visible =
    filter === 'All'
      ? applications
      : applications.filter((a) => a.status === filter);

  const statusTextColor = (status: ApplicationStatus) => {
    if (
      status === 'Completed' ||
      status === 'Approved / Issued / Updated' ||
      status === 'PAN Allotted'
    ) {
      return 'text-emerald-700 dark:text-emerald-400';
    }
    if (
      status === 'Action Required' ||
      status === 'Documents Required' ||
      status === 'Correction Required' ||
      status === 'Appointment / Visit Required'
    ) {
      return 'text-amber-700 dark:text-amber-400';
    }
    if (status === 'Rejected' || status === 'Cancelled') {
      return 'text-rose-700 dark:text-rose-400';
    }
    if (status === 'In Review' || status === 'Assigned' || status === 'Authority Processing') {
      return 'text-accent';
    }
    return 'text-slate-700 dark:text-slate-300';
  };

  const handlePickReuploadFile = (e: ChangeEvent<HTMLInputElement>) => {
    setReuploadError('');
    const file = e.target.files?.[0];
    if (!file) return;
    const check = validateUploadFile(file);
    if (!check.valid) {
      setReuploadError(check.error || 'Invalid file.');
      return;
    }
    setReuploadFileMeta({
      file,
      fileName: file.name,
      fileSizeBytes: file.size,
      mimeType: file.type,
    });
  };

  const handleUseSampleReupload = (docLabel: string) => {
    setReuploadError('');
    setReuploadFileMeta({
      fileName: `${docLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_updated.pdf`,
      fileSizeBytes: 286400,
      mimeType: 'application/pdf',
    });
  };

  const handleSubmitReupload = async (app: ApplicationRecord) => {
    setReuploadError('');
    setReuploadSuccess('');
    if (!isSignedIn) {
      setReuploadError('Please sign in to submit a replacement document.');
      return;
    }
    if (!reuploadFileMeta) {
      setReuploadError('Please choose a PDF, JPG, or PNG file (or attach a sample).');
      return;
    }
    const appDocs = Array.isArray(app.documents) ? app.documents : [];
    const docLabel =
      app.actionRequiredDocLabel ||
      appDocs.find((d) => d.status === 'Re-upload Requested')?.label ||
      appDocs[0]?.label ||
      'Supporting Document';

    setBusyId(app.id);
    const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;
    let vaultFileId = reuploadFileMeta.vaultFileId;
    let uploadedSha256Short = reuploadFileMeta.sha256Short;
    let uploadedFileName = reuploadFileMeta.fileName;
    let uploadedSizeBytes = reuploadFileMeta.fileSizeBytes;
    let uploadedMimeType = reuploadFileMeta.mimeType;

    if (reuploadFileMeta.file && !vaultFileId) {
      try {
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const raw = String(reader.result || '');
            resolve(raw.includes(',') ? raw.split(',')[1] : raw);
          };
          reader.onerror = () => reject(new Error('Could not read selected file.'));
          reader.readAsDataURL(reuploadFileMeta.file!);
        });
        const upRes = await uploadEncryptedVaultFile(
          {
            title: docLabel,
            fileName: reuploadFileMeta.fileName,
            mimeType: reuploadFileMeta.mimeType,
            dataBase64,
            linkedAppId: app.id,
          },
          idToken ? { firebaseIdToken: idToken } : undefined
        );
        if (!upRes.ok) {
          setBusyId(null);
          setReuploadError(upRes.err.error || 'Encrypted upload failed. Please try again.');
          return;
        }
        vaultFileId = upRes.data.fileId;
        uploadedSha256Short = upRes.data.sha256Short;
        uploadedFileName = upRes.data.fileName;
        uploadedSizeBytes = upRes.data.sizeBytes;
        uploadedMimeType = upRes.data.mimeType;
      } catch (err) {
        setBusyId(null);
        setReuploadError(err instanceof Error ? err.message : 'Failed to upload replacement document.');
        return;
      }
    }

    const res = await resubmitApplicationDocument(
      app.id,
      {
        docLabel,
        fileName: uploadedFileName,
        fileSizeBytes: uploadedSizeBytes,
        mimeType: uploadedMimeType,
        note: reuploadNote.trim() || 'Re-uploaded clearer scan as requested.',
        vaultFileId,
      },
      idToken ? { firebaseIdToken: idToken } : undefined
    );

    if (res.ok) {
      setBusyId(null);
      onApplicationUpdated(res.data.application);
      setReuploadFileMeta(null);
      setReuploadNote('');
      setReuploadOpenId(null);
      setReuploadSuccess(`Replacement uploaded for ${app.id}. Case moved back to review.`);
      return;
    }

    // Firestore-only customer fallback (Google Sign-In without Express session)
    if (firebaseUser) {
      try {
        const updatedDocs = [
          ...appDocs.filter((d) => d.label !== docLabel),
          {
            id: `reup-${Date.now()}`,
            label: docLabel,
            fileName: uploadedFileName,
            fileSizeBytes: uploadedSizeBytes,
            mimeType: uploadedMimeType,
            verifiedLocal: true,
            uploadedAt: 'Today',
            status: 'Replaced' as const,
            reuploadNote: reuploadNote.trim() || 'Customer resubmitted requested document.',
            ...(vaultFileId
              ? { vaultFileId, encrypted: true, sha256Short: uploadedSha256Short }
              : {}),
          },
        ];
        await resubmitPanApplicationInFirestore(app.id, {
          documents: updatedDocs,
          notes: reuploadNote.trim() || app.notes,
        });
        setBusyId(null);
        onApplicationUpdated({
          ...app,
          status: 'Under Review',
          documents: updatedDocs,
          notes: reuploadNote.trim() || app.notes,
          updatedAt: 'Today',
        });
        setReuploadFileMeta(null);
        setReuploadNote('');
        setReuploadOpenId(null);
        setReuploadSuccess(`Replacement uploaded for ${app.id}. Application moved back to Under Review.`);
        return;
      } catch (err) {
        setBusyId(null);
        setReuploadError(err instanceof Error ? err.message : 'Unable to save resubmission.');
        return;
      }
    }

    setBusyId(null);
    setReuploadError(res.err.error);
  };

  const handleEscalateCase = async (app: ApplicationRecord) => {
    setReuploadError('');
    setReuploadSuccess('');
    setBusyId(app.id);
    const reason =
      app.slaState === 'overdue'
        ? 'Case exceeded target SLA timeline. Requesting urgent review.'
        : 'Applicant requested priority SLA review.';
    const res = await escalateApplication(app.id, reason);
    let updatedApp: ApplicationRecord | null = res.ok ? res.data.application : null;
    let firestoreOk = false;
    if (firebaseUser?.emailVerified) {
      try {
        await escalateApplicationInFirestore(app.id, reason);
        firestoreOk = true;
      } catch {
        // Non-blocking mirror fallback
      }
    }
    setBusyId(null);
    if (!updatedApp && !firestoreOk) {
      setReuploadError(res.ok ? 'Unable to escalate case right now.' : res.err.error);
      return;
    }
    onApplicationUpdated(
      updatedApp ?? { ...app, escalated: true, escalationReason: reason }
    );
    setReuploadSuccess(t.escalateSuccess);
  };

  return (
    <div className="avelon-enter space-y-6 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {t.appsTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.appsSubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={onStartNewService}
          className="min-h-[42px] px-5 rounded-xl bg-accent text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          {t.newApplication}
        </button>
      </div>

      {reuploadSuccess && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs font-medium text-emerald-800 dark:text-emerald-300"
        >
          {reuploadSuccess}
        </div>
      )}

      {/* Filter Bar with Sliding Sovereign Capsule */}
      <div className="overflow-x-auto -mx-1 px-1 pb-1">
        <div className="inline-flex items-center gap-1 p-1 rounded-full avelon-surface border min-w-max">
          {FILTERS.map((f) => {
            const active = filter === f;
            return (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`relative min-h-[38px] px-4 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="apps-filter-pill"
                    transition={AVELON_SPRING}
                    className="absolute inset-0 rounded-full bg-accent shadow-xs"
                  />
                )}
                <span className="relative z-10">{translateStatusLabel(f, t)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {visible.length === 0 ? (
        <motion.div
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          className={`${cardSurface} rounded-2xl p-10 text-center`}
        >
          <FileText className="w-8 h-8 text-slate-400 mx-auto mb-2" strokeWidth={1.5} />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No applications in this status.
          </p>
        </motion.div>
      ) : (
        <div className="space-y-3">
          {visible.map((app, idx) => {
            const expanded = expandedId === app.id;
            const isPanApp = Boolean(app.panServiceType || app.panFormType);
            const order: ApplicationStatus[] = [
              'Submitted',
              'Admin Verified',
              'Assigned',
              'In Review',
              'Completed',
            ];
            const isActionReq =
              app.status === 'Action Required' ||
              app.status === 'Documents Required' ||
              app.status === 'Correction Required';
            const currentIdx = isActionReq ? 3 : order.indexOf(app.status);
            const panProgressIdx = PROGRESS_SEQUENCE_DEFAULT.indexOf(app.status);
            const timeline = app.publicTimeline ?? [];
            const reuploadOpen = reuploadOpenId === app.id;
            const appDocs = Array.isArray(app.documents) ? app.documents : [];
            const docNeedingUpload =
              app.actionRequiredDocLabel ||
              appDocs.find((d) => d.status === 'Re-upload Requested')?.label ||
              'Supporting Document';

            return (
              <motion.div
                key={app.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...AVELON_SPRING, delay: Math.min(idx * 0.04, 0.2) }}
                className={`${cardSurface} rounded-2xl overflow-hidden transition-shadow ${
                  expanded ? 'shadow-md' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : app.id)}
                  className="w-full p-5 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-black/[0.015] dark:hover:bg-white/[0.02] transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums">{app.id}</span>
                      <span aria-hidden="true">·</span>
                      <span>{app.categoryLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{app.submittedAt}</span>
                    </div>
                    <h2 className="mt-1 font-display text-base font-bold text-slate-900 dark:text-white">
                      {app.serviceTitle}
                    </h2>
                    {isActionReq && (
                      <p className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Re-upload requested: {docNeedingUpload}
                      </p>
                    )}
                    {app.escalated && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-rose-700 dark:text-rose-400">
                        <Flag className="w-3 h-3 shrink-0" />
                        {t.escalatedBadge}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-5 shrink-0">
                    <div className="text-left sm:text-right">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${
                          isPanApp ? getStatusBadgeStyle(app.status) : `border-transparent ${statusTextColor(app.status)}`
                        }`}
                      >
                        {app.status}
                      </span>
                      <p className="font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums mt-0.5">
                        {formatINR(app.totalAmount)}
                      </p>
                    </div>
                    <motion.span
                      animate={{ rotate: expanded ? 180 : 0 }}
                      transition={{ duration: 0.24, ease: AVELON_EASE }}
                      className="text-slate-400 inline-flex"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </motion.span>
                  </div>
                </button>

                <AnimatePresence initial={false}>
                  {expanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.3, ease: AVELON_EASE }}
                      className="overflow-hidden"
                    >
                      <div className="px-5 pb-5 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-5">
                        {/* Structured Service Route / Official Ref / Appointment Summary */}
                        {(app.serviceModule || app.officialRefNumber || app.appointmentDetails) && (
                          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 text-xs space-y-1.5">
                            {app.serviceModule && app.serviceRoute && (
                              <p className="font-semibold text-slate-800 dark:text-slate-200">
                                {app.serviceTitle} ·{' '}
                                {ROUTE_LABELS[app.serviceRoute]?.label || 'Assisted Service'}
                              </p>
                            )}
                            {app.officialRefNumber && (
                              <p className="text-slate-600 dark:text-slate-300">
                                Official Reference: <strong className="font-mono">{app.officialRefNumber}</strong>
                              </p>
                            )}
                            {app.appointmentDetails && (
                              <p className="text-amber-800 dark:text-amber-300">
                                <strong>Appointment / Visit:</strong> {app.appointmentDetails}
                              </p>
                            )}
                          </div>
                        )}

                        {/* Action Required Re-upload Callout */}
                        {isActionReq && (
                          <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/35 p-4 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                              <div className="space-y-0.5 text-xs">
                                <p className="font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                                  <AlertTriangle className="w-4 h-4 shrink-0" />
                                  Action Required: Re-upload {docNeedingUpload}
                                </p>
                                <p className="text-amber-800/90 dark:text-amber-300/90">
                                  Upload a clear PDF, JPG, or PNG (max 5 MB) to move this case back into review.
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setReuploadError('');
                                  setReuploadOpenId(reuploadOpen ? null : app.id);
                                }}
                                className="min-h-[38px] px-4 rounded-lg bg-amber-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
                              >
                                {reuploadOpen ? 'Cancel' : 'Re-upload Document'}
                              </button>
                            </div>

                            {reuploadOpen && (
                              <div className="pt-3 border-t border-amber-200/80 dark:border-amber-800/60 space-y-3 text-xs">
                                {!isSignedIn && (
                                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 dark:bg-slate-900 px-3 py-2 text-amber-900 dark:text-amber-200">
                                    <span>Sign in to upload a replacement document to the server.</span>
                                    <button
                                      type="button"
                                      onClick={onOpenLogin}
                                      className="px-3 py-1 rounded-md bg-accent text-xs font-semibold cursor-pointer"
                                    >
                                      Sign In
                                    </button>
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-2">
                                  <label className="min-h-[36px] px-3 rounded-lg bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                                    <FileUp className="w-3.5 h-3.5" />
                                    Choose File
                                    <input
                                      type="file"
                                      accept=".pdf,image/jpeg,image/png"
                                      className="sr-only"
                                      onChange={handlePickReuploadFile}
                                    />
                                  </label>
                                  {vaultDocs.length > 0 && (
                                    <select
                                      aria-label={t.attachFromVault}
                                      defaultValue=""
                                      onChange={(e) => {
                                        const v = vaultDocs.find((doc) => doc.id === e.target.value);
                                        if (v) {
                                          setReuploadError('');
                                          setReuploadFileMeta({
                                            fileName:
                                              v.fileName ||
                                              `${v.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_vault.pdf`,
                                              fileSizeBytes: v.fileSizeBytes || 295000,
                                              mimeType: v.mimeType || 'application/pdf',
                                              vaultFileId: v.vaultFileId,
                                            });
                                        }
                                        e.target.value = '';
                                      }}
                                      className="min-h-[36px] px-2.5 rounded-lg bg-accent-soft text-accent text-xs font-semibold cursor-pointer max-w-[165px]"
                                    >
                                      <option value="">{t.attachFromVault}…</option>
                                      {vaultDocs.map((v) => (
                                        <option key={v.id} value={v.id}>
                                          {v.title}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  {import.meta.env.DEV && (
                                    <button
                                      type="button"
                                      onClick={() => handleUseSampleReupload(docNeedingUpload)}
                                      className="min-h-[36px] px-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-medium text-amber-900 dark:text-amber-200 cursor-pointer"
                                    >
                                      Use Sample Scan
                                    </button>
                                  )}
                                  {reuploadFileMeta && (
                                    <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                                      {reuploadFileMeta.fileName} · {formatFileSize(reuploadFileMeta.fileSizeBytes)}
                                    </span>
                                  )}
                                </div>

                                <input
                                  type="text"
                                  value={reuploadNote}
                                  onChange={(e) => setReuploadNote(e.target.value)}
                                  placeholder="Optional note (e.g. uploaded clear black-ink scan)"
                                  className="w-full min-h-[38px] px-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                                />

                                {reuploadError && (
                                  <p className="text-rose-700 dark:text-rose-400 font-medium" role="alert">
                                    {reuploadError}
                                  </p>
                                )}

                                <button
                                  type="button"
                                  disabled={busyId === app.id}
                                  onClick={() => void handleSubmitReupload(app)}
                                  className="min-h-[38px] px-4 rounded-lg bg-accent text-xs font-semibold cursor-pointer disabled:opacity-60"
                                >
                                  {busyId === app.id ? 'Uploading…' : 'Submit Replacement Document'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Quick Receipt & PDF Actions */}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void downloadAcknowledgementPdf(app)}
                            className="min-h-[36px] px-3.5 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download Acknowledgement PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenReceipt(app)}
                            className="min-h-[36px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Print Fee Receipt
                          </button>
                          {!['Completed', 'Rejected', 'Cancelled', 'Refunded', 'PAN Allotted', 'Approved / Issued / Updated'].includes(app.status) && !app.escalated && (
                            <button
                              type="button"
                              disabled={busyId === app.id}
                              onClick={() => void handleEscalateCase(app)}
                              className="min-h-[36px] px-3.5 rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/35 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                            >
                              <Flag className="w-3.5 h-3.5" />
                              {t.escalateButton}
                            </button>
                          )}
                        </div>

                        {/* PAN-specific status banner, Ack # & Admin Remarks */}
                        {isPanApp && (
                          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-3 text-xs">
                            <p className="text-slate-600 dark:text-slate-300">
                              {getStatusDescription(app.status)}
                            </p>
                            {panProgressIdx >= 0 && (
                              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
                                {PROGRESS_SEQUENCE_DEFAULT.map((st, sIdx) => {
                                  const done = sIdx <= panProgressIdx;
                                  return (
                                    <div
                                      key={st}
                                      className={`p-2 rounded-lg border text-[10px] font-semibold leading-tight ${
                                        done
                                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                          : 'border-slate-200 dark:border-slate-800 text-slate-400'
                                      }`}
                                    >
                                      {sIdx + 1}. {st}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                              <div>
                                <span className="text-slate-500">Category / Form:</span>{' '}
                                <strong>{app.panCategory || 'Individual'} (Form {app.panFormType || '49A'})</strong>
                              </div>
                              <div>
                                <span className="text-slate-500">Processing:</span>{' '}
                                <strong>
                                  {app.panProcessingMethod === 'integrated'
                                    ? 'Option B — Integrated'
                                    : 'Option A — Basic (Admin)'}
                                </strong>
                              </div>
                              <div>
                                <span className="text-slate-500">Ack Number:</span>{' '}
                                <strong className="font-mono">{app.panAckNumber || 'Pending'}</strong>
                              </div>
                              <div>
                                <span className="text-slate-500">Ack Doc:</span>{' '}
                                <strong>{app.ackDocName || 'Pending'}</strong>
                              </div>
                              <div>
                                <span className="text-slate-500">Final PAN Doc:</span>{' '}
                                <strong>{app.finalPanDocName || 'Not available yet'}</strong>
                              </div>
                            </div>
                            {(app.adminRemarks || app.correctionRequestNote) && (
                              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-1 text-amber-900 dark:text-amber-200">
                                {app.adminRemarks && (
                                  <p>
                                    <strong>Admin Remarks:</strong> {app.adminRemarks}
                                  </p>
                                )}
                                {app.correctionRequestNote && (
                                  <p>
                                    <strong>Correction Requested:</strong> {app.correctionRequestNote}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Sequential Progress Timeline (non-PAN generic flow) */}
                        {!isPanApp && (
                          <div className="grid grid-cols-4 gap-2">
                            {(['Submitted', 'Admin Verified', 'Assigned', 'Completed'] as const).map(
                              (stage, stageIdx) => {
                                const thresholds = [0, 1, 2, 4];
                                const done = currentIdx >= thresholds[stageIdx];
                                const highlightAmber = isActionReq && stageIdx === 2;
                                return (
                                  <div key={stage}>
                                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                      {done && (
                                        <motion.div
                                          initial={{ scaleX: 0 }}
                                          animate={{ scaleX: 1 }}
                                          transition={{
                                            duration: 0.42,
                                            delay: 0.08 + stageIdx * 0.09,
                                            ease: AVELON_EASE,
                                          }}
                                          className={`h-full w-full origin-left rounded-full ${
                                            highlightAmber ? 'bg-amber-600' : 'bg-accent'
                                          }`}
                                        />
                                      )}
                                    </div>
                                    <p className="mt-1.5 text-[11px] text-slate-600 dark:text-slate-400 truncate">
                                      {stageIdx === 2 && isActionReq ? 'Action Req.' : stage}
                                    </p>
                                  </div>
                                );
                              }
                            )}
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
                          <div className="space-y-2">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              Applicant &amp; Assignment
                            </p>
                            <div className="flex justify-between gap-3">
                              <span className="text-slate-500">Applicant</span>
                              <span className="text-slate-800 dark:text-slate-200">{app.applicantName}</span>
                            </div>
                            <div className="flex justify-between gap-3">
                              <span className="text-slate-500">Masked Reference</span>
                              <span className="font-mono text-slate-800 dark:text-slate-200">{app.idReferenceMasked}</span>
                            </div>
                            <div className="flex justify-between gap-3">
                              <span className="text-slate-500">Assigned To</span>
                              <span className="text-slate-800 dark:text-slate-200">{app.assignedTo}</span>
                            </div>
                            {app.upiRefMasked && (
                              <div className="flex justify-between gap-3">
                                <span className="text-slate-500">UPI Reference</span>
                                <span className="font-mono text-slate-800 dark:text-slate-200">{app.upiRefMasked}</span>
                              </div>
                            )}
                            <p className="pt-1 text-slate-600 dark:text-slate-400 leading-relaxed">
                              {app.notes}
                            </p>
                          </div>

                          <div className="space-y-2">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              Fee Breakup Receipt
                            </p>
                            <div className="flex justify-between">
                              <span className="text-slate-500">Official Government Fee</span>
                              <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                                {formatINR(app.govtFee)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-slate-500">Avelon Service Fee</span>
                              <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                                {formatINR(app.serviceFee)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-slate-500">GST on Service Fee</span>
                              <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                                {formatINR(app.gstAmount)}
                              </span>
                            </div>
                            <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800 font-semibold">
                              <span className="text-slate-900 dark:text-white">Total</span>
                              <span className="font-mono tabular-nums text-accent">
                                {formatINR(app.totalAmount)}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 pt-1">
                              Payment:{' '}
                              <strong className="text-slate-700 dark:text-slate-300">
                                {app.paymentStatus === 'verified'
                                  ? 'Verified'
                                  : app.paymentStatus === 'upi_pending_verify'
                                    ? 'UPI Pending Admin Verification'
                                    : app.paymentMode}
                              </strong>
                            </p>
                          </div>
                        </div>

                        {/* Customer-Visible Timeline Remarks */}
                        {timeline.length > 0 && (
                          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5 text-xs">
                            <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                              <MessageSquare className="w-3.5 h-3.5 text-accent" />
                              Status Timeline &amp; Officer Remarks ({timeline.length})
                            </p>
                            <div className="space-y-2">
                              {timeline.map((evt) => (
                                <div
                                  key={evt.id}
                                  className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800 px-3.5 py-2.5 space-y-1"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-semibold text-slate-900 dark:text-white">
                                      {evt.authorLabel}
                                    </span>
                                    <span className="font-mono text-[10px] text-slate-400">
                                      {new Date(evt.timestamp).toLocaleString()}
                                    </span>
                                  </div>
                                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                                    {evt.message}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              Manual Follow-Up Consent · Avelon Services
                            </p>
                            <span
                              className={`text-[11px] font-semibold ${
                                app.contactConsent?.status === 'granted'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {app.contactConsent?.status === 'granted'
                                ? 'Opted In'
                                : app.contactConsent?.status === 'withdrawn'
                                  ? 'Withdrawn'
                                  : 'Not Granted'}
                            </span>
                          </div>
                          {app.contactConsent?.status === 'granted' ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] text-slate-600 dark:text-slate-400">
                                Authorized for manual follow-up only ({app.contactConsent.channel.replace('_', ' ')}). No automated messages.
                              </span>
                              <button
                                type="button"
                                disabled={busyId === app.id}
                                onClick={() => void handleToggleContactConsent(app, false)}
                                className="min-h-[30px] px-3 rounded-full border border-rose-200 dark:border-rose-900 text-[11px] font-semibold text-rose-700 dark:text-rose-400 cursor-pointer disabled:opacity-50"
                              >
                                Withdraw Consent
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="tel"
                                maxLength={14}
                                value={consentPhoneDrafts[app.id] || ''}
                                onChange={(e) =>
                                  setConsentPhoneDrafts((prev) => ({
                                    ...prev,
                                    [app.id]: e.target.value,
                                  }))
                                }
                                placeholder="10-digit mobile for follow-up"
                                className="min-h-[32px] w-48 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-900 dark:text-white"
                              />
                              <button
                                type="button"
                                disabled={busyId === app.id}
                                onClick={() => void handleToggleContactConsent(app, true)}
                                className="min-h-[32px] px-3 rounded-full bg-accent text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Grant Follow-Up Consent
                              </button>
                            </div>
                          )}
                          {consentNotice[app.id] && (
                            <p className="text-[11px] text-accent" role="status">
                              {consentNotice[app.id]}
                            </p>
                          )}
                        </div>

                        <CaseThreadPanel applicationId={app.id} />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}
