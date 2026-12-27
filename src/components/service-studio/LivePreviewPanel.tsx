import React, { useState } from 'react';
import { Monitor, RotateCcw, Smartphone, Sparkles } from 'lucide-react';
import { CatalogueCategory, CatalogueService } from '../../types/catalogue';
import { CardStyle, UserProfile } from '../../types/avelon';
import { ServiceRequestPage } from '../ServiceRequestPage';

interface LivePreviewPanelProps {
  service: CatalogueService;
  category?: CatalogueCategory;
  cardStyle: CardStyle;
}

const PREVIEW_PROFILE: UserProfile = {
  fullName: 'Aarav Preview',
  phone: '9876543210',
  email: 'preview@avelon.app',
  city: 'Mumbai',
  state: 'Maharashtra',
  avatarUrl: '',
  dpdpConsentAccepted: true,
  twoFactorPreview: false,
};

export const LivePreviewPanel: React.FC<LivePreviewPanelProps> = ({
  service,
  category,
  cardStyle,
}) => {
  const [viewport, setViewport] = useState<'mobile' | 'desktop'>('mobile');
  const [resetKey, setResetKey] = useState(0);

  return (
    <div className="w-full min-w-0 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
        <div className="flex items-start sm:items-center gap-2 text-xs text-slate-700 dark:text-slate-200 min-w-0">
          <Sparkles className="w-4 h-4 text-accent shrink-0 mt-0.5 sm:mt-0" />
          <span>
            <strong>Live Sandbox Preview:</strong> Test Overview, Form Validation, Conditions, and Steps without saving or submitting real requests.
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
              viewport === 'mobile'
                ? 'border-accent bg-accent text-white'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" /> Mobile
          </button>
          <button
            type="button"
            onClick={() => setViewport('desktop')}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
              viewport === 'desktop'
                ? 'border-accent bg-accent text-white'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" /> Desktop
          </button>
          <button
            type="button"
            onClick={() => setResetKey((k) => k + 1)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Restart
          </button>
        </div>
      </div>

      <div className="flex justify-center rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-950/60 p-2 sm:p-4 overflow-hidden">
        <div
          className={`transition-all rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 shadow-sm overflow-y-auto overflow-x-hidden max-h-[72vh] p-3 sm:p-4 w-full ${
            viewport === 'mobile' ? 'max-w-[390px]' : ''
          }`}
        >
          <ServiceRequestPage
            key={`${service.id}_${resetKey}_${viewport}`}
            service={service}
            category={category}
            profile={PREVIEW_PROFILE}
            vaultDocs={[]}
            cardStyle={cardStyle}
            isMobilePreview={viewport === 'mobile'}
            previewMode={true}
            onBack={() => setResetKey((k) => k + 1)}
            onSubmitted={() => {
              // Simulated submission stays inside preview
            }}
            onViewRequests={() => setResetKey((k) => k + 1)}
            onOpenReceipt={() => {
              // Preview only
            }}
          />
        </div>
      </div>
    </div>
  );
};
