import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { MotionPreset } from '../../types/avelon';

export const AVELON_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const AVELON_SPRING = {
  type: 'spring' as const,
  stiffness: 430,
  damping: 32,
  mass: 0.85,
};

export const AVELON_SOFT_SPRING = {
  type: 'spring' as const,
  stiffness: 290,
  damping: 26,
  mass: 0.9,
};

export function getMotionFactor(preset: MotionPreset): number {
  if (preset === 'reduced') return 0;
  if (preset === 'smooth') return 1.35;
  return 1;
}

interface AvelonSplashProps {
  onComplete: () => void;
  contained?: boolean;
}

/**
 * Sovereign Seal Crest Splash Screen
 * Choreographed SVG seal ring draw + concentric ripples + monogram lift + wordmark reveal.
 */
export function AvelonSplash({ onComplete, contained = false }: AvelonSplashProps) {
  useEffect(() => {
    const timer = window.setTimeout(onComplete, 1650);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  return (
    <motion.div
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.04, filter: 'blur(4px)' }}
      transition={{ duration: 0.42, ease: AVELON_EASE }}
      onClick={onComplete}
      role="status"
      aria-label="Loading Avelon"
      className={`${
        contained ? 'absolute inset-0 rounded-[26px]' : 'fixed inset-0'
      } z-[70] avelon-canvas flex flex-col items-center justify-center overflow-hidden cursor-pointer select-none`}
    >
      {/* Subtle Ambient Concentric Seal Ripples */}
      <div className="relative flex items-center justify-center">
        {[0, 1].map((idx) => (
          <motion.span
            key={idx}
            initial={{ scale: 0.55, opacity: 0.45 }}
            animate={{ scale: 2.35, opacity: 0 }}
            transition={{
              duration: 1.55,
              delay: idx * 0.34,
              ease: [0.16, 1, 0.3, 1],
              repeat: Infinity,
              repeatDelay: 0.15,
            }}
            className="pointer-events-none absolute w-24 h-24 rounded-full border border-accent/35"
          />
        ))}

        {/* Radial Soft Spotlight behind Crest */}
        <motion.div
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.7, ease: AVELON_EASE }}
          className="absolute w-44 h-44 rounded-full avelon-crest-glow pointer-events-none"
        />

        {/* Animated SVG Sovereign Ring Drawing */}
        <svg
          width="124"
          height="124"
          viewBox="0 0 124 124"
          className="relative z-10 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx="62"
            cy="62"
            r="54"
            fill="none"
            stroke="var(--avelon-border)"
            strokeWidth="1.5"
          />
          <motion.circle
            cx="62"
            cy="62"
            r="54"
            fill="none"
            stroke="var(--avelon-accent)"
            strokeWidth="2.5"
            strokeLinecap="round"
            initial={{ pathLength: 0, opacity: 0.5 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 1.05, ease: AVELON_EASE }}
          />
        </svg>

        {/* Official Avelon App Icon Badge */}
        <motion.div
          initial={{ scale: 0.5, opacity: 0, rotate: -8 }}
          animate={{ scale: 1, opacity: 1, rotate: 0 }}
          transition={{ ...AVELON_SPRING, delay: 0.1 }}
          className="absolute z-20 w-[76px] h-[76px] rounded-[20px] shadow-xl flex items-center justify-center overflow-hidden"
        >
          <img
            src="/pwa-512x512.png"
            alt="Avelon app icon"
            className="w-full h-full object-cover"
          />
          {/* Passing specular glint */}
          <motion.span
            initial={{ x: '-140%', skewX: -20 }}
            animate={{ x: '220%', skewX: -20 }}
            transition={{ duration: 0.75, delay: 0.52, ease: AVELON_EASE }}
            className="pointer-events-none absolute inset-y-0 w-7 bg-white/35 blur-[2px]"
          />
        </motion.div>
      </div>

      {/* Wordmark Reveal */}
      <div className="mt-7 overflow-hidden">
        <motion.h1
          initial={{ y: '100%', opacity: 0 }}
          animate={{ y: '0%', opacity: 1 }}
          transition={{ duration: 0.55, delay: 0.28, ease: AVELON_EASE }}
          className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white"
        >
          Avelon
        </motion.h1>
      </div>

      <motion.p
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.46, ease: AVELON_EASE }}
        className="mt-1.5 text-xs font-medium tracking-[0.16em] uppercase text-slate-500 dark:text-slate-400"
      >
        Citizen Super-App
      </motion.p>

      {/* Precision Progress Rail */}
      <div className="mt-8 w-44 h-[3px] rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
        <motion.div
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: 1.38, delay: 0.12, ease: [0.32, 0, 0.2, 1] }}
          className="h-full w-full origin-left rounded-full bg-accent"
        />
      </div>
    </motion.div>
  );
}

