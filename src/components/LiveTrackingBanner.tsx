import { useState } from 'react';
import { AnimatePresence, motion, PanInfo } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { translateStatusLabel } from '../i18n/translations';
import { ApplicationRecord } from '../types/avelon';
import { formatINR } from '../utils/security';

interface LiveTrackingBannerProps {
  liveApps: ApplicationRecord[];
  isMobilePreview: boolean;
  onOpenApplications: () => void;
}

const STAGES = ['Submitted', 'Verified', 'Processing', 'Completed'] as const;

const SLIDE_SPRING = {
  type: 'spring' as const,
  stiffness: 340,
  damping: 32,
  mass: 0.85,
};

const slideVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? '100%' : '-100%',
    opacity: 0,
    scale: 0.97,
  }),
  center: {
    x: '0%',
    opacity: 1,
    scale: 1,
  },
  exit: (direction: number) => ({
    x: direction > 0 ? '-100%' : '100%',
    opacity: 0,
    scale: 0.97,
  }),
};

function getStageIndex(status: string): number {
  const s = status.toLowerCase();
  if (s.includes('completed') || s.includes('approved / issued') || s.includes('pan allotted')) {
    return 3;
  }
  if (
    s.includes('processing') ||
    s.includes('in review') ||
    s.includes('assigned') ||
    s.includes('documents required') ||
    s.includes('correction required') ||
    s.includes('action required')
  ) {
    return 2;
  }
  if (s.includes('verified') || s.includes('under review')) {
    return 1;
  }
  return 0;
}

function getActionHint(app: ApplicationRecord): {
  urgent: boolean;
  label: string;
} | null {
  const status = app.status;
  if (status === 'Documents Required' || status === 'Action Required' || status === 'Correction Required') {
    return { urgent: true, label: 'Action needed' };
  }
  if (status === 'Payment Pending' || app.paymentStatus === 'pending') {
    return { urgent: true, label: 'Payment pending' };
  }
  return null;
}

