import { FormEvent, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  ShieldCheck,
  User,
} from 'lucide-react';
import { ASSETS } from '../data/appAssets';
import { useFirebase } from '../context/FirebaseProvider';
import { AuthUser, PartnerDetails, UserRole } from '../types/avelon';
import {
  applyAsPartner,
  cancelAccountDeletion,
  confirmBackendPasswordReset,
  evaluatePasswordStrength,
  loginWithPassword,
  logoutSession,
  registerCustomer,
  requestBackendPasswordReset,
} from '../utils/authApi';
import { MpinLockOverlay } from './MpinLockOverlay';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';
import { SafeImage } from './SafeImage';

type PortalTab = 'customer' | 'partner';
type CustomerMode = 'signin' | 'register';
type PartnerMode = 'signin' | 'apply';

interface LoginScreenProps {
  isMobilePreview: boolean;
  initialRole: UserRole;
  onAuthSuccess: (user: AuthUser) => void;
  onGoogleAuthSuccess?: () => void;
  onPreviewEnter: (role: UserRole) => void;
  onBackToOnboarding: () => void;
}

export function LoginScreen({
  isMobilePreview,
  initialRole,
  onAuthSuccess,
  onGoogleAuthSuccess,
  onPreviewEnter,
  onBackToOnboarding,
}: LoginScreenProps) {
  const [portal, setPortal] = useState<PortalTab>(
    initialRole === 'partner' ? 'partner' : 'customer'
  );
  const [customerMode, setCustomerMode] = useState<CustomerMode>('signin');
  const [partnerMode, setPartnerMode] = useState<PartnerMode>('signin');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [specialty, setSpecialty] =
    useState<PartnerDetails['specialty']>('Cyber Cafe Agent');
  const [city, setCity] = useState('');
  const [consent, setConsent] = useState(true);
  const [showPw, setShowPw] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resetNotice, setResetNotice] = useState('');
  const [showTokenReset, setShowTokenReset] = useState(false);
  const [resetTokenInput, setResetTokenInput] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [deletionPendingCancel, setDeletionPendingCancel] = useState(false);
  const [lockSeconds, setLockSeconds] = useState(0);
  const {
    signInWithGoogle,
    signInWithFirebaseEmailPassword,
    sendPasswordReset,
    signingIn: googleSigningIn,
    authError: googleAuthError,
    clearAuthError,
  } = useFirebase();
  const [pendingUser, setPendingUser] = useState<AuthUser | null>(null);
  const [setupMpinUser, setSetupMpinUser] = useState<AuthUser | null>(null);

  const strength = evaluatePasswordStrength(password);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds]);

  const resetMessages = () => {
    setError('');
    setResetNotice('');
    setDeletionPendingCancel(false);
    setPassword('');
    clearAuthError();
  };

  const handlePasswordReset = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError('Enter your email address above first.');
      return;
    }
    setError('');
    setResetNotice('');
    setBusy(true);
    const [fbSettled, backendSettled] = await Promise.allSettled([
      sendPasswordReset(cleanEmail),
      requestBackendPasswordReset(cleanEmail),
    ]);
    setBusy(false);
    const backendRes =
      backendSettled.status === 'fulfilled' ? backendSettled.value : null;
    const deliveryStatus = backendRes && backendRes.ok ? backendRes.data.deliveryStatus : 'provider_unavailable';
    const fbOk = fbSettled.status === 'fulfilled';

    if (deliveryStatus === 'delivery_failed') {
      setError(
        'We could not send the password reset email right now. If you use Google Sign-In, continue with Google; otherwise please try again later.'
      );
      return;
    }
    if (deliveryStatus === 'provider_unavailable' && !fbOk) {
      setError(
        'Password reset email delivery is currently unavailable. Accounts created with Google Sign-In do not need a password—continue with Google, or contact support.'
      );
      return;
    }
    if (deliveryStatus === 'provider_unavailable') {
      setResetNotice(
        'If this email belongs to a Firebase email/password account, a reset email was requested. Direct AVELON password reset email delivery is currently unavailable. Google Sign-In accounts do not use a password.'
      );
      return;
    }
    setResetNotice(
      'If an eligible account matches that email address, password reset instructions have been sent. Google Sign-In accounts do not use a password—continue with Google.'
    );
  };

  const handleConfirmTokenReset = async () => {
    setError('');
    setResetNotice('');
    setBusy(true);
    const res = await confirmBackendPasswordReset(resetTokenInput.trim(), resetNewPassword);
    setBusy(false);
    if (!res.ok) {
      setError(res.err.error);
      return;
    }
    setResetTokenInput('');
    setResetNewPassword('');
    setShowTokenReset(false);
    setResetNotice(res.data.message);
  };

  const handleCancelPendingDeletion = async () => {
    setError('');
    setResetNotice('');
    setBusy(true);
    const res = await cancelAccountDeletion({ email: email.trim(), password });
    setBusy(false);
    if (!res.ok) {
      setError(res.err.error);
      return;
    }
    setDeletionPendingCancel(false);
    onAuthSuccess(res.data.user);
  };

  const switchPortal = (next: PortalTab) => {
    setPortal(next);
    resetMessages();
  };

  const switchCustomerMode = (next: CustomerMode) => {
    setCustomerMode(next);
    resetMessages();
  };

  const switchPartnerMode = (next: PartnerMode) => {
    setPartnerMode(next);
    resetMessages();
  };

  const handleCustomerSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    clearAuthError();
    setBusy(true);

    // 1. Try Firebase Email/Password first (supports Google accounts with linked passwords)
    const fbRes = await signInWithFirebaseEmailPassword(email, password);
    if (fbRes.ok) {
      setBusy(false);
      if (onGoogleAuthSuccess) {
        onGoogleAuthSuccess();
      } else {
        onPreviewEnter('customer');
      }
      return;
    }

    // 2. Fallback to legacy Express account auth if not found in Firebase Auth
    const res = await loginWithPassword(email, password);
    setBusy(false);
    if (!res.ok) {
      if (
        res.err.status === 403 &&
        res.err.error.toLowerCase().includes('deletion')
      ) {
        setDeletionPendingCancel(true);
      }
      if (
        fbRes.code === 'auth/operation-not-allowed' ||
        fbRes.code === 'auth/too-many-requests'
      ) {
        setError(fbRes.error);
      } else {
        setError(res.err.error);
      }
      if (res.err.retryAfterSeconds) {
        setLockSeconds(res.err.retryAfterSeconds);
      }
      return;
    }
    if (res.data.user.role === 'admin') {
      await logoutSession('admin');
      setError(
        'Administrator accounts must sign in through the restricted Admin Portal URL.'
      );
      return;
    }
    if (res.data.user.role === 'partner_pending') {
      await logoutSession('partner');
      setPendingUser(res.data.user);
      return;
    }
    if (res.data.user.role === 'partner') {
      await logoutSession('partner');
      setError('This is a Partner account. Please switch to the Partner tab to sign in.');
      return;
    }
    onAuthSuccess(res.data.user);
  };

  const handleCustomerRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    clearAuthError();
    setBusy(true);
    const res = await registerCustomer({
      fullName,
      email,
      phone,
      password,
      consentAccepted: consent,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.err.error);
      return;
    }
    setSetupMpinUser(res.data.user);
  };

  const handlePartnerSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    clearAuthError();
    setBusy(true);
    const res = await loginWithPassword(email, password);
    setBusy(false);
    if (!res.ok) {
      setError(res.err.error);
      if (res.err.retryAfterSeconds) {
        setLockSeconds(res.err.retryAfterSeconds);
      }
      return;
    }
    if (res.data.user.role === 'partner_pending') {
      await logoutSession('partner');
      setPendingUser(res.data.user);
      return;
    }
    if (res.data.user.role === 'admin') {
      await logoutSession('admin');
      setError(
        'Administrator accounts must sign in through the restricted Admin Portal URL.'
      );
      return;
    }
    if (res.data.user.role !== 'partner') {
      await logoutSession('customer');
      setError('This account is not an approved Partner account.');
      return;
    }
    onAuthSuccess(res.data.user);
  };

  const handlePartnerApply = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    clearAuthError();
    setBusy(true);
    const res = await applyAsPartner({
      fullName,
      email,
      phone,
      businessName,
      specialty,
      city,
      password,
      consentAccepted: consent,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.err.error);
      return;
    }
    await logoutSession('partner');
    setPendingUser(res.data.user);
  };

  const handleGoogleSignIn = async () => {
    setError('');
    clearAuthError();
    const fbUser = await signInWithGoogle();
    if (!fbUser) return;
    if (onGoogleAuthSuccess) {
      onGoogleAuthSuccess();
    } else {
      onPreviewEnter('customer');
    }
  };

  const visibleError = error || googleAuthError || '';

  // Holding screen for Partner Applications awaiting Admin review
  if (pendingUser) {
    return (
      <div className="min-h-full avelon-canvas text-slate-900 dark:text-slate-100 flex items-center justify-center p-5">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={AVELON_SPRING}
          className="w-full max-w-md avelon-surface border p-7 text-center space-y-4 shadow-md"
        >
          <div className="w-14 h-14 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center mx-auto">
            <Clock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Partner Application Pending
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            Your application for{' '}
            <strong>{pendingUser.partnerDetails?.businessName}</strong> (
            {pendingUser.partnerDetails?.specialty}) is safely queued. For security,
            partner desk access unlocks only after Admin approval.
          </p>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-900/70 border avelon-border p-3.5 text-xs text-left space-y-1.5">
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">Account</span>
              <span className="font-mono break-all text-right">{pendingUser.email}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">City</span>
              <span className="text-right">{pendingUser.partnerDetails?.city}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">Status</span>
              <span className="font-semibold text-amber-700 dark:text-amber-400 text-right">
                Awaiting Admin Review
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setPendingUser(null);
              switchPortal('partner');
              switchPartnerMode('signin');
            }}
            className="w-full min-h-[44px] rounded-full bg-accent text-sm font-semibold cursor-pointer"
          >
            Back to Sign In
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-full avelon-canvas text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="w-full max-w-6xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBackToOnboarding}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors min-h-[40px] whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <img
            src="/pwa-192x192.png"
            alt="Avelon logo"
            className="w-8 h-8 rounded-[9px] shrink-0 shadow-sm object-cover"
          />
          <span className="font-display text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">
            Avelon
          </span>
        </button>
        <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 hidden sm:inline">
          Encrypted Citizen Portal
        </span>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-4 sm:py-8 flex items-center">
        <div
          className={`w-full grid gap-8 items-stretch ${
            isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
          }`}
        >
          {/* Left Visual Trust Panel (desktop only) */}
          {!isMobilePreview && (
            <div className="hidden lg:flex lg:col-span-5 relative overflow-hidden rounded-[26px] border avelon-border bg-[#420714] min-h-[560px]">
              <SafeImage
                src={ASSETS.heroCivic}
                alt="Avelon sovereign civic services architecture"
                fallbackTitle="Avelon Security Architecture"
                className="w-full h-full object-cover opacity-55"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#2a040d]/95 via-[#420714]/70 to-[#420714]/35" />
              <div className="absolute inset-x-8 bottom-8 text-white">
                <p className="text-xs font-medium tracking-wide text-[#f4c7ce] mb-2">
                  Protected by design · DPDP Ready
                </p>
                <h2 className="font-display text-3xl font-bold leading-tight text-balance">
                  Your citizen vault, synced safely to cloud storage with quick MPIN lock.
                </h2>
                <ul className="mt-5 space-y-2 text-xs text-white/85">
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#f4c7ce] shrink-0" />
                    Google Sign-In popup backed by persistent cloud database
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#f4c7ce] shrink-0" />
                    Role-isolated sessions &amp; brute-force cooldown
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#f4c7ce] shrink-0" />
                    Saved documents, profile &amp; applications survive updates
                  </li>
                </ul>
              </div>
            </div>
          )}

          {/* Right Auth Card */}
          <div
            className={`${
              isMobilePreview ? '' : 'lg:col-span-7'
            } flex items-center justify-center`}
          >
            <div className="w-full max-w-md avelon-surface border p-5 sm:p-8 shadow-sm">
              {/* Simplified 2-Option Switcher: Customer | Partner */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-full bg-slate-100 dark:bg-slate-800/80 mb-6">
                {(
                  [
                    { id: 'customer', label: 'Customer', icon: User },
                    { id: 'partner', label: 'Partner', icon: Briefcase },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = portal === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => switchPortal(item.id)}
                      className={`relative min-h-[40px] rounded-full text-xs sm:text-sm font-semibold whitespace-nowrap cursor-pointer transition-colors inline-flex items-center justify-center gap-1.5 ${
                        active
                          ? 'text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                      style={active ? { color: 'var(--avelon-accent-fg)' } : undefined}
                    >
                      {active && (
                        <motion.span
                          layoutId="auth-portal-pill"
                          transition={AVELON_SPRING}
                          className="absolute inset-0 rounded-full bg-accent shadow-xs"
                        />
                      )}
                      <Icon className="w-3.5 h-3.5 relative z-10 shrink-0" />
                      <span className="relative z-10">{item.label}</span>
                    </button>
                  );
                })}
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {portal === 'customer' && customerMode === 'signin' && (
                  <motion.form
                    key="customer-signin"
                    initial={{ opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 12 }}
                    transition={{ duration: 0.2, ease: AVELON_EASE }}
                    onSubmit={handleCustomerSignIn}
                    className="space-y-4"
                  >
                    <div>
                      <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
                        Customer Sign In
                      </h1>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Sign in with Google or your linked email &amp; password.
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={googleSigningIn || busy}
                      onClick={() => void handleGoogleSignIn()}
                      className="w-full min-h-[46px] rounded-full border-2 border-accent/25 bg-white dark:bg-slate-950 hover:border-accent text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center justify-center gap-2.5 cursor-pointer transition-colors disabled:opacity-60 shadow-xs"
                    >
                      <span className="w-5 h-5 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] font-bold inline-flex items-center justify-center text-accent">
                        G
                      </span>
                      {googleSigningIn
                        ? 'Opening account picker…'
                        : 'Continue with Google'}
                    </button>

                    <div className="relative flex items-center py-0.5">
                      <div className="flex-1 border-t avelon-border" />
                      <span className="px-3 text-[11px] text-slate-400">or with email</span>
                      <div className="flex-1 border-t avelon-border" />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Email Address
                      </label>
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full min-h-[44px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Password
                        </label>
                        <button
                          type="button"
                          onClick={handlePasswordReset}
                          disabled={busy}
                          className="text-[11px] font-medium text-accent hover:underline cursor-pointer disabled:opacity-50"
                        >
                          Forgot password?
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          type={showPw ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPw((s) => !s)}
                          aria-label={showPw ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    {lockSeconds > 0 && (
                      <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-3 text-xs text-rose-700 dark:text-rose-300 font-mono tabular-nums">
                        Brute-force protection active · Retry in {lockSeconds}s
                      </div>
                    )}

                    {resetNotice && (
                      <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400" role="status">
                        {resetNotice}
                      </p>
                    )}
                    {visibleError && lockSeconds <= 0 && (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-rose-600 dark:text-rose-400" role="alert">
                          {visibleError}
                        </p>
                        {deletionPendingCancel && (
                          <button
                            type="button"
                            disabled={busy || !email.trim() || !password}
                            onClick={() => void handleCancelPendingDeletion()}
                            className="min-h-[36px] px-4 rounded-full border border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-xs font-semibold text-amber-900 dark:text-amber-200 cursor-pointer disabled:opacity-50"
                          >
                            Cancel Deletion Request &amp; Sign In
                          </button>
                        )}
                      </div>
                    )}

                    <motion.button
                      type="submit"
                      disabled={busy || lockSeconds > 0}
                      whileTap={{ scale: 0.98 }}
                      className="w-full min-h-[46px] rounded-full bg-accent text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      {busy ? 'Verifying…' : 'Sign In'}
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>

                    <div className="flex flex-col items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowTokenReset((v) => !v)}
                        className="text-[11px] font-medium text-slate-500 hover:text-accent cursor-pointer"
                      >
                        {showTokenReset ? 'Hide reset token form' : 'Have a password reset token?'}
                      </button>
                      <button
                        type="button"
                        onClick={() => switchCustomerMode('register')}
                        className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                      >
                        New to Avelon? Register an account →
                      </button>
                    </div>

                    {showTokenReset && (
                      <div className="rounded-xl border avelon-border p-3 space-y-2 text-xs">
                        <input
                          type="text"
                          value={resetTokenInput}
                          onChange={(e) => setResetTokenInput(e.target.value)}
                          placeholder="Paste reset token"
                          className="w-full min-h-[38px] px-3 rounded-lg border avelon-border bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
                        />
                        <input
                          type="password"
                          value={resetNewPassword}
                          onChange={(e) => setResetNewPassword(e.target.value)}
                          placeholder="New password (min 8 characters)"
                          className="w-full min-h-[38px] px-3 rounded-lg border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={busy || resetTokenInput.trim().length < 20 || resetNewPassword.length < 8}
                          onClick={() => void handleConfirmTokenReset()}
                          className="w-full min-h-[36px] rounded-lg bg-accent text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          Update Password
                        </button>
                      </div>
                    )}
                  </motion.form>
                )}

                {portal === 'customer' && customerMode === 'register' && (
                  <motion.form
                    key="customer-register"
                    initial={{ opacity: 0, x: 12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -12 }}
                    transition={{ duration: 0.2, ease: AVELON_EASE }}
                    onSubmit={handleCustomerRegister}
                    className="space-y-3.5"
                  >
                    <div>
                      <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
                        Create Customer Account
                      </h1>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        You&apos;ll set a 4-digit MPIN right after creating your account.
                      </p>
                    </div>

                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full Name (as per ID)"
                      className="w-full min-h-[42px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Email address"
                        className="w-full min-h-[42px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                      />
                      <input
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="Mobile (optional)"
                        className="w-full min-h-[42px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                      />
                    </div>

                    <div>
                      <div className="relative">
                        <input
                          type={showPw ? 'text' : 'password'}
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Strong password (8+ chars, A-z, 0-9)"
                          className="w-full min-h-[42px] pl-3.5 pr-11 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPw((s) => !s)}
                          aria-label={showPw ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 cursor-pointer"
                        >
                          {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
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
                    </div>

                    <label className="flex items-start gap-2.5 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed cursor-pointer">
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                        className="mt-0.5 w-4 h-4 rounded shrink-0"
                      />
                      <span>
                        I consent to DPDP-compliant processing (policy <span className="font-mono">DPDP-2026.1</span>) for service fulfillment, masked document handling, and security audit logs.
                      </span>
                    </label>

                    {visibleError && (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400" role="alert">
                        {visibleError}
                      </p>
                    )}

                    <motion.button
                      type="submit"
                      disabled={busy}
                      whileTap={{ scale: 0.98 }}
                      className="w-full min-h-[46px] rounded-full bg-accent text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      {busy ? 'Creating…' : 'Create Account & Set MPIN'}
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>

                    <div className="relative flex items-center py-0.5">
                      <div className="flex-1 border-t avelon-border" />
                      <span className="px-3 text-[11px] text-slate-400">or instant cloud backup</span>
                      <div className="flex-1 border-t avelon-border" />
                    </div>

                    <button
                      type="button"
                      disabled={googleSigningIn || busy}
                      onClick={() => void handleGoogleSignIn()}
                      className="w-full min-h-[42px] rounded-full border avelon-border bg-white dark:bg-slate-950 hover:border-accent text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-60"
                    >
                      <span className="w-4 h-4 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] font-bold inline-flex items-center justify-center text-accent">
                        G
                      </span>
                      {googleSigningIn ? 'Opening account picker…' : 'Register with Google'}
                    </button>

                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => switchCustomerMode('signin')}
                        className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                      >
                        ← Already have an account? Sign In
                      </button>
                    </div>
                  </motion.form>
                )}

                {portal === 'partner' && partnerMode === 'signin' && (
                  <motion.form
                    key="partner-signin"
                    initial={{ opacity: 0, x: 12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -12 }}
                    transition={{ duration: 0.2, ease: AVELON_EASE }}
                    onSubmit={handlePartnerSignIn}
                    className="space-y-4"
                  >
                    <div>
                      <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <Briefcase className="w-5 h-5 text-accent shrink-0" />
                        Partner Sign In
                      </h1>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Approved CA, RTO, Cyber Cafe, and Loan agents access assigned cases here.
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Partner Email
                      </label>
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="partner@firm.com"
                        className="w-full min-h-[44px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Password
                      </label>
                      <div className="relative">
                        <input
                          type={showPw ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Enter partner password"
                          className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPw((s) => !s)}
                          aria-label={showPw ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 cursor-pointer"
                        >
                          {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    {lockSeconds > 0 && (
                      <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-3 text-xs text-rose-700 dark:text-rose-300 font-mono tabular-nums">
                        Brute-force protection active · Retry in {lockSeconds}s
                      </div>
                    )}

                    {visibleError && lockSeconds <= 0 && (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400" role="alert">
                        {visibleError}
                      </p>
                    )}

                    <motion.button
                      type="submit"
                      disabled={busy || lockSeconds > 0}
                      whileTap={{ scale: 0.98 }}
                      className="w-full min-h-[46px] rounded-full bg-accent text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      {busy ? 'Verifying…' : 'Open Partner Desk'}
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>

                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => switchPartnerMode('apply')}
                        className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                      >
                        Want to join as a Partner? Apply now →
                      </button>
                    </div>
                  </motion.form>
                )}

                {portal === 'partner' && partnerMode === 'apply' && (
                  <motion.form
                    key="partner-apply"
                    initial={{ opacity: 0, x: 12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -12 }}
                    transition={{ duration: 0.2, ease: AVELON_EASE }}
                    onSubmit={handlePartnerApply}
                    className="space-y-3"
                  >
                    <div>
                      <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <Briefcase className="w-5 h-5 text-accent shrink-0" />
                        Apply as Partner
                      </h1>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        CA, RTO, Cyber Cafe, and Loan agents require Admin verification before receiving requests.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Owner Full Name"
                        className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      />
                      <input
                        type="text"
                        required
                        value={businessName}
                        onChange={(e) => setBusinessName(e.target.value)}
                        placeholder="Firm / Center Name"
                        className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <select
                        value={specialty}
                        onChange={(e) =>
                          setSpecialty(e.target.value as PartnerDetails['specialty'])
                        }
                        className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      >
                        <option value="Cyber Cafe Agent">Cyber Cafe Agent</option>
                        <option value="CA Partner">CA Partner</option>
                        <option value="RTO Specialist">RTO Specialist</option>
                        <option value="Insurance & Loan Partner">Insurance &amp; Loan Partner</option>
                      </select>
                      <input
                        type="text"
                        required
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        placeholder="City"
                        className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                      />
                    </div>

                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Business email"
                      className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Strong password (8+ chars, A-z, 0-9)"
                      className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />

                    <label className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                        className="mt-0.5 w-3.5 h-3.5 rounded shrink-0"
                      />
                      <span>I agree to partner verification checks &amp; DPDP data safeguards.</span>
                    </label>

                    {visibleError && (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400" role="alert">
                        {visibleError}
                      </p>
                    )}

                    <motion.button
                      type="submit"
                      disabled={busy}
                      whileTap={{ scale: 0.98 }}
                      className="w-full min-h-[44px] rounded-full bg-accent text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {busy ? 'Submitting…' : 'Submit Partner Application'}
                      <ArrowRight className="w-4 h-4" />
                    </motion.button>

                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => switchPartnerMode('signin')}
                        className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                      >
                        ← Already an approved Partner? Sign In
                      </button>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {/* Footer note */}
              <div className="mt-6 pt-4 border-t avelon-border flex items-center justify-between gap-2 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                  <ShieldCheck className="w-3.5 h-3.5 text-accent shrink-0" />
                  <span className="truncate">Role-isolated cloud auth</span>
                </span>
                <button
                  type="button"
                  onClick={() => onPreviewEnter('customer')}
                  className="font-semibold text-accent hover:underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  Browse services →
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Immediate 4-Digit MPIN Setup Overlay after Registration */}
      {setupMpinUser && (
        <MpinLockOverlay
          open
          mode="setup"
          userName={setupMpinUser.fullName}
          userEmail={setupMpinUser.email}
          contained={isMobilePreview}
          onSetupComplete={(updated) => {
            setSetupMpinUser(null);
            if (updated) onAuthSuccess(updated);
          }}
        />
      )}
    </div>
  );
}
