import { useState } from 'react';
import { CheckCircle2, Cloud, Loader2, LogOut, RefreshCw } from 'lucide-react';
import { useFirebase } from '../context/FirebaseProvider';
import { useLanguage } from '../i18n/LanguageContext';
import {
  loadVaultDocsFromFirestore,
  syncApplicationToFirestore,
  syncUserProfileToFirestore,
  syncVaultDocToFirestore,
} from '../services/firestoreSync';
import { ApplicationRecord, UserProfile, VaultDocument } from '../types/avelon';

interface GoogleCloudSyncCardProps {
  profile: UserProfile;
  vaultDocs: VaultDocument[];
  applications: ApplicationRecord[];
  expectedEmail?: string;
  onMergeVaultDocs: (docs: VaultDocument[]) => void;
}

export function GoogleCloudSyncCard({
  profile,
  vaultDocs,
  applications,
  expectedEmail,
  onMergeVaultDocs,
}: GoogleCloudSyncCardProps) {
  const { lang, t } = useLanguage();
  const {
    firebaseUser,
    signingIn,
    authError,
    signInWithGoogle,
    signOutGoogle,
  } = useFirebase();
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const handleSyncNow = async () => {
    if (!firebaseUser) return;
    const activeEmail = (expectedEmail || '').trim().toLowerCase();
    const googleEmail = (firebaseUser.email || '').trim().toLowerCase();
    if (activeEmail && googleEmail && activeEmail !== googleEmail) {
      setSyncError(
        `Signed in as ${activeEmail}, but Google is connected to ${googleEmail}. Sign in to the matching Google account to sync.`
      );
      return;
    }
    setSyncing(true);
    setSyncStatus(null);
    setSyncError(null);
    try {
      await syncUserProfileToFirestore(profile, lang);
      for (const item of vaultDocs.slice(0, 20)) {
        await syncVaultDocToFirestore(item);
      }
      for (const app of applications.slice(0, 10)) {
        await syncApplicationToFirestore(app);
      }
      const cloudDocs = await loadVaultDocsFromFirestore();
      if (cloudDocs.length > 0) {
        const byId = new Map(vaultDocs.map((d) => [d.id, d]));
        for (const cd of cloudDocs) {
          if (!byId.has(cd.id)) byId.set(cd.id, cd);
        }
        onMergeVaultDocs(Array.from(byId.values()));
      }
      setSyncStatus('Synced profile, vault metadata & applications to Firestore.');
    } catch (err) {
      setSyncError(
        err instanceof Error ? 'Cloud sync encountered a permission or network issue.' : 'Sync failed.'
      );
      console.error(err);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="avelon-surface border avelon-border rounded-2xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
            <Cloud className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white leading-snug">
              {t.cloudSyncTitle}
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed mt-0.5">
              {t.cloudSyncSubtitle}
            </p>
          </div>
        </div>
        {firebaseUser && (
          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 text-[10px] font-bold shrink-0 inline-flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3" />
            {t.cloudSyncedBadge}
          </span>
        )}
      </div>

      {firebaseUser ? (
        <div className="space-y-2.5">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900 dark:text-white truncate">
                {firebaseUser.displayName || 'Google Account'}
              </p>
              <p className="text-[11px] text-slate-500 truncate">
                {firebaseUser.email}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void signOutGoogle()}
              className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <LogOut className="w-3 h-3" />
              {t.signOut}
            </button>
          </div>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            className="w-full min-h-[38px] rounded-xl bg-accent text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {syncing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {t.syncNowBtn}
          </button>

          {syncStatus && (
            <p className="text-[11px] text-emerald-700 dark:text-emerald-300" role="status">
              {syncStatus}
            </p>
          )}
          {syncError && (
            <p className="text-[11px] text-red-600 dark:text-red-400" role="alert">
              {syncError}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            disabled={signingIn}
            onClick={() => void signInWithGoogle()}
            className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-accent text-xs font-bold text-slate-900 dark:text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 transition-colors"
          >
            {signingIn && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t.googleSignInBtn}
          </button>
          {authError && (
            <p className="text-[11px] text-red-600 dark:text-red-400" role="alert">
              {authError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
