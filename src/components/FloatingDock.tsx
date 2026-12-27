import { AnimatePresence, motion } from 'framer-motion';
import { LucideIcon } from 'lucide-react';
import { AppScreen } from '../types/avelon';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';

export interface DockNavItem<T extends string = AppScreen> {
  id: T;
  label: string;
  icon: LucideIcon;
}

interface FloatingDockProps<T extends string = AppScreen> {
  items: DockNavItem<T>[];
  activeScreen: T | AppScreen;
  onSelect: (screen: T) => void;
  variant: 'desktop' | 'frame';
  layoutGroup?: string;
  ariaLabel?: string;
}

/**
 * Unified Magnetic Floating Pill Dock
 * Uses identical visual geometry on both desktop/mobile and Android Frame preview,
 * featuring a shared-element sliding Crimson Sovereign capsule and icon micro-pop.
 */
export function FloatingDock<T extends string = AppScreen>({
  items,
  activeScreen,
  onSelect,
  variant,
  layoutGroup = 'avelon-dock',
  ariaLabel = 'Floating bottom dock',
}: FloatingDockProps<T>) {
  const isFrame = variant === 'frame';
  const layoutId = isFrame ? `${layoutGroup}-capsule-frame` : `${layoutGroup}-capsule-main`;

  return (
    <motion.div
      initial={{ y: 28, opacity: 0, scale: 0.96 }}
      animate={{ y: 0, opacity: 1, scale: 1 }}
      transition={{ ...AVELON_SPRING, delay: 0.08 }}
      className={`${
        isFrame ? 'absolute bottom-4' : 'fixed bottom-4'
      } inset-x-0 z-40 pointer-events-none`}
    >
      <div
        className={
          isFrame
            ? 'w-full px-3'
            : `w-full ${items.length > 5 ? 'max-w-6xl' : 'max-w-5xl'} mx-auto px-3 sm:px-6`
        }
      >
        <nav
          aria-label={ariaLabel}
          className="pointer-events-auto w-full max-w-full overflow-hidden avelon-dock-glass border shadow-xl rounded-full px-1.5 sm:px-2 py-1.5 flex items-center justify-between gap-0.5 sm:gap-1"
        >
          {items.map((item) => {
            const Icon = item.icon;
            const active =
              activeScreen === item.id || (item.id === 'services' && activeScreen === 'apply');
            const compact = items.length > 5;

            return (
              <motion.button
                key={item.id}
                type="button"
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
                whileTap={{ scale: 0.92 }}
                className={`relative min-h-[44px] min-w-0 rounded-full inline-flex items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-semibold cursor-pointer whitespace-nowrap select-none transition-colors ${
                  isFrame
                    ? active
                      ? `${compact ? 'px-2.5' : 'px-3.5'} shrink-0 text-white`
                      : `flex-1 ${compact ? 'px-0.5' : 'px-1.5'} text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white`
                    : active
                      ? `${compact ? 'px-2.5 sm:px-3' : 'px-3.5 sm:px-4'} shrink-0 sm:flex-1 text-white`
                      : `flex-1 ${compact ? 'px-0.5 sm:px-2.5' : 'px-1.5 sm:px-4'} text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white`
                }`}
                style={active ? { color: 'var(--avelon-accent-fg)' } : undefined}
              >
                {/* Shared-Element Sliding Sovereign Capsule */}
                {active && (
                  <motion.span
                    layoutId={layoutId}
                    transition={AVELON_SPRING}
                    className="absolute inset-0 rounded-full bg-accent shadow-md"
                  />
                )}

                {/* Subtle Hover Tint for Inactive Tabs */}
                {!active && (
                  <span className="pointer-events-none absolute inset-0 rounded-full opacity-0 hover:opacity-100 bg-black/[0.04] dark:bg-white/[0.06] transition-opacity" />
                )}

                {/* Animated Icon */}
                <motion.span
                  className="relative z-10 inline-flex items-center justify-center"
                  animate={
                    active
                      ? { scale: [0.85, 1.14, 1], y: [1, -1.5, 0] }
                      : { scale: 1, y: 0 }
                  }
                  transition={{ duration: 0.34, ease: AVELON_EASE }}
                >
                  <Icon className="w-4 h-4 shrink-0" strokeWidth={active ? 2.25 : 1.85} />
                </motion.span>

                {/* Smooth Label Expansion */}
                {isFrame ? (
                  <AnimatePresence initial={false} mode="popLayout">
                    {active && (
                      <motion.span
                        key={`${item.id}-label`}
                        initial={{ opacity: 0, x: -6 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: -4 }}
                        transition={{ duration: 0.2, ease: AVELON_EASE }}
                        className="relative z-10"
                      >
                        {item.label}
                      </motion.span>
                    )}
                  </AnimatePresence>
                ) : (
                  <span
                    className={`relative z-10 ${active ? 'inline' : 'hidden sm:inline'}`}
                  >
                    {item.label}
                  </span>
                )}
              </motion.button>
            );
          })}
        </nav>
      </div>
    </motion.div>
  );
}
