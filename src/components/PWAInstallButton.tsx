import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { AVELON_EASE } from './motion/AvelonMotion';

interface PWAInstallButtonProps {
  /** 'onboarding' renders a crisp bordered full-height button matching onboarding controls. 'compact' fits headers and settings. */
  variant?: 'onboarding' | 'compact' | 'banner';
  /** Keep visible with honest install instructions when browser prompt isn't available yet (e.g. inside preview iframe or desktop Safari/Firefox). */
  alwaysShow?: boolean;
  label?: string;
  className?: string;
}

export function PWAInstallButton({
  variant = 'onboarding',
  alwaysShow = false,
  label = 'Install App',
  className = '',
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isInIframe, install } =
    usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  if (isInstalled) {
    if (variant === 'banner') {
      return (
        <div
          className={`flex items-center gap-2.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 ${className}`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Avelon is installed on this device.</span>
        </div>
      );
    }
    return null;
  }

  // Only suppress when neither native prompt nor iOS nor alwaysShow is active
  if (!isInstallable && !isIOS && !alwaysShow) {
    return null;
  }

  const handleClick = async () => {
    setStatusMessage('');
    if (isInstallable) {
      setInstalling(true);
      try {
        const result = await install();
        if (result === 'accepted') {
          setStatusMessage('Installed!');
        } else if (result === 'unavailable') {
          setShowGuide(true);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }
    setShowGuide(true);
  };

  const buttonClasses =
    variant === 'compact'
      ? 'min-h-[38px] px-3.5 rounded-xl border avelon-border avelon-surface text-slate-900 dark:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:border-accent hover:text-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer'
      : variant === 'banner'
        ? 'w-full max-w-full min-w-0 overflow-hidden min-h-[52px] px-3.5 py-2.5 rounded-xl border border-accent-soft bg-accent-soft text-accent text-sm font-semibold flex items-center justify-between gap-3 hover:border-accent transition-colors cursor-pointer'
        : 'min-h-[48px] px-4 sm:px-5 rounded-xl border border-accent-soft avelon-surface text-accent text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-accent-soft transition-colors whitespace-nowrap shrink-0 cursor-pointer';

  return (
    <>
      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        onClick={handleClick}
        disabled={installing}
        aria-label="Install Avelon app"
        className={`${buttonClasses} ${className}`}
      >
        {variant === 'banner' ? (
          <>
            <span className="inline-flex items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
              <span className="w-9 h-9 rounded-lg bg-accent inline-flex items-center justify-center shrink-0">
                <Download className="w-4 h-4" strokeWidth={2} />
              </span>
              <span className="flex-1 text-left min-w-0 overflow-hidden">
                <span className="block text-sm font-semibold leading-tight text-slate-900 dark:text-white truncate">
                  {statusMessage || label}
                </span>
                <span className="block text-[11px] font-normal text-slate-600 dark:text-slate-400 leading-snug truncate">
                  {isInstallable
                    ? 'Add to home screen for full-screen access'
                    : isIOS
                      ? 'Add Avelon to iPhone or iPad home screen'
                      : 'Install on Android, iOS, or desktop'}
                </span>
              </span>
            </span>
            <span className="px-2.5 py-1 rounded-lg avelon-surface border border-accent-soft text-xs font-semibold text-accent whitespace-nowrap shrink-0">
              {installing ? 'Opening...' : isInstallable ? 'Install' : 'How'}
            </span>
          </>
        ) : (
          <>
            <Download className="w-4 h-4 shrink-0" strokeWidth={2} />
            <span>{installing ? 'Installing...' : statusMessage || label}</span>
          </>
        )}
      </motion.button>

      <AnimatePresence>
        {showGuide && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
            onClick={() => setShowGuide(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.25, ease: AVELON_EASE }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="pwa-guide-title"
              className="w-full max-w-sm rounded-2xl border avelon-border avelon-surface p-6 shadow-2xl text-slate-900 dark:text-slate-100"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <img
                    src="/pwa-192x192.png"
                    alt="Avelon app icon"
                    className="w-11 h-11 rounded-xl shadow-sm shrink-0"
                  />
                  <div>
                    <h3
                      id="pwa-guide-title"
                      className="font-display text-base font-bold leading-snug"
                    >
                      Install Avelon App
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Fast, full-screen, offline-ready
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install instructions"
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isIOS ? (
                <ol className="mt-5 space-y-3 text-sm text-slate-700 dark:text-slate-300">
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Tap the{' '}
                      <strong className="inline-flex items-center gap-1 font-semibold">
                        Share <Share className="w-3.5 h-3.5" />
                      </strong>{' '}
                      button in Safari&apos;s toolbar.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Scroll down and tap{' '}
                      <strong className="font-semibold">Add to Home Screen</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Tap <strong className="font-semibold">Add</strong> to launch
                      Avelon like a native app.
                    </span>
                  </li>
                </ol>
              ) : (
                <div className="mt-5 space-y-3 text-sm text-slate-700 dark:text-slate-300">
                  {isInIframe && (
                    <p className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                      Embedded previews pause the browser&apos;s one-tap install dialog.
                      Open Avelon directly in Chrome, Edge, or your mobile browser to
                      trigger automatic installation.
                    </p>
                  )}
                  <ol className="space-y-2.5">
                    <li className="flex items-start gap-3">
                      <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span>
                        Open your browser menu{' '}
                        <strong className="font-semibold">(⋮ or address bar icon)</strong>.
                      </span>
                    </li>
                    <li className="flex items-start gap-3">
                      <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Choose{' '}
                        <strong className="font-semibold">
                          Install Avelon / Add to Home screen
                        </strong>
                        .
                      </span>
                    </li>
                    <li className="flex items-start gap-3">
                      <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                        3
                      </span>
                      <span className="inline-flex items-center gap-1.5 flex-wrap">
                        Confirm to add the Avelon icon to your device
                        <Smartphone className="w-3.5 h-3.5 text-accent inline" />
                      </span>
                    </li>
                  </ol>
                </div>
              )}

              <div className="mt-6 flex items-center gap-2.5">
                {isInIframe && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(window.location.href).catch(() => {});
                      setCopiedLink(true);
                      window.setTimeout(() => setCopiedLink(false), 2500);
                    }}
                    className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    {copiedLink ? 'URL Copied' : 'Copy App Link'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="flex-1 min-h-[42px] px-4 rounded-xl bg-accent text-white text-sm font-semibold hover:opacity-95 transition-opacity cursor-pointer"
                >
                  Done
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