/**
 * Slim travelling ribbon beneath top header triggered whenever the route changes.
 */
export function RoutePulseBar({ pulseKey }: { pulseKey: string }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden">
      <motion.div
        key={pulseKey}
        initial={{ x: '-100%', opacity: 0.9 }}
        animate={{ x: '100%', opacity: [0.95, 1, 0] }}
        transition={{ duration: 0.55, ease: AVELON_EASE }}
        className="h-full w-2/3 rounded-full"
        style={{
          background:
            'linear-gradient(90deg, transparent 0%, var(--avelon-accent) 50%, transparent 100%)',
        }}
      />
    </div>
  );
}

/**
 * Bespoke Bharat Express Shimmer Skeleton Loader
 * Mirrors the exact geometry of the Home / Services screen so transitions feel zero-jank.
 */
export function AvelonShimmerLoader({ label = 'Preparing workspace...' }: { label?: string }) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22 }}
      className="space-y-6 pb-10"
      aria-busy="true"
      aria-label={label}
    >
      {/* Greeting + Search skeleton */}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-2 flex-1">
            <div className="h-3 w-24 rounded-full avelon-shimmer" />
            <div className="h-7 w-56 max-w-full rounded-xl avelon-shimmer" />
          </div>
          <div className="h-9 w-24 rounded-full avelon-shimmer shrink-0" />
        </div>
        <div className="h-[54px] w-full rounded-full avelon-shimmer" />
      </div>

      {/* 4x2 Quick Launcher Card skeleton */}
      <div className="avelon-surface border p-5 sm:p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div className="h-4 w-32 rounded-lg avelon-shimmer" />
          <div className="h-3 w-20 rounded-lg avelon-shimmer" />
        </div>
        <div className="grid grid-cols-4 gap-3 sm:gap-5">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="flex flex-col items-center gap-2.5">
              <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl avelon-shimmer" />
              <div className="h-2.5 w-12 rounded-full avelon-shimmer" />
            </div>
          ))}
        </div>
      </div>

      {/* Banner skeleton */}
      <div className="h-24 w-full rounded-3xl avelon-shimmer" />

      {/* Category row skeleton */}
      <div className="space-y-3">
        <div className="h-4 w-36 rounded-lg avelon-shimmer" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="h-18 rounded-2xl avelon-shimmer" />
          ))}
        </div>
      </div>
    </motion.div>
  );
}

/**
 * Prestigious Animated Civic Seal Confirmation Checkmark
 */
export function AvelonSealCheck() {
  return (
    <div className="relative w-20 h-20 mx-auto flex items-center justify-center">
      {/* Subtle outward confirmation rings */}
      {[0, 1].map((idx) => (
        <motion.span
          key={idx}
          initial={{ scale: 0.7, opacity: 0.6 }}
          animate={{ scale: 1.75, opacity: 0 }}
          transition={{ duration: 0.9, delay: 0.15 + idx * 0.22, ease: AVELON_EASE }}
          className="absolute inset-0 rounded-full border border-emerald-500/45"
        />
      ))}

      <motion.div
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ ...AVELON_SPRING }}
        className="relative w-16 h-16 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shadow-sm"
      >
        <svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
          <motion.circle
            cx="18"
            cy="18"
            r="14"
            stroke="currentColor"
            className="text-emerald-600 dark:text-emerald-400"
            strokeWidth="2.2"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.55, ease: AVELON_EASE }}
          />
          <motion.path
            d="M11.5 18.5L16 23L25 13.5"
            stroke="currentColor"
            className="text-emerald-600 dark:text-emerald-400"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.42, delay: 0.32, ease: AVELON_EASE }}
          />
        </svg>
      </motion.div>
    </div>
  );
}
