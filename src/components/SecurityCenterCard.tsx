import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { AuthUser, AutoLockMinutes, DeviceSession } from '../types/avelon';
import {
  cancelAccountDeletion,
  exportPrivacyData,
  fetchActiveSessions,
  requestAccountDeletion,
  revokeOtherSessions,
  revokeSession,
} from '../utils/authApi';

interface SecurityCenterCardProps {
  authUser: AuthUser | null;
  isGoogleUser?: boolean;
  cloudHasPassword?: boolean;
  cloudHasMpin?: boolean;
  autoLockMinutes: AutoLockMinutes;
  cardSurface: string;
  onChangeAutoLock: (mins: AutoLockMinutes) => void;
  onOpenMpinSetup: () => void;
  onOpenPasswordSetup?: () => void;
  onLockNow: () => void;
  onOpenLogin: () => void;
  onUpdateAuthUser: (user: AuthUser) => void;
  onForceLogout: () => void;
}

export function SecurityCenterCard({
  authUser,
  isGoogleUser = false,
  cloudHasPassword = false,
  cloudHasMpin = false,
  autoLockMinutes,
  cardSurface,
  onChangeAutoLock,
  onOpenMpinSetup,
  onOpenPasswordSetup,
  onLockNow,
  onOpenLogin,
  onUpdateAuthUser,
  onForceLogout,
}: SecurityCenterCardProps) {
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');

  const loadSessions = useCallback(async () => {
    if (!authUser) return;
    setLoadingSessions(true);
    const res = await fetchActiveSessions();
    setLoadingSessions(false);
    if (res.ok) setSessions(res.data.sessions);
  }, [authUser]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleRevokeOne = async (sessionId: string) => {
    const res = await revokeSession(sessionId);
    if (!res.ok) {
      setNotice(res.err.error);
      return;
    }
    if (res.data.revokedCurrent) {
      onForceLogout();
      return;
    }
    setNotice('Device session signed out.');
    void loadSessions();
  };

  const handleRevokeOthers = async () => {
    const res = await revokeOtherSessions();
    if (!res.ok) {
      setNotice(res.err.error);
      return;
    }
    setNotice(`Signed out ${res.data.revokedCount} other session(s).`);
    void loadSessions();
  };

  const handleExport = async () => {
    const res = await exportPrivacyData();
    if (!res.ok) {
      setNotice(res.err.error);
      return;
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `avelon-dpdp-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice('DPDP data summary downloaded.');
  };

  const handleRequestDeletion = async () => {
    const res = await requestAccountDeletion(
      deleteReason.trim() || 'Requested by account holder'
    );
    if (!res.ok) {
      setNotice(res.err.error);
      return;
    }
    setConfirmDeleteOpen(false);
    setDeleteReason('');
    onUpdateAuthUser(res.data.user);
    onForceLogout();
  };

  const handleCancelDeletion = async () => {
    const res = await cancelAccountDeletion();
    if (!res.ok) {
      setNotice(
        res.err.error ||
          'Please re-verify your email and password on the Sign In screen to cancel deletion.'
      );
      return;
    }
    onUpdateAuthUser(res.data.user);
    setNotice('Account deletion request withdrawn.');
  };

  if (!authUser) {
    if (isGoogleUser) {
      return (
        <div className="space-y-5">
          <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-accent" />
                  Email &amp; Password Login
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {cloudHasPassword
                    ? 'Linked · Sign in with either Google or your email & password.'
                    : 'Not linked yet · Set a password to also sign in with email & password.'}
                </p>
              </div>
              {cloudHasPassword ? (
                <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                  Password Linked
                </span>
              ) : (
                onOpenPasswordSetup && (
                  <button
                    type="button"
                    onClick={onOpenPasswordSetup}
                    className="min-h-[38px] px-4 rounded-full bg-accent text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    Set Password
                  </button>
                )
              )}
            </div>
          </section>

          <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-accent" />
                  4-Digit MPIN Quick Unlock &amp; Auto-Lock
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Status: {cloudHasMpin ? '4-Digit MPIN Active (cloud-synced)' : 'Not configured yet'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onOpenMpinSetup}
                  className="min-h-[38px] px-3.5 rounded-full border avelon-border text-xs font-semibold text-slate-800 dark:text-slate-100 hover:border-accent cursor-pointer"
                >
                  {cloudHasMpin ? 'Change MPIN' : 'Set MPIN'}
                </button>
                {cloudHasMpin && (
                  <button
                    type="button"
                    onClick={onLockNow}
                    className="min-h-[38px] px-3.5 rounded-full bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    Lock Now
                  </button>
                )}
              </div>
            </div>

            <div className="pt-3 border-t avelon-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div>
                <p className="font-semibold text-slate-900 dark:text-white">
                  Inactivity Auto-Lock Timer
                </p>
                <p className="text-slate-500 dark:text-slate-400">
                  Automatically blur workspace and require MPIN after idle time
                </p>
              </div>
              <select
                aria-label="Inactivity auto-lock timer"
                value={autoLockMinutes}
                onChange={(e) =>
                  onChangeAutoLock(Number(e.target.value) as AutoLockMinutes)
                }
                className="min-h-[38px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value={1}>After 1 minute</option>
                <option value={5}>After 5 minutes</option>
                <option value={15}>After 15 minutes</option>
                <option value={0}>Off</option>
              </select>
            </div>
          </section>
        </div>
      );
    }

    return (
      <section className={`${cardSurface} p-5 sm:p-6 space-y-3`}>
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-accent" />
          Account Security, MPIN &amp; DPDP Privacy
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Sign in or create an account to activate password login, 4-digit MPIN lock, active device session management, DPDP consent ledger, and data export/deletion requests.
        </p>
        <button
          type="button"
          onClick={onOpenLogin}
          className="min-h-[42px] px-5 rounded-full bg-accent text-xs font-semibold cursor-pointer"
        >
          Sign In / Create Account
        </button>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {notice && (
        <div className="rounded-xl bg-accent-soft border border-accent-soft px-4 py-2.5 text-xs font-medium text-accent">
          {notice}
        </div>
      )}

      {/* MPIN & Auto-Lock Controls */}
      <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-accent" />
              MPIN Quick Unlock &amp; Auto-Lock
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Status: {authUser.hasMpin ? '4-Digit MPIN Active' : 'Not configured yet'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenMpinSetup}
              className="min-h-[38px] px-3.5 rounded-full border avelon-border text-xs font-semibold text-slate-800 dark:text-slate-100 hover:border-accent cursor-pointer"
            >
              {authUser.hasMpin ? 'Change MPIN' : 'Set MPIN'}
            </button>
            {authUser.hasMpin && (
              <button
                type="button"
                onClick={onLockNow}
                className="min-h-[38px] px-3.5 rounded-full bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                Lock Now
              </button>
            )}
          </div>
        </div>

        <div className="pt-3 border-t avelon-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div>
            <p className="font-semibold text-slate-900 dark:text-white">
              Inactivity Auto-Lock Timer
            </p>
            <p className="text-slate-500 dark:text-slate-400">
              Automatically blur workspace and require MPIN after idle time
            </p>
          </div>
          <select
            aria-label="Inactivity auto-lock timer"
            value={autoLockMinutes}
            onChange={(e) =>
              onChangeAutoLock(Number(e.target.value) as AutoLockMinutes)
            }
            className="min-h-[38px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
          >
            <option value={1}>After 1 minute</option>
            <option value={5}>After 5 minutes</option>
            <option value={15}>After 15 minutes</option>
            <option value={0}>Off (dev testing)</option>
          </select>
        </div>
      </section>

      {/* Active Device Sessions */}
      <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Laptop className="w-4 h-4 text-accent" />
              Active Device Sessions
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Sign out remotely from any unrecognized browser or device.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadSessions()}
              aria-label="Refresh sessions"
              className="w-9 h-9 rounded-full border avelon-border inline-flex items-center justify-center text-slate-500 hover:text-accent cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
            </button>
            {sessions.length > 1 && (
              <button
                type="button"
                onClick={() => void handleRevokeOthers()}
                className="min-h-[36px] px-3 rounded-full border border-rose-200 dark:border-rose-900 text-[11px] font-semibold text-rose-700 dark:text-rose-400 cursor-pointer whitespace-nowrap"
              >
                Sign out others
              </button>
            )}
          </div>
        </div>

        <div className="divide-y divide-slate-200/70 dark:divide-slate-800 text-xs">
          {sessions.map((s) => (
            <div key={s.id} className="py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <span>{s.deviceLabel}</span>
                  {s.isCurrent && (
                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                      This device
                    </span>
                  )}
                </p>
                <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {s.id} · {s.regionLabel} · Active{' '}
                  {new Date(s.lastActiveAt).toLocaleTimeString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRevokeOne(s.id)}
                className="min-h-[34px] px-3 rounded-full border avelon-border text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-rose-300 hover:text-rose-600 inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <LogOut className="w-3 h-3" />
                Sign Out
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* DPDP Consent Ledger, Data Export & Deletion */}
      <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-accent" />
          DPDP Privacy &amp; Consent Record
        </h2>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border avelon-border p-4 text-xs space-y-1.5">
          <div className="flex justify-between gap-3">
            <span className="text-slate-500">Policy Version</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-white">
              {authUser.consent.policyVersion}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-slate-500">Accepted On</span>
            <span className="font-mono text-slate-700 dark:text-slate-300">
              {new Date(authUser.consent.acceptedAt).toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-slate-500">Purposes</span>
            <span className="text-right text-slate-700 dark:text-slate-300">
              {authUser.consent.purposes.join(', ').replace(/_/g, ' ')}
            </span>
          </div>
        </div>

        {authUser.status === 'deletion_requested' && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 p-4 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Pending retention (30 days) — requested on{' '}
                {authUser.consent.deletionRequestedAt
                  ? new Date(authUser.consent.deletionRequestedAt).toLocaleDateString()
                  : 'today'}
                . All sessions are signed out and irreversible purge remains disabled pending legal review. To cancel, re-verify credentials on the Sign In screen.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCancelDeletion()}
              className="min-h-[34px] px-3 rounded-full bg-white dark:bg-slate-900 border border-amber-300 text-xs font-semibold shrink-0 cursor-pointer"
            >
              Cancel Request
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="min-h-[40px] px-4 rounded-full border avelon-border text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 hover:border-accent cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download My Data (JSON)
          </button>

          {authUser.status !== 'deletion_requested' && !confirmDeleteOpen && (
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              className="min-h-[40px] px-4 rounded-full border border-rose-200 dark:border-rose-900/60 text-xs font-semibold text-rose-700 dark:text-rose-400 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Request Account Deletion
            </button>
          )}
        </div>

        {confirmDeleteOpen && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900 p-4 space-y-3 text-xs">
            <p className="font-semibold text-rose-700 dark:text-rose-400">
              Confirm DPDP Account Deletion Request
            </p>
            <input
              type="text"
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="Optional reason for account removal"
              className="w-full min-h-[38px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(false)}
                className="min-h-[36px] px-3.5 rounded-full border avelon-border font-medium cursor-pointer"
              >
                Keep Account
              </button>
              <button
                type="button"
                onClick={() => void handleRequestDeletion()}
                className="min-h-[36px] px-4 rounded-full bg-rose-600 text-white font-semibold cursor-pointer"
              >
                Submit Erasure Request
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
