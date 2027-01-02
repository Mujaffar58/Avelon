export type AppScreen =
  | 'onboarding'
  | 'login'
  | 'home'
  | 'services'
  | 'apply'
  | 'applications'
  | 'profile'
  | 'admin'
  | 'partner'
  | 'help'
  | 'colors';

export type DesignPresetId = 'civic' | 'express' | 'vault' | 'obsidian' | 'bento';

export type ExpressColorId =
  | 'saffron'
  | 'crimson'
  | 'peacock'
  | 'indigo'
  | 'forest'
  | 'plum';

export type UserRole = 'customer' | 'admin' | 'partner';

export type AccentTheme = 'civic' | 'emerald' | 'slate';

export type NavStyle = 'sidebar' | 'topbar';

export type CardStyle = 'flat' | 'elevated';

export type ViewportMode = 'responsive' | 'mobile-preview';

export type MotionPreset = 'crisp' | 'smooth' | 'reduced';

export type ServiceCategoryId =
  | 'all'
  | 'identity'
  | 'rto'
  | 'business'
  | 'banking'
  | 'schemes'
  | 'village'
  | 'jobs';

export type ServicePhase = 'Ready for Phase 2 Integration' | 'Planned Integration' | 'Preview Only';

export interface ServiceItem {
  id: string;
  title: string;
  shortTitle: string;
  category: Exclude<ServiceCategoryId, 'all'>;
  categoryLabel: string;
  department: string;
  summary: string;
  turnaround: string;
  govtFee: number;
  serviceFee: number;
  gstRate: number; // applied to service fee only (0.18 = 18%)
  requiredDocs: string[];
  popular?: boolean;
  phase: ServicePhase;
  recommendedAssignee: 'Internal Ops' | 'CA Partner' | 'RTO Specialist' | 'Cyber Cafe Agent' | 'Insurance & Loan Partner';
}

export type DocReviewStatus = 'Submitted' | 'Re-upload Requested' | 'Replaced';

export interface UploadedDocMeta {
  id: string;
  label: string;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
  verifiedLocal: boolean;
  uploadedAt: string;
  status?: DocReviewStatus;
  reuploadNote?: string;
  vaultFileId?: string;
  encrypted?: boolean;
  sha256Short?: string;
  required?: boolean;
  docCategory?: string;
}

export type ServiceModuleId =
  | 'aadhaar'
  | 'udyam'
  | 'passport'
  | 'driving_licence'
  | 'voter_id'
  | 'gujarat_land'
  | 'gst'
  | (string & {});

export type ServiceRouteId =
  | 'self_service'
  | 'assisted'
  | 'centre_visit'
  | 'partner';

export type ApplicationStatus =
  | 'Draft'
  | 'Eligibility Review'
  | 'Payment Pending'
  | 'Submitted'
  | 'Submitted to AVELON'
  | 'Under Review'
  | 'Documents Required'
  | 'Correction Required'
  | 'Ready for Official Submission'
  | 'Approved for Processing'
  | 'Processing'
  | 'Submitted to Protean / Authorized Provider'
  | 'Submitted to Authority / Partner'
  | 'Appointment / Visit Required'
  | 'Authority Processing'
  | 'PAN Allotted'
  | 'Approved / Issued / Updated'
  | 'Completed'
  | 'Rejected'
  | 'Cancelled'
  | 'Refund Pending'
  | 'Refunded'
  // Legacy / non-PAN statuses retained for backward compatibility
  | 'Admin Verified'
  | 'Assigned'
  | 'In Review'
  | 'Action Required';

export type PanServiceType = 'new' | 'correction' | 'reprint';

export type PanFormType = '49A' | '49AA' | 'CSF' | 'REPRINT';

export type PanApplicantType =
  | 'indian_citizen'
  | 'indian_entity'
  | 'foreign_citizen'
  | 'foreign_entity';

export type PanProcessingMethod = 'basic' | 'integrated';

export type PanDispatchMode = 'india' | 'foreign' | 'epan';

export interface PanAddressFields {
  flatRoomBlock: string;
  premisesBuilding: string;
  roadStreet: string;
  areaLocality: string;
  townCityDistrict: string;
  stateUT: string;
  pincode: string;
  country: string;
}

