import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Delete, KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { saveCloudMpin, verifyCloudMpin } from '../services/firestoreSync';
import { AuthUser } from '../types/avelon';
import { setupMpin, verifyMpin } from '../utils/authApi';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';

interface MpinLockOverlayProps {
  open: boolean;
  mode: 'unlock' | 'setup';
  verifyMode?: 'server' | 'cloud';
  userName: string;
  userEmail: string;
  hasExistingMpin?: boolean;
  onUnlocked?: (user?: AuthUser) => void;
  onSetupComplete?: (user?: AuthUser) => void;
  onUsePasswordFallback?: () => void;
  onClose?: () => void;
  contained?: boolean;
  lockReason?: 'idle' | 'reopen';
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function MpinLockOverlay({
  open,
  mode,
  verifyMode = 'server',
  userName,
  userEmail,
  hasExistingMpin = false,
  onUnlocked,
  onSetupComplete,
  onUsePasswordFallback,
  onClose,
  contained = false,
  lockReason = 'idle',
}: MpinLockOverlayProps) {
  const [stage, setStage] = useState<'current' | 'enter' | 'confirm'>(
    mode === 'setup' && hasExistingMpin ? 'current' : 'enter'
  );
  const [currentPin, setCurrentPin] = useState('');
  const [pin, setPin] = useState('');
  const [firstPin, setFirstPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shakeTick, setShakeTick] = useState(0);
  const [lockSeconds, setLockSeconds] = useState(0);

  useEffect(() => {
    if (open) {
      setStage(mode === 'setup' && hasExistingMpin ? 'current' : 'enter');
      setCurrentPin('');
      setPin('');
      setFirstPin('');
      setError('');
      setBusy(false);
    }
  }, [open, mode, hasExistingMpin]);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const t = window.setInterval(() => {
      setLockSeconds((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockSeconds]);

  const triggerShake = (msg: string) => {
    setError(msg);
    setShakeTick((n) => n + 1);
    setPin('');
  };

  const handleCompletePin = async (entered: string) => {
    if (mode === 'unlock') {
      setBusy(true);
      setError('');
      if (verifyMode === 'cloud') {
        try {
          const res = await verifyCloudMpin(entered);
          setBusy(false);
          if (!res.ok) {
            if (res.retryAfterSeconds) {
              setLockSeconds(res.retryAfterSeconds);
            }
            if (res.forceLogout) {
              triggerShake(res.error);
              window.setTimeout(() => {
                onUsePasswordFallback?.();
              }, 900);
              return;
            }
            triggerShake(res.error);
            return;
          }
          onUnlocked?.();
        } catch {
          setBusy(false);
          triggerShake('Could not verify your MPIN right now. Please try again.');
        }
        return;
      }

      const res = await verifyMpin(entered);
      setBusy(false);
      if (!res.ok) {
        if (res.err.retryAfterSeconds) {
          setLockSeconds(res.err.retryAfterSeconds);
        }
        const isDeadSession =
          res.err.status === 401 && /session|token|account no longer/i.test(res.err.error || '');
        if (res.err.forceLogout || isDeadSession) {
          triggerShake(res.err.error);
          window.setTimeout(() => {
            onUsePasswordFallback?.();
          }, 900);
          return;
        }
        triggerShake(res.err.error);
        return;
      }
      onUnlocked?.(res.data.user);
      return;
    }

    // SETUP MODE
    if (stage === 'current') {
      setCurrentPin(entered);
      setPin('');
      setError('');
      setStage('enter');
      return;
    }
    if (stage === 'enter') {
      setFirstPin(entered);
      setPin('');
      setError('');
      setStage('confirm');
      return;
    }
    if (entered !== firstPin) {
      triggerShake('PINs do not match. Re-enter your new MPIN.');
      setFirstPin('');
      setStage('enter');
      return;
    }

    setBusy(true);
    setError('');
    if (verifyMode === 'cloud') {
      try {
        const res = await saveCloudMpin(entered, hasExistingMpin ? currentPin : undefined);
        setBusy(false);
        if (!res.ok) {
          if (hasExistingMpin && res.status === 401) {
            setStage('current');
            setCurrentPin('');
          } else {
            setStage('enter');
          }
          setFirstPin('');
          triggerShake(res.error);
          return;
        }
        onSetupComplete?.();
      } catch {
        setBusy(false);
        setStage('enter');
        setFirstPin('');
        triggerShake('Could not save your MPIN right now. Please check your connection and try again.');
      }
      return;
    }

    const res = await setupMpin({
      mpin: entered,
      currentMpin: hasExistingMpin ? currentPin : undefined,
    });
    setBusy(false);
    if (!res.ok) {
      if (hasExistingMpin && res.err.status === 401) {
        setStage('current');
        setCurrentPin('');
      } else {
        setStage('enter');
      }
      setFirstPin('');
      triggerShake(res.err.error);
      return;
    }
    onSetupComplete?.(res.data.user);
  };

  const pressDigit = (d: string) => {
    if (busy || lockSeconds > 0 || pin.length >= 4) return;
    setError('');
    const next = pin + d;
    setPin(next);
    if (next.length === 4) {
      window.setTimeout(() => {
        void handleCompletePin(next);
      }, 140);
    }
  };

  const pressBackspace = () => {
    if (busy) return;
    setError('');
    setPin((p) => p.slice(0, -1));
  };

  const initials = userName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('') || 'A';

  const heading =
    mode === 'unlock'
      ? `Welcome back, ${userName.split(' ')[0] || 'Citizen'}`
      : stage === 'current'
        ? 'Verify Current MPIN'
        : stage === 'enter'
          ? hasExistingMpin
            ? 'Set New 4-Digit MPIN'
            : 'Create Your 4-Digit MPIN'
          : 'Confirm Your 4-Digit MPIN';

  const subtitle =
    mode === 'unlock'
      ? lockReason === 'reopen'
        ? 'Your session is saved. Enter your 4-digit MPIN to unlock Avelon.'
        : 'Avelon auto-locked for your safety. Enter your 4-digit MPIN to continue.'
      : stage === 'current'
        ? 'Confirm your existing MPIN before changing it.'
        : stage === 'enter'
          ? 'Use this PIN for quick unlock whenever you reopen Avelon.'
          : 'Re-enter the same 4 digits to lock it in.';

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.24, ease: AVELON_EASE }}
          role="dialog"
          aria-modal="true"
          aria-label={mode === 'unlock' ? 'Avelon MPIN Unlock Screen' : 'MPIN Setup'}
          className={`${
            contained ? 'absolute inset-0 rounded-[26px]' : 'fixed inset-0'
          } z-[60] backdrop-blur-xl bg-[#faf6f5]/92 dark:bg-[#120b0d]/92 flex items-center justify-center p-5`}
        >
          <motion.div
            initial={{ scale: 0.94, y: 14, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: 0.96, y: 10, opacity: 0 }}
            transition={AVELON_SPRING}
            className="relative w-full max-w-[340px] avelon-surface border shadow-2xl p-6 text-center"
          >
            {onClose && mode === 'setup' && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close MPIN setup"
                className="absolute right-4 top-4 w-9 h-9 rounded-full border avelon-border inline-flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            {/* Sovereign Emblem / Initials */}
            <div className="w-14 h-14 rounded-2xl bg-accent mx-auto flex items-center justify-center font-display text-lg font-extrabold shadow-md">
              {mode === 'unlock' ? initials : <KeyRound className="w-6 h-6" />}
            </div>

            <h2 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
              {heading}
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              {subtitle}
            </p>
            {mode === 'unlock' && (
              <p className="mt-1 font-mono text-[11px] text-slate-400 truncate">
                {userEmail}
              </p>
            )}

            {/* 4-Dot Tactile Indicator with Shake Feedback */}
            <motion.div
              key={shakeTick}
              animate={shakeTick > 0 ? { x: [0, -10, 10, -7, 7, -3, 0] } : { x: 0 }}
              transition={{ duration: 0.36 }}
              className="mt-6 flex items-center justify-center gap-4"
            >
              {[0, 1, 2, 3].map((idx) => {
                const filled = idx < pin.length;
                return (
                  <motion.span
                    key={idx}
                    animate={{
                      scale: filled ? 1.18 : 1,
                    }}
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

            {/* Status / Error Message */}
            <div className="min-h-[34px] mt-3 flex items-center justify-center">
              {lockSeconds > 0 ? (
                <p className="text-xs font-mono font-semibold text-rose-600 dark:text-rose-400 tabular-nums">
                  Locked · Retry in {lockSeconds}s
                </p>
              ) : error ? (
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400" role="alert">
                  {error}
                </p>
              ) : busy ? (
                <p className="text-xs text-slate-500">Verifying securely...</p>
              ) : (
                <p className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-accent" />
                  {verifyMode === 'cloud'
                    ? 'Cloud-synced salted PBKDF2 hash'
                    : 'Server-verified salted hash'}
                </p>
              )}
            </div>

            {/* Numeric Keypad */}
            <div className="mt-3 grid grid-cols-3 gap-2.5">
              {DIGITS.map((digit) => (
                <motion.button
                  key={digit}
                  type="button"
                  disabled={busy || lockSeconds > 0}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => pressDigit(digit)}
                  className="min-h-[54px] rounded-2xl border avelon-border bg-slate-50/70 dark:bg-slate-900/60 hover:border-accent hover:bg-accent-soft font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums cursor-pointer disabled:opacity-40 transition-colors"
                >
                  {digit}
                </motion.button>
              ))}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPin('');
                  setError('');
                }}
                className="min-h-[54px] rounded-2xl text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                Clear
              </button>
              <motion.button
                type="button"
                disabled={busy || lockSeconds > 0}
                whileTap={{ scale: 0.9 }}
                onClick={() => pressDigit('0')}
                className="min-h-[54px] rounded-2xl border avelon-border bg-slate-50/70 dark:bg-slate-900/60 hover:border-accent hover:bg-accent-soft font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums cursor-pointer disabled:opacity-40 transition-colors"
              >
                0
              </motion.button>
              <motion.button
                type="button"
                aria-label="Backspace"
                disabled={busy}
                whileTap={{ scale: 0.9 }}
                onClick={pressBackspace}
                className="min-h-[54px] rounded-2xl inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-accent cursor-pointer"
              >
                <Delete className="w-5 h-5" />
              </motion.button>
            </div>

            {mode === 'unlock' && onUsePasswordFallback && (
              <button
                type="button"
                onClick={onUsePasswordFallback}
                className="mt-5 text-xs font-semibold text-accent hover:underline inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                Sign out &amp; use password instead
              </button>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
