import React from 'react';
import { Clock, History, Loader2, RotateCcw, UploadCloud, X } from 'lucide-react';
import { CatalogueVersionEntry } from '../../types/catalogue';

interface VersionsModalProps {
  open: boolean;
  versions: CatalogueVersionEntry[];
  publishedVersion: number;
  loading: boolean;
  saving: boolean;
  onClose: () => void;
  onRestore: (versionId: string, mode: 'draft' | 'publish') => void;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const VersionsModal: React.FC<VersionsModalProps> = ({
  open,
  versions,
  publishedVersion,
  loading,
  saving,
  onClose,
  onRestore,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center">
              <History className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Published Version History
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Current live version: <strong>v{publishedVersion}</strong>. Restore any earlier snapshot into your draft or publish directly.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {loading ? (
            <div className="py-12 flex flex-col items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-accent" />
              Loading version snapshots...
            </div>
          ) : versions.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No published versions recorded yet. Publish your first Service Studio update to create a snapshot.
            </div>
          ) : (
            versions.map((entry) => {
              const isCurrent = entry.versionNumber === publishedVersion;
              return (
                <div
                  key={entry.versionId}
                  className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                    isCurrent
                      ? 'border-accent/50 bg-accent-soft/25 dark:bg-accent/10'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        Version v{entry.versionNumber}
                      </span>
                      {isCurrent && (
                        <span className="rounded px-1.5 py-0.5 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                          Live
                        </span>
                      )}
                      <span className="text-[11px] text-slate-500">
                        {entry.categoriesCount} categories · {entry.servicesCount} services
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-200 break-words">
                      {entry.summary || 'Published catalogue update'}
                    </p>
                    <p className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span className="break-words">{formatDateTime(entry.publishedAtIso)} · by {entry.publishedBy || 'admin'}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => onRestore(entry.versionId, 'draft')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-accent disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Restore to Draft
                    </button>
                    {!isCurrent && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => onRestore(entry.versionId, 'publish')}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <UploadCloud className="w-3 h-3" /> Publish
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
