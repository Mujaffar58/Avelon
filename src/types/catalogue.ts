import { ServiceRouteId } from './avelon';

export type DeliveryMode =
  | 'online'
  | 'assisted_online'
  | 'verification_or_visit'
  | 'partner_required';

export type AssignedTeamOption =
  | 'Internal Ops'
  | 'CA Partner'
  | 'RTO Specialist'
  | 'Cyber Cafe Agent'
  | 'Insurance & Loan Partner';

export type SimpleFieldType =
  | 'text'
  | 'textarea'
  | 'tel'
  | 'email'
  | 'number'
  | 'date'
  | 'select'
  | 'multi_select'
  | 'radio'
  | 'checkbox'
  | 'file'
  | 'image'
  | 'document'
  | 'address'
  | 'yes_no'
  | 'searchable_select'
  | 'info'
  | 'section_heading';

export type ValidationPreset =
  | 'none'
  | 'mobile'
  | 'email'
  | 'pan'
  | 'aadhaar_last4'
  | 'pincode'
  | 'gstin'
  | 'ifsc'
  | 'custom_regex';

export type InputFormatMode = 'none' | 'uppercase' | 'lowercase' | 'digits';

export type ConditionOperator = 'equals' | 'not_equals' | 'contains' | 'not_empty';

export interface FieldConditionRule {
  fieldId: string;
  operator: ConditionOperator;
  value: string;
}

export interface SimpleFieldOption {
  value: string;
  label: string;
}

export interface SimpleFieldConfig {
  id: string;
  label: string;
  type: SimpleFieldType;
  required: boolean;
  placeholder?: string;
  helper?: string;
  description?: string;
  defaultValue?: string;
  options?: SimpleFieldOption[];
  showWhenOptionId?: string;
  showWhenOptionIds?: string[];
  showWhenFieldId?: string;
  showWhenEquals?: string;
  conditionalRules?: FieldConditionRule[];
  conditionalRequired?: FieldConditionRule;
  maxLength?: number;
  minLength?: number;
  minValue?: number;
  maxValue?: number;
  validationPreset?: ValidationPreset;
  validationPattern?: string;
  validationErrorMessage?: string;
  inputFormat?: InputFormatMode;
  acceptedFileTypes?: string[];
  maxFileSizeMb?: number;
  stepKey?: string;
  noticeTone?: 'info' | 'warning' | 'success';
}

export interface SimpleDocConfig {
  id: string;
  label: string;
  description: string;
  required: boolean;
  showWhenOptionId?: string;
  showWhenOptionIds?: string[];
  acceptedFileTypes?: string[];
  maxFileSizeMb?: number;
}

export interface ServiceOptionConfig {
  id: string;
  label: string;
  description: string;
  feeAmount: number;
  turnaround?: string;
  active: boolean;
}

export interface ServiceExtraCharge {
  id: string;
  label: string;
  amount: number;
  taxable?: boolean;
  active?: boolean;
}

export type ServiceButtonKey =
  | 'applyService'
  | 'submitRequest'
  | 'payNow'
  | 'consultFirst'
  | 'uploadDocuments'
  | 'saveContinue'
  | 'back'
  | 'cancelRequest'
  | 'getAssistance';

export interface ServiceButtonConfig {
  label: string;
  visible: boolean;
  placement?: 'primary' | 'secondary' | 'inline' | 'footer';
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
  availabilityNote?: string;
  actionDescription?: string;
}

export type WorkflowStepKind =
  | 'overview'
  | 'options'
  | 'basic_info'
  | 'documents'
  | 'payment'
  | 'review'
  | 'custom';

export interface WorkflowStepConfig {
  id: string;
  key: string;
  title: string;
  description?: string;
  enabled: boolean;
  order: number;
  kind: WorkflowStepKind;
  collectFieldIds?: string[];
  requirePayment?: boolean;
  requireDocs?: boolean;
  allowUploadLater?: boolean;
  allowConsultFirst?: boolean;
  nextCondition?: string;
}

export interface ServiceWorkflowConfig {
  steps: WorkflowStepConfig[];
  confirmationTitle?: string;
  confirmationMessage?: string;
  showReceiptButton?: boolean;
  showTrackButton?: boolean;
  showOverviewBeforeApply?: boolean;
}

export type ServiceVisibility = 'public' | 'hidden' | 'coming_soon';

export interface CatalogueCategory {
  id: string;
  name: string;
  shortLabel: string;
  slug: string;
  description: string;
  icon: string;
  sortOrder: number;
  active: boolean;
}

