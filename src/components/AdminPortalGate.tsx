import { FormEvent, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { AdminSetupStatus, AuthUser } from '../types/avelon';
import {
  claimFirstRunAdmin,
  evaluatePasswordStrength,
  fetchAdminSetupStatus,
  loginAdminWithPasscode,
} from '../utils/authApi';
import { AVELON_SPRING } from './motion/AvelonMotion';

interface AdminPortalGateProps {
  onServerAdminSuccess: (user: AuthUser) => void;
  onExitPortal: () => void;
}

export function AdminPortalGate({
  onServerAdminSuccess,
  onExitPortal,
}: AdminPortalGateProps) {
  const [adminStatus, setAdminStatus] = useState<AdminSetupStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lockSeconds, setLockSeconds] = useState(0);

  useEffect(() => {
    let active = true;
    void fetchAdminSetupStatus().then((res) => {
      if (!active) return;
      setLoadingStatus(false);
      if (res.ok) {
        setAdminStatus(res.data);
      } else {
        setError('Unable to reach the admin authentication server. Please retry.');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds]);

  const isFirstRunSetup = Boolean(
    adminStatus && !adminStatus.usingEnvPasscode && adminStatus.needsFirstRunClaim
  );

  const isProvisioningDisabled = Boolean(
    adminStatus &&
      !adminStatus.usingEnvPasscode &&
      !adminStatus.claimed &&
      !adminStatus.needsFirstRunClaim
  );

  const needsBootstrapToken = Boolean(isFirstRunSetup && adminStatus?.bootstrapTokenRequired);

  const strength = evaluatePasswordStrength(passcode);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (isProvisioningDisabled) {
      setError('Admin provisioning is locked. Configure ADMIN_PASSCODE or ADMIN_BOOTSTRAP_TOKEN on the server.');
      return;
    }

    if (isFirstRunSetup) {
      if (passcode !== confirmPasscode) {
        setError('Passkeys do not match. Please re-enter carefully.');
        return;
      }
      if (needsBootstrapToken && !bootstrapToken.trim()) {
        setError('Enter the one-time server bootstrap token to complete setup.');
        return;
      }
      setBusy(true);
      const res = await claimFirstRunAdmin({
        fullName: 'Avelon Admin',
        passcode,
        ...(needsBootstrapToken ? { bootstrapToken: bootstrapToken.trim() } : {}),
      });
      setBusy(false);
      if (!res.ok) {
        setError(res.err.error);
        return;
      }
      onServerAdminSuccess(res.data.user);
      return;
    }

    setBusy(true);
    const res = await loginAdminWithPasscode(passcode);
    setBusy(false);
    if (!res.ok) {
      if (res.err.retryAfterSeconds) {
        setLockSeconds(res.err.retryAfterSeconds);
      }
      setError(res.err.error);
      setPasscode('');
      return;
    }
    onServerAdminSuccess(res.data.user);
  };

  return (
    <div className="min-h-full avelon-canvas text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="w-full max-w-5xl mx-auto px-5 h-16 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onExitPortal}
          className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Avelon
        </button>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-accent">
          <Lock className="w-3.5 h-3.5" />
          Passkey-Only Portal
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-5 py-8">
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={AVELON_SPRING}
          className="w-full max-w-md avelon-surface border avelon-border rounded-3xl p-6 sm:p-8 shadow-md space-y-5"
        >
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-accent text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                {isFirstRunSetup ? 'Set Admin Passkey' : 'Avelon Admin Console'}
              </h1>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {isFirstRunSetup
                  ? 'First-run setup: create a strong server-verified passkey to lock this Admin Console. Google Sign-In is disabled for administrators.'
                  : 'Protected administrator gateway. Sign in strictly with your server passkey — completely isolated from customer accounts and Google sessions.'}
              </p>
            </div>
          </div>

          {loadingStatus ? (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-accent" />
              <span>Checking admin security status…</span>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              {needsBootstrapToken && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="admin-bootstrap-token-input"
                    className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                  >
                    One-Time Bootstrap Token
                  </label>
                  <input
                    id="admin-bootstrap-token-input"
                    type="password"
                    required
                    autoComplete="off"
                    value={bootstrapToken}
                    onChange={(e) => setBootstrapToken(e.target.value)}
                    disabled={busy}
                    placeholder="Enter ADMIN_BOOTSTRAP_TOKEN value"
                    className="w-full min-h-[46px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="admin-passkey-input"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5 text-accent" />
                  {isFirstRunSetup ? 'Create Admin Passkey' : 'Admin Passkey'}
                </label>
                <div className="relative">
                  <input
                    id="admin-passkey-input"
                    type={showPasscode ? 'text' : 'password'}
                    required
                    autoComplete={isFirstRunSetup ? 'new-password' : 'current-password'}
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    disabled={lockSeconds > 0 || busy || isProvisioningDisabled}
                    placeholder={
                      isFirstRunSetup
                        ? 'Min 10 chars, upper, lower & number'
                        : 'Enter your admin passkey'
                    }
                    className="w-full min-h-[46px] pl-3.5 pr-11 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasscode((s) => !s)}
                    aria-label={showPasscode ? 'Hide passkey' : 'Show passkey'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {isFirstRunSetup && (
                  <div className="pt-1 flex items-center gap-2">
                    <div className="flex-1 grid grid-cols-4 gap-1 h-1.5">
                      {[1, 2, 3, 4].map((step) => (
                        <span
                          key={step}
                          className={`rounded-full transition-colors ${
                            strength.score >= step
                              ? strength.barColor
                              : 'bg-slate-200 dark:bg-slate-800'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="text-[11px] font-medium text-slate-500 shrink-0">
                      {strength.label}
                    </span>
                  </div>
                )}
              </div>

              {isFirstRunSetup && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="admin-passkey-confirm"
                    className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                  >
                    Confirm Admin Passkey
                  </label>
                  <input
                    id="admin-passkey-confirm"
                    type={showPasscode ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPasscode}
                    onChange={(e) => setConfirmPasscode(e.target.value)}
                    disabled={busy}
                    placeholder="Re-enter your admin passkey"
                    className="w-full min-h-[46px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                  />
                </div>
              )}

              {lockSeconds > 0 && (
                <div
                  role="alert"
                  className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-3 text-xs text-rose-700 dark:text-rose-300 font-mono tabular-nums"
                >
                  Brute-force protection active · Retry in {lockSeconds}s
                </div>
              )}

              {error && lockSeconds <= 0 && (
                <div
                  role="alert"
                  className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {isProvisioningDisabled && (
                <div
                  role="alert"
                  className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 p-3 text-xs text-amber-800 dark:text-amber-300 leading-relaxed"
                >
                  Admin Console setup is locked by security policy. Set{' '}
                  <span className="font-mono font-semibold">ADMIN_PASSCODE</span> (recommended) or a one-time{' '}
                  <span className="font-mono font-semibold">ADMIN_BOOTSTRAP_TOKEN</span> in Settings → Secrets to enable access.
                </div>
              )}

              <button
                type="submit"
                disabled={busy || lockSeconds > 0 || isProvisioningDisabled}
                className="w-full min-h-[48px] rounded-full bg-accent text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {busy
                  ? 'Verifying…'
                  : isFirstRunSetup
                    ? 'Save Passkey & Open Console'
                    : 'Unlock Admin Console'}
              </button>

              {isFirstRunSetup && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center leading-relaxed">
                  For a permanent passkey across restarts and published builds, configure{' '}
                  <span className="font-mono font-semibold">ADMIN_PASSCODE</span> in Settings → Secrets.
                </p>
              )}
            </form>
          )}
        </motion.div>
      </main>
    </div>
  );
}
