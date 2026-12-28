import { ChangeEvent, FormEvent, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Calendar,
  Eye,
  EyeOff,
  FileKey2,
  FileUp,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useFirebase } from '../context/FirebaseProvider';
import {
  deleteVaultDocFromFirestore,
  syncVaultDocToFirestore,
} from '../services/firestoreSync';
import { VaultDocCategory, VaultDocument } from '../types/avelon';
import { formatFileSize, maskIdNumber, validateUploadFile } from '../utils/security';
import { deleteEncryptedVaultFile, uploadEncryptedVaultFile } from '../utils/workflowApi';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';
import { VaultScanPreviewModal } from './VaultScanPreviewModal';

interface SmartVaultManagerProps {
  docs: VaultDocument[];
  cardSurface: string;
  onChangeDocs: (next: VaultDocument[]) => void;
}

const CATEGORIES: ('All' | VaultDocCategory)[] = [
  'All',
  'Identity',
  'Tax',
  'Vehicle',
  'Business',
  'Address',
];

function getExpiryState(expiresAt?: string): {
  label: string;
  tone: 'ok' | 'warn' | 'expired';
} | null {
  if (!expiresAt) return null;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return null;
  const diffDays = Math.ceil((target - Date.now()) / 86400000);
  if (diffDays < 0) return { label: `Expired (${expiresAt})`, tone: 'expired' };
  if (diffDays <= 30) return { label: `Expires in ${diffDays}d`, tone: 'warn' };
  return { label: `Valid until ${expiresAt}`, tone: 'ok' };
}