export function LiveTrackingBanner({
  liveApps,
  isMobilePreview,
  onOpenApplications,
}: LiveTrackingBannerProps) {
  const { t } = useLanguage();
  const [activeIndex, setActiveIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);

  const safeCount = liveApps.length;
  const currentIdx = safeCount > 0 ? activeIndex % safeCount : 0;
  const activeApp = liveApps[currentIdx];

  if (!activeApp) return null;

  const goTo = (nextIdx: number) => {
    if (safeCount <= 1) return;
    const wrapped = ((nextIdx % safeCount) + safeCount) % safeCount;
    if (wrapped === currentIdx) return;
    setDirection(wrapped > currentIdx ? 1 : -1);
    setActiveIndex(wrapped);
  };

  const step = (delta: 1 | -1) => {
    if (safeCount <= 1) return;
    setDirection(delta);
    setActiveIndex((prev) => ((prev + delta) % safeCount + safeCount) % safeCount);
  };

  const handleDragEnd = (_evt: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (safeCount <= 1) return;
    if (info.offset.x < -45 || info.velocity.x < -260) {
      step(1);
    } else if (info.offset.x > 45 || info.velocity.x > 260) {
      step(-1);
    }
  };

  const stageIdx = getStageIndex(activeApp.status);
  const hint = getActionHint(activeApp);
  const statusLabel = translateStatusLabel(activeApp.status, t);

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.36, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
    >
      {/* Single Fixed Red Card — Only Pending Requests Slide Inside */}
      <div className="avelon-banner-sheen rounded-3xl avelon-banner p-5 sm:p-6 shadow-md overflow-hidden">
        <div className="relative z-10 space-y-4">
          {/* Fixed Header Row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={`hdr-${activeApp.id}`}
                  initial={{ opacity: 0, y: 5 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  transition={{ duration: 0.2 }}
                  className="text-xs avelon-banner-accent font-semibold truncate"
                >
                  {t.liveRequest}
                  {safeCount > 1 ? ` · ${currentIdx + 1} of ${safeCount}` : ''}
                </motion.span>
              </AnimatePresence>

              <AnimatePresence mode="popLayout" initial={false}>
                {hint && (
                  <motion.span
                    key={`badge-${activeApp.id}-${hint.label}`}
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ duration: 0.18 }}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-300/20 border border-amber-200/35 px-2 py-0.5 text-[10px] font-semibold text-amber-100 shrink-0"
                  >
                    <AlertCircle className="w-3 h-3" />
                    {hint.label}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>

            {safeCount > 1 && (
              <div className="flex items-center gap-1.5 shrink-0">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.88 }}
                  onClick={() => step(-1)}
                  aria-label="Previous pending request"
                  className="w-8 h-8 rounded-full bg-white/12 hover:bg-white/24 border border-white/15 inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.88 }}
                  onClick={() => step(1)}
                  aria-label="Next pending request"
                  className="w-8 h-8 rounded-full bg-white/12 hover:bg-white/24 border border-white/15 inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </motion.button>
              </div>
            )}
          </div>

          {/* Simultaneous Cross-Slide Viewport (Zero Gap, Tactile Spring Physics) */}
          <div className="relative overflow-hidden">
            <AnimatePresence initial={false} custom={direction} mode="popLayout">
              <motion.div
                key={activeApp.id}
                custom={direction}
                variants={slideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{
                  x: SLIDE_SPRING,
                  scale: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
                  opacity: { duration: 0.22, ease: 'easeOut' },
                }}
                drag={safeCount > 1 ? 'x' : false}
                dragConstraints={{ left: 0, right: 0 }}
                dragElastic={0.28}
                dragMomentum={false}
                onDragEnd={handleDragEnd}
                className={`w-full space-y-4 ${safeCount > 1 ? 'cursor-grab active:cursor-grabbing touch-pan-y' : ''}`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-mono opacity-80 truncate">
                      {activeApp.id} · Updated {activeApp.updatedAt}
                    </p>
                    <h2 className="font-display text-lg sm:text-xl font-bold mt-0.5 truncate">
                      {activeApp.serviceTitle}
                    </h2>
                    <p className="text-xs opacity-85 mt-1">
                      {statusLabel} · {activeApp.assignedTo} · {formatINR(activeApp.totalAmount)}
                    </p>
                  </div>

                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.95 }}
                    onClick={onOpenApplications}
                    className="group min-h-[42px] px-5 rounded-full bg-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer border border-white/20 shadow-sm"
                  >
                    {t.trackLive}
                    <ArrowRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-1" />
                  </motion.button>
                </div>

                {/* Staggered Inline 4-Stage Progress Bar */}
                <div className="grid grid-cols-4 gap-2 pt-1">
                  {STAGES.map((stage, idx) => {
                    const reached = idx <= stageIdx;
                    return (
                      <div key={stage} className="space-y-1.5 min-w-0">
                        <div className="h-1.5 rounded-full bg-white/18 overflow-hidden">
                          <motion.div
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: reached ? 1 : 0 }}
                            transition={{
                              duration: 0.38,
                              delay: reached ? 0.08 + idx * 0.05 : 0,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="h-full w-full rounded-full bg-white origin-left"
                          />
                        </div>
                        <p
                          className={`text-[10px] truncate transition-opacity duration-200 ${
                            reached ? 'opacity-95 font-semibold' : 'opacity-60'
                          }`}
                        >
                          {stage}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Bottom Morphing Dot Indicator */}
          {safeCount > 1 && (
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/12">
              <div className="flex items-center gap-1.5" role="tablist" aria-label="Pending requests">
                {liveApps.map((item, idx) => {
                  const isActive = idx === currentIdx;
                  return (
                    <motion.button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-label={`View request ${idx + 1}: ${item.serviceTitle}`}
                      onClick={() => goTo(idx)}
                      animate={{
                        width: isActive ? 24 : 8,
                        opacity: isActive ? 1 : 0.42,
                      }}
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="h-1.5 rounded-full bg-white cursor-pointer hover:opacity-80"
                    />
                  );
                })}
              </div>
              <span className="text-[11px] opacity-75">
                {isMobilePreview ? 'Swipe inside card' : 'Swipe or tap dots inside card'}
              </span>
            </div>
          )}
        </div>
      </div>
    </motion.section>
  );
}