export interface PanRepresentativeAssessee {
  applicable: boolean;
  title?: string;
  lastName?: string;
  firstName?: string;
  middleName?: string;
  address?: Partial<PanAddressFields>;
}

export interface PanDetailsPayload {
  serviceType: PanServiceType;
  formType: PanFormType;
  applicantType: PanApplicantType;
  category: string;
  dispatchMode: PanDispatchMode;
  processingMethod: PanProcessingMethod;
  existingPanNumber?: string;
  correctionFields?: string[];
  // Individual fields
  title?: string;
  lastName?: string;
  firstName?: string;
  middleName?: string;
  nameOnCard: string;
  knownByOtherName?: boolean;
  otherName?: string;
  dobOrIncorpDate: string;
  gender?: 'Male' | 'Female' | 'Transgender';
  aadhaarLast4?: string;
  nameAsPerAadhaar?: string;
  singleParent?: boolean;
  fatherLastName?: string;
  fatherFirstName?: string;
  fatherMiddleName?: string;
  motherLastName?: string;
  motherFirstName?: string;
  motherMiddleName?: string;
  parentNameOnCard?: 'Father' | 'Mother';
  // Entity fields
  entityName?: string;
  registrationNumber?: string;
  authorizedSignatoryName?: string;
  authorizedSignatoryDesignation?: string;
  // Contact & addresses
  isdCode?: string;
  mobile: string;
  email: string;
  residenceAddress?: PanAddressFields;
  officeName?: string;
  officeAddress?: Partial<PanAddressFields>;
  communicationAddress: 'Residence' | 'Office';
  // Income & AO / Rep assessee
  sourceOfIncome?: string[];
  businessProfessionCode?: string;
  representativeAssessee?: PanRepresentativeAssessee;
  // Declaration
  declarationCapacity: string;
  declarationPlace: string;
  declarationDate: string;
  verifierName: string;
}

export type PaymentStatus =
  | 'sandbox_confirmed'
  | 'upi_pending_verify'
  | 'verified'
  | 'initiated'
  | 'pending'
  | 'successful'
  | 'failed'
  | 'cancelled'
  | 'refund_initiated'
  | 'refund_completed';

export interface TimelineEvent {
  id: string;
  authorRole: 'customer' | 'admin' | 'partner' | 'system';
  authorLabel: string;
  statusTag?: ApplicationStatus;
  message: string;
  timestamp: string;
}

export interface InternalNote {
  id: string;
  authorName: string;
  authorRole: 'admin' | 'partner';
  message: string;
  timestamp: string;
}

export type SlaState = 'on_track' | 'due_soon' | 'overdue' | 'completed';

export type PayoutStatus = 'not_applicable' | 'pending' | 'on_hold' | 'settled';

export type VaultDocCategory = 'Identity' | 'Tax' | 'Vehicle' | 'Business' | 'Address';