export function SmartVaultManager({
  docs,
  cardSurface,
  onChangeDocs,
}: SmartVaultManagerProps) {
  const { t } = useLanguage();
  const { firebaseUser } = useFirebase();
  const [filter, setFilter] = useState<'All' | VaultDocCategory>('All');
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Add form state
  const [title, setTitle] = useState('');
  const [issuer, setIssuer] = useState('');
  const [category, setCategory] = useState<VaultDocCategory>('Identity');
  const [rawId, setRawId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [pickedFile, setPickedFile] = useState<{
    file: File;
    fileName: string;
    fileSizeBytes: number;
    mimeType: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<VaultDocument | null>(null);
  const [error, setError] = useState('');

  const expiringCount = docs.filter((d) => {
    const s = getExpiryState(d.expiresAt);
    return s && (s.tone === 'warn' || s.tone === 'expired');
  }).length;

  const visibleDocs =
    filter === 'All'
      ? docs
      : docs.filter((d) => (d.category || 'Identity') === filter);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;
    const check = validateUploadFile(file);
    if (!check.valid) {
      setError(check.error || 'Invalid file.');
      return;
    }
    setPickedFile({
      file,
      fileName: file.name,
      fileSizeBytes: file.size,
      mimeType: file.type,
    });
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' '));
    }
  };

  const readFileAsBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          reject(new Error('Could not read file contents.'));
          return;
        }
        resolve(reader.result);
      };
      reader.onerror = () => reject(new Error('Failed to read selected file.'));
      reader.readAsDataURL(file);
    });

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!title.trim()) {
      setError('Document title is required.');
      return;
    }

    let uploadedMeta: {
      vaultFileId?: string;
      encrypted?: boolean;
      sha256Short?: string;
      fileName?: string;
      fileSizeBytes?: number;
      mimeType?: string;
    } = {};

    if (pickedFile) {
      setUploading(true);
      try {
        const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;
        const dataBase64 = await readFileAsBase64(pickedFile.file);
        const res = await uploadEncryptedVaultFile(
          {
            fileName: pickedFile.fileName,
            mimeType: pickedFile.mimeType,
            dataBase64,
            title: title.trim(),
          },
          idToken ? { firebaseIdToken: idToken } : undefined
        );
        if (res.ok) {
          uploadedMeta = {
            vaultFileId: res.data.fileId,
            encrypted: res.data.encrypted,
            sha256Short: res.data.sha256Short,
            fileName: res.data.fileName,
            fileSizeBytes: res.data.sizeBytes,
            mimeType: res.data.mimeType,
          };
        } else {
          setUploading(false);
          setError(res.err.error || 'Encrypted upload failed. Please try again.');
          return;
        }
      } catch (err) {
        setUploading(false);
        setError(err instanceof Error ? err.message : 'Upload failed.');
        return;
      }
      setUploading(false);
    }

    const rawVal = rawId.trim() || `VAULT-${Math.floor(1000 + Math.random() * 9000)}`;
    const maskedVal = maskIdNumber(rawVal);
    const newDoc: VaultDocument = {
      id: `v-${Date.now()}`,
      title: title.trim(),
      issuer: issuer.trim() || 'Citizen Upload',
      category,
      maskedValue: maskedVal,
      rawPreviewValue: maskedVal,
      fileName:
        uploadedMeta.fileName ||
        pickedFile?.fileName ||
        `${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}.pdf`,
      fileSizeBytes: uploadedMeta.fileSizeBytes || pickedFile?.fileSizeBytes || 245000,
      mimeType: uploadedMeta.mimeType || pickedFile?.mimeType || 'application/pdf',
      vaultFileId: uploadedMeta.vaultFileId,
      encrypted: uploadedMeta.encrypted,
      sha256Short: uploadedMeta.sha256Short,
      expiresAt: expiresAt || undefined,
      status: 'Verified',
      updatedAt: new Date().toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }),
    };
    if (firebaseUser?.emailVerified) {
      void syncVaultDocToFirestore(newDoc).catch(() => undefined);
    }
    onChangeDocs([newDoc, ...docs]);
    setTitle('');
    setIssuer('');
    setRawId('');
    setExpiresAt('');
    setPickedFile(null);
    setAdding(false);
  };

  const handleSaveRename = (id: string) => {
    const clean = renameDraft.trim();
    if (!clean) return;
    const target = docs.find((d) => d.id === id);
    const updated = target ? { ...target, title: clean } : null;
    if (updated && firebaseUser?.emailVerified) {
      void syncVaultDocToFirestore(updated).catch(() => undefined);
    }
    onChangeDocs(docs.map((d) => (d.id === id ? { ...d, title: clean } : d)));
    setEditingId(null);
    setRenameDraft('');
  };

  const handleDelete = async (id: string) => {
    setError('');
    const target = docs.find((d) => d.id === id);
    if (target?.vaultFileId) {
      const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;
      const res = await deleteEncryptedVaultFile(
        target.vaultFileId,
        idToken ? { firebaseIdToken: idToken } : undefined
      );
      if (!res.ok && res.err.status !== 404) {
        setError(res.err.error || 'Could not delete encrypted vault file. Please try again.');
        return;
      }
    }
    if (firebaseUser?.emailVerified) {
      void deleteVaultDocFromFirestore(id).catch(() => undefined);
    }
    onChangeDocs(docs.filter((d) => d.id !== id));
  };

  return (
    <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <FileKey2 className="w-4 h-4 text-accent" />
            {t.smartVaultTitle}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {t.smartVaultSubtitle}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setError('');
            setAdding((v) => !v);
          }}
          className="min-h-[38px] px-4 rounded-full bg-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
        >
          {adding ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {adding ? 'Close' : t.addDocument}
        </button>
      </div>

      {expiringCount > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            {expiringCount} vault {expiringCount === 1 ? 'document is' : 'documents are'} expiring soon or expired. Renew before filing.
          </span>
        </div>
      )}

      {/* Add Document Form */}
      <AnimatePresence initial={false}>
        {adding && (
          <motion.form
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: AVELON_EASE }}
            onSubmit={handleAddSubmit}
            className="overflow-hidden"
          >
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Document Name (e.g. Passport, Electricity Bill)"
                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={issuer}
                  onChange={(e) => setIssuer(e.target.value)}
                  placeholder="Issuer (e.g. MEA, MSEDCL)"
                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                />
                <select
                  aria-label="Document category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as VaultDocCategory)}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                >
                  {(['Identity', 'Tax', 'Vehicle', 'Business', 'Address'] as VaultDocCategory[]).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={rawId}
                  onChange={(e) => setRawId(e.target.value)}
                  placeholder="ID / Ref Number (auto-masked)"
                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="min-h-[36px] px-3 rounded-lg bg-accent-soft text-accent font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                  <FileUp className="w-3.5 h-3.5" />
                  {pickedFile ? 'Replace File' : 'Attach File (PDF/JPG/PNG)'}
                  <input
                    type="file"
                    accept=".pdf,image/jpeg,image/png"
                    className="sr-only"
                    onChange={handleFileChange}
                  />
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Expiry (optional)</span>
                  <input
                    type="date"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </label>

                {pickedFile && (
                  <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                    {pickedFile.fileName} · {formatFileSize(pickedFile.fileSizeBytes)}
                  </span>
                )}
              </div>

              {error && (
                <p className="text-rose-600 dark:text-rose-400 font-medium" role="alert">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500 inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-accent shrink-0" />
                  Uploaded PDF/JPG/PNG scans are encrypted with AES-256-GCM in encrypted persistent storage.
                </p>
                <button
                  type="submit"
                  disabled={uploading}
                  className="min-h-[38px] px-5 rounded-lg bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {uploading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {uploading ? 'Encrypting & Saving…' : 'Save to Vault'}
                </button>
              </div>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* Category Filter Strip */}
      <div className="overflow-x-auto -mx-1 px-1 pb-1">
        <div className="inline-flex items-center gap-1.5 min-w-max">
          {CATEGORIES.map((c) => {
            const active = filter === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setFilter(c)}
                className={`min-h-[30px] px-3 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
                  active
                    ? 'bg-accent text-white'
                    : 'border avelon-border text-slate-600 dark:text-slate-300 hover:border-accent'
                }`}
              >
                {c}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cards Grid */}
      {visibleDocs.length === 0 ? (
        <p className="text-xs text-slate-500 text-center py-6">
          No documents in this category yet.
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleDocs.map((doc, idx) => {
            const showRaw = Boolean(revealedIds[doc.id]);
            const expiry = getExpiryState(doc.expiresAt);
            const isHero = idx === 0 && filter === 'All';
            const isRenaming = editingId === doc.id;

            return (
              <motion.div
                key={doc.id}
                layout
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...AVELON_SPRING, delay: Math.min(idx * 0.04, 0.2) }}
                className={`p-4 rounded-2xl flex flex-col justify-between gap-3 border transition-shadow hover:shadow-md ${
                  isHero
                    ? 'avelon-banner-sheen bg-accent text-white border-transparent'
                    : 'avelon-surface avelon-border text-slate-900 dark:text-white'
                }`}
              >
                <div className="relative z-10 flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className={`text-[11px] truncate ${isHero ? 'opacity-80' : 'text-slate-500 dark:text-slate-400'}`}>
                      {doc.category || 'Identity'} · {doc.issuer}
                    </p>
                    {isRenaming ? (
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          className="min-h-[30px] px-2 rounded-md border border-slate-300 bg-white text-xs text-slate-900 flex-1 min-w-0"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveRename(doc.id)}
                          className="min-h-[30px] px-2.5 rounded-md bg-slate-900 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <p className="font-display text-sm font-bold mt-0.5 truncate">
                        {doc.title}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedIds((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                      }
                      aria-label="Toggle mask"
                      className={`p-1.5 rounded-lg cursor-pointer ${
                        isHero ? 'bg-white/15 hover:bg-white/25' : 'bg-black/5 dark:bg-white/10 hover:bg-black/10'
                      }`}
                    >
                      {showRaw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(doc.id);
                        setRenameDraft(doc.title);
                      }}
                      aria-label="Rename document"
                      className={`p-1.5 rounded-lg cursor-pointer ${
                        isHero ? 'bg-white/15 hover:bg-white/25' : 'bg-black/5 dark:bg-white/10 hover:bg-black/10'
                      }`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(doc.id)}
                      aria-label="Delete document"
                      className={`p-1.5 rounded-lg cursor-pointer ${
                        isHero
                          ? 'bg-white/15 hover:bg-rose-500/70'
                          : 'bg-black/5 dark:bg-white/10 hover:text-rose-600'
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="font-mono text-sm tracking-wider tabular-nums">
                    {showRaw ? doc.rawPreviewValue : doc.maskedValue}
                  </span>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {doc.vaultFileId && doc.encrypted && (
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 cursor-pointer ${
                          isHero
                            ? 'bg-white/20 text-white hover:bg-white/30'
                            : 'bg-accent-soft text-accent'
                        }`}
                      >
                        <Lock className="w-3 h-3" />
                        AES-256 · View Scan
                      </button>
                    )}
                    {expiry && (
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                          isHero
                            ? 'bg-white/20 text-white'
                            : expiry.tone === 'expired'
                              ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                              : expiry.tone === 'warn'
                                ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                                : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {expiry.label}
                      </span>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      <VaultScanPreviewModal
        fileId={previewDoc?.vaultFileId || null}
        title={previewDoc?.title}
        sha256Short={previewDoc?.sha256Short}
        onClose={() => setPreviewDoc(null)}
      />
    </section>
  );
}
