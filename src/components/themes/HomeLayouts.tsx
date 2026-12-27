import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FileKey2,
  LifeBuoy,
  Lock,
  Receipt,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ASSETS } from '../../data/appAssets';
import { useCatalogue } from '../../context/CatalogueContext';
import { useLanguage } from '../../i18n/LanguageContext';
import { translateStatusLabel } from '../../i18n/translations';
import { ApplicationRecord, UserProfile } from '../../types/avelon';
import { CatalogueService, DELIVERY_MODE_META } from '../../types/catalogue';
import { formatINR } from '../../utils/security';
import { AVELON_EASE, AVELON_SPRING } from '../motion/AvelonMotion';
import { SafeImage } from '../SafeImage';
import { getCatalogueIcon } from '../ServiceIcon';

export interface HomeLayoutProps {
  profile: UserProfile;
  applications: ApplicationRecord[];
  vaultCount: number;
  isSignedIn: boolean;
  isMobilePreview: boolean;
  showSecurityNotes: boolean;
  onSelectService: (service: CatalogueService) => void;
  onBrowseAllServices: (searchSeed?: string) => void;
  onOpenApplications: () => void;
  onOpenProfile: () => void;
  onOpenHelp?: () => void;
  onOpenLogin?: () => void;
}

/* ============================================================================
 * 02. BHARAT EXPRESS — Fast Mobile-First Super-App Launcher (Paytm/PhonePe feel)
 * ========================================================================== */
