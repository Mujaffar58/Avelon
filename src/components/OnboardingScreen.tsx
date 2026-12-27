import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, ArrowRight, CheckCircle2, Lock, ShieldCheck } from 'lucide-react';
import { ASSETS } from '../data/appAssets';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';
import { PWAInstallButton } from './PWAInstallButton';
import { SafeImage } from './SafeImage';

interface OnboardingScreenProps {
  isMobilePreview: boolean;
  onComplete: () => void;
  onSkipToHome: () => void;
}

const SLIDES = [
  {
    step: '01',
    kicker: 'One platform for every civic service',
    title: 'Replace multiple portals with one calm, unified workspace',
    description:
      'Access PAN, Aadhaar, Passport, Voter ID, Driving Licence, GST, Income Tax, banking, schemes, and village records from Avelon — built for both Android and web.',
    image: ASSETS.heroCivic,
    imageAlt: 'Modern sunlit civic atrium symbolizing unified digital services',
    points: [
      'Guided applications without confusing department forms',
      'Verified in-house desk and specialist partner network',
      'Single timeline to track every submitted request',
    ],
  },
  {
    step: '02',
    kicker: 'Clear, itemized pricing',
    title: 'See government fees and service fees before you pay',
    description:
      'Every application breaks down the official statutory fee, Avelon service fee, and applicable GST upfront — no hidden surprises or unclear charges.',
    image: ASSETS.onboardFees,
    imageAlt: 'Balanced translucent glass steps representing fee transparency',
    points: [
      'Separate government fee vs. service fee line items',
      'Downloadable receipt for every completed filing',
      'Zero-billing sandbox mode during Phase 1 preview',
    ],
  },
  {
    step: '03',
    kicker: 'Security & compliance from day one',
    title: 'Your documents stay masked, consented, and organized',
    description:
      'Built with privacy-first defaults modeled on national digital vaults: masked IDs, strict upload validation, explicit DPDP consent, and role-based access.',
    image: ASSETS.onboardDocs,
    imageAlt: 'Minimalist frosted document sleeves representing a secure digital vault',
    points: [
      'Aadhaar, PAN, and mobile masked by default across screens',
      'Strict file-type and 5 MB client-side validation',
      'Role-separated queues for Customer, Admin, and Partner',
    ],
  },
];