export interface ApplicationRecord {
  id: string;
  ownerId?: string;
  serviceId: string;
  serviceTitle: string;
  categoryLabel: string;
  applicantName: string;
  mobileMasked: string;
  email: string;
  stateCity: string;
  idReferenceMasked: string;
  govtFee: number;
  serviceFee: number;
  gstAmount: number;
  totalAmount: number;
  status: ApplicationStatus;
  paymentStatus?: PaymentStatus;
  paymentVerificationSource?: 'manual' | 'gateway' | 'sandbox';
  manualPaymentVerification?: {
    method: 'manual';
    referenceNumber: string;
    reason: string;
    evidenceNote?: string;
    evidenceVaultFileId?: string;
    verifiedById: string;
    verifiedByLabel: string;
    verifiedAtIso: string;
  };
  upiRefMasked?: string;
  assignedTo: string;
  assignedTeamType: string;
  assignedPartnerUserId?: string;
  assignmentHistory?: AssignmentHistoryEntry[];
  contactConsent?: ContactFollowUpConsent;
  contactConsentHistory?: ContactConsentHistoryEntry[];
  hasRevealableContact?: boolean;
  actionRequiredDocLabel?: string;
  escalated?: boolean;
  escalatedAt?: string;
  escalationReason?: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  submittedAt: string;
  updatedAt: string;
  createdAtIso?: string;
  createdAtMs?: number;
  updatedAtMs?: number;
  docVersion?: number;
  slaTargetHours?: number;
  slaState?: SlaState;
  ageHours?: number;
  payoutStatus?: PayoutStatus;
  settledAt?: string;
  documents: UploadedDocMeta[];
  notes: string;
  paymentMode: string;
  publicTimeline?: TimelineEvent[];
  internalNotes?: InternalNote[];
  // Optional Protean PAN-specific fields
  panServiceType?: PanServiceType;
  panFormType?: PanFormType;
  panApplicantType?: PanApplicantType;
  panCategory?: string;
  panProcessingMethod?: PanProcessingMethod;
  panDispatchMode?: PanDispatchMode;
  panAckNumber?: string;
  adminRemarks?: string;
  correctionRequestNote?: string;
  ackDocName?: string;
  finalPanDocName?: string;
  panDetails?: PanDetailsPayload;
  // Structured fields for the 7 independent government & digital service workflows
  serviceModule?: ServiceModuleId;
  serviceOption?: string;
  serviceRoute?: ServiceRouteId;
  officialRefNumber?: string;
  appointmentDetails?: string;
  serviceDetails?: Record<string, unknown>;
  requestMode?: 'pay_now' | 'consult_first';
  standardBaseFee?: number;
  selectedBaseFee?: number;
  currency?: 'INR';
  feeCalculationVersion?: string;
  calculatedAtIso?: string;
  catalogueVersion?: number;
  serviceConfigSnapshot?: {
    versionNumber: number;
    serviceId: string;
    optionId: string;
    title: string;
    optionLabel: string;
    categoryLabel: string;
    requestMode?: 'pay_now' | 'consult_first';
    standardBaseFee?: number;
    selectedBaseFee?: number;
    govtFee: number;
    serviceFee: number;
    gstAmount: number;
    totalAmount: number;
    currency?: 'INR';
    feeCalculationVersion?: string;
    serviceRoute: ServiceRouteId;
    recommendedAssignee: string;
    capturedAtIso: string;
  };
}

export interface AppMessage {
  id: string;
  applicationId: string;
  senderId: string;
  senderName: string;
  senderRole: 'customer' | 'partner' | 'admin';
  body: string;
  timestamp: string;
}

export type SupportTicketCategory =
  | 'Application'
  | 'Payment'
  | 'Document Vault'
  | 'Account'
  | 'Other';

export type SupportTicketStatus =
  | 'Open'
  | 'In Progress'
  | 'Waiting for Customer'
  | 'Resolved'
  | 'Closed';

export interface SupportTicketMessageAttachment {
  label: string;
  fileName: string;
  vaultFileId?: string;
}

export interface SupportTicketMessage {
  id: string;
  ticketId: string;
  senderId: string;
  senderName: string;
  senderRole: 'customer' | 'admin' | 'staff';
  visibility: 'public' | 'internal';
  body: string;
  attachments?: SupportTicketMessageAttachment[];
  createdAt: string;
  createdAtMs: number;
}