export interface CatalogueService {
  id: string;
  slug: string;
  categoryId: string;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  authorityName: string;
  deliveryMode: DeliveryMode;
  active: boolean;
  popular: boolean;
  sortOrder: number;
  assignedTeam: AssignedTeamOption;
  options: ServiceOptionConfig[];
  fields: SimpleFieldConfig[];
  documents: SimpleDocConfig[];
  payNowEnabled: boolean;
  consultFirstEnabled: boolean;
  baseAssistanceFee: number;
  consultationFee: number;
  extraCharges?: ServiceExtraCharge[];
  overviewHighlights?: string[];
  customerInstructions: string;
  visitNote?: string;
  partnerNote?: string;
  disclaimer?: string;
  processingStages: string[];
  customerStatuses: string[];
  buttons?: Partial<Record<ServiceButtonKey, ServiceButtonConfig>>;
  workflow?: ServiceWorkflowConfig;
  visibility?: ServiceVisibility;
  availabilityNote?: string;
  publishedVersion?: number;
  updatedAtIso?: string;
  updatedBy?: string;
}

export interface CatalogueState {
  version: 2;
  categories: CatalogueCategory[];
  services: CatalogueService[];
  publishedVersion?: number;
  updatedAtIso?: string;
  updatedBy?: string;
}

export interface CatalogueVersionEntry {
  versionId: string;
  versionNumber: number;
  publishedAtIso: string;
  publishedBy: string;
  summary: string;
  categoriesCount: number;
  servicesCount: number;
  snapshot?: CatalogueState;
}

export type FieldValueMap = Record<string, string | boolean | string[] | undefined>;

export const FIELD_TYPE_META: Record<
  SimpleFieldType,
  { label: string; group: 'Input' | 'Choice' | 'Upload' | 'Layout'; supportsOptions?: boolean; isLayoutOnly?: boolean; isUpload?: boolean }
> = {
  text: { label: 'Single-Line Text', group: 'Input' },
  textarea: { label: 'Multiline Text Area', group: 'Input' },
  number: { label: 'Number Input', group: 'Input' },
  email: { label: 'Email Address', group: 'Input' },
  tel: { label: 'Mobile Number', group: 'Input' },
  date: { label: 'Date Picker', group: 'Input' },
  address: { label: 'Address Fields', group: 'Input' },
  select: { label: 'Dropdown Select', group: 'Choice', supportsOptions: true },
  multi_select: { label: 'Multi-Select Dropdown', group: 'Choice', supportsOptions: true },
  searchable_select: { label: 'Searchable Selection', group: 'Choice', supportsOptions: true },
  radio: { label: 'Radio Buttons', group: 'Choice', supportsOptions: true },
  yes_no: { label: 'Yes / No Selection', group: 'Choice' },
  checkbox: { label: 'Checkbox Confirmation', group: 'Choice' },
  file: { label: 'File Upload', group: 'Upload', isUpload: true },
  image: { label: 'Image Upload', group: 'Upload', isUpload: true },
  document: { label: 'Document Upload', group: 'Upload', isUpload: true },
  section_heading: { label: 'Section Heading', group: 'Layout', isLayoutOnly: true },
  info: { label: 'Informational Notice', group: 'Layout', isLayoutOnly: true },
};

export const DEFAULT_SERVICE_BUTTONS: Record<ServiceButtonKey, ServiceButtonConfig> = {
  applyService: {
    label: 'Apply Service',
    visible: true,
    placement: 'primary',
    variant: 'primary',
    actionDescription: 'Opens sub-service selection from the Service Overview.',
  },
  submitRequest: {
    label: 'Submit Request',
    visible: true,
    placement: 'primary',
    variant: 'primary',
    actionDescription: 'Submits the application and generates an AVELON Request ID.',
  },
  payNow: {
    label: 'Pay Now – Get Started',
    visible: true,
    placement: 'inline',
    variant: 'primary',
    actionDescription: 'Selects immediate payment mode for faster filing.',
  },
  consultFirst: {
    label: 'Get Help to Complete Application',
    visible: true,
    placement: 'inline',
    variant: 'secondary',
    actionDescription: 'Requests a callback / assistance before final payment.',
  },
  uploadDocuments: {
    label: 'Upload Now',
    visible: true,
    placement: 'inline',
    variant: 'secondary',
    actionDescription: 'Expands document upload checklist inside the flow.',
  },
  saveContinue: {
    label: 'Save & Continue',
    visible: true,
    placement: 'footer',
    variant: 'primary',
    actionDescription: 'Validates the current step and advances forward.',
  },
  back: {
    label: 'Back',
    visible: true,
    placement: 'footer',
    variant: 'outline',
    actionDescription: 'Returns to the previous step or service overview.',
  },
  cancelRequest: {
    label: 'Cancel',
    visible: false,
    placement: 'secondary',
    variant: 'danger',
    actionDescription: 'Exits the request form and returns to All Services.',
  },
  getAssistance: {
    label: 'Get Assistance',
    visible: true,
    placement: 'inline',
    variant: 'ghost',
    actionDescription: 'Opens consultation / assistance option or help guidance.',
  },
};