export function OnboardingScreen({
  isMobilePreview,
  onComplete,
  onSkipToHome,
}: OnboardingScreenProps) {
  const [index, setIndex] = useState(0);
  const [dir, setDir] = useState(1);
  const goTo = (next: number) => {
    setDir(next >= index ? 1 : -1);
    setIndex(next);
  };
  const slide = SLIDES[index];
  const isLast = index === SLIDES.length - 1;

  return (
    <div className="flex-1 w-full min-h-full avelon-canvas text-slate-900 dark:text-slate-100 flex flex-col overflow-x-clip">
      {/* Top minimal bar */}
      <header className="w-full max-w-6xl mx-auto px-4 sm:px-8 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        <span className="font-display text-base sm:text-lg font-bold tracking-tight whitespace-nowrap shrink-0 inline-flex items-center gap-2">
          <img
            src="/pwa-192x192.png"
            alt="Avelon logo"
            className="w-8 h-8 rounded-[9px] shrink-0 shadow-sm object-cover"
          />
          <span>Avelon</span>
        </span>
        <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
          {!isMobilePreview && (
            <PWAInstallButton
              variant="compact"
              alwaysShow
              label="Install App"
              className="hidden sm:inline-flex"
            />
          )}
          <button
            type="button"
            onClick={onSkipToHome}
            className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 min-h-[38px] px-2 cursor-pointer"
          >
            <span className="sm:hidden">Home</span>
            <span className="hidden sm:inline">Preview Home</span>
          </button>
          <button
            type="button"
            onClick={onComplete}
            className="text-xs sm:text-sm font-semibold text-accent hover:opacity-80 transition-opacity whitespace-nowrap shrink-0 min-h-[38px] px-2 cursor-pointer"
          >
            <span className="sm:hidden">Login</span>
            <span className="hidden sm:inline">Skip to Login</span>
          </button>
        </div>
      </header>

      {/* Main split content */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-4 sm:py-8 lg:py-10 flex items-start lg:items-center overflow-x-clip">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={slide.step}
            initial={{ opacity: 0, x: dir * 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: dir * -20 }}
            transition={{ duration: 0.34, ease: AVELON_EASE }}
            className={`w-full min-w-0 grid gap-6 sm:gap-8 items-stretch ${
              isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
            }`}
          >
            {/* Image Column */}
            <div
              className={`relative w-full min-w-0 overflow-hidden rounded-2xl border avelon-border avelon-surface ${
                isMobilePreview
                  ? 'aspect-[16/10]'
                  : 'lg:col-span-6 aspect-[16/10] sm:aspect-[4/3] lg:aspect-auto lg:min-h-[440px]'
              }`}
            >
              <motion.div
                initial={{ scale: 1.07 }}
                animate={{ scale: 1 }}
                transition={{ duration: 0.75, ease: AVELON_EASE }}
                className="w-full h-full"
              >
                <SafeImage
                  src={slide.image}
                  alt={slide.imageAlt}
                  fallbackTitle="Avelon Civic Platform"
                  className="w-full h-full object-cover"
                />
              </motion.div>
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/60 via-transparent to-transparent" />
              <div className="absolute bottom-4 left-4 right-4 sm:bottom-5 sm:left-5 sm:right-5 flex items-center justify-between gap-2 text-white">
                <div className="flex items-center gap-2 text-[11px] sm:text-xs font-medium tracking-wide min-w-0">
                  <ShieldCheck className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">Phase 1 Design Preview</span>
                </div>
                <span className="font-mono text-[11px] sm:text-xs tabular-nums opacity-90 shrink-0">
                  {slide.step} / 03
                </span>
              </div>
            </div>

            {/* Copy Column */}
            <div
              className={`w-full min-w-0 flex flex-col justify-between py-1 sm:py-2 ${
                isMobilePreview ? '' : 'lg:col-span-6 lg:pl-6'
              }`}
            >
              <div className="min-w-0">
                <p className="text-xs font-medium text-accent tracking-wide mb-2.5 sm:mb-3">
                  {slide.step}. {slide.kicker}
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-slate-900 dark:text-white leading-[1.15] text-balance"
                  style={{
                    fontSize: isMobilePreview
                      ? '1.5rem'
                      : 'clamp(1.55rem, 3vw, 2.75rem)',
                  }}
                >
                  {slide.title}
                </h1>
                <p className="mt-3 sm:mt-4 text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                  {slide.description}
                </p>

                <ul className="mt-5 sm:mt-7 space-y-2.5 sm:space-y-3 border-t avelon-border pt-4 sm:pt-6">
                  {slide.points.map((pt) => (
                    <li
                      key={pt}
                      className="flex items-start gap-2.5 sm:gap-3 text-sm text-slate-700 dark:text-slate-300"
                    >
                      <CheckCircle2
                        className="w-4 h-4 text-accent mt-0.5 shrink-0"
                        strokeWidth={2}
                      />
                      <span className="min-w-0">{pt}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Bottom Controls */}
              <div className="mt-6 sm:mt-8 pt-5 sm:pt-6 border-t avelon-border flex flex-col gap-4 min-w-0">
                {/* Stepper bars */}
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div
                    className="flex items-center gap-2"
                    role="tablist"
                    aria-label="Onboarding steps"
                  >
                    {SLIDES.map((s, idx) => (
                      <motion.button
                        key={s.step}
                        type="button"
                        role="tab"
                        layout
                        transition={AVELON_SPRING}
                        aria-selected={idx === index}
                        aria-label={`Go to step ${idx + 1}`}
                        onClick={() => goTo(idx)}
                        className={`h-1.5 rounded-full cursor-pointer ${
                          idx === index
                            ? 'w-8 bg-accent'
                            : 'w-3 bg-slate-300 dark:bg-slate-700 hover:bg-slate-400'
                        }`}
                      />
                    ))}
                  </div>
                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                    Zero billing in dev phase
                  </span>
                </div>

                <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                  {index > 0 && (
                    <button
                      type="button"
                      onClick={() => goTo(Math.max(0, index - 1))}
                      className="min-h-[46px] px-3.5 sm:px-4 rounded-xl border avelon-border avelon-surface text-slate-700 dark:text-slate-200 text-sm font-medium inline-flex items-center justify-center gap-1.5 sm:gap-2 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ArrowLeft className="w-4 h-4 shrink-0" />
                      <span>Back</span>
                    </button>
                  )}
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    onClick={() => {
                      if (isLast) {
                        onComplete();
                      } else {
                        goTo(Math.min(SLIDES.length - 1, index + 1));
                      }
                    }}
                    className="flex-1 min-w-0 min-h-[46px] sm:min-h-[48px] px-4 sm:px-6 rounded-xl bg-accent text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <span className="truncate">
                      {isLast ? 'Continue to Login' : 'Next'}
                    </span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </motion.button>
                </div>

                <PWAInstallButton
                  variant="banner"
                  alwaysShow
                  label="Install Avelon App"
                />
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
}