export interface SupportTicket {
  id: string;
  ownerId: string;
  ownerName?: string;
  ownerEmail?: string;
  subject: string;
  category: SupportTicketCategory;
  relatedAppId?: string;
  message: string;
  status: SupportTicketStatus;
  adminReply?: string;
  assignedStaffId?: string;
  assignedStaffName?: string;
  messages?: SupportTicketMessage[];
  createdAt: string;
  updatedAt: string;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface ContactConsentHistoryEntry {
  id: string;
  customerId: string;
  purpose: string;
  status: 'granted' | 'withdrawn';
  channel: 'whatsapp_manual' | 'phone_manual';
  consentVersion: string;
  source: string;
  timestampIso: string;
}

export interface ContactFollowUpConsent {
  granted: boolean;
  status: 'granted' | 'withdrawn' | 'not_asked';
  customerId?: string;
  consentVersion?: string;
  purpose: string;
  channel: 'whatsapp_manual' | 'phone_manual';
  consentedAtIso?: string;
  withdrawnAtIso?: string;
  source: string;
}

export interface AssignmentHistoryEntry {
  id: string;
  action: 'assigned' | 'reassigned' | 'unassigned';
  assignedTo: string;
  assignedTeamType: string;
  partnerUserId?: string;
  previousAssignedTo: string;
  previousPartnerUserId?: string;
  assignedById: string;
  assignedByLabel: string;
  timestamp: string;
  atIso: string;
}

export interface PaymentGatewayConfig {
  provider: 'razorpay';
  mode?: 'test' | 'live' | 'unconfigured' | string;
  configured: boolean;
  liveBlocked?: boolean;
  keyId: string | null;
}

export interface RazorpayOrderPayload {
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  keyId: string;
  serviceTitle: string;
  breakdown: {
    govtFee: number;
    serviceFee: number;
    gstAmount: number;
    totalAmount: number;
  };
}

export interface VaultDocument {
  id: string;
  title: string;
  issuer: string;
  category?: VaultDocCategory;
  maskedValue: string;
  rawPreviewValue: string;
  fileName?: string;
  fileSizeBytes?: number;
  mimeType?: string;
  vaultFileId?: string;
  encrypted?: boolean;
  sha256Short?: string;
  expiresAt?: string; // ISO YYYY-MM-DD
  status: 'Verified' | 'Pending Sync' | 'Sample Preview';
  updatedAt: string;
}

export type NotificationKind =
  | 'status'
  | 'action_required'
  | 'payment'
  | 'assignment'
  | 'partner'
  | 'payout'
  | 'message'
  | 'escalation';

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  message: string;
  targetScreen: AppScreen;
  relatedAppId?: string;
  audience: 'all' | 'customer' | 'partner' | 'admin';
  timestamp: string;
  read: boolean;
}

export interface CategoryRevenuePoint {
  category: string;
  applications: number;
  govtFees: number;
  serviceRevenue: number;
}

export interface StatusDistributionPoint {
  status: string;
  count: number;
}

export interface PayoutLedgerRow {
  appId: string;
  serviceTitle: string;
  categoryLabel: string;
  assignedTo: string;
  assignedTeamType: string;
  status: ApplicationStatus;
  govtFee: number;
  serviceFee: number;
  gstAmount: number;
  commissionRatePercent: number;
  partnerShare: number;
  platformNet: number;
  payoutStatus: PayoutStatus;
  settledAt?: string;
  submittedAt: string;
  slaState: SlaState;
}

export interface AdminAnalyticsPayload {
  commissionRatePercent: number;
  totals: {
    totalApplications: number;
    totalGovtFees: number;
    totalServiceRevenue: number;
    totalGst: number;
    totalPartnerPayouts: number;
    settledPayouts: number;
    pendingPayouts: number;
    platformNetRevenue: number;
    onTrackCount: number;
    dueSoonCount: number;
    overdueCount: number;
    completedCount: number;
  };
  byCategory: CategoryRevenuePoint[];
  byStatus: StatusDistributionPoint[];
  payoutLedger: PayoutLedgerRow[];
}

export interface UserProfile {
  fullName: string;
  phone: string;
  email: string;
  city: string;
  state: string;
  avatarUrl: string;
  dpdpConsentAccepted: boolean;
  twoFactorPreview: boolean;
}

export interface PartnerOption {
  id: string;
  name: string;
  type: 'Internal Ops' | 'CA Partner' | 'RTO Specialist' | 'Cyber Cafe Agent' | 'Insurance & Loan Partner';
  region: string;
  activeCount: number;
}

export interface DevConfig {
  designPreset: DesignPresetId;
  expressColor: ExpressColorId;
  darkMode: boolean;
  accent: AccentTheme;
  navStyle: NavStyle;
  cardStyle: CardStyle;
  viewportMode: ViewportMode;
  motionPreset: MotionPreset;
  role: UserRole;
  showSecurityNotes: boolean;
  maskSensitiveIds: boolean;
  skipOnboardingOnReset: boolean;
}

export interface SecurityCheckItem {
  id: string;
  title: string;
  detail: string;
  state: 'Active in Dev' | 'Ready for Launch';
}

export interface BillingAlternativeItem {
  area: string;
  currentFreeMode: string;
  futurePaidOption: string;
  status: string;
}

export type AccountRole = 'customer' | 'partner_pending' | 'partner' | 'admin';