export function getServiceButtonConfig(
  service: CatalogueService,
  key: ServiceButtonKey
): ServiceButtonConfig {
  const base = DEFAULT_SERVICE_BUTTONS[key];
  const override = service.buttons?.[key];
  if (!override) return base;
  return {
    ...base,
    ...override,
    label: override.label?.trim() || base.label,
    visible: typeof override.visible === 'boolean' ? override.visible : base.visible,
  };
}

export function getDefaultWorkflowSteps(service: CatalogueService): WorkflowStepConfig[] {
  return [
    {
      id: 'step_overview',
      key: 'overview',
      title: 'Service Overview',
      description: 'Short summary, key documents, fees, and Apply Service CTA.',
      enabled: true,
      order: 0,
      kind: 'overview',
    },
    {
      id: 'step_options',
      key: 'options',
      title: 'Sub-Service',
      description: 'Choose the exact sub-service option or variant.',
      enabled: true,
      order: 1,
      kind: 'options',
    },
    {
      id: 'step_basic_info',
      key: 'basic_info',
      title: 'Basic Info',
      description: 'Applicant contact details and service-specific form fields.',
      enabled: true,
      order: 2,
      kind: 'basic_info',
    },
    {
      id: 'step_documents',
      key: 'documents',
      title: 'Documents',
      description: 'Document checklist with Upload Now or Upload Later option.',
      enabled: true,
      order: 3,
      kind: 'documents',
      requireDocs: false,
      allowUploadLater: true,
    },
    {
      id: 'step_payment',
      key: 'payment',
      title: 'Payment',
      description: 'Choose Pay Now or Get Help / Consult First.',
      enabled: service.payNowEnabled || service.consultFirstEnabled,
      order: 4,
      kind: 'payment',
      requirePayment: service.payNowEnabled && !service.consultFirstEnabled,
      allowConsultFirst: service.consultFirstEnabled,
    },
    {
      id: 'step_review',
      key: 'review',
      title: 'Submit',
      description: 'Review selections, fee breakup, and confirm submission.',
      enabled: true,
      order: 5,
      kind: 'review',
    },
  ];
}

export function getNormalizedWorkflow(service: CatalogueService): ServiceWorkflowConfig {
  const wf = service.workflow;
  if (!wf || !Array.isArray(wf.steps) || wf.steps.length === 0) {
    return {
      steps: getDefaultWorkflowSteps(service),
      confirmationTitle: 'Request Confirmed!',
      confirmationMessage: '',
      showReceiptButton: true,
      showTrackButton: true,
      showOverviewBeforeApply: true,
    };
  }
  const sorted = [...wf.steps]
    .sort((a, b) => a.order - b.order)
    .map((s, idx) => ({ ...s, order: idx }));
  return {
    ...wf,
    steps: sorted,
    showReceiptButton: wf.showReceiptButton !== false,
    showTrackButton: wf.showTrackButton !== false,
    showOverviewBeforeApply: wf.showOverviewBeforeApply !== false,
  };
}

export const DELIVERY_MODE_META: Record<
  DeliveryMode,
  { label: string; shortLabel: string; description: string; badgeClass: string; routeId: ServiceRouteId }
> = {
  online: {
    label: 'Fully Online Service',
    shortLabel: 'Fully Online',
    description: 'Can be prepared, submitted, and delivered digitally without visiting an office.',
    badgeClass:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
    routeId: 'self_service',
  },
  assisted_online: {
    label: 'Assisted Online Service',
    shortLabel: 'Assisted Online',
    description: 'AVELON prepares and coordinates your request online; you confirm OTP or consent directly where required.',
    badgeClass:
      'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
    routeId: 'assisted',
  },
  verification_or_visit: {
    label: 'Verification / Physical Visit Required',
    shortLabel: 'Visit / Verification',
    description: 'Online prep by AVELON followed by customer biometric, document, or office verification.',
    badgeClass:
      'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
    routeId: 'centre_visit',
  },
  partner_required: {
    label: 'Authorized Partner / Professional Required',
    shortLabel: 'Authorized Partner',
    description: 'Handled through qualified CA, lawyer, CS, licensed agent, or authorized partner.',
    badgeClass:
      'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-800',
    routeId: 'partner',
  },
};