export function ExpressHomeLayout({
  profile,
  applications,
  vaultCount,
  isSignedIn,
  isMobilePreview,
  onSelectService,
  onBrowseAllServices,
  onOpenApplications,
  onOpenProfile,
  onOpenHelp,
  onOpenLogin,
}: HomeLayoutProps) {
  const { t } = useLanguage();
  const { activeServices, activeCategories, getCategoryById } = useCatalogue();
  const [query, setQuery] = useState('');
  const firstName = isSignedIn ? profile.fullName.split(' ')[0] || 'Citizen' : '';
  const liveApps = useMemo(() => {
    if (!isSignedIn) return [];
    const active = applications.filter(
      (a) => !['Completed', 'Cancelled', 'Rejected', 'Refunded'].includes(a.status)
    );
    return active.length > 0 ? active : applications;
  }, [applications, isSignedIn]);
  const activeCount = useMemo(
    () =>
      isSignedIn
        ? applications.filter(
            (a) => !['Completed', 'Cancelled', 'Rejected', 'Refunded'].includes(a.status)
          ).length
        : 0,
    [applications, isSignedIn]
  );
  const completedCount = useMemo(
    () =>
      isSignedIn ? applications.filter((a) => a.status === 'Completed').length : 0,
    [applications, isSignedIn]
  );
  const actionNeededCount = useMemo(
    () =>
      isSignedIn
        ? applications.filter((a) =>
            ['Documents Required', 'Correction Required', 'Action Required', 'Payment Pending'].includes(
              a.status
            )
          ).length
        : 0,
    [applications, isSignedIn]
  );

  const popular = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeServices.filter((s) => s.popular).slice(0, 8);
    return activeServices
      .filter((s) => {
        const cat = getCategoryById(s.categoryId);
        return (
          s.name.toLowerCase().includes(q) ||
          s.shortName.toLowerCase().includes(q) ||
          (cat?.name.toLowerCase().includes(q) ?? false) ||
          s.options.some((o) => o.label.toLowerCase().includes(q))
        );
      })
      .slice(0, 8);
  }, [query, activeServices, getCategoryById]);

  const tileStyles = [
    { backgroundColor: 'var(--avelon-tile-1-bg)', color: 'var(--avelon-tile-1-fg)' },
    { backgroundColor: 'var(--avelon-tile-2-bg)', color: 'var(--avelon-tile-2-fg)' },
    { backgroundColor: 'var(--avelon-tile-3-bg)', color: 'var(--avelon-tile-3-fg)' },
    { backgroundColor: 'var(--avelon-tile-4-bg)', color: 'var(--avelon-tile-4-fg)' },
  ];

  const readinessTarget = 3;
  const vaultProgress = Math.min(100, Math.round((vaultCount / readinessTarget) * 100));

  return (
    <div className="space-y-6 pb-10">
      {/* Compact Greeting + Giant Pill Search */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.36, ease: AVELON_EASE }}
        className="space-y-4"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-accent">
              {isSignedIn ? `${t.namaste}, ${firstName}` : 'Unified Digital & Citizen Services'}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {t.heroTitle}
            </h1>
          </div>
          {isSignedIn ? (
            <motion.button
              type="button"
              whileHover={{ y: -1, scale: 1.02 }}
              whileTap={{ scale: 0.94 }}
              onClick={onOpenProfile}
              className="avelon-surface border px-3.5 py-2 rounded-full text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 cursor-pointer shrink-0 shadow-xs hover:border-accent transition-colors"
            >
              <FileKey2 className="w-3.5 h-3.5 text-accent" />
              {t.vaultButton} ({vaultCount})
            </motion.button>
          ) : (
            <motion.button
              type="button"
              whileHover={{ y: -1, scale: 1.02 }}
              whileTap={{ scale: 0.94 }}
              onClick={onOpenLogin ?? onOpenProfile}
              className="bg-accent px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-2 cursor-pointer shrink-0 shadow-xs"
            >
              <Lock className="w-3.5 h-3.5" />
              Sign In
            </motion.button>
          )}
        </div>

        <div className="relative group">
          <Search className="w-5 h-5 text-slate-400 group-focus-within:text-accent transition-colors absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="w-full min-h-[54px] pl-12 pr-28 rounded-full avelon-surface border text-sm text-slate-900 dark:text-white shadow-sm focus:outline-none focus:border-accent focus:shadow-md transition-all"
          />
          <motion.button
            type="button"
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.93 }}
            onClick={() => onBrowseAllServices(query.trim() || undefined)}
            className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[38px] px-4 rounded-full bg-accent text-xs font-semibold cursor-pointer shadow-xs"
          >
            {t.allServicesCount}
          </motion.button>
        </div>
      </motion.section>

      {/* Signature 4×2 Quick Icon Launcher */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.06, ease: AVELON_EASE }}
        className="avelon-surface border p-4 sm:p-6 shadow-sm"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
            {t.instantLauncher}
          </h2>
          <button
            type="button"
            onClick={() => onBrowseAllServices()}
            className="group text-xs font-semibold text-accent inline-flex items-center gap-0.5 cursor-pointer"
          >
            {t.seeAll}
            <ChevronRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
          </button>
        </div>
        <div className="grid grid-cols-4 gap-x-2 gap-y-5 sm:gap-5">
          {popular.map((service, idx) => {
            const cat = getCategoryById(service.categoryId);
            const Icon = getCatalogueIcon(cat?.icon);
            return (
              <motion.button
                key={service.id}
                type="button"
                initial={{ opacity: 0, y: 12, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{
                  ...AVELON_SPRING,
                  delay: 0.08 + idx * 0.036,
                }}
                whileHover={{ y: -3 }}
                whileTap={{ scale: 0.92 }}
                onClick={() => onSelectService(service)}
                className="group flex flex-col items-center text-center gap-2 cursor-pointer min-h-[44px]"
              >
                <span
                  className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl flex items-center justify-center transition-shadow group-hover:shadow-md"
                  style={tileStyles[idx % tileStyles.length]}
                >
                  <Icon
                    className="w-6 h-6 sm:w-7 sm:h-7 transition-transform duration-200 group-hover:scale-110"
                    strokeWidth={1.9}
                  />
                </span>
                <span className="text-[11px] sm:text-xs font-semibold text-slate-800 dark:text-slate-200 leading-tight group-hover:text-accent transition-colors">
                  {service.shortName}
                </span>
              </motion.button>
            );
          })}
        </div>
      </motion.section>

      {/* All Live Requests — Horizontal Swipe Carousel (Same Card Structure) */}
      {liveApps.length > 0 && (
        <motion.section
          initial={{ opacity: 0, y: 14, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.42, delay: 0.16, ease: AVELON_EASE }}
          className="space-y-2.5"
        >
          {liveApps.length > 1 && (
            <div className="flex items-center justify-between px-1">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {t.liveRequest}s ({liveApps.length})
              </p>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Swipe sideways to view all →
              </span>
            </div>
          )}
          <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-2 -mx-1 px-1">
            {liveApps.map((app, idx) => (
              <div
                key={app.id}
                className={`avelon-banner-sheen rounded-3xl avelon-banner p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-md snap-start shrink-0 ${
                  liveApps.length === 1
                    ? 'w-full'
                    : isMobilePreview
                      ? 'w-[90%]'
                      : 'w-[90%] sm:w-[78%] lg:w-[68%]'
                }`}
              >
                <div className="relative z-10 min-w-0">
                  <p className="text-xs avelon-banner-accent font-medium">
                    {t.liveRequest} {liveApps.length > 1 ? `${idx + 1}/${liveApps.length}` : ''} · {app.id}
                  </p>
                  <h2 className="font-display text-lg font-bold mt-0.5 truncate">
                    {app.serviceTitle} — {translateStatusLabel(app.status, t)}
                  </h2>
                  <p className="text-xs opacity-80 mt-1">
                    {app.assignedTo} · {formatINR(app.totalAmount)}
                  </p>
                </div>
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={onOpenApplications}
                  className="group relative z-10 min-h-[44px] px-5 rounded-full bg-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer border border-white/15 shadow-sm"
                >
                  {t.trackLive}
                  <ArrowRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-1" />
                </motion.button>
              </div>
            ))}
          </div>
        </motion.section>
      )}

      {/* Citizen Readiness & Transparency Hub (replaces repeated category rows) */}
      <motion.section
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.22, ease: AVELON_EASE }}
        className="space-y-4"
      >
        {/* Snapshot Strip */}
        <div className={`grid gap-3 ${isMobilePreview ? 'grid-cols-3' : 'grid-cols-3'}`}>
          <button
            type="button"
            onClick={onOpenApplications}
            className="avelon-surface border p-3.5 sm:p-4 text-left hover:border-accent transition-colors cursor-pointer"
          >
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Active</p>
            <p className="font-display text-2xl font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
              {activeCount}
            </p>
            <p className="text-[10px] text-accent font-semibold mt-0.5">
              {actionNeededCount > 0 ? `${actionNeededCount} need action` : 'On track'}
            </p>
          </button>
          <button
            type="button"
            onClick={onOpenApplications}
            className="avelon-surface border p-3.5 sm:p-4 text-left hover:border-accent transition-colors cursor-pointer"
          >
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Completed</p>
            <p className="font-display text-2xl font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
              {completedCount}
            </p>
            <p className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
              Receipts saved
            </p>
          </button>
          <button
            type="button"
            onClick={onOpenProfile}
            className="avelon-surface border p-3.5 sm:p-4 text-left hover:border-accent transition-colors cursor-pointer"
          >
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Vault Docs</p>
            <p className="font-display text-2xl font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
              {vaultCount}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold mt-0.5">
              Reuse anytime
            </p>
          </button>
        </div>

        {/* Two-card useful hub */}
        <div className={`grid gap-3.5 ${isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
          {/* Document Readiness */}
          <div className="avelon-surface border p-5 space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
                  <FileKey2 className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    Smart Document Readiness
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Store IDs once for faster filing
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-mono font-semibold text-accent">
                {vaultProgress}%
              </span>
            </div>

            <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-all duration-500"
                style={{ width: `${Math.max(vaultProgress, isSignedIn ? 12 : 0)}%` }}
              />
            </div>

            <div className="grid grid-cols-3 gap-2 text-[11px]">
              {['Identity ID', 'Address Proof', 'Tax / PAN'].map((label, idx) => {
                const ready = isSignedIn && vaultCount > idx;
                return (
                  <div
                    key={label}
                    className={`rounded-xl border px-2.5 py-2 flex items-center gap-1.5 ${
                      ready
                        ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                        : 'avelon-border text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${ready ? 'text-emerald-600' : 'opacity-40'}`} />
                    <span className="truncate font-medium">{label}</span>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onOpenProfile}
              className="w-full min-h-[38px] px-3.5 rounded-xl bg-accent-soft text-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
            >
              {isSignedIn ? 'Manage Smart Vault' : 'Sign In to Open Vault'}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Filing Guarantee & Direct Help */}
          <div className="avelon-surface border p-5 flex flex-col justify-between gap-3.5">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    Transparent Filing Desk
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {activeCategories.length} categories · {activeServices.length} live services
                  </p>
                </div>
              </div>
              <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                <li className="flex items-center gap-2">
                  <Receipt className="w-3.5 h-3.5 text-accent shrink-0" />
                  Itemized fees shown before submission
                </li>
                <li className="flex items-center gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-accent shrink-0" />
                  Masked IDs and upload-now or upload-later choice
                </li>
                <li className="flex items-center gap-2">
                  <ClipboardList className="w-3.5 h-3.5 text-accent shrink-0" />
                  Live timeline with direct team updates
                </li>
              </ul>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onOpenApplications}
                className="min-h-[38px] px-3 rounded-xl border avelon-border hover:border-accent text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ClipboardList className="w-3.5 h-3.5 text-accent" />
                My Requests
              </button>
              <button
                type="button"
                onClick={onOpenHelp ?? onOpenProfile}
                className="min-h-[38px] px-3 rounded-xl border avelon-border hover:border-accent text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LifeBuoy className="w-3.5 h-3.5 text-accent" />
                Get Help
              </button>
            </div>
          </div>
        </div>
      </motion.section>
    </div>
  );
}

