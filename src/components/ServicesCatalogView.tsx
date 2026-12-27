import { useMemo } from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useCatalogue } from '../context/CatalogueContext';
import { CardStyle, DesignPresetId } from '../types/avelon';
import { CatalogueService } from '../types/catalogue';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';
import { getCatalogueIcon } from './ServiceIcon';

interface ServicesCatalogViewProps {
  initialQuery?: string;
  initialCategoryId?: string;
  cardStyle: CardStyle;
  designPreset: DesignPresetId;
  isMobilePreview: boolean;
  onSelectService: (service: CatalogueService) => void;
  onClearSearch?: () => void;
}

interface MainCategoryGroup {
  id: string;
  title: string;
  categoryIds: string[];
}

const MAIN_CATEGORY_GROUPS: MainCategoryGroup[] = [
  {
    id: 'govt-documents',
    title: 'Government Documents & IDs',
    categoryIds: [
      'pan-services',
      'aadhaar-services',
      'passport-services',
      'voter-id-services',
      'dl-rto-services',
      'vehicle-rc-services',
    ],
  },
  {
    id: 'certificates-land',
    title: 'Certificates, Land & Legal',
    categoryIds: [
      'govt-certificates',
      'birth-death-certs',
      'marriage-registration',
      'caste-income-domicile',
      'land-property-records',
      'other-citizen-services',
    ],
  },
  {
    id: 'business-tax',
    title: 'Business & Tax Services',
    categoryIds: [
      'gst-services',
      'udyam-msme-services',
      'income-tax-itr',
      'business-registration',
      'company-llp',
      'fssai-services',
      'trade-licence',
      'shop-establishment',
      'trademark-ip',
      'dsc-services',
    ],
  },
  {
    id: 'welfare-education',
    title: 'EPFO, Welfare & Education',
    categoryIds: [
      'epfo-pf',
      'esic-services',
      'scholarships',
      'govt-jobs-exams',
      'govt-schemes',
    ],
  },
  {
    id: 'finance-utility',
    title: 'Banking, Finance & Utility',
    categoryIds: [
      'banking-financial',
      'insurance-services',
      'loan-credit',
      'utility-payments',
    ],
  },
];

const TILE_STYLES = [
  { backgroundColor: 'var(--avelon-tile-1-bg)', color: 'var(--avelon-tile-1-fg)' },
  { backgroundColor: 'var(--avelon-tile-2-bg)', color: 'var(--avelon-tile-2-fg)' },
  { backgroundColor: 'var(--avelon-tile-3-bg)', color: 'var(--avelon-tile-3-fg)' },
  { backgroundColor: 'var(--avelon-tile-4-bg)', color: 'var(--avelon-tile-4-fg)' },
];

export function ServicesCatalogView({
  initialQuery = '',
  cardStyle,
  isMobilePreview,
  onSelectService,
  onClearSearch,
}: ServicesCatalogViewProps) {
  const { activeServices, getCategoryById } = useCatalogue();
  const trimmedQuery = initialQuery.trim();

  const surfaceCls =
    cardStyle === 'elevated'
      ? 'avelon-surface border avelon-border shadow-sm'
      : 'avelon-surface border avelon-border';

  const matchingServices = useMemo(() => {
    if (!trimmedQuery) return activeServices;
    const q = trimmedQuery.toLowerCase();
    return activeServices.filter((svc) => {
      const cat = getCategoryById(svc.categoryId);
      return (
        svc.name.toLowerCase().includes(q) ||
        svc.shortName.toLowerCase().includes(q) ||
        svc.tagline.toLowerCase().includes(q) ||
        svc.description.toLowerCase().includes(q) ||
        svc.authorityName.toLowerCase().includes(q) ||
        (cat?.name.toLowerCase().includes(q) ?? false) ||
        svc.options.some((o) => o.active && o.label.toLowerCase().includes(q))
      );
    });
  }, [activeServices, trimmedQuery, getCategoryById]);

  const sections = useMemo(() => {
    const usedIds = new Set<string>();
    const grouped: { id: string; title: string; items: CatalogueService[] }[] = [];

    for (const group of MAIN_CATEGORY_GROUPS) {
      const items = matchingServices.filter((svc) => group.categoryIds.includes(svc.categoryId));
      if (items.length > 0) {
        items.sort(
          (a, b) =>
            group.categoryIds.indexOf(a.categoryId) - group.categoryIds.indexOf(b.categoryId)
        );
        for (const item of items) usedIds.add(item.id);
        grouped.push({ id: group.id, title: group.title, items });
      }
    }

    const extras = matchingServices.filter((svc) => !usedIds.has(svc.id));
    if (extras.length > 0) {
      grouped.push({ id: 'other-services', title: 'Other Services', items: extras });
    }

    return grouped;
  }, [matchingServices]);

  const gridColsClass = isMobilePreview
    ? 'grid-cols-4 gap-x-2 gap-y-5'
    : 'grid-cols-4 sm:grid-cols-5 md:grid-cols-6 gap-x-2 gap-y-5 sm:gap-5';

  return (
    <div className={`space-y-4 sm:space-y-5 pb-12 ${isMobilePreview ? 'max-w-md mx-auto' : ''}`}>
      {trimmedQuery && (
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Results for <span className="font-semibold text-slate-900 dark:text-white">&ldquo;{trimmedQuery}&rdquo;</span>
          </p>
          {onClearSearch && (
            <button
              type="button"
              onClick={onClearSearch}
              className="inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Show all
            </button>
          )}
        </div>
      )}

      {sections.length === 0 ? (
        <div className={`${surfaceCls} p-8 text-center space-y-3`}>
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            No matching services found
          </p>
          {onClearSearch && (
            <button
              type="button"
              onClick={onClearSearch}
              className="px-4 py-2 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
            >
              Show All Services
            </button>
          )}
        </div>
      ) : (
        sections.map((section, groupIdx) => (
          <motion.section
            key={section.id}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.36, delay: Math.min(groupIdx * 0.05, 0.2), ease: AVELON_EASE }}
            className={`${surfaceCls} p-4 sm:p-6`}
          >
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white mb-4">
              {section.title}
            </h2>

            <div className={`grid ${gridColsClass}`}>
              {section.items.map((service, idx) => {
                const cat = getCategoryById(service.categoryId);
                const Icon = getCatalogueIcon(cat?.icon);
                const tileStyle = TILE_STYLES[(groupIdx + idx) % TILE_STYLES.length];

                return (
                  <motion.button
                    key={service.id}
                    type="button"
                    initial={{ opacity: 0, y: 10, scale: 0.92 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{
                      ...AVELON_SPRING,
                      delay: Math.min(groupIdx * 0.04 + idx * 0.02, 0.28),
                    }}
                    whileHover={{ y: -3 }}
                    whileTap={{ scale: 0.92 }}
                    onClick={() => onSelectService(service)}
                    className="group flex flex-col items-center text-center gap-2 cursor-pointer min-h-[44px]"
                  >
                    <span
                      className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl flex items-center justify-center transition-shadow group-hover:shadow-md"
                      style={tileStyle}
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
        ))
      )}
    </div>
  );
}
