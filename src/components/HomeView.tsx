import { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileCheck2,
  Lock,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { ASSETS } from '../data/appAssets';
import { useCatalogue } from '../context/CatalogueContext';
import {
  ApplicationRecord,
  CardStyle,
  DesignPresetId,
  UserProfile,
} from '../types/avelon';
import { CatalogueService, DELIVERY_MODE_META } from '../types/catalogue';
import { formatINR } from '../utils/security';
import { SafeImage } from './SafeImage';
import { getCatalogueIcon } from './ServiceIcon';
import {
  BentoHomeLayout,
  ExpressHomeLayout,
  ObsidianHomeLayout,
  VaultHomeLayout,
} from './themes/HomeLayouts';

interface HomeViewProps {
  profile: UserProfile;
  applications: ApplicationRecord[];
  vaultCount: number;
  isSignedIn: boolean;
  cardStyle: CardStyle;
  designPreset: DesignPresetId;
  isMobilePreview: boolean;
  showSecurityNotes: boolean;
  onSelectService: (service: CatalogueService) => void;
  onBrowseAllServices: (searchSeed?: string) => void;
  onOpenApplications: () => void;
  onOpenProfile: () => void;
  onOpenHelp?: () => void;
  onOpenLogin?: () => void;
}

export function HomeView(props: HomeViewProps) {
  const {
    profile,
    applications,
    vaultCount,
    isSignedIn,
    cardStyle,
    designPreset,
    isMobilePreview,
    showSecurityNotes,
    onSelectService,
    onBrowseAllServices,
    onOpenApplications,
    onOpenProfile,
  } = props;

  const [query, setQuery] = useState('');
  const { activeServices, activeCategories, getCategoryById } = useCatalogue();

  const popularServices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeServices.filter((s) => s.popular).slice(0, 8);
    return activeServices
      .filter((s) => {
        const cat = getCategoryById(s.categoryId);
        return (
          s.name.toLowerCase().includes(q) ||
          s.shortName.toLowerCase().includes(q) ||
          s.tagline.toLowerCase().includes(q) ||
          s.authorityName.toLowerCase().includes(q) ||
          (cat?.name.toLowerCase().includes(q) ?? false) ||
          s.options.some((o) => o.label.toLowerCase().includes(q))
        );
      })
      .slice(0, 8);
  }, [query, activeServices, getCategoryById]);

  if (designPreset === 'express') return <ExpressHomeLayout {...props} />;
  if (designPreset === 'vault') return <VaultHomeLayout {...props} />;
  if (designPreset === 'obsidian') return <ObsidianHomeLayout {...props} />;
  if (designPreset === 'bento') return <BentoHomeLayout {...props} />;

  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  const heroSurface = 'avelon-surface border';

  const activeCount = applications.filter((a) => a.status !== 'Completed').length;
  const completedCount = applications.filter((a) => a.status === 'Completed').length;
  const pendingAssignment = applications.filter((a) => a.assignedTo === 'Unassigned').length;
  const recentApp = applications[0];

  const firstName = isSignedIn ? profile.fullName.split(' ')[0] || 'Citizen' : 'Guest';

  return (
    <div className="avelon-enter space-y-6 pb-8">
      {/* Greeting & Search Focal Header */}
      <section
        className={`relative overflow-hidden rounded-2xl ${heroSurface} grid ${
          isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
        } items-stretch`}
      >
        <div className={`${isMobilePreview ? 'p-5' : 'p-6 sm:p-8 lg:col-span-8'} flex flex-col justify-between`}>
          <div>
            <p className="text-xs font-medium text-accent mb-1.5">
              Welcome back · {profile.city}, {profile.state}
            </p>
            <h1
              className="font-display font-bold tracking-tight text-slate-900 dark:text-white leading-tight text-balance"
              style={{ fontSize: isMobilePreview ? '1.5rem' : 'clamp(1.65rem, 2.6vw, 2.25rem)' }}
            >
              Good day, {firstName}. What service do you need today?
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-xl">
              Apply once with transparent government and service fee breakup. Our team and verified partners handle the department filing for you.
            </p>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && query.trim()) {
                    onBrowseAllServices(query.trim());
                  }
                }}
                placeholder="Search PAN, Aadhaar, GST, Licence, Passport, Land..."
                className="w-full min-h-[46px] pl-10 pr-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-accent"
              />
            </div>
            <button
              type="button"
              onClick={() => onBrowseAllServices(query.trim() || undefined)}
              className="min-h-[46px] px-5 rounded-xl bg-accent text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Explore Services
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {!isMobilePreview && (
          <div className="hidden lg:block lg:col-span-4 relative min-h-[210px] border-l border-slate-200 dark:border-slate-800">
            <SafeImage
              src={ASSETS.heroCivic}
              alt="Modern civic services atrium"
              fallbackTitle="Avelon Civic Desk"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/20 to-transparent" />
            <div className="absolute bottom-4 left-5 right-5 text-white">
              <p className="text-xs font-medium opacity-90">Transparent pricing model</p>
              <p className="text-sm font-semibold mt-0.5 leading-snug">
                Govt fee + Avelon fee shown upfront before every payment.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Summary Metric Strip (Full Width, Tabular Figures) */}
      <section
        className={`grid gap-3 ${
          isMobilePreview ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'
        }`}
      >
        <button
          type="button"
          onClick={onOpenApplications}
          className={`${cardSurface} rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer`}
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Active Requests</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
            {activeCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            In verification or review
          </p>
        </button>

        <button
          type="button"
          onClick={onOpenApplications}
          className={`${cardSurface} rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer`}
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Completed Filings</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
            {completedCount}
          </p>
          <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
            Certificates archived
          </p>
        </button>

        <button
          type="button"
          onClick={onOpenProfile}
          className={`${cardSurface} rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer`}
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Vault Documents</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
            {vaultCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Masked preview ready
          </p>
        </button>

        <button
          type="button"
          onClick={onOpenApplications}
          className={`${cardSurface} rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer`}
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Awaiting Intake</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
            {pendingAssignment}
          </p>
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
            Admin queue preview
          </p>
        </button>
      </section>

      {/* Popular Services Grid */}
      <section>
        <div className="flex items-end justify-between gap-4 mb-4">
          <div>
            <h2 className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
              {query.trim() ? 'Matching Services' : 'Popular Digital Services'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Select any service to choose a sub-service and see exact charges inside
            </p>
          </div>
          <button
            type="button"
            onClick={() => onBrowseAllServices()}
            className="text-xs font-semibold text-accent hover:opacity-80 inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer"
          >
            View all {activeServices.length} ({activeCategories.length} categories)
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {popularServices.length === 0 ? (
          <div className={`${cardSurface} rounded-2xl p-8 text-center`}>
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No services match &ldquo;{query}&rdquo;.
            </p>
            <button
              type="button"
              onClick={() => setQuery('')}
              className="mt-3 text-xs font-semibold text-accent hover:opacity-80 cursor-pointer"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div
            className={`grid gap-3 ${
              isMobilePreview ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
            }`}
          >
            {popularServices.map((service) => {
              const cat = getCategoryById(service.categoryId);
              const Icon = getCatalogueIcon(cat?.icon);
              const modeMeta = DELIVERY_MODE_META[service.deliveryMode];
              return (
                <button
                  key={service.id}
                  type="button"
                  onClick={() => onSelectService(service)}
                  className={`${cardSurface} group rounded-2xl p-4 text-left flex flex-col justify-between min-h-[144px] hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer`}
                >
                  <div>
                    <div className="w-9 h-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center mb-3">
                      <Icon className="w-[18px] h-[18px]" strokeWidth={1.85} />
                    </div>
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                      {isMobilePreview ? service.shortName : service.name}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {cat?.shortLabel || 'Service'}
                    </p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs gap-2">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {modeMeta.shortLabel}
                    </span>
                    <span className="font-semibold text-accent shrink-0">
                      Open →
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Application + Fee Clarity Split */}
      <section
        className={`grid gap-4 items-stretch ${
          isMobilePreview ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
        }`}
      >
        {/* Latest Application Tracker */}
        <div
          className={`${cardSurface} rounded-2xl p-5 sm:p-6 ${
            isMobilePreview ? '' : 'lg:col-span-7'
          } flex flex-col justify-between`}
        >
          <div>
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Latest Application Status
              </h2>
              <button
                type="button"
                onClick={onOpenApplications}
                className="text-xs font-semibold text-accent hover:opacity-80 whitespace-nowrap shrink-0 cursor-pointer"
              >
                All applications
              </button>
            </div>

            {recentApp ? (
              <div className="mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {recentApp.serviceTitle}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                      {recentApp.id} · Updated {recentApp.updatedAt}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-accent">
                    {recentApp.status}
                  </span>
                </div>

                {/* Progress Steps */}
                <div className="mt-5 grid grid-cols-4 gap-2">
                  {(['Submitted', 'Admin Verified', 'Assigned', 'Completed'] as const).map(
                    (stage, idx) => {
                      const order = ['Submitted', 'Admin Verified', 'Assigned', 'In Review', 'Completed'];
                      const currentIdx = order.indexOf(recentApp.status);
                      const stageMap = [0, 1, 2, 4];
                      const active = currentIdx >= stageMap[idx];
                      return (
                        <div key={stage}>
                          <div
                            className={`h-1.5 rounded-full ${
                              active ? 'bg-accent' : 'bg-slate-200 dark:bg-slate-800'
                            }`}
                          />
                          <p className="mt-1.5 text-[11px] text-slate-600 dark:text-slate-400 truncate">
                            {stage}
                          </p>
                        </div>
                      );
                    }
                  )}
                </div>

                <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Handler: <strong className="text-slate-800 dark:text-slate-200">{recentApp.assignedTo}</strong>
                  </span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    Govt {formatINR(recentApp.govtFee)} · Service {formatINR(recentApp.serviceFee)}
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-sm text-slate-500">
                No applications submitted yet. Choose any service above to start.
              </p>
            )}
          </div>
        </div>

        {/* How Avelon Works */}
        <div
          className={`${cardSurface} rounded-2xl p-5 sm:p-6 ${
            isMobilePreview ? '' : 'lg:col-span-5'
          } flex flex-col justify-between`}
        >
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              How Fulfillment Works
            </h2>
            <ol className="mt-4 space-y-3 text-xs text-slate-600 dark:text-slate-400">
              <li className="flex items-start gap-2.5">
                <span className="font-mono font-semibold text-accent shrink-0">01</span>
                <span>Choose a service, review the document checklist, and see Govt vs. Service fees upfront.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="font-mono font-semibold text-accent shrink-0">02</span>
                <span>Upload details securely. Avelon Admin verifies the intake before assignment.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="font-mono font-semibold text-accent shrink-0">03</span>
                <span>Internal desk or verified CA / RTO / Seva partner completes and delivers your receipt.</span>
              </li>
            </ol>
          </div>

          {showSecurityNotes && (
            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-accent shrink-0" />
              <span>Security baseline active: masked IDs, consent gate &amp; zero billing.</span>
            </div>
          )}
        </div>
      </section>

      {/* Bottom Quiet Assurance Row */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
        <div className="flex items-center gap-2.5">
          <FileCheck2 className="w-4 h-4 text-accent shrink-0" />
          <span>Upfront Govt fee &amp; service fee receipt on every filing</span>
        </div>
        <div className="flex items-center gap-2.5">
          <Lock className="w-4 h-4 text-accent shrink-0" />
          <span>Privacy-first masked display for Aadhaar, PAN &amp; phone</span>
        </div>
        <div className="flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />
          <span>Built to onboard services step by step with your approval</span>
        </div>
      </section>
    </div>
  );
}