/* ============================================================================
 * 03. VERDANT VAULT — Editorial Private Advisory & Ruled Fee Ledger
 * ========================================================================== */
export function VaultHomeLayout({
  profile,
  applications,
  vaultCount,
  isMobilePreview,
  onSelectService,
  onBrowseAllServices,
  onOpenApplications,
  onOpenProfile,
}: HomeLayoutProps) {
  const { activeServices, activeCategories } = useCatalogue();
  const activeCount = applications.filter((a) => a.status !== 'Completed').length;
  const completedCount = applications.filter((a) => a.status === 'Completed').length;
  const popular = activeServices.filter((s) => s.popular).slice(0, 7);
  const latest = applications[0];

  return (
    <div className="avelon-enter space-y-10 pb-10">
      {/* Editorial Headline Block (no heavy hero box) */}
      <section className="max-w-3xl pt-2">
        <p className="text-xs font-medium text-accent tracking-wide mb-3">
          Citizen Advisory Desk · {profile.city}, {profile.state}
        </p>
        <h1
          className="font-display font-semibold tracking-tight text-slate-900 dark:text-white leading-[1.1] text-balance"
          style={{ fontSize: isMobilePreview ? '1.85rem' : 'clamp(2.2rem, 3.6vw, 3.25rem)' }}
        >
          Every statutory filing, handled with itemized clarity.
        </h1>
        <p className="mt-4 text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
          Prepare PAN, GST, Income Tax, Passport, and Land Records through one calm desk — official government fees are always separated from service charges.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => onBrowseAllServices()}
            className="min-h-[44px] px-6 rounded-lg bg-accent text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
          >
            View Complete Fee Schedule
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onOpenProfile}
            className="min-h-[44px] px-2 text-sm font-medium text-slate-700 dark:text-slate-300 border-b border-slate-400 hover:border-accent hover:text-accent transition-colors cursor-pointer"
          >
            Open Document Register ({vaultCount})
          </button>
        </div>
      </section>

      {/* Hairline-Ruled 4-Stat Strip (Zero Boxed Cards!) */}
      <section className="border-y avelon-border grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        {[
          { label: 'Active Dockets', value: String(activeCount).padStart(2, '0'), note: 'Currently in progress' },
          { label: 'Completed Filings', value: String(completedCount).padStart(2, '0'), note: 'Archived certificates' },
          { label: 'Vault Records', value: String(vaultCount).padStart(2, '0'), note: 'Masked locally' },
          { label: 'Service Categories', value: String(activeCategories.length).padStart(2, '0'), note: `${activeServices.length} live services` },
        ].map((stat) => (
          <div key={stat.label} className="py-5 px-4 sm:px-6 first:pl-0">
            <p className="text-xs text-slate-500 dark:text-slate-400">{stat.label}</p>
            <p className="font-display text-3xl font-semibold text-slate-900 dark:text-white mt-1 tabular-nums">
              {stat.value}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{stat.note}</p>
          </div>
        ))}
      </section>

      {/* Numbered Editorial Directory Index */}
      <section>
        <div className="flex items-end justify-between gap-4 pb-3 border-b avelon-border">
          <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
            Primary Service Schedule
          </h2>
          <button
            type="button"
            onClick={() => onBrowseAllServices()}
            className="text-xs font-medium text-accent hover:underline cursor-pointer"
          >
            All {activeServices.length} services →
          </button>
        </div>

        <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
          {popular.map((service, idx) => (
              <button
                key={service.id}
                type="button"
                onClick={() => onSelectService(service)}
                className="w-full py-4 px-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors cursor-pointer group"
              >
                <div className="flex items-baseline gap-4 min-w-0">
                  <span className="font-mono text-xs text-slate-400 shrink-0">
                    {String(idx + 1).padStart(2, '0')}.
                  </span>
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white group-hover:text-accent transition-colors">
                      {service.name}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {service.authorityName} · {DELIVERY_MODE_META[service.deliveryMode].shortLabel}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-4 pl-8 sm:pl-0 shrink-0 text-xs">
                  <span className="text-slate-500 dark:text-slate-400">
                    Fees per sub-service
                  </span>
                  <ArrowUpRight className="w-4 h-4 text-slate-400 group-hover:text-accent shrink-0" />
                </div>
              </button>
          ))}
        </div>
      </section>

      {/* Split Editorial Feature: Active Docket + Visual Statement */}
      <section className={`grid gap-8 items-stretch ${isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'}`}>
        <div className={`avelon-surface border p-6 flex flex-col justify-between ${isMobilePreview ? '' : 'lg:col-span-7'}`}>
          <div>
            <p className="text-xs text-accent font-medium">Latest Active Docket</p>
            {latest ? (
              <>
                <h3 className="font-display text-2xl font-semibold text-slate-900 dark:text-white mt-2">
                  {latest.serviceTitle}
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-1">
                  {latest.id} · Filed {latest.submittedAt} · {latest.status}
                </p>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-4 leading-relaxed">
                  {latest.notes}
                </p>
                <div className="mt-6 pt-4 border-t avelon-border flex items-center justify-between text-xs">
                  <span className="text-slate-500">Assigned Desk: <strong className="text-slate-900 dark:text-white">{latest.assignedTo}</strong></span>
                  <button
                    type="button"
                    onClick={onOpenApplications}
                    className="font-semibold text-accent hover:underline cursor-pointer"
                  >
                    Inspect Receipt →
                  </button>
                </div>
              </>
            ) : (
              <p className="mt-3 text-sm text-slate-500">No active dockets.</p>
            )}
          </div>
        </div>

        <div className={`relative overflow-hidden avelon-radius border avelon-border min-h-[220px] ${isMobilePreview ? '' : 'lg:col-span-5'}`}>
          <SafeImage
            src={ASSETS.onboardFees}
            alt="Translucent stepped blocks representing fee transparency"
            fallbackTitle="Fee Clarity"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#081f18]/85 via-[#081f18]/30 to-transparent" />
          <div className="absolute bottom-5 left-5 right-5 text-white">
            <p className="font-display text-lg font-semibold leading-snug">
              Zero opaque fees. Statutory amounts pass through at cost.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