export type AccountStatus = 'active' | 'locked' | 'deletion_requested';

export type AutoLockMinutes = 0 | 1 | 5 | 15;

export type AccountDeletionLifecycleState =
  | 'none'
  | 'deletion_requested'
  | 'pending_retention'
  | 'eligible'
  | 'processing'
  | 'completed'
  | 'blocked_retention';

export interface ConsentRecord {
  policyVersion: string;
  purposes: string[];
  acceptedAt: string;
  deletionRequestedAt?: string;
  deletionReason?: string;
  deletionState?: AccountDeletionLifecycleState;
  deletionCancelledAt?: string;
  deletionRetentionDays?: number;
}

export interface PartnerLifecycleEntry {
  action: 'applied' | 'approved' | 'rejected' | 'activated' | 'suspended' | 'reactivated';
  previousStatus?: string;
  newStatus: string;
  actorId: string;
  actorLabel: string;
  reason?: string;
  atIso: string;
}

export interface PartnerDetails {
  businessName: string;
  specialty: 'CA Partner' | 'RTO Specialist' | 'Cyber Cafe Agent' | 'Insurance & Loan Partner';
  city: string;
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  submittedAt: string;
  reviewedAt?: string;
  suspendedAt?: string;
  suspensionReason?: string;
  lifecycleHistory?: PartnerLifecycleEntry[];
}

export interface EnrichedPartnerUser extends AuthUser {
  assignmentCount?: number;
  openAssignmentCount?: number;
  openAssignmentIds?: string[];
  payoutSummary?: {
    pending: number;
    onHold: number;
    settled: number;
    notApplicable: number;
  };
}

export type RefundRequestStatus =
  | 'created'
  | 'submitting'
  | 'pending'
  | 'processed'
  | 'failed'
  | 'unknown_outcome'
  | 'reconciliation_required';

export interface AdminPaymentRefundEvent {
  refundId: string;
  paymentId: string;
  amountPaise: number;
  currency: 'INR';
  recordedAtIso: string;
  kind: 'partial' | 'full';
}

export interface AdminPaymentRefundRequest {
  id: string;
  idempotencyKey: string;
  orderId: string;
  paymentId: string;
  applicationId?: string;
  providerRefundId?: string;
  amountPaise: number;
  currency: 'INR';
  kind: 'partial' | 'full';
  status: RefundRequestStatus;
  reason: string;
  requestedById: string;
  requestedByLabel: string;
  requestedAtIso: string;
  updatedAtIso: string;
  failureReason?: string;
  providerStatus?: string;
  reconciliationNote?: string;
  reconciledByLabel?: string;
  reconciledAtIso?: string;
  statusHistory?: Array<{
    status: RefundRequestStatus;
    atIso: string;
    note?: string;
    actorId?: string;
  }>;
}

export interface AdminPaymentUnmatchedEvent {
  id: string;
  eventType: 'refund.processed' | 'refund.failed';
  providerRefundId: string;
  paymentId: string;
  orderId?: string;
  amountPaise?: number;
  currency?: string;
  reason: string;
  detail: string;
  receivedAtIso: string;
  resolved?: boolean;
}

export interface AdminPaymentLedgerRow {
  id: string;
  orderId: string;
  paymentId: string | null;
  applicationId: string | null;
  receipt: string;
  mode: 'test' | 'live';
  currency: 'INR';
  serviceTitle: string;
  serviceOption: string | null;
  paymentStatus: PaymentStatus;
  paymentVerificationSource: 'manual' | 'gateway' | 'sandbox' | null;
  refundStatus: 'none' | 'partial_pending_reconciliation' | 'full_refunded';
  reconciliationStatus: string;
  originalAmountPaise: number;
  capturedAmountPaise: number;
  refundedAmountPaise: number;
  pendingReservedRefundPaise: number;
  remainingRefundablePaise: number;
  netRealizedAmountPaise: number;
  originalAmount: number;
  capturedAmount: number;
  refundedAmount: number;
  netRealizedAmount: number;
  remainingRefundableAmount: number;
  govtFee: number;
  serviceFee: number;
  gstAmount: number;
  canInitiateRefund: boolean;
  blockingRefundReason: string | null;
  blockingRefundRequestId: string | null;
  hasUncertainRefund: boolean;
  customer: {
    id: string;
    fullName: string;
    email: string;
  };
  application: {
    id: string;
    status: ApplicationStatus;
    paymentStatus?: PaymentStatus;
    payoutStatus?: PayoutStatus;
    assignedTo: string;
  } | null;
  refundEvents: AdminPaymentRefundEvent[];
  refundRequests: AdminPaymentRefundRequest[];
  unmatchedRefundEvents: AdminPaymentUnmatchedEvent[];
  auditHistory: Array<{
    id: string;
    action: string;
    actorLabel: string;
    actorRole: string;
    outcome: string;
    summary: string;
    timestamp: string;
    createdAtIso?: string;
  }>;
  createdAtIso: string;
  updatedAtIso: string;
  verifiedAtIso: string | null;
}

