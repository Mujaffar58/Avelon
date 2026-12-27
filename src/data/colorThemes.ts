import { ExpressColorId } from '../types/avelon';

export interface ExpressColorTheme {
  id: ExpressColorId;
  index: string;
  name: string;
  tag: string;
  description: string;
  swatches: {
    canvas: string;
    surface: string;
    border: string;
    accent: string;
    soft: string;
    ink: string;
    banner: string;
    bannerAccent: string;
  };
}

export const EXPRESS_COLOR_THEMES: ExpressColorTheme[] = [
  {
    id: 'saffron',
    index: '01',
    name: 'Bharat Saffron',
    tag: 'Original Approved',
    description:
      'Preserved original Bharat Express palette — warm pearl canvas, energetic vermilion-saffron actions, and deep charcoal banner.',
    swatches: {
      canvas: '#FAF8F4',
      surface: '#FFFFFF',
      border: '#E8E1D5',
      accent: '#EA580C',
      soft: '#FFF2EB',
      ink: '#18181B',
      banner: '#111827',
      bannerAccent: '#FDBA74',
    },
  },
  {
    id: 'crimson',
    index: '02',
    name: 'Crimson Sovereign',
    tag: 'From Your App',
    description:
      'Matched to your attached dashboard screenshot — deep imperial maroon/burgundy primary, warm ivory-blush canvas, soft rose surfaces, and warm bronze accents.',
    swatches: {
      canvas: '#FAF6F5',
      surface: '#FFFFFF',
      border: '#E9DDDB',
      accent: '#7C0B23',
      soft: '#F5ECEB',
      ink: '#141010',
      banner: '#420714',
      bannerAccent: '#F4C7CE',
    },
  },
  {
    id: 'peacock',
    index: '03',
    name: 'Peacock Teal',
    tag: 'Fresh Option',
    description:
      'Clean mint-mist background with authoritative peacock teal actions — calm, modern, and distinct from generic blue civic apps.',
    swatches: {
      canvas: '#F4F8F8',
      surface: '#FFFFFF',
      border: '#D5E5E3',
      accent: '#0F766E',
      soft: '#E6F5F3',
      ink: '#0E1F20',
      banner: '#0B2E2B',
      bannerAccent: '#99F6E4',
    },
  },
  {
    id: 'indigo',
    index: '04',
    name: 'Royal Indigo',
    tag: 'Fresh Option',
    description:
      'Crisp cool-white canvas with saturated royal indigo actions — classic digital payments clarity with elevated polish.',
    swatches: {
      canvas: '#F5F6FB',
      surface: '#FFFFFF',
      border: '#DCE0F0',
      accent: '#3730A3',
      soft: '#ECEFFE',
      ink: '#111328',
      banner: '#1E1B4B',
      bannerAccent: '#C7D2FE',
    },
  },
  {
    id: 'forest',
    index: '05',
    name: 'Forest Bronze',
    tag: 'Fresh Option',
    description:
      'Grounded sage-white canvas with deep forest green primary and warm bronze icon undertones — ideal for trust, tax, and land records.',
    swatches: {
      canvas: '#F6F8F5',
      surface: '#FFFFFF',
      border: '#D8E2D9',
      accent: '#14532D',
      soft: '#E8F3EC',
      ink: '#101A13',
      banner: '#0F2B1A',
      bannerAccent: '#FDE68A',
    },
  },
  {
    id: 'plum',
    index: '06',
    name: 'Midnight Plum',
    tag: 'Fresh Option',
    description:
      'Subtle lavender-stone canvas paired with rich royal plum buttons — gives Avelon a bold, memorable fintech identity.',
    swatches: {
      canvas: '#F7F5FA',
      surface: '#FFFFFF',
      border: '#E2DAEE',
      accent: '#6D28D9',
      soft: '#F1ECFB',
      ink: '#161024',
      banner: '#2A124D',
      bannerAccent: '#DDD6FE',
    },
  },
];