/* ============================================================================
 * 04. OBSIDIAN NEO — High-Density Dark Command Console
 * ========================================================================== */
export function ObsidianHomeLayout({
  applications,
  vaultCount,
  isMobilePreview,
  onSelectService,
  onBrowseAllServices,
  onOpenApplications,
  onOpenProfile,
}: HomeLayoutProps) {
  const { activeServices, getCategoryById } = useCatalogue();
  const openCount = applications.filter((a) => a.status !== 'Completed').length;
  const doneCount = applications.filter((a) => a.status === 'Completed').length;
  const unassigned = applications.filter((a) => a.assignedTo === 'Unassigned').length;
  const launchServices = activeServices.filter((s) => s.popular).slice(0, 8);

  return (
    <div className="avelon-enter space-y-5 pb-10">
      {/* Compact Inline Telemetry Strip */}
      <section className="avelon-surface border px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 font-mono tabular-nums">
          <button type="button" onClick={onOpenApplications} className="hover:text-accent cursor-pointer">
            <span className="text-slate-500 dark:text-slate-400 mr-2">Open</span>
            <strong className="text-sm text-slate-900 dark:text-white">{openCount}</strong>
          </button>
          <button type="button" onClick={onOpenApplications} className="hover:text-accent cursor-pointer">
            <span className="text-slate-500 dark:text-slate-400 mr-2">Completed</span>
            <strong className="text-sm text-slate-900 dark:text-white">{doneCount}</strong>
          </button>
          <button type="button" onClick={onOpenProfile} className="hover:text-accent cursor-pointer">
            <span className="text-slate-500 dark:text-slate-400 mr-2">Vault Keys</span>
            <strong className="text-sm text-slate-900 dark:text-white">{vaultCount}</strong>
          </button>
          <button type="button" onClick={onOpenApplications} className="hover:text-accent cursor-pointer">
            <span className="text-slate-500 dark:text-slate-400 mr-2">Unassigned</span>
            <strong className="text-sm text-accent">{unassigned}</strong>
          </button>
        </div>
        <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400 font-mono text-[11px]">
          <ShieldCheck className="w-3.5 h-3.5 text-accent" />
          IDs Masked · Local Sandbox
        </span>
      </section>

      {/* Main 7 / 5 Command Split */}
      <section className={`grid gap-5 items-start ${isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'}`}>
        {/* Left: Dense Application Queue Console */}
        <div className={`avelon-surface border overflow-hidden ${isMobilePreview ? '' : 'lg:col-span-7'}`}>
          <div className="px-5 py-3.5 border-b avelon-border flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Active Filing Stream
            </h2>
            <button
              type="button"
              onClick={onOpenApplications}
              className="text-xs font-mono text-accent hover:underline cursor-pointer"
            >
              Inspect all ({applications.length})
            </button>
          </div>
          <div className="divide-y divide-slate-200/60 dark:divide-slate-800/90">
            {applications.map((app) => (
              <button
                key={app.id}
                type="button"
                onClick={onOpenApplications}
                className="w-full px-5 py-3.5 text-left flex items-center justify-between gap-4 hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-accent tabular-nums">{app.id}</span>
                    <span className="text-slate-400">/</span>
                    <span className="font-medium text-slate-900 dark:text-white truncate">
                      {app.serviceTitle}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1 truncate">
                    {app.applicantName} · {app.assignedTo}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                    {app.status}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {formatINR(app.totalAmount)}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Right: 2×4 Command Launch Pad */}
        <div className={`avelon-surface border p-5 ${isMobilePreview ? '' : 'lg:col-span-5'}`}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Quick Launch Pad
            </h2>
            <button
              type="button"
              onClick={() => onBrowseAllServices()}
              className="text-xs font-mono text-accent hover:underline cursor-pointer"
            >
              Index →
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {launchServices.map((service) => {
              const cat = getCategoryById(service.categoryId);
              const Icon = getCatalogueIcon(cat?.icon);
              return (
                <button
                  key={service.id}
                  type="button"
                  onClick={() => onSelectService(service)}
                  className="p-3 rounded-xl border avelon-border text-left hover:border-accent hover:bg-accent-soft transition-colors cursor-pointer flex flex-col justify-between min-h-[82px]"
                >
                  <div className="flex items-center justify-between">
                    <Icon className="w-4 h-4 text-accent" strokeWidth={1.9} />
                    <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <p className="text-xs font-semibold text-slate-900 dark:text-white mt-2 truncate">
                    {service.shortName}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Bottom Security Posture Line */}
      <section className="avelon-surface border px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-2">
          <Lock className="w-3.5 h-3.5 text-accent" />
          Role Boundary: Customer / Admin / Partner isolated
        </span>
        <span>Zero Billing Mode · Local Storage Vault</span>
      </section>
    </div>
  );
}

/* ============================================================================
 * 05. BENTO CIVIC — Modular Asymmetric 12-Col Bento Dashboard (Wallet feel)
 * ========================================================================== */
export function BentoHomeLayout({
  profile,
  applications,
  vaultCount,
  isMobilePreview,
  onSelectService,
  onBrowseAllServices,
  onOpenApplications,
  onOpenProfile,
}: HomeLayoutProps) {
  const { activeServices, activeCategories, getCategoryById } = useCatalogue();
  const [query, setQuery] = useState('');
  const latest = applications[0];
  const activeCount = applications.filter((a) => a.status !== 'Completed').length;
  const completedCount = applications.filter((a) => a.status === 'Completed').length;
  const totalGovt = applications.reduce((s, a) => s + a.govtFee, 0);
  const totalService = applications.reduce((s, a) => s + a.serviceFee, 0);
  const govtPct = totalGovt + totalService > 0 ? Math.round((totalGovt / (totalGovt + totalService)) * 100) : 40;
  const quickServices = activeServices.filter((s) => s.popular).slice(0, 6);

  return (
    <div className="avelon-enter pb-10">
      <div className={`grid gap-4 ${isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'}`}>
        {/* Block A: Hero Welcome & Search Bento (8 cols) */}
        <section className={`avelon-surface border p-6 sm:p-7 flex flex-col justify-between ${isMobilePreview ? '' : 'lg:col-span-8 min-h-[220px]'}`}>
          <div>
            <p className="text-xs font-medium text-accent mb-2">
              {profile.city}, {profile.state} · {activeCategories.length} Categories
            </p>
            <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-[1.08] text-balance">
              All your civic services, snapped into one workspace.
            </h1>
          </div>
          <div className="mt-6 flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && query.trim() && onBrowseAllServices(query.trim())}
                placeholder="Find PAN, Passport, GST, Driving Licence..."
                className="w-full min-h-[48px] pl-11 pr-4 rounded-2xl bg-slate-100 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>
            <button
              type="button"
              onClick={() => onBrowseAllServices(query.trim() || undefined)}
              className="min-h-[48px] px-5 rounded-2xl bg-accent text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              Browse All
            </button>
          </div>
        </section>

        {/* Block B: Bold Accent Status Tile (4 cols) */}
        <button
          type="button"
          onClick={onOpenApplications}
          className={`bg-accent p-6 sm:p-7 text-left flex flex-col justify-between avelon-radius cursor-pointer transition-transform hover:scale-[1.01] ${
            isMobilePreview ? '' : 'lg:col-span-4 min-h-[220px]'
          }`}
        >
          <div className="flex items-center justify-between text-xs opacity-90">
            <span>Latest Filing</span>
            <ArrowUpRight className="w-4 h-4" />
          </div>
          <div className="my-4">
            <p className="font-display text-3xl font-bold tracking-tight leading-none">
              {latest ? latest.status : 'Ready'}
            </p>
            <p className="text-sm opacity-90 mt-2">
              {latest ? latest.serviceTitle : 'Start your first application'}
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="h-1.5 rounded-full bg-white/25 overflow-hidden">
              <div className="h-full w-3/4 rounded-full bg-white" />
            </div>
            <p className="text-[11px] font-mono opacity-85">
              {latest ? `${latest.id} · ${latest.assignedTo}` : 'No pending requests'}
            </p>
          </div>
        </button>

        {/* Block C: Oversized Metric Tile (4 cols) */}
        <button
          type="button"
          onClick={onOpenApplications}
          className={`avelon-surface border p-6 text-left flex flex-col justify-between cursor-pointer hover:border-accent transition-colors ${
            isMobilePreview ? '' : 'lg:col-span-4'
          }`}
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Request Snapshot</p>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <div>
              <p className="font-display text-4xl font-bold text-slate-900 dark:text-white tabular-nums">
                {activeCount}
              </p>
              <p className="text-xs text-slate-500 mt-1">In Progress</p>
            </div>
            <div>
              <p className="font-display text-4xl font-bold text-accent tabular-nums">
                {completedCount}
              </p>
              <p className="text-xs text-slate-500 mt-1">Completed</p>
            </div>
          </div>
        </button>

        {/* Block D: Modular 3×2 Service Tiles Bento (8 cols) */}
        <section className={`avelon-surface border p-5 sm:p-6 ${isMobilePreview ? '' : 'lg:col-span-8'}`}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Popular Modules
            </h2>
            <button
              type="button"
              onClick={() => onBrowseAllServices()}
              className="text-xs font-semibold text-accent cursor-pointer"
            >
              {activeServices.length} total →
            </button>
          </div>
          <div className={`grid gap-2.5 ${isMobilePreview ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}>
            {quickServices.map((service) => {
              const cat = getCategoryById(service.categoryId);
              const Icon = getCatalogueIcon(cat?.icon);
              return (
                <button
                  key={service.id}
                  type="button"
                  onClick={() => onSelectService(service)}
                  className="rounded-2xl bg-slate-100/90 dark:bg-slate-800/70 hover:bg-accent-soft p-4 text-left transition-colors cursor-pointer group flex flex-col justify-between min-h-[100px]"
                >
                  <div className="flex items-center justify-between">
                    <Icon className="w-5 h-5 text-accent" strokeWidth={1.9} />
                    <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-accent" />
                  </div>
                  <p className="font-display text-sm font-bold text-slate-900 dark:text-white mt-3">
                    {service.shortName}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Block E: Transparent Fee Proportion Bento (6 cols) */}
        <section className={`avelon-surface border p-6 space-y-4 ${isMobilePreview ? '' : 'lg:col-span-6'}`}>
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Fee Split Transparency
            </h2>
            <span className="font-mono text-xs text-slate-500">Preview ledger</span>
          </div>
          <div className="h-4 rounded-full overflow-hidden flex bg-slate-200 dark:bg-slate-800">
            <div className="h-full bg-slate-900 dark:bg-slate-200" style={{ width: `${govtPct}%` }} />
            <div className="h-full bg-accent flex-1" />
          </div>
          <div className="grid grid-cols-2 gap-4 text-xs">
            <div>
              <p className="text-slate-500">Official Govt Fees</p>
              <p className="font-mono text-lg font-semibold text-slate-900 dark:text-white tabular-nums mt-0.5">
                {formatINR(totalGovt)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Avelon Service Fees</p>
              <p className="font-mono text-lg font-semibold text-accent tabular-nums mt-0.5">
                {formatINR(totalService)}
              </p>
            </div>
          </div>
        </section>

        {/* Block F: Stacked Mini Vault Bento (6 cols) */}
        <button
          type="button"
          onClick={onOpenProfile}
          className={`avelon-surface border p-6 text-left flex flex-col justify-between cursor-pointer hover:border-accent transition-colors ${
            isMobilePreview ? '' : 'lg:col-span-6'
          }`}
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Digital Document Vault
            </h2>
            <span className="text-xs font-semibold text-accent">{vaultCount} IDs →</span>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {['Aadhaar', 'PAN Card', 'Udyam'].map((label, i) => (
              <div
                key={label}
                className={`rounded-2xl p-3 text-xs font-semibold ${
                  i === 0
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                }`}
              >
                <p className="truncate">{label}</p>
                <p className="text-[10px] font-mono opacity-65 mt-2">••••</p>
              </div>
            ))}
          </div>
        </button>
      </div>
    </div>
  );
}
