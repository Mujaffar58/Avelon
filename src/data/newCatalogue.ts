import {
  AssignedTeamOption,
  CatalogueCategory,
  CatalogueService,
  CatalogueState,
  DEFAULT_CUSTOMER_STATUSES,
  DEFAULT_PROCESSING_STAGES,
  DeliveryMode,
  ServiceOptionConfig,
  SimpleDocConfig,
  SimpleFieldConfig,
} from '../types/catalogue';

type OptSeed = [id: string, label: string, description: string, feeAmount: number, turnaround?: string];
type DocSeed = [id: string, label: string, description: string, required?: boolean, showWhenOptionIds?: string[]];

interface SvcSeed {
  id: string;
  categoryId: string;
  name: string;
  shortName?: string;
  tagline: string;
  description: string;
  authorityName: string;
  deliveryMode: DeliveryMode;
  assignedTeam: AssignedTeamOption;
  popular?: boolean;
  baseFee?: number;
  consultationFee?: number;
  options: OptSeed[];
  fields?: SimpleFieldConfig[];
  docs?: DocSeed[];
  instructions?: string;
  visitNote?: string;
  partnerNote?: string;
  disclaimer?: string;
}

function makeField(
  id: string,
  label: string,
  type: SimpleFieldConfig['type'],
  opts: Partial<Omit<SimpleFieldConfig, 'id' | 'label' | 'type'>> = {}
): SimpleFieldConfig {
  return {
    id,
    label,
    type,
    required: opts.required ?? false,
    ...opts,
  };
}

function buildService(seed: SvcSeed, sortOrder: number): CatalogueService {
  const options: ServiceOptionConfig[] = seed.options.map(
    ([id, label, description, feeAmount, turnaround]) => ({
      id,
      label,
      description,
      feeAmount,
      turnaround: turnaround || 'Team confirms timeline',
      active: true,
    })
  );
  const documents: SimpleDocConfig[] = (seed.docs || []).map(
    ([id, label, description, required, showWhenOptionIds]) => ({
      id,
      label,
      description,
      required: required ?? false,
      ...(showWhenOptionIds && showWhenOptionIds.length > 0 ? { showWhenOptionIds } : {}),
    })
  );

  return {
    id: seed.id,
    slug: seed.id,
    categoryId: seed.categoryId,
    name: seed.name,
    shortName: seed.shortName || seed.name,
    tagline: seed.tagline,
    description: seed.description,
    authorityName: seed.authorityName,
    deliveryMode: seed.deliveryMode,
    active: true,
    popular: Boolean(seed.popular),
    sortOrder,
    assignedTeam: seed.assignedTeam,
    options,
    fields: seed.fields || [],
    documents,
    payNowEnabled: true,
    consultFirstEnabled: true,
    baseAssistanceFee: seed.baseFee ?? (options[0]?.feeAmount || 0),
    consultationFee: seed.consultationFee ?? 0,
    customerInstructions:
      seed.instructions ||
      'Pick a sub-service, share basic details, and choose Upload Now or Upload Later. Our team handles the rest with you.',
    visitNote: seed.visitNote,
    partnerNote: seed.partnerNote,
    disclaimer:
      seed.disclaimer ||
      'AVELON provides independent filing assistance and coordination. Official approvals, fees, and timelines are governed solely by the respective authority.',
    processingStages: [...DEFAULT_PROCESSING_STAGES],
    customerStatuses: [...DEFAULT_CUSTOMER_STATUSES],
  };
}

export const INITIAL_CATEGORIES: CatalogueCategory[] = [
  { id: 'pan-services', name: 'PAN Card', shortLabel: 'PAN Card', slug: 'pan-services', description: 'New PAN, correction, reprint, PAN–Aadhaar linking, and TAN.', icon: 'CreditCard', sortOrder: 1, active: true },
  { id: 'aadhaar-services', name: 'Aadhaar', shortLabel: 'Aadhaar', slug: 'aadhaar-services', description: 'Address update, PVC card, document refresh, mobile/biometric & enrolment prep.', icon: 'Fingerprint', sortOrder: 2, active: true },
  { id: 'passport-services', name: 'Passport', shortLabel: 'Passport', slug: 'passport-services', description: 'New passport, reissue, correction, Tatkaal, and PCC.', icon: 'Globe', sortOrder: 3, active: true },
  { id: 'voter-id-services', name: 'Voter ID', shortLabel: 'Voter ID', slug: 'voter-id-services', description: 'New EPIC, correction, shifting, replacement, overseas & deletion.', icon: 'Vote', sortOrder: 4, active: true },
  { id: 'dl-rto-services', name: 'Driving Licence & RTO', shortLabel: 'Driving & RTO', slug: 'dl-rto-services', description: 'Learner licence, new DL, renewal, duplicate, IDP & e-Challan.', icon: 'Car', sortOrder: 5, active: true },
  { id: 'vehicle-rc-services', name: 'Vehicle Registration', shortLabel: 'Vehicle RC', slug: 'vehicle-rc-services', description: 'RC transfer, duplicate RC, hypothecation removal, NOC & HSRP.', icon: 'Truck', sortOrder: 6, active: true },
  { id: 'gst-services', name: 'GST', shortLabel: 'GST', slug: 'gst-services', description: 'Registration, amendment, cancellation, returns, LUT, notices & refunds.', icon: 'ReceiptText', sortOrder: 7, active: true },
  { id: 'udyam-msme-services', name: 'Udyam (MSME)', shortLabel: 'Udyam MSME', slug: 'udyam-msme-services', description: 'New Udyam registration, updates & certificate download.', icon: 'Building2', sortOrder: 8, active: true },
  { id: 'income-tax-itr', name: 'Income Tax & ITR', shortLabel: 'Income Tax', slug: 'income-tax-itr', description: 'ITR filing, revised returns, TDS, refund re-issue & notices.', icon: 'FileSpreadsheet', sortOrder: 9, active: true },
  { id: 'govt-certificates', name: 'Government Certificates', shortLabel: 'Certificates', slug: 'govt-certificates', description: 'Ration card, senior citizen, character & solvency certificates.', icon: 'FileBadge2', sortOrder: 10, active: true },
  { id: 'birth-death-certs', name: 'Birth & Death Certificate', shortLabel: 'Birth & Death', slug: 'birth-death-certs', description: 'Birth and death certificate registration, corrections & copies.', icon: 'Baby', sortOrder: 11, active: true },
  { id: 'marriage-registration', name: 'Marriage Registration', shortLabel: 'Marriage Reg', slug: 'marriage-registration', description: 'Marriage registration filing, duplicate certificate & corrections.', icon: 'Heart', sortOrder: 12, active: true },
  { id: 'caste-income-domicile', name: 'Caste, Income & Domicile', shortLabel: 'Caste & Income', slug: 'caste-income-domicile', description: 'Income, caste, NCL, EWS & domicile certificates.', icon: 'ScrollText', sortOrder: 13, active: true },
  { id: 'land-property-records', name: 'Land Records & Property', shortLabel: 'Land & Property', slug: 'land-property-records', description: '7/12, 8A, mutation, EC, certified copies & property tax.', icon: 'MapPin', sortOrder: 14, active: true },
  { id: 'business-registration', name: 'Business Registration', shortLabel: 'Business Reg', slug: 'business-registration', description: 'Proprietorship, partnership, IEC, GeM & Startup India.', icon: 'Briefcase', sortOrder: 15, active: true },
  { id: 'company-llp', name: 'Company & LLP', shortLabel: 'Company & LLP', slug: 'company-llp', description: 'Pvt Ltd, LLP, OPC, Section 8, DIR-3 KYC & annual ROC.', icon: 'Landmark', sortOrder: 16, active: true },
  { id: 'fssai-services', name: 'FSSAI Food Licence', shortLabel: 'FSSAI Food', slug: 'fssai-services', description: 'Basic, State & Central FSSAI licence and renewals.', icon: 'Utensils', sortOrder: 17, active: true },
  { id: 'trade-licence', name: 'Trade Licence', shortLabel: 'Trade Licence', slug: 'trade-licence', description: 'New municipal trade licence and renewal.', icon: 'Store', sortOrder: 18, active: true },
  { id: 'shop-establishment', name: 'Shop & Establishment', shortLabel: 'Shop Act', slug: 'shop-establishment', description: 'Gumasta / Shop & Establishment registration and renewal.', icon: 'Building', sortOrder: 19, active: true },
  { id: 'trademark-ip', name: 'Trademark & IP', shortLabel: 'Trademark & IP', slug: 'trademark-ip', description: 'TM search, filing, objection reply & renewal.', icon: 'Award', sortOrder: 20, active: true },
  { id: 'dsc-services', name: 'Digital Signature (DSC)', shortLabel: 'DSC Token', slug: 'dsc-services', description: 'Class 3 Signing, Combo & DGFT digital signature certificates.', icon: 'KeyRound', sortOrder: 21, active: true },
  { id: 'epfo-pf', name: 'EPFO & PF', shortLabel: 'EPFO & PF', slug: 'epfo-pf', description: 'PF withdrawal, transfer, KYC, employer code & ECR returns.', icon: 'Wallet', sortOrder: 22, active: true },
  { id: 'esic-services', name: 'ESIC', shortLabel: 'ESIC', slug: 'esic-services', description: 'Employer ESIC registration & monthly return assistance.', icon: 'HeartPulse', sortOrder: 23, active: true },
  { id: 'scholarships', name: 'Government Scholarships', shortLabel: 'Scholarships', slug: 'scholarships', description: 'NSP, Digital Gujarat, MahaDBT & state scholarship filing.', icon: 'GraduationCap', sortOrder: 24, active: true },
  { id: 'govt-jobs-exams', name: 'Government Jobs & Exams', shortLabel: 'Govt Jobs', slug: 'govt-jobs-exams', description: 'Exam form filing, OTR profile & admit card help.', icon: 'FileCheck2', sortOrder: 25, active: true },
  { id: 'banking-financial', name: 'Banking & Financial', shortLabel: 'Banking', slug: 'banking-financial', description: 'Re-KYC, DBT seeding, nominee updates & FASTag.', icon: 'Banknote', sortOrder: 26, active: true },
  { id: 'insurance-services', name: 'Insurance', shortLabel: 'Insurance', slug: 'insurance-services', description: 'Motor, health, term life & commercial insurance quotes.', icon: 'ShieldCheck', sortOrder: 27, active: true },
  { id: 'loan-credit', name: 'Loans & Credit', shortLabel: 'Loans & Credit', slug: 'loan-credit', description: 'Personal, business, home, vehicle loans & credit reports.', icon: 'Coins', sortOrder: 28, active: true },
  { id: 'utility-payments', name: 'Utility Bills & Connections', shortLabel: 'Bills & Utility', slug: 'utility-payments', description: 'Bill lookup, name transfer & new utility connections.', icon: 'Zap', sortOrder: 29, active: true },
  { id: 'govt-schemes', name: 'Government Schemes', shortLabel: 'Govt Schemes', slug: 'govt-schemes', description: 'Ayushman Bharat, PM-Kisan, e-Shram, PM Surya Ghar & Vishwakarma.', icon: 'HeartHandshake', sortOrder: 30, active: true },
  { id: 'other-citizen-services', name: 'Legal & Citizen Services', shortLabel: 'Legal & Citizen', slug: 'other-citizen-services', description: 'Rent agreements, affidavits, police verification, gazette & apostille.', icon: 'FileText', sortOrder: 31, active: true },
];

