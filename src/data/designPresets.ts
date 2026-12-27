import { DesignPresetId } from '../types/avelon';

export interface DesignPresetOption {
  id: DesignPresetId;
  index: string;
  name: string;
  archetype: string;
  summary: string;
  menuStyle: string;
  homeArrangement: string;
  servicesLayout: string;
  profileLayout: string;
  displayFont: string;
  radiusLabel: string;
  defaultDark: boolean;
  swatches: {
    canvas: string;
    surface: string;
    ink: string;
    accent: string;
  };
}

export const DESIGN_PRESETS: DesignPresetOption[] = [
  {
    id: 'civic',
    index: '01',
    name: 'Civic Sovereign',
    archetype: 'Institutional Sidebar Portal',
    summary:
      'Classic structured workspace inspired by DigiLocker & national portals — persistent left sidebar, hero search split, KPI cards, and clear form hierarchy.',
    menuStyle: 'Full 256px Left Sidebar',
    homeArrangement: 'Hero Split → 4 KPI Cards → 4-Col Grid → Tracker',
    servicesLayout: 'Structured 3-Col Fee Cards',
    profileLayout: 'Vertical Institutional Stack',
    displayFont: 'Plus Jakarta Sans',
    radiusLabel: '16px Crisp',
    defaultDark: false,
    swatches: {
      canvas: '#F4F6FA',
      surface: '#FFFFFF',
      ink: '#0F172A',
      accent: '#1B43C7',
    },
  },
  {
    id: 'express',
    index: '02',
    name: 'Bharat Express',
    archetype: 'Super-App Launcher (Mobile-First)',
    summary:
      'Zero sidebar. Compact search top bar, signature 4×2 quick-tap icon launcher grid, urgent tracking banner, horizontal service strips, and floating bottom dock.',
    menuStyle: 'Search Bar + Floating Bottom Dock',
    homeArrangement: 'Icon Launcher Grid → Urgent Strip → Category Carousels',
    servicesLayout: 'Grouped Quick-Tap Icon Tiles',
    profileLayout: 'Swipeable ID Wallet + 2×2 Shortcut Grid',
    displayFont: 'Outfit',
    radiusLabel: '22px Tactile',
    defaultDark: false,
    swatches: {
      canvas: '#FAF8F4',
      surface: '#FFFFFF',
      ink: '#18181B',
      accent: '#EA580C',
    },
  },
  {
    id: 'vault',
    index: '03',
    name: 'Verdant Vault',
    archetype: 'Editorial Advisory & Fee Ledger',
    summary:
      'Refined private-office layout with centered serif masthead, hairline-ruled stats (zero heavy boxes), numbered service directory rows, and a 2-column citizen dossier.',
    menuStyle: 'Centered Serif Top Masthead',
    homeArrangement: 'Editorial Heading → Ruled Stats → Numbered Index Rows',
    servicesLayout: 'Full-Width Fee Schedule Ledger Table',
    profileLayout: '2-Col Split (Sticky Dossier + Ruled Vault)',
    displayFont: 'Fraunces',
    radiusLabel: '10px Sharp',
    defaultDark: false,
    swatches: {
      canvas: '#F2F6F4',
      surface: '#FFFFFF',
      ink: '#0D211C',
      accent: '#0B5D4A',
    },
  },
  {
    id: 'obsidian',
    index: '04',
    name: 'Obsidian Neo',
    archetype: 'Dark Command Console & Vault',
    summary:
      'Slim 72px left icon rail + top command breadcrumb header. High-density dark filing queue on the left paired with a fast launch pad on the right.',
    menuStyle: 'Slim 72px Icon Rail + Command Bar',
    homeArrangement: 'Inline Telemetry Bar → 7/5 Queue & Launch Pad Split',
    servicesLayout: 'Compact Monospace Directory Rows',
    profileLayout: 'Metallic Vault Key Cards + Security Console',
    displayFont: 'Manrope',
    radiusLabel: '12px Precision',
    defaultDark: true,
    swatches: {
      canvas: '#0A0D12',
      surface: '#121720',
      ink: '#F8FAFC',
      accent: '#38BDF8',
    },
  },
  {
    id: 'bento',
    index: '05',
    name: 'Bento Civic',
    archetype: 'Modular Asymmetric Bento Wallet',
    summary:
      'Floating centered top pill dock over soft stone. Asymmetric 12-column bento blocks featuring a bold accent active-status tile, visual fee split bar, and stacked vault preview.',
    menuStyle: 'Floating Centered Navigation Dock',
    homeArrangement: '12-Col Asymmetric Bento (Status + Tiles + Fee Bar + Vault)',
    servicesLayout: 'Featured Wide Tiles + Modular Bento Grid',
    profileLayout: 'Modular Bento Grid (ID + Wallet + 2×2 Switches)',
    displayFont: 'Bricolage Grotesque',
    radiusLabel: '26px Bento',
    defaultDark: false,
    swatches: {
      canvas: '#ECEFF4',
      surface: '#FFFFFF',
      ink: '#111827',
      accent: '#4338CA',
    },
  },
];