export interface AdminPaymentLedgerResponse {
  payments: AdminPaymentLedgerRow[];
  summary: {
    totalTransactions: number;
    grossCapturedAmountPaise: number;
    refundedAmountPaise: number;
    netRealizedAmountPaise: number;
    pendingReconciliationAmountPaise: number;
    uncertainRefundCount: number;
    unmatchedWebhookCount: number;
  };
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
    nextOffset: number | null;
  };
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
}

export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  phoneMasked: string;
  city?: string;
  state?: string;
  language?: 'en' | 'hi';
  role: AccountRole;
  status: AccountStatus;
  hasMpin: boolean;
  consent: ConsentRecord;
  partnerDetails?: PartnerDetails;
  updatedAt?: string;
  createdAt: string;
}

export interface DeviceSession {
  id: string;
  deviceLabel: string;
  regionLabel: string;
  createdAt: string;
  lastActiveAt: string;
  isCurrent: boolean;
}

export type AuditActionType =
  | 'register'
  | 'login_success'
  | 'login_failed'
  | 'lockout_triggered'
  | 'admin_claimed'
  | 'mpin_set'
  | 'mpin_unlocked'
  | 'mpin_failed'
  | 'session_revoked'
  | 'partner_applied'
  | 'partner_approved'
  | 'partner_rejected'
  | 'partner_activated'
  | 'partner_suspended'
  | 'partner_reactivated'
  | 'app_submitted'
  | 'app_assigned'
  | 'payment_verified'
  | 'payment_refund_requested'
  | 'payment_refund_initiated'
  | 'payment_refund_completed'
  | 'payment_refund_failed'
  | 'payment_refund_unknown_outcome'
  | 'payment_refund_reconciled'
  | 'payment_refund_webhook_unmatched'
  | 'manual_payment_duplicate_ref_blocked'
  | 'status_updated'
  | 'remark_added'
  | 'internal_note_added'
  | 'doc_reuploaded'
  | 'commission_updated'
  | 'payout_settled'
  | 'case_escalated'
  | 'message_sent'
  | 'ticket_created'
  | 'ticket_updated'
  | 'broadcast_sent'
  | 'vault_file_uploaded'
  | 'vault_file_deleted'
  | 'vault_file_linked'
  | 'razorpay_order_created'
  | 'razorpay_payment_verified'
  | 'data_exported'
  | 'deletion_requested'
  | 'deletion_cancelled'
  | 'contact_revealed'
  | 'contact_reveal_denied'
  | 'contact_consent_updated'
  | 'password_reset_requested'
  | 'password_reset_completed'
  | 'password_reset_failed'
  | 'ticket_message_added'
  | 'ticket_internal_note_added'
  | 'ticket_assigned'
  | 'app_unassigned';

export interface SecurityAuditEvent {
  id: string;
  actorId: string;
  actorLabel: string;
  actorRole: AccountRole | 'anonymous';
  action: AuditActionType;
  targetSummary: string;
  outcome: 'success' | 'blocked' | 'warning';
  timestamp: string;
}

export interface AdminSetupStatus {
  needsFirstRunClaim: boolean;
  usingEnvPasscode: boolean;
  adminCount: number;
  adminExists?: boolean;
  envConfigured?: boolean;
  claimed?: boolean;
  claimRequired?: boolean;
  bootstrapTokenRequired?: boolean;
  provisioningLocked?: boolean;
}