const SERVICE_SEEDS: SvcSeed[] = [
  // 1. PAN Card
  {
    id: 'pan-card',
    categoryId: 'pan-services',
    name: 'PAN Card',
    shortName: 'PAN Card',
    tagline: 'New PAN, correction, reprint, Aadhaar link & TAN',
    description: 'Choose any PAN-related service below—fresh PAN card, correction/update, duplicate reprint, PAN–Aadhaar linking, or TAN registration.',
    authorityName: 'Income Tax Dept · Protean / UTIITSL',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Internal Ops',
    popular: true,
    options: [
      ['new-pan', 'New PAN Card', 'Fresh physical & e-PAN card (Form 49A / 49AA)', 199, '7–15 working days'],
      ['pan-correction', 'PAN Correction / Update', 'Update name, DOB, parent name, photo, signature, or address', 199, '7–15 working days'],
      ['pan-reprint', 'PAN Card Reprint', 'Duplicate card with no change to existing PAN record', 129, '5–10 working days'],
      ['check-link-status', 'Check PAN–Aadhaar Link Status', 'Verify whether your PAN is linked to Aadhaar', 49, 'Same day'],
      ['link-assistance', 'PAN–Aadhaar Linking Assistance', 'Mismatch check & guided official e-Filing linking', 149, '1–3 working days'],
      ['new-tan', 'New TAN Registration', 'Fresh Form 49B filing for businesses/deductors', 299, '5–10 working days'],
      ['tan-update', 'TAN Correction / Update', 'Update address, name, or responsible person on TAN', 299, '7–12 working days'],
    ],
    fields: [
      makeField('applicant_type', 'Applicant Type', 'select', {
        required: true,
        showWhenOptionIds: ['new-pan', 'pan-correction', 'pan-reprint'],
        options: [
          { value: 'indian_individual', label: 'Indian Citizen (Individual)' },
          { value: 'indian_entity', label: 'Indian Entity (Firm / Company / HUF / Trust / LLP)' },
          { value: 'foreign_individual', label: 'Foreign Citizen (Individual)' },
          { value: 'foreign_entity', label: 'Foreign Entity' },
        ],
      }),
      makeField('existing_pan', 'Existing PAN Number', 'text', {
        required: true,
        placeholder: 'e.g. ABCDE1234F',
        maxLength: 10,
        showWhenOptionIds: ['pan-correction', 'pan-reprint', 'check-link-status', 'link-assistance'],
      }),
      makeField('aadhaar_last4', 'Last 4 Digits of Aadhaar', 'text', {
        required: false,
        placeholder: 'e.g. 4821',
        maxLength: 4,
        helper: 'Never enter your full 12-digit Aadhaar number.',
        showWhenOptionIds: ['check-link-status', 'link-assistance'],
      }),
      makeField('change_needed', 'What Needs Correction?', 'text', {
        required: false,
        placeholder: 'e.g. Name spelling, DOB, Photo, Address',
        showWhenOptionIds: ['pan-correction'],
      }),
      makeField('entity_name', 'Business / Entity Name', 'text', {
        required: true,
        placeholder: 'Registered name',
        showWhenOptionIds: ['new-tan', 'tan-update'],
      }),
      makeField('existing_tan', 'Existing TAN Number', 'text', {
        required: true,
        placeholder: 'ABCD12345E',
        maxLength: 10,
        showWhenOptionIds: ['tan-update'],
      }),
    ],
    docs: [
      ['id_proof', 'Identity & Address Proof', 'Aadhaar, Passport, Voter ID, or Entity Registration Certificate', false, ['new-pan', 'pan-correction', 'pan-reprint']],
      ['dob_proof', 'Date of Birth Proof', 'Birth certificate, 10th marksheet, or Passport', false, ['new-pan', 'pan-correction']],
      ['existing_pan_copy', 'Existing PAN Copy', 'Photo or PDF of current PAN card', false, ['pan-correction', 'pan-reprint', 'check-link-status', 'link-assistance']],
      ['entity_pan', 'Entity PAN & Registration Proof', 'Certificate or deed for TAN verification', false, ['new-tan', 'tan-update']],
    ],
    instructions: 'Official government/Protean fees are shown separately before final filing. Never share Aadhaar OTPs with anyone.',
  },

  // 2. Aadhaar
  {
    id: 'aadhaar',
    categoryId: 'aadhaar-services',
    name: 'Aadhaar',
    shortName: 'Aadhaar',
    tagline: 'Address update, PVC card, document update, mobile & biometric help',
    description: 'Select the Aadhaar update or guidance service you need—online MyAadhaar prep, PVC order, e-Aadhaar download, or Seva Kendra visit preparation.',
    authorityName: 'UIDAI (MyAadhaar)',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    popular: true,
    options: [
      ['address-update', 'Address Update', 'Verify proof & guide online MyAadhaar update', 99, '1–2 days prep'],
      ['hof-address', 'Head of Family (HoF) Address Update', 'When address proof is in a family member’s name', 129, '1–3 days prep'],
      ['pvc-order', 'Order PVC Aadhaar Card', 'Guidance to order official UIDAI PVC card', 49, 'Same day prep'],
      ['doc-update', 'PoI / PoA Document Update', 'Guidance when UIDAI prompts document refresh', 99, 'Same day prep'],
      ['eaadhaar-help', 'e-Aadhaar Download Guide', 'Step-by-step official download guidance', 0, 'Instant guidance'],
      ['mobile-email', 'Mobile / Email Update Prep', 'Checklist & nearest Seva Kendra guidance', 99, 'Centre visit required'],
      ['demographic', 'Name / DOB / Gender Update', 'Document limit check & centre prep', 99, 'Centre visit likely'],
      ['biometric', 'Biometric Update Prep', 'Photo/fingerprint/iris visit checklist', 99, 'Centre visit required'],
      ['new-enrolment', 'New Aadhaar Enrolment Prep', 'First-time enrolment document checklist', 99, 'Centre visit required'],
    ],
    fields: [
      makeField('aadhaar_last4', 'Last 4 Digits of Aadhaar', 'text', {
        required: true,
        placeholder: 'e.g. 4821',
        maxLength: 4,
        helper: 'Do NOT enter full 12-digit Aadhaar number.',
        showWhenOptionIds: ['address-update', 'hof-address', 'pvc-order', 'doc-update', 'eaadhaar-help', 'mobile-email', 'demographic', 'biometric'],
      }),
      makeField('has_mobile', 'Can you access your Aadhaar-linked mobile?', 'select', {
        required: true,
        showWhenOptionIds: ['address-update', 'hof-address', 'doc-update', 'pvc-order'],
        options: [
          { value: 'yes', label: 'Yes, I receive OTP directly' },
          { value: 'no', label: 'No (centre visit needed first)' },
        ],
      }),
      makeField('city_pin', 'City / Area / PIN Code', 'text', {
        required: true,
        placeholder: 'For nearest Seva Kendra guidance',
        showWhenOptionIds: ['mobile-email', 'demographic', 'biometric', 'new-enrolment'],
      }),
    ],
    docs: [
      ['poa', 'Proof of Address', 'Passport, Voter ID, utility bill, bank statement, or rent agreement', false, ['address-update', 'hof-address']],
      ['poi_poa', 'Supporting PoI / PoA', 'If you want our team to check readability before upload', false, ['doc-update', 'demographic', 'new-enrolment']],
    ],
    instructions: 'You complete Aadhaar OTP authentication directly on the official UIDAI portal. Official UIDAI fees are paid directly on MyAadhaar.',
    visitNote: 'Mobile linking, biometric updates, and new enrolment require an in-person visit to an authorized Aadhaar Seva Kendra.',
  },

  // 3. Passport
  {
    id: 'passport',
    categoryId: 'passport-services',
    name: 'Passport',
    shortName: 'Passport',
    tagline: 'New passport, reissue, correction, Tatkaal & PCC',
    description: 'Complete form preparation, document review, and PSK/POPSK appointment guidance for fresh passports, renewals, corrections, and Police Clearance Certificates.',
    authorityName: 'MEA · Passport Seva',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'Internal Ops',
    popular: true,
    options: [
      ['new-passport', 'New Passport (Fresh)', 'Fresh adult or minor passport application prep', 399, 'Prep in 1–2 days'],
      ['passport-reissue', 'Passport Reissue / Renewal', 'Expiry, exhausted pages, lost, or damaged passport', 399, 'Prep in 1–2 days'],
      ['passport-correction', 'Passport Correction', 'Change name, address, spouse, or DOB details', 399, 'Prep in 1–2 days'],
      ['passport-tatkaal', 'Tatkaal Passport Guidance', 'Urgent category eligibility check & filing prep', 599, 'Same day priority prep'],
      ['pcc-fresh', 'Police Clearance Certificate (PCC)', 'PCC form filling & PSK appointment guidance', 349, '1–2 days prep'],
    ],
    fields: [
      makeField('existing_passport', 'Existing Passport Number', 'text', {
        required: true,
        placeholder: 'e.g. A1234567',
        maxLength: 12,
        showWhenOptionIds: ['passport-reissue', 'passport-correction', 'pcc-fresh'],
      }),
      makeField('applicant_age_group', 'Applicant Category', 'select', {
        required: true,
        showWhenOptionIds: ['new-passport', 'passport-reissue', 'passport-correction', 'passport-tatkaal'],
        options: [
          { value: 'adult', label: 'Adult (18+ years)' },
          { value: 'minor', label: 'Minor (Below 18 years)' },
          { value: 'senior', label: 'Senior Citizen (60+ years)' },
        ],
      }),
      makeField('destination_country', 'Destination Country', 'text', {
        required: true,
        placeholder: 'e.g. Canada, UAE, UK',
        showWhenOptionIds: ['pcc-fresh'],
      }),
      makeField('city', 'City / Preferred PSK', 'text', { required: false, placeholder: 'e.g. Ahmedabad, Mumbai' }),
    ],
    docs: [
      ['age_address', 'DOB & Address Proof', 'Aadhaar, Birth Cert, 10th Marksheet, Voter ID, etc.', false, ['new-passport', 'passport-reissue', 'passport-correction', 'passport-tatkaal']],
      ['old_passport', 'Existing Passport Copy', 'Front & back pages', false, ['passport-reissue', 'passport-correction', 'pcc-fresh']],
    ],
    visitNote: 'Physical attendance at Passport Seva Kendra (PSK/POPSK) with original documents and police verification (where applicable) is mandatory.',
  },

  // 4. Voter ID
  {
    id: 'voter-id',
    categoryId: 'voter-id-services',
    name: 'Voter ID',
    shortName: 'Voter ID',
    tagline: 'New EPIC, correction, shifting, replacement & overseas elector',
    description: 'Assisted preparation for Election Commission forms (Form 6, 6A, 7, 8) including new Voter ID, corrections, address shifting, and replacement cards.',
    authorityName: 'Election Commission of India (ECI)',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    popular: true,
    options: [
      ['new-voter', 'New Voter ID (Form 6)', 'First-time elector registration in India', 99, '1–2 days prep'],
      ['voter-correction', 'Correction in Voter ID (Form 8)', 'Update name, photo, DOB, or relative details', 99, '1–2 days prep'],
      ['voter-shifting', 'Shifting of Residence (Form 8)', 'Move voter registration to a new address/constituency', 99, '1–2 days prep'],
      ['voter-replacement', 'Replacement EPIC Card', 'Request duplicate Voter ID card', 99, '1–2 days prep'],
      ['overseas-voter', 'Overseas Elector (Form 6A)', 'NRI elector registration assistance', 149, '1–3 days prep'],
      ['voter-deletion', 'Objection / Deletion (Form 7)', 'Request deletion of own entry or valid objection', 99, '1–2 days prep'],
    ],
    fields: [
      makeField('epic_number', 'Existing EPIC / Voter ID Number', 'text', {
        required: false,
        placeholder: 'e.g. ABC1234567',
        showWhenOptionIds: ['voter-correction', 'voter-shifting', 'voter-replacement', 'voter-deletion'],
      }),
      makeField('constituency_city', 'City / District / State', 'text', { required: true, placeholder: 'e.g. Surat, Gujarat' }),
    ],
    docs: [
      ['id_age_proof', 'Age & Address Proof', 'Aadhaar, Passport, 10th Marksheet, or utility bill', false],
      ['photo', 'Passport-size Photo', 'Recent clear color photograph', false, ['new-voter', 'voter-correction', 'overseas-voter']],
    ],
  },

  // 5. Driving Licence & RTO
  {
    id: 'driving-licence',
    categoryId: 'dl-rto-services',
    name: 'Driving Licence & RTO',
    shortName: 'Driving Licence',
    tagline: 'LL, new DL, renewal, duplicate, address change, IDP & e-Challan',
    description: 'State/RTO-specific form preparation, fee guidance, and slot help via Parivahan / Sarathi—from learner licence and renewal to IDP and traffic e-Challans.',
    authorityName: 'MoRTH · Parivahan / State RTO',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'RTO Specialist',
    popular: true,
    options: [
      ['learner-licence', 'Learner Licence (LL)', 'Fresh LL application & test guidance', 199, '1–2 days prep'],
      ['new-dl', 'New Driving Licence (DL)', 'Permanent DL after holding valid LL', 299, 'RTO slot dependent'],
      ['dl-renewal', 'DL Renewal', 'Renew expiring or expired driving licence', 249, '1–2 days prep'],
      ['dl-duplicate', 'Duplicate DL', 'Replace lost or damaged driving licence', 249, '1–2 days prep'],
      ['dl-address-change', 'DL Address Change', 'Update residential address on existing DL', 249, '1–2 days prep'],
      ['dl-endorsement', 'Add Vehicle Class', 'Add MCWG / LMV / Transport class to existing DL', 299, 'RTO slot dependent'],
      ['idp-apply', 'International Driving Permit (IDP)', 'IDP eligibility, form prep & RTO slot help', 399, '1–3 days prep'],
      ['challan-check', 'e-Challan Check & Payment Help', 'Verify pending traffic challans & payment steps', 79, 'Same day'],
    ],
    fields: [
      makeField('existing_dl', 'Existing Driving Licence Number', 'text', {
        required: true,
        placeholder: 'e.g. GJ01 20200012345',
        showWhenOptionIds: ['dl-renewal', 'dl-duplicate', 'dl-address-change', 'dl-endorsement', 'idp-apply'],
      }),
      makeField('existing_ll', 'Learner Licence Number', 'text', {
        required: false,
        placeholder: 'If already issued',
        showWhenOptionIds: ['new-dl'],
      }),
      makeField('vehicle_number', 'Vehicle Registration Number', 'text', {
        required: true,
        placeholder: 'e.g. GJ01AB1234',
        showWhenOptionIds: ['challan-check'],
      }),
      makeField('travel_country', 'Destination Country', 'text', {
        required: true,
        placeholder: 'e.g. Europe, UAE, Thailand',
        showWhenOptionIds: ['idp-apply'],
      }),
      makeField('rto_state', 'State & RTO City', 'text', {
        required: true,
        placeholder: 'e.g. Ahmedabad (GJ01)',
        showWhenOptionIds: ['learner-licence', 'new-dl', 'dl-renewal', 'dl-duplicate', 'dl-address-change', 'dl-endorsement', 'idp-apply'],
      }),
      makeField('vehicle_class', 'Vehicle Class', 'select', {
        required: false,
        showWhenOptionIds: ['learner-licence', 'new-dl', 'dl-endorsement'],
        options: [
          { value: 'mcwg', label: 'Two-Wheeler with Gear (MCWG)' },
          { value: 'mcwog', label: 'Two-Wheeler without Gear (MCWOG)' },
          { value: 'lmv', label: 'Car / Light Motor Vehicle (LMV)' },
          { value: 'both', label: 'Both Two-Wheeler & Car' },
        ],
      }),
    ],
    docs: [
      ['dl_copy', 'Existing DL / LL Copy', 'Front & back photo', false, ['new-dl', 'dl-renewal', 'dl-duplicate', 'dl-address-change', 'dl-endorsement', 'idp-apply']],
      ['age_addr', 'Age & Address Proof', 'Aadhaar / Passport / Birth Cert', false, ['learner-licence', 'new-dl', 'dl-renewal', 'dl-address-change']],
      ['passport_visa', 'Passport / Visa Copy', 'Valid passport & ticket/visa if available', false, ['idp-apply']],
    ],
    visitNote: 'Driving tests, biometric verification, or document checks at the State RTO may be mandatory depending on state rules.',
  },

  // 6. Vehicle Registration
  {
    id: 'vehicle-registration',
    categoryId: 'vehicle-rc-services',
    name: 'Vehicle Registration',
    shortName: 'Vehicle RC',
    tagline: 'RC transfer, duplicate RC, HP removal, NOC & HSRP plates',
    description: 'Documentation assistance for ownership transfer (Form 29/30), duplicate RC, hypothecation termination (Form 35), NOC (Form 28), RC address update, and HSRP plate booking.',
    authorityName: 'Vahan · State RTO',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'RTO Specialist',
    options: [
      ['rc-same-state', 'Same-State RC Transfer', 'Ownership transfer within the same state RTO', 499, '7–21 working days'],
      ['rc-inter-state', 'Inter-State RC Transfer', 'Re-registration with NOC from previous state', 899, '15–30 working days'],
      ['duplicate-rc', 'Duplicate RC', 'Replace lost or damaged Registration Certificate', 399, '7–15 working days'],
      ['hp-termination', 'Hypothecation Removal (HP)', 'Remove bank loan endorsement from RC after closure', 399, '7–15 working days'],
      ['vehicle-noc', 'Vehicle NOC (Form 28)', 'Clearance certificate to move vehicle to another state', 499, '10–21 working days'],
      ['rc-address-change', 'RC Address Change', 'Update registered address on RC', 299, '7–15 working days'],
      ['hsrp-booking', 'HSRP Number Plate Booking', 'Online slot booking assist for dealer fitment', 99, '1–2 days prep'],
    ],
    fields: [
      makeField('vehicle_number', 'Vehicle Registration Number', 'text', { required: true, placeholder: 'e.g. MH12CD4567' }),
      makeField('rto_city', 'State & RTO City / PIN Code', 'text', { required: true, placeholder: 'e.g. Pune (MH12)' }),
    ],
    docs: [
      ['rc_insurance', 'RC, Insurance & PUC Copies', 'Additional KYC / NOC / Form 35 requested later if needed', false],
    ],
    visitNote: 'Physical inspection, RTO submission, or HSRP dealer fitment may be required depending on the selected sub-service.',
  },

  // 7. GST
  {
    id: 'gst',
    categoryId: 'gst-services',
    name: 'GST',
    shortName: 'GST',
    tagline: 'Registration, amendment, cancellation, returns, LUT, notices & refunds',
    description: 'Select any GST service below. Coordinated with qualified CA and tax partners from fresh GSTIN registration through returns, refunds, and notice replies.',
    authorityName: 'GSTN / CBIC',
    deliveryMode: 'partner_required',
    assignedTeam: 'CA Partner',
    popular: true,
    options: [
      ['gst-new', 'New GST Registration', 'Fresh Regular or Composition GSTIN registration', 999, '3–7 working days'],
      ['gst-amendment', 'GST Amendment', 'Core or non-core changes to existing GSTIN', 499, '3–7 working days'],
      ['gst-cancellation', 'GST Cancellation', 'Voluntary cancellation of existing GST registration', 699, '5–10 working days'],
      ['gst-revocation', 'GST Revocation', 'Application to revoke cancelled GST registration', 999, '7–15 working days'],
      ['gst-returns', 'GST Return Filing Assistance', 'GSTR-1, GSTR-3B, or annual return prep', 499, 'Period dependent'],
      ['gst-lut', 'LUT Filing (Exports)', 'Letter of Undertaking renewal for zero-rated supplies', 499, '1–3 working days'],
      ['gst-notice', 'GST Notice Response Assist', 'CA review & response drafting', 1499, 'Case dependent'],
      ['gst-refund', 'GST Refund Application', 'Export/ITC refund preparation & filing', 1499, 'Case dependent'],
      ['gst-challan', 'GST Challan / Payment Help', 'Challan generation & ledger reconciliation', 199, 'Same day'],
    ],
    fields: [
      makeField('existing_gstin', 'Existing GSTIN', 'text', {
        required: true,
        placeholder: '15-character GSTIN',
        maxLength: 15,
        showWhenOptionIds: ['gst-amendment', 'gst-cancellation', 'gst-revocation', 'gst-returns', 'gst-lut', 'gst-notice', 'gst-refund', 'gst-challan'],
      }),
      makeField('business_name', 'Business / Legal Name', 'text', { required: true, placeholder: 'Proprietor or company name' }),
      makeField('business_type', 'Business Constitution', 'select', {
        required: false,
        showWhenOptionIds: ['gst-new'],
        options: [
          { value: 'proprietorship', label: 'Proprietorship' },
          { value: 'partnership', label: 'Partnership Firm' },
          { value: 'llp', label: 'LLP' },
          { value: 'company', label: 'Private / Public Limited Company' },
          { value: 'huf', label: 'HUF / Trust / Society' },
        ],
      }),
      makeField('notice_summary', 'Short Summary of Notice / Issue', 'textarea', {
        required: false,
        placeholder: 'Deadline or brief note',
        showWhenOptionIds: ['gst-notice', 'gst-refund'],
      }),
    ],
    docs: [
      ['kyc_pan', 'PAN & Aadhaar of Applicant/Directors', 'Masked copy acceptable for initial review', false, ['gst-new', 'gst-amendment']],
      ['biz_address', 'Business Address Proof', 'Electricity bill, rent agreement, or ownership proof', false, ['gst-new', 'gst-amendment']],
      ['notice_copy', 'Notice / Supporting Invoices', 'Upload now or share directly with assigned CA', false, ['gst-notice', 'gst-refund', 'gst-returns']],
    ],
    partnerNote: 'Tax filings, advice, and officer-notice representations are handled by qualified CA / authorized tax partners.',
  },

  // 8. Udyam (MSME)
  {
    id: 'udyam-msme',
    categoryId: 'udyam-msme-services',
    name: 'Udyam (MSME)',
    shortName: 'Udyam MSME',
    tagline: 'New Udyam registration, update, NIC change & certificate download',
    description: 'Guided MSME Udyam registration (official govt portal fee is ₹0), updates to existing enterprise records, and certificate retrieval.',
    authorityName: 'Ministry of MSME',
    deliveryMode: 'assisted_online',
    assignedTeam: 'CA Partner',
    popular: true,
    options: [
      ['udyam-new', 'New Udyam Registration', 'Official govt fee ₹0 · AVELON assisted filing', 249, '1–2 working days'],
      ['udyam-update', 'Udyam Update / Correction', 'Update address, bank, activity, or NIC codes', 199, '1–2 working days'],
      ['udyam-download', 'Certificate Print / Download', 'Retrieve existing Udyam certificate', 49, 'Same day'],
    ],
    fields: [
      makeField('udyam_number', 'Existing Udyam Number', 'text', {
        required: true,
        placeholder: 'UDYAM-XX-00-0000000',
        showWhenOptionIds: ['udyam-update', 'udyam-download'],
      }),
      makeField('enterprise_name', 'Enterprise / Business Name', 'text', { required: true, placeholder: 'Your business name' }),
    ],
    docs: [['business_pan', 'PAN & Business Details', 'Optional for initial review; OTP done directly by you', false]],
    instructions: 'Official Udyam registration government fee is ₹0. Aadhaar OTP verification is completed directly by the applicant.',
  },

  // 9. Income Tax & ITR
  {
    id: 'income-tax-itr',
    categoryId: 'income-tax-itr',
    name: 'Income Tax & ITR',
    shortName: 'Income Tax & ITR',
    tagline: 'ITR filing, revised returns, TDS returns, refunds & IT notices',
    description: 'Accurate ITR preparation, TDS filing, stuck refund follow-up, and professional IT notice replies through qualified CA partners.',
    authorityName: 'Income Tax Department · e-Filing / TRACES',
    deliveryMode: 'partner_required',
    assignedTeam: 'CA Partner',
    popular: true,
    options: [
      ['itr-salary', 'Salaried / Pensioner (ITR-1/2)', 'Form 16 & bank interest return filing', 499, '2–4 working days'],
      ['itr-freelance', 'Freelancer / Presumptive (ITR-4)', 'Section 44ADA / 44AD return filing', 999, '2–5 working days'],
      ['itr-business', 'Business / Audit Case (ITR-3/5/6)', 'Detailed P&L, balance sheet & tax filing', 1999, 'Case dependent'],
      ['itr-revised', 'Revised / Belated Return', 'Fix errors or file previous year return', 799, '3–5 working days'],
      ['tds-filing', 'Quarterly TDS Return', '24Q / 26Q / 27Q preparation', 999, '3–5 working days'],
      ['it-notice', 'Income Tax Notice Reply', 'Review & reply drafting by CA partner', 1499, 'Case dependent'],
      ['refund-reissue', 'Refund Re-issue Request', 'Assist with failed bank credit / demand mismatch', 299, '2–4 working days'],
    ],
    fields: [
      makeField('pan_number', 'PAN / TAN Number', 'text', { required: true, placeholder: 'ABCDE1234F', maxLength: 10 }),
      makeField('assessment_year', 'Financial Year', 'select', {
        required: true,
        showWhenOptionIds: ['itr-salary', 'itr-freelance', 'itr-business', 'itr-revised', 'refund-reissue'],
        options: [
          { value: '2025-26', label: 'FY 2025-26 (AY 2026-27)' },
          { value: '2024-25', label: 'FY 2024-25 (AY 2025-26)' },
          { value: 'earlier', label: 'Earlier Year / Updated Return' },
        ],
      }),
    ],
    docs: [
      ['form16', 'Form 16 / Bank Statements / Notice Copy', 'Upload now or share directly with assigned CA', false],
    ],
    partnerNote: 'All tax filings and notice representations are handled by qualified CA / authorized tax partners.',
  },

  // 10. Government Certificates
  {
    id: 'government-certificates',
    categoryId: 'govt-certificates',
    name: 'Government Certificates',
    shortName: 'Govt Certificates',
    tagline: 'Ration card, senior citizen ID, character & solvency certificates',
    description: 'State-specific assistance for ration card services, senior citizen cards, police character certificates, and revenue solvency certificates.',
    authorityName: 'State Food & Civil Supplies / e-District / Collectorate',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'Cyber Cafe Agent',
    options: [
      ['ration-new', 'New Ration Card', 'Fresh household ration card filing assistance', 149, 'State timeline'],
      ['ration-member', 'Add / Delete Family Member', 'Update family member records on ration card', 99, 'State timeline'],
      ['ration-update', 'Ration Card Update / Split', 'Update address or split existing ration card', 129, 'State timeline'],
      ['senior-card', 'Senior Citizen Card', 'State senior citizen ID application prep', 149, '7–15 working days'],
      ['character-cert', 'Character Certificate', 'District police/authority certificate assistance', 199, '7–21 working days'],
      ['solvency-cert', 'Solvency Certificate', 'Tehsil/revenue solvency certificate prep', 399, '15–30 working days'],
    ],
    fields: [
      makeField('state_district', 'State & District', 'text', { required: true, placeholder: 'e.g. Vadodara, Gujarat' }),
      makeField('ration_number', 'Existing Ration Card Number', 'text', {
        required: false,
        showWhenOptionIds: ['ration-member', 'ration-update'],
      }),
    ],
    docs: [
      ['kyc_addr', 'Identity & Address Proof', 'Aadhaar, utility bill, or existing ration card copy', false],
    ],
  },

  // 11. Birth & Death Certificate
  {
    id: 'birth-death-certificate',
    categoryId: 'birth-death-certs',
    name: 'Birth & Death Certificate',
    shortName: 'Birth & Death',
    tagline: 'Birth/death registration, name addition, correction & duplicate copy',
    description: 'Assistance applying for municipal/gram panchayat birth or death certificates, name additions, corrections, and certified copies.',
    authorityName: 'Municipal Corporation / Gram Panchayat / CRS',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'Cyber Cafe Agent',
    options: [
      ['birth-new', 'New Birth Certificate', 'Fresh registration or delayed entry guidance', 199, 'Local body timeline'],
      ['birth-name', 'Birth Cert. Child Name Addition', 'Add name to an existing birth certificate', 149, 'Local body timeline'],
      ['birth-correction', 'Birth Certificate Correction', 'Fix spelling, parent name, or minor errors', 199, 'Local body timeline'],
      ['birth-copy', 'Duplicate Birth Certificate', 'Retrieve certified copy from CRS/state portal', 129, '3–10 working days'],
      ['death-new', 'New Death Certificate', 'Registration guidance & filing help', 199, 'Local body timeline'],
      ['death-copy', 'Duplicate Death Certificate', 'Retrieve copy from CRS/municipal portal', 129, '3–10 working days'],
      ['death-correction', 'Death Certificate Correction', 'Correction application preparation', 199, 'Local body timeline'],
    ],
    fields: [
      makeField('city_local_body', 'City / Village & State', 'text', { required: true, placeholder: 'Place of registration' }),
      makeField('event_year', 'Year of Birth / Event', 'number', { required: true, placeholder: 'e.g. 2018' }),
    ],
    docs: [
      ['event_proof', 'Hospital Slip / Old Certificate Copy', 'Upload now if available, or provide later', false],
    ],
  },

  // 12. Marriage Registration
  {
    id: 'marriage-registration',
    categoryId: 'marriage-registration',
    name: 'Marriage Registration',
    shortName: 'Marriage Cert',
    tagline: 'New registration, duplicate certificate & correction help',
    description: 'End-to-end preparation for registering a marriage under applicable state rules, scheduling the registrar visit, and obtaining certified copies.',
    authorityName: 'Sub-Registrar / Municipal Marriage Office',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'Internal Ops',
    options: [
      ['marriage-new', 'New Marriage Registration', 'Complete filing prep & appointment guidance', 499, 'Appointment dependent'],
      ['marriage-copy', 'Duplicate Marriage Certificate', 'Retrieve certified copy of registered marriage', 249, '7–15 working days'],
      ['marriage-correction', 'Certificate Correction', 'Spelling/detail correction assistance', 299, 'Appointment dependent'],
    ],
    fields: [
      makeField('state_city', 'State & City / Ward', 'text', { required: true }),
      makeField('marriage_date', 'Date of Marriage', 'date', { required: false, showWhenOptionIds: ['marriage-new'] }),
    ],
    docs: [
      ['marriage_docs', 'Couple ID / Age Proof / Invitation', 'Upload now or share with team later', false],
    ],
    visitNote: 'Physical appearance of bride, groom, and required witnesses at the Registrar office is mandatory.',
  },

  // 13. Caste, Income & Domicile
  {
    id: 'caste-income-domicile',
    categoryId: 'caste-income-domicile',
    name: 'Caste, Income & Domicile',
    shortName: 'Caste / Income',
    tagline: 'Income, SC/ST/OBC caste, NCL, EWS & domicile certificates',
    description: 'State e-District/Mamlatdar application preparation for income, caste, Non-Creamy Layer (NCL), EWS, and domicile/residence certificates.',
    authorityName: 'State e-District / Mamlatdar / Tehsil / SDM',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'Cyber Cafe Agent',
    popular: true,
    options: [
      ['income-new', 'New Income Certificate', 'Fresh state income certificate application', 149, '7–15 working days'],
      ['income-renew', 'Income Certificate Renewal', 'Updated annual income certificate', 149, '7–15 working days'],
      ['caste-cert', 'Caste Certificate (SC/ST/OBC)', 'State caste certificate preparation', 199, '10–21 working days'],
      ['ncl-cert', 'Non-Creamy Layer (NCL)', 'OBC NCL certificate application prep', 199, '10–21 working days'],
      ['ews-cert', 'EWS Certificate', 'Economically Weaker Section certificate prep', 199, '10–21 working days'],
      ['domicile-cert', 'Domicile / Residence Certificate', 'State residence certificate preparation', 149, '7–15 working days'],
    ],
    fields: [
      makeField('state_district', 'State, District & Taluka', 'text', { required: true }),
      makeField('purpose', 'Purpose (Optional)', 'text', { required: false, placeholder: 'e.g. Scholarship, College admission' }),
    ],
    docs: [
      ['id_res_proof', 'Identity, Residence & Income Proof', 'Optional now — team confirms exact state checklist', false],
    ],
    visitNote: 'Competent revenue officers may require original document verification.',
  },

  // 14. Land Records & Property
  {
    id: 'land-records',
    categoryId: 'land-property-records',
    name: 'Land Records & Property',
    shortName: 'Land & Property',
    tagline: '7/12, 8A, Village Form 6, mutation, EC & property tax',
    description: 'Retrieve digital land extracts (Gujarat AnyROR / state Bhulekh) or get help with mutation entries, Encumbrance Certificates (EC), and property tax.',
    authorityName: 'State Revenue Dept · AnyROR / Bhulekh / Sub-Registrar',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    popular: true,
    options: [
      ['vf-712', '7/12 Extract / RoR Copy', 'Online land record extract retrieval', 79, 'Same day – 1 day'],
      ['vf-8a', '8A Account Extract', 'Landholder account-wise extract', 79, 'Same day – 1 day'],
      ['vf-6', 'Village Form 6 / Mutation', 'Mutation entry history lookup', 99, '1–2 working days'],
      ['certified-ror', 'Certified Copy Request', 'Official certified copy filing guidance', 149, '3–10 working days'],
      ['mutation-assist', 'Mutation Entry Assistance', 'Application prep for e-Dhara / revenue office', 399, 'Authority timeline'],
      ['ec-request', 'Encumbrance Certificate (EC)', 'Property transaction history lookup/application', 249, '3–10 working days'],
      ['property-tax-help', 'Property Tax Bill & Payment', 'Check dues & guide official online payment', 79, 'Same day'],
    ],
    fields: [
      makeField('state_district', 'State, District & Taluka', 'text', { required: true, placeholder: 'e.g. Anand, Petlad, Gujarat' }),
      makeField('village_survey', 'Village & Survey / Khata / Property No.', 'text', { required: true, placeholder: 'Exact survey/block/assessment number' }),
    ],
    docs: [
      ['land_doc', 'Old Extract / Deed Copy (Optional)', 'Upload now if handy, or share later', false, ['mutation-assist', 'ec-request', 'certified-ror']],
    ],
    visitNote: 'Title mutation, objections, and certified revenue entries are decided exclusively by the competent revenue authority.',
  },

  // 15. Business Registration
  {
    id: 'business-registration',
    categoryId: 'business-registration',
    name: 'Business Registration',
    shortName: 'Business Reg',
    tagline: 'Proprietorship, partnership, IEC, GeM & Startup India',
    description: 'Start or register your business—sole proprietorship, partnership firm, Import Export Code (IEC), GeM seller account, or DPIIT Startup India.',
    authorityName: 'MSME / Registrar of Firms / DGFT / GeM / DPIIT',
    deliveryMode: 'partner_required',
    assignedTeam: 'CA Partner',
    options: [
      ['sole-prop', 'Sole Proprietorship Starter', 'Udyam + current account checklist guidance', 499, '2–4 working days'],
      ['partnership-deed', 'Partnership Firm Setup', 'Deed drafting coordination & registration prep', 1999, '7–14 working days'],
      ['iec-new', 'Import Export Code (IEC)', 'New IEC filing or annual update', 699, '2–5 working days'],
      ['gem-seller', 'GeM Seller Registration', 'Seller account setup & profile onboarding', 999, '3–7 working days'],
      ['startup-india', 'DPIIT Startup India Assist', 'Application prep & document review', 1999, '7–15 working days'],
    ],
    fields: [
      makeField('business_name', 'Proposed / Existing Business Name', 'text', { required: true }),
      makeField('state', 'State of Operation', 'text', { required: true }),
      makeField('existing_iec', 'Existing IEC (if updating)', 'text', { required: false, showWhenOptionIds: ['iec-new'] }),
    ],
    docs: [
      ['biz_kyc', 'Owner PAN, Aadhaar & Address Proof', 'Optional now — team sends full checklist after review', false],
    ],
  },

  // 16. Company & LLP
  {
    id: 'company-llp',
    categoryId: 'company-llp',
    name: 'Company & LLP',
    shortName: 'Company & LLP',
    tagline: 'Pvt Ltd, LLP, OPC, Section 8, DIR-3 KYC & annual ROC',
    description: 'MCA incorporation and annual compliance handled through qualified CA/CS partners.',
    authorityName: 'Ministry of Corporate Affairs (MCA)',
    deliveryMode: 'partner_required',
    assignedTeam: 'CA Partner',
    popular: true,
    options: [
      ['pvt-ltd', 'Private Limited Company', 'Name reservation + SPICe+ filing coordination', 3999, '10–20 working days'],
      ['llp-reg', 'LLP Incorporation', 'FiLLiP + LLP Agreement coordination', 2999, '10–20 working days'],
      ['opc-reg', 'One Person Company (OPC)', 'Single-founder corporate incorporation', 3499, '10–20 working days'],
      ['section-8', 'Section 8 NGO / Non-Profit', 'Non-profit company incorporation guidance', 4999, '15–30 working days'],
      ['dir3-kyc', 'Director DIR-3 KYC', 'Annual director KYC compliance', 499, '1–2 working days'],
      ['llp-annual', 'LLP Annual Filing (Form 8/11)', 'Annual compliance coordination', 1999, '5–10 working days'],
      ['company-annual', 'Pvt Ltd Annual ROC Filing', 'AOC-4 & MGT-7 coordination', 3499, '7–15 working days'],
    ],
    fields: [
      makeField('proposed_name', 'Company / LLP Name', 'text', { required: true }),
      makeField('state', 'Registered Office State', 'text', { required: true }),
      makeField('cin_llpin', 'CIN / LLPIN (for existing company)', 'text', {
        required: false,
        showWhenOptionIds: ['dir3-kyc', 'llp-annual', 'company-annual'],
      }),
      makeField('directors_count', 'Number of Directors / Partners', 'number', {
        required: false,
        placeholder: 'e.g. 2',
        showWhenOptionIds: ['pvt-ltd', 'llp-reg', 'opc-reg', 'section-8'],
      }),
    ],
    partnerNote: 'Statutory certification and MCA filing are performed solely by practicing CA/CS/CMA professionals. Government stamp duty & ROC fees are separate.',
  },

  // 17. FSSAI Food Licence
  {
    id: 'fssai-licence',
    categoryId: 'fssai-services',
    name: 'FSSAI Food Licence',
    shortName: 'FSSAI Licence',
    tagline: 'Basic, State & Central FoSCoS food licence and renewals',
    description: 'Food business registration for cloud kitchens, cafes, restaurants, manufacturers, and online sellers through the official FoSCoS portal.',
    authorityName: 'FSSAI · FoSCoS',
    deliveryMode: 'assisted_online',
    assignedTeam: 'CA Partner',
    options: [
      ['fssai-basic', 'Basic FSSAI Registration', 'For turnover up to ₹12 lakh/year', 499, '5–10 working days'],
      ['fssai-state', 'State FSSAI Licence', 'For turnover ₹12 lakh – ₹20 crore/year', 1499, '10–25 working days'],
      ['fssai-central', 'Central FSSAI Licence', 'Importers, large units & multi-state chains', 2499, '15–30 working days'],
      ['fssai-renewal', 'FSSAI Renewal / Modification', 'Renew or update existing food licence', 499, '5–15 working days'],
    ],
    fields: [
      makeField('business_name', 'Food Business Name', 'text', { required: true }),
      makeField('existing_fssai', 'Existing FSSAI Number', 'text', { required: true, showWhenOptionIds: ['fssai-renewal'] }),
      makeField('state', 'Business State', 'text', { required: true }),
    ],
    docs: [
      ['fssai_docs', 'ID Proof & Business Premise Proof', 'Optional now — upload later if needed', false],
    ],
  },

  // 18. Trade Licence
  {
    id: 'trade-licence',
    categoryId: 'trade-licence',
    name: 'Trade Licence',
    shortName: 'Trade Licence',
    tagline: 'New municipal trade licence & annual renewal',
    description: 'Assistance filing municipal corporation/panchayat trade licence applications and renewals according to local city rules.',
    authorityName: 'Local Municipal Corporation / ULB',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'Internal Ops',
    options: [
      ['trade-new', 'New Trade Licence', 'Prepare & submit municipal licence request', 699, '7–21 working days'],
      ['trade-renew', 'Trade Licence Renewal', 'Annual renewal filing support', 499, '5–15 working days'],
    ],
    fields: [
      makeField('business_name', 'Shop / Business Name', 'text', { required: true }),
      makeField('city_ulb', 'City / Municipal Body', 'text', { required: true }),
    ],
  },

  // 19. Shop & Establishment
  {
    id: 'shop-establishment',
    categoryId: 'shop-establishment',
    name: 'Shop & Establishment',
    shortName: 'Shop Act Reg',
    tagline: 'Gumasta registration, renewal & amendment',
    description: 'Online filing assistance for Shop & Establishment (Gumasta / Labour Dept) certificates required for shops, offices, and commercial establishments.',
    authorityName: 'State Labour Dept / Municipal Portal',
    deliveryMode: 'assisted_online',
    assignedTeam: 'CA Partner',
    options: [
      ['shop-new', 'New Shop & Establishment', 'Fresh registration certificate', 499, '2–7 working days'],
      ['shop-renew', 'Renewal / Amendment', 'Renew or update employee/address details', 399, '2–7 working days'],
    ],
    fields: [
      makeField('business_name', 'Establishment Name', 'text', { required: true }),
      makeField('state_city', 'State & City', 'text', { required: true }),
      makeField('employees', 'Number of Employees', 'number', { required: false, placeholder: 'e.g. 5' }),
    ],
  },

  // 20. Trademark & IP
  {
    id: 'trademark-ip',
    categoryId: 'trademark-ip',
    name: 'Trademark & IP',
    shortName: 'Trademark',
    tagline: 'Brand search, TM filing, objection reply & renewal',
    description: 'Trademark class search, filing coordination, objection reply, and renewal handled through qualified trademark attorneys/agents.',
    authorityName: 'Controller General of Patents, Designs & TM',
    deliveryMode: 'partner_required',
    assignedTeam: 'CA Partner',
    options: [
      ['tm-search', 'Trademark Availability Search', 'Check brand conflict across TM classes', 299, '1–2 working days'],
      ['tm-filing', 'New Trademark Filing (TM-A)', 'Per class filing assistance (govt fee extra)', 1499, '2–5 working days'],
      ['tm-objection', 'TM Objection Reply', 'Attorney response drafting for examination report', 2499, 'Case dependent'],
      ['tm-renewal', 'Trademark Renewal', '10-year renewal filing coordination', 1499, '3–7 working days'],
    ],
    fields: [
      makeField('brand_name', 'Brand Name / Logo Title', 'text', { required: true }),
      makeField('business_activity', 'Products / Services Description', 'text', { required: false, placeholder: 'Helps pick exact TM class' }),
    ],
    partnerNote: 'Legal advice and trademark attorney representation are provided by authorized IP professionals.',
  },

  // 21. Digital Signature (DSC)
  {
    id: 'digital-signature-dsc',
    categoryId: 'dsc-services',
    name: 'Digital Signature (DSC)',
    shortName: 'DSC Token',
    tagline: 'Class 3 Signing, Combo & DGFT digital signature certificates',
    description: 'Paperless video-KYC issuance and USB token coordination for Class 3 DSC used on MCA, GST, Income Tax, e-Tenders, and DGFT.',
    authorityName: 'Licensed Certifying Authorities (eMudhra / Capricorn / etc.)',
    deliveryMode: 'verification_or_visit',
    assignedTeam: 'CA Partner',
    options: [
      ['dsc-sign-2yr', 'Class 3 Signing Only (2 Years)', 'Individual / Organization signing DSC', 899, 'Same day – 1 day'],
      ['dsc-combo-2yr', 'Class 3 Combo (Sign + Encrypt)', 'For e-Tenders & government procurement', 1499, 'Same day – 1 day'],
      ['dsc-dgft', 'DGFT DSC', 'For Import Export / DGFT portal filings', 1799, '1–2 working days'],
    ],
    fields: [
      makeField('dsc_type', 'Applicant Type', 'select', {
        required: true,
        options: [
          { value: 'individual', label: 'Individual' },
          { value: 'organization', label: 'Organization / Company Director' },
        ],
      }),
      makeField('delivery_city', 'City / PIN for USB Token', 'text', { required: false, placeholder: 'If physical token required' }),
    ],
    visitNote: 'Mandatory applicant video e-KYC and OTP verification must be completed personally with the licensed Certifying Authority.',
  },

  // 22. EPFO & PF
  {
    id: 'epfo-pf',
    categoryId: 'epfo-pf',
    name: 'EPFO & PF',
    shortName: 'EPFO & PF',
    tagline: 'PF withdrawal, transfer, KYC, employer registration & ECR returns',
    description: 'Support for both employees (UAN, KYC, transfer, withdrawal guidance) and employers (EPFO establishment code & monthly ECR filings).',
    authorityName: 'EPFO / Shram Suvidha',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Internal Ops',
    options: [
      ['pf-withdrawal', 'PF Withdrawal Guidance', 'Advance or final settlement claim prep', 299, '1–2 days prep'],
      ['pf-transfer', 'PF Account Transfer', 'Combine previous employer PF into current UAN', 249, '1–2 days prep'],
      ['pf-kyc', 'UAN / KYC & Correction Help', 'Fix name/DOB/exit date or bank KYC steps', 199, '1–3 days prep'],
      ['epfo-new-emp', 'New Employer EPFO Code', 'Business establishment registration (CA partner)', 1499, '5–10 working days'],
      ['epfo-ecr', 'Monthly ECR Return Support', 'Payroll PF challan preparation (CA partner)', 799, 'Monthly'],
    ],
    fields: [
      makeField('uan_number', 'UAN Number (Optional)', 'text', {
        required: false,
        maxLength: 12,
        placeholder: '12-digit UAN if handy',
        showWhenOptionIds: ['pf-withdrawal', 'pf-transfer', 'pf-kyc'],
      }),
      makeField('company_name', 'Business Name', 'text', {
        required: true,
        showWhenOptionIds: ['epfo-new-emp', 'epfo-ecr'],
      }),
      makeField('issue_note', 'Brief Requirement / Issue', 'textarea', { required: false, placeholder: 'e.g. Exit date missing or monthly count' }),
    ],
    instructions: 'Never share your EPFO password or OTP. You log in and submit OTP authentication directly on the official EPFO portal.',
  },

  // 23. ESIC
  {
    id: 'esic',
    categoryId: 'esic-services',
    name: 'ESIC',
    shortName: 'ESIC',
    tagline: 'Employer ESIC registration & monthly contribution returns',
    description: 'End-to-end compliance coordination for businesses registering under ESIC and filing monthly contribution returns.',
    authorityName: 'ESIC (Shram Suvidha)',
    deliveryMode: 'partner_required',
    assignedTeam: 'CA Partner',
    options: [
      ['esic-new', 'Employer ESIC Registration', 'New establishment ESIC code', 1499, '5–10 working days'],
      ['esic-return', 'Monthly ESIC Return Assist', 'Employee additions & monthly challan', 799, 'Monthly'],
    ],
    fields: [
      makeField('company_name', 'Business Name', 'text', { required: true }),
      makeField('employee_count', 'Number of Covered Employees', 'number', { required: false }),
    ],
  },

  // 24. Government Scholarships
  {
    id: 'government-scholarships',
    categoryId: 'scholarships',
    name: 'Government Scholarships',
    shortName: 'Scholarships',
    tagline: 'NSP, Digital Gujarat, MahaDBT & state scholarship filing',
    description: 'Error-free form filling, document sizing, and renewal assistance for central and state student scholarships.',
    authorityName: 'NSP / State Scholarship Portals',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    options: [
      ['sch-new', 'New Scholarship Application', 'Fresh central/state scholarship filing', 149, '1–2 days prep'],
      ['sch-renewal', 'Scholarship Renewal', 'Next academic year renewal filing', 129, '1–2 days prep'],
    ],
    fields: [
      makeField('portal_name', 'Scheme / State Portal', 'text', { required: true, placeholder: 'e.g. NSP, Digital Gujarat, MahaDBT' }),
      makeField('course_name', 'Current Class / Course', 'text', { required: true, placeholder: 'e.g. B.Tech 2nd Year, Class 11' }),
    ],
  },

  // 25. Government Jobs & Exams
  {
    id: 'government-jobs-exams',
    categoryId: 'govt-jobs-exams',
    name: 'Government Jobs & Exams',
    shortName: 'Govt Jobs',
    tagline: 'UPSC, SSC, Railways, State PSC exam forms, OTR & admit cards',
    description: 'Careful exam application filing, photo/signature resizing to official specifications, and category proof checks before the deadline.',
    authorityName: 'UPSC · SSC · RRB · IBPS · State PSC',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    popular: true,
    options: [
      ['exam-single', 'Single Exam Form Filing', 'Form fill + photo/signature resize + preview', 99, 'Same day – 24 hrs'],
      ['otr-profile', 'One-Time Registration (OTR)', 'Set up official SSC/UPSC/PSC OTR profile', 129, 'Same day'],
      ['admit-result', 'Admit Card / Answer Key Check', 'Download & guidance support', 49, 'Same day'],
    ],
    fields: [
      makeField('exam_name', 'Exam / Recruitment Name', 'text', { required: true, placeholder: 'e.g. SSC CGL, RRB NTPC, GPSC' }),
      makeField('last_date', 'Application Last Date', 'date', { required: false }),
    ],
    instructions: 'Official exam fees are paid directly on the exam portal or billed transparently after preview confirmation.',
  },

  // 26. Banking & Financial
  {
    id: 'banking-financial',
    categoryId: 'banking-financial',
    name: 'Banking & Financial',
    shortName: 'Banking',
    tagline: 'Re-KYC, DBT seeding, nominee updates & FASTag help',
    description: 'Guided checklists and form preparation for bank Re-KYC, Aadhaar-DBT seeding, nominee updates, and FASTag KYC/closure.',
    authorityName: 'Scheduled Banks / NPCI',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    options: [
      ['bank-rekyc', 'Bank Re-KYC Prep', 'Form & proof readiness check', 99, 'Same day'],
      ['dbt-seeding', 'Aadhaar DBT / NPCI Mapping', 'Check status & branch form prep', 99, 'Same day'],
      ['nominee-update', 'Nominee Update Guidance', 'Online/branch procedure & form prep', 99, 'Same day'],
      ['fastag-kyc', 'FASTag KYC Update Help', 'Checklist & issuer portal guidance', 79, 'Same day'],
      ['fastag-close', 'FASTag Closure / Replacement', 'Step-by-step issuer closure assistance', 99, 'Same day'],
    ],
    fields: [
      makeField('bank_name', 'Bank / Issuer Name', 'text', { required: true, placeholder: 'e.g. SBI, HDFC, Bank of Baroda' }),
      makeField('vehicle_number', 'Vehicle Number', 'text', {
        required: true,
        placeholder: 'e.g. GJ01AB1234',
        showWhenOptionIds: ['fastag-kyc', 'fastag-close'],
      }),
    ],
    instructions: 'AVELON never asks for netbanking passwords, ATM PINs, CVVs, or OTPs.',
  },

  // 27. Insurance
  {
    id: 'insurance',
    categoryId: 'insurance-services',
    name: 'Insurance',
    shortName: 'Insurance',
    tagline: 'Motor, health, term life & commercial insurance quotes',
    description: 'Request unbiased quotes and renewal assistance for bike/car insurance, family health policies, term life, and commercial insurance.',
    authorityName: 'IRDAI-Regulated Insurers / Licensed Advisors',
    deliveryMode: 'partner_required',
    assignedTeam: 'Insurance & Loan Partner',
    options: [
      ['motor-ins', 'Bike / Car Insurance', 'Third-party or comprehensive renewal quote', 0, 'Same day quote'],
      ['health-ins', 'Family Health Insurance', 'Compare mediclaim & top-up options', 0, 'Same day quote'],
      ['term-life', 'Term Life Insurance', 'Advisor consultation on coverage options', 0, '1 working day'],
      ['commercial-ins', 'Commercial / Shop Insurance', 'Business, stock, or fleet policy inquiry', 0, '1–2 working days'],
    ],
    fields: [
      makeField('vehicle_or_members', 'Vehicle No. / Family Members', 'text', { required: false, placeholder: 'e.g. GJ01AB1234 or 2 Adults + 1 Child' }),
      makeField('city', 'City / PIN Code', 'text', { required: true }),
    ],
    partnerNote: 'Policies are sourced and issued exclusively by IRDAI-licensed insurers and authorized advisors.',
  },

  // 28. Loans & Credit
  {
    id: 'loans-credit',
    categoryId: 'loan-credit',
    name: 'Loans & Credit',
    shortName: 'Loans & Credit',
    tagline: 'Personal, business, home, vehicle loans & credit report help',
    description: 'Eligibility review, lender matching through authorized DSAs, and credit bureau report review / dispute documentation.',
    authorityName: 'Banks / NBFCs / Credit Bureaus',
    deliveryMode: 'partner_required',
    assignedTeam: 'Insurance & Loan Partner',
    options: [
      ['personal-loan', 'Personal Loan Inquiry', 'Salaried / self-employed loan assistance', 0, '1–2 day review'],
      ['business-loan', 'Business / Mudra / MSME Loan', 'Working capital or expansion loan prep', 0, '1–3 day review'],
      ['home-loan', 'Home Loan / Balance Transfer', 'Compare bank terms & paperwork prep', 0, '2–4 day review'],
      ['vehicle-loan', 'Vehicle Loan Assistance', 'New or used car/two-wheeler loan help', 0, '1–2 day review'],
      ['score-review', 'Credit Report Review', 'Explain score factors & improvement steps', 149, '1–2 working days'],
      ['score-dispute', 'Credit Report Dispute Assist', 'Prepare docs for inaccurate bureau entries', 299, '2–4 working days'],
    ],
    fields: [
      makeField('loan_amount', 'Approximate Loan Amount (₹)', 'number', {
        required: false,
        placeholder: 'e.g. 500000',
        showWhenOptionIds: ['personal-loan', 'business-loan', 'home-loan', 'vehicle-loan'],
      }),
      makeField('employment_type', 'Employment Type', 'select', {
        required: true,
        showWhenOptionIds: ['personal-loan', 'business-loan', 'home-loan', 'vehicle-loan'],
        options: [
          { value: 'salaried', label: 'Salaried' },
          { value: 'business', label: 'Business / Self-Employed' },
          { value: 'professional', label: 'Professional (CA / Doctor / etc.)' },
        ],
      }),
      makeField('issue_note', 'Brief Goal / Dispute Summary', 'textarea', {
        required: false,
        showWhenOptionIds: ['score-review', 'score-dispute'],
      }),
    ],
    partnerNote: 'Loan approval, interest rates, and disbursal are determined solely by the lending bank/NBFC. AVELON never guarantees loan approval.',
  },

  // 29. Utility Bills & Connections
  {
    id: 'utility-services',
    categoryId: 'utility-payments',
    name: 'Utility Bills & Connections',
    shortName: 'Bills & Utility',
    tagline: 'Electricity, gas & water bills, name transfer & new connection',
    description: 'Assisted requests for utility bill lookup, meter name transfer, and new domestic/commercial connection applications.',
    authorityName: 'State DISCOMs / Gas & Water Boards',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    options: [
      ['bill-check', 'Bill Lookup & Payment Guide', 'Fetch official bill & guide secure payment', 49, 'Same day'],
      ['name-transfer', 'Connection Name Transfer', 'Transfer electricity/gas meter to new owner', 199, 'Authority timeline'],
      ['new-connection', 'New Connection Application', 'Prepare new domestic/commercial utility request', 249, 'Authority timeline'],
    ],
    fields: [
      makeField('provider_name', 'Utility Provider Name', 'text', { required: true, placeholder: 'e.g. UGVCL, Adani Gas, MSEDCL' }),
      makeField('consumer_number', 'Consumer / Customer Number', 'text', {
        required: false,
        showWhenOptionIds: ['bill-check', 'name-transfer'],
      }),
    ],
  },

  // 30. Government Schemes
  {
    id: 'government-schemes',
    categoryId: 'govt-schemes',
    name: 'Government Schemes',
    shortName: 'Govt Schemes',
    tagline: 'Ayushman Bharat, PM-Kisan, e-Shram, PM Surya Ghar & Vishwakarma',
    description: 'Simple eligibility checks and guided registration for popular central and state welfare schemes.',
    authorityName: 'NHA · Central & State Welfare Ministries',
    deliveryMode: 'assisted_online',
    assignedTeam: 'Cyber Cafe Agent',
    popular: true,
    options: [
      ['ayushman-check', 'Ayushman Bharat (PM-JAY) Card', 'Check family eligibility & guide e-KYC', 99, '1–2 days prep'],
      ['pm-kisan', 'PM-Kisan Registration / e-KYC', 'Fresh filing, land seeding & status check', 99, '1–3 days prep'],
      ['e-shram', 'e-Shram Card Registration', 'Unorganised sector worker card assistance', 99, 'Same day prep'],
      ['pm-surya-ghar', 'PM Surya Ghar Rooftop Solar', 'Subsidy registration & portal guidance', 199, '1–3 days prep'],
      ['pm-vishwakarma', 'PM Vishwakarma Registration', 'Artisan/craftsperson portal guidance', 149, '1–3 days prep'],
    ],
    fields: [
      makeField('state_district', 'State & District', 'text', { required: true }),
      makeField('has_ration', 'Do you have a Ration Card / PM-JAY letter?', 'select', {
        required: true,
        showWhenOptionIds: ['ayushman-check'],
        options: [
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No / Not sure' },
        ],
      }),
    ],
  },

  // 31. Legal & Citizen Services
  {
    id: 'legal-citizen-services',
    categoryId: 'other-citizen-services',
    name: 'Legal & Citizen Services',
    shortName: 'Legal & Citizen',
    tagline: 'Rent agreement, affidavit, police verification, gazette & apostille',
    description: 'Drafting and filing coordination for rent agreements, general affidavits, tenant police verification, name-change Gazette, and apostille prep.',
    authorityName: 'Partner Legal / Notary / Gazette / MEA',
    deliveryMode: 'partner_required',
    assignedTeam: 'Internal Ops',
    options: [
      ['rent-agreement', 'Rent Agreement Drafting', 'Residential or commercial agreement draft', 299, '1–2 working days'],
      ['affidavit-draft', 'General Affidavit Drafting', 'Name change, address, or self-declaration draft', 199, 'Same day – 1 day'],
      ['police-verification', 'Tenant Police Verification', 'State police portal filing guidance', 149, '1–2 days prep'],
      ['gazette-name', 'Name Change Gazette Filing', 'Central or state gazette application prep', 999, 'Authority timeline'],
      ['apostille-guide', 'Apostille / Attestation Prep', 'Checklist & submission coordination', 499, 'Case dependent'],
    ],
    fields: [
      makeField('state_city', 'State & City', 'text', { required: true }),
      makeField('notes', 'Quick Requirement Note', 'textarea', { required: false, placeholder: 'e.g. 11-month flat rent agreement' }),
    ],
  },
];

export const DEFAULT_CATALOGUE_V2: CatalogueState = {
  version: 2,
  categories: INITIAL_CATEGORIES,
  services: SERVICE_SEEDS.map((seed, idx) => buildService(seed, idx + 1)),
};
