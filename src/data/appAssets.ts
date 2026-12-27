import {
  BillingAlternativeItem,
  PartnerOption,
  SecurityCheckItem,
} from '../types/avelon';

export const ASSETS = {
  heroCivic: '/src/assets/images/avelon_hero_civic_1798013922803.jpg',
  onboardDocs: '/src/assets/images/avelon_onboard_docs_1798013919174.jpg',
  onboardFees: '/src/assets/images/avelon_onboard_fees_1798013921943.jpg',
  avatarUser: '/src/assets/images/avelon_avatar_user_1798013921723.jpg',
};

export const INITIAL_PARTNERS: PartnerOption[] = [
  { id: 'pt-ops', name: 'Avelon Central Desk', type: 'Internal Ops', region: 'All India', activeCount: 14 },
  { id: 'pt-ca', name: 'Mehta & Associates (CA)', type: 'CA Partner', region: 'Gujarat & MH', activeCount: 8 },
  { id: 'pt-rto', name: 'Pathak Motor Desk', type: 'RTO Specialist', region: 'Pune & Mumbai', activeCount: 5 },
  { id: 'pt-csc', name: 'Surya Seva Kendra', type: 'Cyber Cafe Agent', region: 'Ahmedabad West', activeCount: 11 },
  { id: 'pt-loan', name: 'Verma FinServe', type: 'Insurance & Loan Partner', region: 'West Zone', activeCount: 4 },
];

export const SECURITY_CHECKS: SecurityCheckItem[] = [
  {
    id: 'sec-mask',
    title: 'Masked Identity Display',
    detail: 'Aadhaar, PAN, and phone numbers render masked by default across UI views.',
    state: 'Active in Dev',
  },
  {
    id: 'sec-upload',
    title: 'Client-Side File Sanitization',
    detail: 'Strict MIME allowlist (PDF, JPG, PNG) and 5 MB limit validated before acceptance.',
    state: 'Active in Dev',
  },
  {
    id: 'sec-consent',
    title: 'DPDP Consent Gate',
    detail: 'Explicit data-processing consent required at sign-in and before request submission.',
    state: 'Active in Dev',
  },
  {
    id: 'sec-rbac',
    title: 'Role-Separated Workspaces',
    detail: 'Customer, Admin, and Partner views isolate assignment and intake actions.',
    state: 'Active in Dev',
  },
  {
    id: 'sec-server',
    title: 'Server-Side Secrets & Encryption',
    detail: 'API keys, signed upload URLs, and encrypted document vault enforced on backend launch.',
    state: 'Ready for Launch',
  },
  {
    id: 'sec-audit',
    title: 'Immutable Audit Logs',
    detail: 'Every status change, document view, and partner assignment logged with timestamp.',
    state: 'Ready for Launch',
  },
];

export const BILLING_ALTERNATIVES: BillingAlternativeItem[] = [
  {
    area: 'Database & Auth',
    currentFreeMode: 'Firebase Firestore + Express Auth',
    futurePaidOption: 'Firebase Blaze / Managed Postgres',
    status: 'Active',
  },
  {
    area: 'OTP / Login Verification',
    currentFreeMode: 'Google Auth & Password / MPIN',
    futurePaidOption: 'MSG91 / Firebase Phone Auth / DLT SMS',
    status: 'Zero billing · Approval needed',
  },
  {
    area: 'Payments & Fee Split',
    currentFreeMode: 'Interactive fee breakup + Sandbox Receipt',
    futurePaidOption: 'Razorpay / Cashfree Route',
    status: 'Zero billing · Integrate at launch',
  },
  {
    area: 'Document Storage',
    currentFreeMode: 'Encrypted Vault Upload (5 MB max)',
    futurePaidOption: 'Cloud Storage / DigiLocker API',
    status: 'Active',
  },
  {
    area: 'Android Packaging',
    currentFreeMode: 'Responsive Web + PWA Install',
    futurePaidOption: 'Capacitor / Play Store AAB build',
    status: 'Zero billing · Free to test now',
  },
];
