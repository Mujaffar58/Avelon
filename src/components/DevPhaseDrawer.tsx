import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Lock,
  Monitor,
  Play,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { BILLING_ALTERNATIVES, SECURITY_CHECKS } from '../data/appAssets';
import { EXPRESS_COLOR_THEMES } from '../data/colorThemes';
import {
  AppScreen,
  DevConfig,
  ExpressColorId,
  UserRole,
} from '../types/avelon';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';

interface DevPhaseDrawerProps {
  open: boolean;
  onToggle: (next: boolean) => void;
  config: DevConfig;
  activeScreen: AppScreen;
  onUpdateConfig: (patch: Partial<DevConfig>) => void;
  onSelectColor: (colorId: ExpressColorId) => void;
  onJumpScreen: (screen: AppScreen) => void;
  onReplaySplash: () => void;
  onPreviewLoading: () => void;
  onLockNow?: () => void;
  onOpenAdmin?: () => void;
  onResetSandbox: () => void;
}

const SCREEN_LIST: { id: AppScreen; label: string }[] = [
  { id: 'colors', label: 'Color Studio' },
  { id: 'home', label: 'Home' },
  { id: 'services', label: 'Services' },
  { id: 'applications', label: 'Applications' },
  { id: 'profile', label: 'Profile & Vault' },
  { id: 'onboarding', label: 'Onboarding' },
  { id: 'login', label: 'Login & Sign Up' },
  { id: 'partner', label: 'Partner Desk' },
];

