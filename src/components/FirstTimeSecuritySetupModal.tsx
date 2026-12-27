import { FormEvent, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Delete,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useFirebase } from '../context/FirebaseProvider';
import { saveCloudMpin } from '../services/firestoreSync';
import { evaluatePasswordStrength } from '../utils/authApi';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';

interface FirstTimeSecuritySetupModalProps {
  open: boolean;
  mode: 'onboarding' | 'password-only';
  initialHasPassword: boolean;
  initialHasMpin: boolean;
  userName: string;
  userEmail: string;
  avatarUrl?: string;
  contained?: boolean;
  onComplete: (result: { hasPassword: boolean; hasMpin: boolean; skippedPassword?: boolean }) => void;
  onClose?: () => void;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function FirstTimeSecuritySetupModal({
  open,
  mode,
  initialHasPassword,
  initialHasMpin,
  userName,
  userEmail,
  avatarUrl,
  contained = false,
  onComplete,
  onClose,
}: FirstTimeSecuritySetupModalProps) {
  const { linkPasswordToGoogleUser } = useFirebase();

  const [step, setStep] = useState<'password' | 'mpin'>(
    mode === 'password-only' || !initialHasPassword ? 'password' : 'mpin'
  );
  const [hasPasswordDone, setHasPasswordDone] = useState(initialHasPassword);
  const [hasMpinDone, setHasMpinDone] = useState(initialHasMpin);
  const [skippedPassword, setSkippedPassword] = useState(false);

  // Step 1: Password state
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState('');
  const [providerDisabledNote, setProviderDisabledNote] = useState(false);

  // Step 2: MPIN state
  const [mpinStage, setMpinStage] = useState<'enter' | 'confirm'>('enter');
  const [pin, setPin] = useState('');
  const [firstPin, setFirstPin] = useState('');
  const [mpinBusy, setMpinBusy] = useState(false);
  const [mpinError, setMpinError] = useState('');
  const [shakeTick, setShakeTick] = useState(0);

  const strength = evaluatePasswordStrength(password);

  useEffect(() => {
    if (!open) return;
    setHasPasswordDone(initialHasPassword);
    setHasMpinDone(initialHasMpin);
    setSkippedPassword(false);
    setStep(mode === 'password-only' || !initialHasPassword ? 'password' : 'mpin');
    setPassword('');
    setConfirmPassword('');
    setShowPw(false);
    setPwError('');
    setProviderDisabledNote(false);
    setMpinStage('enter');
    setPin('');
    setFirstPin('');
    setMpinError('');
  }, [open, mode, initialHasPassword, initialHasMpin]);

  const initials =
    userName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase())
      .join('') || 'A';

  const handleLinkPassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwError('');
    setProviderDisabledNote(false);

    if (password.length < 8) {
      setPwError('Password must be at least 8 characters with letters and numbers.');
      return;
    }
    if (password !== confirmPassword) {
      setPwError('Passwords do not match. Please re-enter the same password.');
      return;
    }

    setPwBusy(true);
    const res = await linkPasswordToGoogleUser(password);
    setPwBusy(false);

    if (!res.ok) {
      if (res.code === 'auth/operation-not-allowed') {
        setProviderDisabledNote(true);
      }
      setPwError(res.error);
      return;
    }

    setHasPasswordDone(true);
    setPassword('');
    setConfirmPassword('');

