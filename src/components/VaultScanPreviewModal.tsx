import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Download, Loader2, Lock, ShieldCheck, X } from 'lucide-react';
import { useFirebase } from '../context/FirebaseProvider';
import { fetchEncryptedVaultBlob } from '../utils/workflowApi';
import { AVELON_EASE } from './motion/AvelonMotion';

interface VaultScanPreviewModalProps {
  fileId: string | null;
  title?: string;
  sha256Short?: string;
  onClose: () => void;
}

export function VaultScanPreviewModal({
  fileId,
  title,
  sha256Short,
  onClose,
}: VaultScanPreviewModalProps) {
  const { firebaseUser } = useFirebase();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState('');
  const [fileName, setFileName] = useState('');

  useEffect(() => {
    if (!fileId) return;
    let active = true;
    let createdUrl: string | null = null;

    setLoading(true);
    setError(null);
    setObjectUrl(null);
    setMimeType('');
    setFileName('');

    void (async () => {
      const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;
      const res = await fetchEncryptedVaultBlob(
        fileId,
        idToken ? { firebaseIdToken: idToken } : undefined
      );
      if (!active) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      createdUrl = URL.createObjectURL(res.blob);
      setObjectUrl(createdUrl);
      setMimeType(res.mimeType);
      setFileName(res.fileName);
    })();

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [fileId, firebaseUser]);

  const handleDownload = () => {
    if (!objectUrl) return;
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName || `avelon-${fileId}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <AnimatePresence>
      {fileId && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Encrypted document preview"
        >
          <motion.button
            type="button"
            aria-label="Close document preview"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 cursor-default"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: AVELON_EASE }}
            className="relative z-10 w-full max-w-2xl max-h-[88vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Decrypted in Browser Memory · AES-256-GCM</span>
                </div>
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white truncate mt-0.5">
                  {title || fileName || fileId}
                </h3>
                {sha256Short && (
                  <p className="font-mono text-[10px] text-slate-400">
                    SHA-256: {sha256Short} · {fileId}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {objectUrl && (
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="min-h-[34px] px-3 rounded-lg bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close preview modal"
                  className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 flex items-center justify-center cursor-pointer hover:text-slate-900 dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4 bg-slate-100/70 dark:bg-slate-950/70 flex items-center justify-center min-h-[280px]">
              {loading ? (
                <div className="flex flex-col items-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin text-accent" />
                  <span>Decrypting verified scan…</span>
                </div>
              ) : error ? (
                <div className="text-center space-y-2 max-w-sm">
                  <Lock className="w-6 h-6 text-rose-500 mx-auto" />
                  <p className="text-xs font-medium text-rose-700 dark:text-rose-400">
                    {error}
                  </p>
                </div>
              ) : objectUrl ? (
                mimeType.startsWith('image/') ? (
                  <img
                    src={objectUrl}
                    alt={title || fileName || 'Encrypted vault scan'}
                    className="max-h-[65vh] w-auto rounded-lg shadow-sm border border-slate-200 dark:border-slate-800 bg-white"
                  />
                ) : (
                  <iframe
                    src={objectUrl}
                    title={title || fileName || 'Encrypted PDF scan'}
                    className="w-full h-[65vh] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
                  />
                )
              ) : null}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