export const DEFAULT_PROCESSING_STAGES: string[] = [
  'Request Received',
  'Team Contact & Review',
  'Document Collection',
  'Filing / Coordination',
  'Official Status Tracking',
  'Completed & Delivered',
];

export const DEFAULT_CUSTOMER_STATUSES: string[] = [
  'Submitted',
  'Under Review',
  'Documents Required',
  'Correction Required',
  'Processing',
  'Appointment / Visit Required',
  'Submitted to Authority / Partner',
  'Completed',
  'Cancelled',
];

export function slugifyCatalogueId(raw: string, fallback = 'item'): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return clean || fallback;
}

export function evaluateConditionRule(
  rule: FieldConditionRule,
  fieldValues: FieldValueMap
): boolean {
  const raw = fieldValues[rule.fieldId];
  const valStr = Array.isArray(raw) ? raw.join(', ') : String(raw ?? '');
  const expected = rule.value ?? '';
  switch (rule.operator) {
    case 'equals':
      return valStr === expected;
    case 'not_equals':
      return valStr !== expected;
    case 'contains':
      return Array.isArray(raw)
        ? raw.some((item) => item.toLowerCase().includes(expected.toLowerCase()))
        : valStr.toLowerCase().includes(expected.toLowerCase());
    case 'not_empty':
      return Array.isArray(raw) ? raw.length > 0 : raw === true || valStr.trim().length > 0;
    default:
      return true;
  }
}

export function isFieldVisible(
  field: SimpleFieldConfig,
  selectedOptionId: string,
  fieldValues: FieldValueMap
): boolean {
  if (field.showWhenOptionId && field.showWhenOptionId !== selectedOptionId) {
    return false;
  }
  if (
    field.showWhenOptionIds &&
    field.showWhenOptionIds.length > 0 &&
    !field.showWhenOptionIds.includes(selectedOptionId)
  ) {
    return false;
  }
  if (field.showWhenFieldId) {
    const raw = fieldValues[field.showWhenFieldId];
    const val = Array.isArray(raw) ? raw.join(', ') : String(raw ?? '');
    if (field.showWhenEquals !== undefined && val !== field.showWhenEquals) {
      return false;
    }
  }
  if (field.conditionalRules && field.conditionalRules.length > 0) {
    for (const rule of field.conditionalRules) {
      if (!rule.fieldId) continue;
      if (!evaluateConditionRule(rule, fieldValues)) return false;
    }
  }
  return true;
}

export function isFieldRequired(
  field: SimpleFieldConfig,
  fieldValues: FieldValueMap
): boolean {
  if (FIELD_TYPE_META[field.type]?.isLayoutOnly) return false;
  if (field.required) return true;
  if (field.conditionalRequired?.fieldId) {
    return evaluateConditionRule(field.conditionalRequired, fieldValues);
  }
  return false;
}

export function isDocVisible(doc: SimpleDocConfig, selectedOptionId: string): boolean {
  if (doc.showWhenOptionId && doc.showWhenOptionId !== selectedOptionId) {
    return false;
  }
  if (
    doc.showWhenOptionIds &&
    doc.showWhenOptionIds.length > 0 &&
    !doc.showWhenOptionIds.includes(selectedOptionId)
  ) {
    return false;
  }
  return true;
}

export function getServiceExtraChargesTotal(service: CatalogueService): {
  taxable: number;
  nonTaxable: number;
  total: number;
} {
  const charges = (service.extraCharges || []).filter((c) => c.active !== false && (Number(c.amount) || 0) > 0);
  let taxable = 0;
  let nonTaxable = 0;
  for (const c of charges) {
    const amt = Math.max(0, Math.round(Number(c.amount) || 0));
    if (c.taxable !== false) taxable += amt;
    else nonTaxable += amt;
  }
  return { taxable, nonTaxable, total: taxable + nonTaxable };
}

export function getServiceFeeRange(service: CatalogueService): { min: number; max: number } {
  const activeOpts = service.options.filter((o) => o.active);
  if (activeOpts.length === 0) {
    return { min: service.baseAssistanceFee, max: service.baseAssistanceFee };
  }
  const fees = activeOpts.map((o) => Math.max(0, Number(o.feeAmount) || 0));
  return { min: Math.min(...fees), max: Math.max(...fees) };
}