    if (mode === 'password-only' || hasMpinDone) {
      onComplete({ hasPassword: true, hasMpin: hasMpinDone });
      return;
    }
    setStep('mpin');
  };

  const handleSkipPassword = () => {
    setSkippedPassword(true);
    if (mode === 'password-only' || hasMpinDone) {
      onComplete({ hasPassword: hasPasswordDone, hasMpin: hasMpinDone, skippedPassword: true });
      return;
    }
    setStep('mpin');
  };

  const triggerMpinShake = (msg: string) => {
    setMpinError(msg);
    setShakeTick((n) => n + 1);
    setPin('');
  };

  const handleMpinComplete = async (entered: string) => {
    if (mpinStage === 'enter') {
      setFirstPin(entered);
      setPin('');
      setMpinError('');
      setMpinStage('confirm');
      return;
    }
    if (entered !== firstPin) {
      setFirstPin('');
      setMpinStage('enter');
      triggerMpinShake('PINs do not match. Re-enter your new 4-digit MPIN.');
      return;
    }

    setMpinBusy(true);
    setMpinError('');
    try {
      const res = await saveCloudMpin(entered);
      setMpinBusy(false);
      if (!res.ok) {
        setFirstPin('');
        setMpinStage('enter');
        triggerMpinShake(res.error);
        return;
      }
    } catch {
      setMpinBusy(false);
      setFirstPin('');
      setMpinStage('enter');
      triggerMpinShake('Could not save your MPIN right now. Please check your connection and try again.');
      return;
    }

    setHasMpinDone(true);
    onComplete({
      hasPassword: hasPasswordDone,
      hasMpin: true,
      skippedPassword,
    });
  };

  const pressDigit = (d: string) => {
    if (mpinBusy || pin.length >= 4) return;
    setMpinError('');
    const next = pin + d;
    setPin(next);
    if (next.length === 4) {
      window.setTimeout(() => {
        void handleMpinComplete(next);
      }, 130);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: AVELON_EASE }}
          role="dialog"
          aria-modal="true"
          aria-label="Complete Account Security Setup"
          className={`${
            contained ? 'absolute inset-0 rounded-[26px]' : 'fixed inset-0'
          } z-[70] backdrop-blur-xl bg-[#faf6f5]/94 dark:bg-[#120b0d]/94 flex items-center justify-center p-4 overflow-y-auto`}
        >
          <motion.div
            initial={{ scale: 0.95, y: 14, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: 0.96, y: 10, opacity: 0 }}
            transition={AVELON_SPRING}
            className="relative w-full max-w-md avelon-surface border shadow-2xl p-5 sm:p-7 space-y-5 my-auto"
          >
            {mode === 'password-only' && onClose && (
              <button
                type="button"
                aria-label="Close password setup"
                onClick={onClose}
                className="absolute right-4 top-4 w-9 h-9 rounded-full border avelon-border inline-flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            {/* User Identity Strip */}
            <div className="flex items-center gap-3 pr-8">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={userName}
                  referrerPolicy="no-referrer"
                  className="w-11 h-11 rounded-2xl object-cover border avelon-border shrink-0"
                />
              ) : (
                <div className="w-11 h-11 rounded-2xl bg-accent flex items-center justify-center font-display text-sm font-extrabold shrink-0">
                  {initials}
                </div>
              )}
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                  {userName || 'Citizen'}
                </p>
                <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {userEmail}
                </p>
              </div>
            </div>

            {/* 2-Step Progress Pills (only in onboarding mode) */}
            {mode === 'onboarding' && (
              <div className="grid grid-cols-2 gap-2 text-[11px] font-semibold">
                <div
                  className={`rounded-xl px-3 py-2 border flex items-center gap-2 ${
                    step === 'password'
                      ? 'border-accent bg-accent-soft text-accent'
                      : hasPasswordDone
                        ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                        : 'avelon-border text-slate-500'
                  }`}
                >
                  {hasPasswordDone ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">1. Set Password</span>
                </div>
                <div
                  className={`rounded-xl px-3 py-2 border flex items-center gap-2 ${
                    step === 'mpin'
                      ? 'border-accent bg-accent-soft text-accent'
                      : hasMpinDone
                        ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                        : 'avelon-border text-slate-500'
                  }`}
                >
                  {hasMpinDone ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">2. Set MPIN</span>
                </div>
              </div>
            )}

            <AnimatePresence mode="wait" initial={false}>
              {step === 'password' ? (
                <motion.form
                  key="setup-password"
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 12 }}
                  transition={{ duration: 0.2, ease: AVELON_EASE }}
                  onSubmit={handleLinkPassword}
                  className="space-y-3.5"
                >
                  <div>
                    <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                      {mode === 'password-only'
                        ? 'Set Your Account Password'
                        : 'Create a Login Password'}
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      Link a password to your Google email so you can sign in with{' '}
                      <strong>either Google or Email &amp; Password</strong> anytime.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        type={showPw ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="At least 8 characters (A-z, 0-9)"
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
                    <div className="mt-2 flex items-center gap-2">
                      <div className="flex-1 grid grid-cols-4 gap-1 h-1.5">
                        {[1, 2, 3, 4].map((idx) => (
                          <span
                            key={idx}
                            className={`rounded-full transition-colors ${
                              strength.score >= idx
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

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Confirm Password
                    </label>
                    <input
                      type={showPw ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter your password"
                      className="w-full min-h-[44px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-accent"
                    />
                  </div>

                  {pwError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <p>{pwError}</p>
                        {providerDisabledNote && (
                          <p className="mt-1 text-[11px] text-rose-600/90 dark:text-rose-300/90">
                            You can skip for now to finish setting your 4-digit MPIN, and link your password once Email/Password is enabled in Firebase Console.
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  <motion.button
                    type="submit"
                    disabled={pwBusy}
                    whileTap={{ scale: 0.98 }}
                    className="w-full min-h-[46px] rounded-full bg-accent text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {pwBusy ? 'Saving password…' : mode === 'password-only' ? 'Link Password' : 'Save Password & Continue'}
                    <ArrowRight className="w-4 h-4" />
                  </motion.button>

                  {mode === 'onboarding' && (
                    <div className="text-center">
                      <button
                        type="button"
                        onClick={handleSkipPassword}
                        className="text-xs font-medium text-slate-500 hover:text-accent cursor-pointer"
                      >
                        {providerDisabledNote
                          ? 'Continue to 4-Digit MPIN Setup →'
                          : 'Skip password for now & set MPIN'}
                      </button>
                    </div>
                  )}
                </motion.form>
              ) : (
                <motion.div
                  key="setup-mpin"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.2, ease: AVELON_EASE }}
                  className="text-center"
                >
                  <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    {mpinStage === 'enter'
                      ? 'Create Your 4-Digit MPIN'
                      : 'Confirm Your 4-Digit MPIN'}
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {mpinStage === 'enter'
                      ? 'Unlock Avelon quickly whenever you reopen the app — saved securely to your cloud account.'
                      : 'Re-enter the same 4 digits to lock it in.'}
                  </p>

                  <motion.div
                    key={shakeTick}
                    animate={shakeTick > 0 ? { x: [0, -10, 10, -7, 7, -3, 0] } : { x: 0 }}
                    transition={{ duration: 0.36 }}
                    className="mt-5 flex items-center justify-center gap-4"
                  >
                    {[0, 1, 2, 3].map((idx) => {
                      const filled = idx < pin.length;
                      return (
                        <motion.span
                          key={idx}
                          animate={{ scale: filled ? 1.18 : 1 }}
                          transition={AVELON_SPRING}
                          className={`w-4 h-4 rounded-full border-2 transition-colors ${
                            filled
                              ? 'bg-accent border-accent'
                              : 'border-slate-300 dark:border-slate-600 bg-transparent'
                          }`}
                        />
                      );
                    })}
                  </motion.div>

                  <div className="min-h-[30px] mt-2.5 flex items-center justify-center">
                    {mpinError ? (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400" role="alert">
                        {mpinError}
                      </p>
                    ) : mpinBusy ? (
                      <p className="text-xs text-slate-500">Encrypting &amp; saving to cloud…</p>
                    ) : (
                      <p className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-accent" />
                        Salted PBKDF2-SHA256 hash · Owner-only
                      </p>
                    )}
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2.5">
                    {DIGITS.map((digit) => (
                      <motion.button
                        key={digit}
                        type="button"
                        disabled={mpinBusy}
                        whileTap={{ scale: 0.9 }}
                        onClick={() => pressDigit(digit)}
                        className="min-h-[52px] rounded-2xl border avelon-border bg-slate-50/70 dark:bg-slate-900/60 hover:border-accent hover:bg-accent-soft font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums cursor-pointer disabled:opacity-40 transition-colors"
                      >
                        {digit}
                      </motion.button>
                    ))}
                    <button
                      type="button"
                      disabled={mpinBusy}
                      onClick={() => {
                        setPin('');
                        setMpinError('');
                      }}
                      className="min-h-[52px] rounded-2xl text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      Clear
                    </button>
                    <motion.button
                      type="button"
                      disabled={mpinBusy}
                      whileTap={{ scale: 0.9 }}
                      onClick={() => pressDigit('0')}
                      className="min-h-[52px] rounded-2xl border avelon-border bg-slate-50/70 dark:bg-slate-900/60 hover:border-accent hover:bg-accent-soft font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums cursor-pointer disabled:opacity-40 transition-colors"
                    >
                      0
                    </motion.button>
                    <motion.button
                      type="button"
                      aria-label="Backspace"
                      disabled={mpinBusy}
                      whileTap={{ scale: 0.9 }}
                      onClick={() => {
                        if (!mpinBusy) {
                          setMpinError('');
                          setPin((p) => p.slice(0, -1));
                        }
                      }}
                      className="min-h-[52px] rounded-2xl inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-accent cursor-pointer"
                    >
                      <Delete className="w-5 h-5" />
                    </motion.button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