export function DevPhaseDrawer({
  open,
  onToggle,
  config,
  activeScreen,
  onUpdateConfig,
  onSelectColor,
  onJumpScreen,
  onReplaySplash,
  onPreviewLoading,
  onLockNow,
  onOpenAdmin,
  onResetSandbox,
}: DevPhaseDrawerProps) {
  const [tab, setTab] = useState<'controls' | 'security' | 'billing'>('controls');

  return (
    <>
      {/* Persistent Floating Dev Phase Trigger Button */}
      <motion.button
        type="button"
        whileHover={{ scale: 1.04, y: -1 }}
        whileTap={{ scale: 0.94 }}
        onClick={() => onToggle(!open)}
        aria-expanded={open}
        aria-label="Open Development Phase Controls"
        className="fixed bottom-20 lg:bottom-5 right-4 lg:right-5 z-50 min-h-[44px] px-4 rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-lg border border-slate-700/60 dark:border-slate-200 inline-flex items-center gap-2 text-xs font-semibold tracking-tight cursor-pointer"
      >
        <SlidersHorizontal className="w-4 h-4" />
        <span>Dev Phase</span>
      </motion.button>

      {/* Backdrop + Spring Slide-over Drawer */}
      <AnimatePresence>
        {open && (
          <div className="fixed inset-0 z-50 flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22 }}
              className="absolute inset-0 bg-slate-950/35 backdrop-blur-[2px]"
              onClick={() => onToggle(false)}
            />
            <motion.aside
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.34, ease: AVELON_EASE }}
              className="relative w-full max-w-sm h-full bg-white dark:bg-slate-950 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col"
              aria-label="Development phase configuration panel"
            >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                  Avelon Dev Phase
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Crimson Sovereign (Final) · Zero billing
                </p>
              </div>
              <button
                type="button"
                onClick={() => onToggle(false)}
                aria-label="Close Dev Phase panel"
                className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 dark:border-slate-800 inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Panel Tabs */}
            <div className="px-5 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800">
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900">
                {(
                  [
                    { id: 'controls', label: 'Controls' },
                    { id: 'security', label: 'Security' },
                    { id: 'billing', label: 'Zero-Billing' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`relative min-h-[34px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      tab === item.id
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tab === item.id && (
                      <motion.span
                        layoutId="dev-drawer-tab-pill"
                        transition={AVELON_SPRING}
                        className="absolute inset-0 rounded-lg bg-white dark:bg-slate-800 shadow-sm"
                      />
                    )}
                    <span className="relative z-10">{item.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-6 text-xs">
              {tab === 'controls' && (
                <>
                  {/* 6 Bharat Express Color Themes */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        Color Themes (Bharat Express)
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onJumpScreen('colors');
                          onToggle(false);
                        }}
                        className="text-[11px] font-semibold text-accent hover:opacity-80 cursor-pointer"
                      >
                        Compare all →
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {EXPRESS_COLOR_THEMES.map((theme) => {
                        const active = config.expressColor === theme.id;
                        return (
                          <button
                            key={theme.id}
                            type="button"
                            onClick={() => onSelectColor(theme.id)}
                            className={`w-full min-h-[40px] px-3 rounded-xl border flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                              active
                                ? 'border-accent bg-accent-soft text-slate-900 dark:text-white'
                                : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-3.5 h-3.5 rounded-full shrink-0 border border-slate-400/30"
                                style={{ backgroundColor: theme.swatches.accent }}
                              />
                              <span className="font-medium truncate">
                                {theme.name}
                              </span>
                            </span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 shrink-0">
                              {theme.id === 'saffron'
                                ? 'Original'
                                : theme.id === 'crimson'
                                  ? 'Your App'
                                  : theme.swatches.accent.toUpperCase()}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Screen Jump */}
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white mb-2">
                      Jump to Screen
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {SCREEN_LIST.map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => onJumpScreen(sc.id)}
                          className={`min-h-[36px] px-3 rounded-lg border text-left font-medium transition-colors truncate cursor-pointer ${
                            activeScreen === sc.id
                              ? 'border-accent bg-accent-soft text-accent'
                              : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                          }`}
                        >
                          {sc.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Role Switcher */}
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white mb-2">
                      Active Preview Role
                    </p>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900">
                      {(
                        [
                          { id: 'customer', label: 'Customer' },
                          { id: 'partner', label: 'Partner' },
                        ] as { id: UserRole; label: string }[]
                      ).map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            onUpdateConfig({ role: r.id });
                            if (r.id === 'partner') onJumpScreen('partner');
                            if (r.id === 'customer' && activeScreen === 'partner') {
                              onJumpScreen('home');
                            }
                          }}
                          className={`min-h-[34px] rounded-lg font-medium transition-colors cursor-pointer ${
                            config.role === r.id
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                    {onOpenAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          onToggle(false);
                          onOpenAdmin();
                        }}
                        className="mt-2.5 w-full min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-accent hover:text-accent text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4 text-accent" />
                        <span>Open Admin Console</span>
                      </button>
                    )}
                    <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Protected by Admin passkey authentication (<span className="font-mono">?portal=admin</span>).
                    </p>
                  </div>

                  {/* Viewport Mode */}
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white mb-2">
                      Device Preview (Android / Web)
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ viewportMode: 'responsive' })}
                        className={`min-h-[40px] px-3 rounded-xl border inline-flex items-center justify-center gap-1.5 font-medium cursor-pointer ${
                          config.viewportMode === 'responsive'
                            ? 'border-accent bg-accent-soft text-accent'
                            : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <Monitor className="w-3.5 h-3.5" />
                        Web Responsive
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ viewportMode: 'mobile-preview' })}
                        className={`min-h-[40px] px-3 rounded-xl border inline-flex items-center justify-center gap-1.5 font-medium cursor-pointer ${
                          config.viewportMode === 'mobile-preview'
                            ? 'border-accent bg-accent-soft text-accent'
                            : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        Android Frame
                      </button>
                    </div>
                  </div>

                  {/* Theme + Nav + Card + Motion */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white mb-1.5">Theme</p>
                      <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ darkMode: false })}
                          className={`min-h-[32px] rounded font-medium cursor-pointer ${
                            !config.darkMode ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                          }`}
                        >
                          Light
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ darkMode: true })}
                          className={`min-h-[32px] rounded font-medium cursor-pointer ${
                            config.darkMode ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-500'
                          }`}
                        >
                          Dark
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white mb-1.5">Web Nav</p>
                      <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ navStyle: 'sidebar' })}
                          className={`min-h-[32px] rounded font-medium cursor-pointer ${
                            config.navStyle === 'sidebar'
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500'
                          }`}
                        >
                          Side
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ navStyle: 'topbar' })}
                          className={`min-h-[32px] rounded font-medium cursor-pointer ${
                            config.navStyle === 'topbar'
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500'
                          }`}
                        >
                          Top
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white mb-1.5">Card Style</p>
                      <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ cardStyle: 'flat' })}
                          className={`min-h-[32px] rounded font-medium cursor-pointer ${
                            config.cardStyle === 'flat'
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500'
                          }`}
                        >
                          Flat
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ cardStyle: 'elevated' })}
                          className={`min-h-[32px] rounded font-medium cursor-pointer ${
                            config.cardStyle === 'elevated'
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500'
                          }`}
                        >
                          Soft
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white mb-1.5">Motion</p>
                      <select
                        aria-label="Motion preset"
                        value={config.motionPreset}
                        onChange={(e) =>
                          onUpdateConfig({
                            motionPreset: e.target.value as DevConfig['motionPreset'],
                          })
                        }
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-medium"
                      >
                        <option value="crisp">Crisp (180ms)</option>
                        <option value="smooth">Smooth (300ms)</option>
                        <option value="reduced">Reduced</option>
                      </select>
                    </div>
                  </div>

                  {/* Loading & Motion Previews */}
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white mb-2">
                      Animation &amp; Lock Previews
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={onReplaySplash}
                        className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 inline-flex items-center justify-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Replay Splash
                      </button>
                      <button
                        type="button"
                        onClick={onPreviewLoading}
                        className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 inline-flex items-center justify-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Loading Shimmer
                      </button>
                    </div>
                    {onLockNow && (
                      <button
                        type="button"
                        onClick={onLockNow}
                        className="mt-2 w-full min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 inline-flex items-center justify-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors cursor-pointer"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Test MPIN Auto-Lock
                      </button>
                    )}
                  </div>
                </>
              )}

              {tab === 'security' && (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 text-slate-600 dark:text-slate-400 leading-relaxed">
                    <ShieldCheck className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                    <p>
                      Security &amp; compliance guardrails embedded from Phase 1 so launch hardening does not require a rewrite.
                    </p>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {SECURITY_CHECKS.map((item) => (
                      <div key={item.id} className="py-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            {item.title}
                          </span>
                        </div>
                        <p className="mt-1 text-slate-600 dark:text-slate-400 leading-relaxed">
                          {item.detail}
                        </p>
                        <p className="mt-1 text-[11px] font-medium text-accent">
                          {item.state}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'billing' && (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 text-slate-600 dark:text-slate-400 leading-relaxed">
                    <Wallet className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                    <p>
                      Zero paid APIs or billing services are enabled. Every integration below requires your explicit approval before activation.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    {BILLING_ALTERNATIVES.map((row) => (
                      <div
                        key={row.area}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1"
                      >
                        <p className="font-semibold text-slate-900 dark:text-white">{row.area}</p>
                        <p className="text-emerald-700 dark:text-emerald-400">
                          Now: {row.currentFreeMode}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400">
                          At Launch: {row.futurePaidOption}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onResetSandbox}
                className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Demo Data
              </button>
              <button
                type="button"
                onClick={() => onToggle(false)}
                className="min-h-[38px] px-4 rounded-lg bg-accent text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
