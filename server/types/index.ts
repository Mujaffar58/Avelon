import type { Request } from 'express';

export type AccountRole = 'customer' | 'partner_pending' | 'partner' | 'staff' | 'admin';
export type AccountStatus = 'active' | 'locked' | 'disabled' | 'deletion_requested';
export type SessionScope = 'customer' | 'partner' | 'admin';
export type RequestMode = 'pay_now' | 'consult_first';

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

export interface AccountRestrictionRecord {
  uid: string;
  email?: string;
  status: 'deletion_requested' | 'locked' | 'disabled';
  requestedAtIso: string;
  reason?: string;
  lifecycleState: AccountDeletionLifecycleState;
  retentionDays: number;
  cancelledAtIso?: string;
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

export interface EncryptedContactPhoneEnvelope {
  iv: string;
  authTag: string;
  ciphertext: string;
  updatedAtIso: string;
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

export interface PartnerLifecycleEntry {
  action: 'approve' | 'reject' | 'activate' | 'suspend' | 'reactivate';
  previousStatus: 'pending' | 'approved' | 'rejected' | 'suspended';
  nextStatus: 'pending' | 'approved' | 'rejected' | 'suspended';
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
  suspendedReason?: string;
  reactivatedAt?: string;
  lifecycleHistory?: PartnerLifecycleEntry[];
}

export interface ServerUser {
  id: string;
  fullName: string;
  email: string;
  phoneMasked: string;
  role: AccountRole;
  status: AccountStatus;
  passwordHash: string;
  mpinHash: string | null;
  failedPasswordAttempts: number;
  failedMpinAttempts: number;
  lockoutCount: number;
  lockedUntil: number;
  consent: ConsentRecord;
  partnerDetails?: PartnerDetails;
  /** Epoch ms of most recent password reset/change; invalidates any session created earlier. */
  passwordChangedAtMs?: number;
  /** Monotonic server-controlled revocation epoch; every session must match this exact version. */
  authSecurityVersion?: number;
  /** Optional epoch ms revocation boundary used for defense-in-depth and Firebase auth_time checks. */
  authRevokedBeforeMs?: number;
  city?: string;
  state?: string;
  language?: 'en' | 'hi';
  updatedAt?: string;
  createdAt: string;
}

export interface ServerSession {
  id: string;
  tokenHash: string;
  userId: string;
  deviceLabel: string;
  regionLabel: string;
  createdAt: string;
  createdAtMs: number;
  lastActiveAt: string;
  revoked: boolean;
  /** Authoritative user.authSecurityVersion captured when this session was created. */
  securityVersion?: number;
  revokedAtMs?: number;
  revokedReason?: string;
}

export type AuditAction =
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
  | 'payment_failed'
  | 'payment_conflict'
  | 'payment_cancelled'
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
  | 'vault_file_accessed'
  | 'vault_file_deleted'
  | 'vault_file_linked'
  | 'razorpay_order_created'
  | 'razorpay_payment_verified'
  | 'catalogue_updated'
  | 'catalogue_draft_saved'
  | 'catalogue_draft_discarded'
  | 'catalogue_published'
  | 'catalogue_version_restored'
  | 'catalogue_reset'
  | 'admin_provision_rejected'
  | 'auth_token_invalid'
  | 'rbac_denied'
  | 'persistence_error'
  | 'webhook_received'
  | 'webhook_duplicate'
  | 'webhook_rejected'
  | 'persistence_reconciled'
  | 'record_deleted'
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
  | 'app_unassigned'
  | 'logout'
  | 'admin_forced_logout'
  | 'account_disabled'
  | 'account_restored'
  | 'auth_security_version_incremented'
  | 'profile_updated';

export interface AuditEvent {
  id: string;
  actorId: string;
  actorLabel: string;
  actorRole: AccountRole | 'anonymous' | 'system';
  action: AuditAction;
  targetSummary: string;
  outcome: 'success' | 'blocked' | 'warning';
  timestamp: string;
  createdAtMs?: number;
  createdAtIso?: string;
}

export type WorkflowStatus =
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
  | 'Admin Verified'
  | 'Assigned'
  | 'In Review'
  | 'Action Required';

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

export type SlaState = 'on_track' | 'due_soon' | 'overdue' | 'completed';
export type PayoutStatus = 'not_applicable' | 'pending' | 'on_hold' | 'settled';

export interface ServerDocMeta {
  id: string;
  label: string;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
  verifiedLocal: boolean;
  uploadedAt: string;
  status: 'Submitted' | 'Re-upload Requested' | 'Replaced';
  reuploadNote?: string;
  vaultFileId?: string;
  encrypted?: boolean;
  sha256Short?: string;
}

export interface ServerTimelineEvent {
  id: string;
  authorRole: 'customer' | 'admin' | 'partner' | 'system';
  authorLabel: string;
  statusTag?: WorkflowStatus;
  message: string;
  timestamp: string;
}

export interface ServerInternalNote {
  id: string;
  authorName: string;
  authorRole: 'admin' | 'partner';
  message: string;
  timestamp: string;
}

export interface ServerApplication {
  id: string;
  ownerId: string;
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
  status: WorkflowStatus;
  paymentStatus: PaymentStatus;
  paymentMode: string;
  upiRefMasked?: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  paymentVerificationSource?: 'manual' | 'gateway';
  manualPaymentVerification?: ManualPaymentVerificationRecord;
  assignedTo: string;
  assignedTeamType: string;
  assignedPartnerUserId?: string;
  assignmentHistory?: AssignmentHistoryEntry[];
  contactConsent?: ContactFollowUpConsent;
  contactConsentHistory?: ContactConsentHistoryEntry[];
  /** Server-only AES-256-GCM encrypted phone; MUST be stripped from all serializers except audited reveal endpoint. */
  encryptedContactPhone?: EncryptedContactPhoneEnvelope;
  actionRequiredDocLabel?: string;
  notes?: string;
  submittedAt: string;
  updatedAt: string;
  createdAtIso: string;
  createdAtMs: number;
  documents: ServerDocMeta[];
  publicTimeline: ServerTimelineEvent[];
  internalNotes: ServerInternalNote[];
  payoutStatus: PayoutStatus;
  settledAt?: string;
  escalated: boolean;
  escalationReason?: string;
  panServiceType?: 'new' | 'correction' | 'reprint';
  panFormType?: '49A' | '49AA' | 'CSF' | 'REPRINT';
  panApplicantType?: 'indian_citizen' | 'indian_entity' | 'foreign_citizen' | 'foreign_entity';
  panCategory?: string;
  panProcessingMethod?: 'basic' | 'integrated';
  panDispatchMode?: 'india' | 'foreign' | 'epan';
  panAckNumber?: string;
  adminRemarks?: string;
  correctionRequestNote?: string;
  ackDocName?: string;
  finalPanDocName?: string;
  panDetails?: Record<string, unknown>;
  serviceModule?: string;
  serviceOption?: string;
  serviceRoute?: 'self_service' | 'assisted' | 'centre_visit' | 'partner';
  officialRefNumber?: string;
  appointmentDetails?: string;
  serviceDetails?: Record<string, unknown>;
  /** Optimistic concurrency version incremented on every mutation */
  docVersion?: number;
  updatedAtMs?: number;
  /** Authoritative request mode & financial snapshot (optional for historical records) */
  requestMode?: RequestMode;
  standardBaseFee?: number;
  selectedBaseFee?: number;
  currency?: 'INR';
  feeCalculationVersion?: string;
  calculatedAtIso?: string;
  /** Published catalogue version number active at submission time */
  catalogueVersion?: number;
  /** Immutable snapshot of the service configuration and fee quote at submission time */
  serviceConfigSnapshot?: {
    versionNumber: number;
    serviceId: string;
    optionId: string;
    title: string;
    optionLabel: string;
    categoryLabel: string;
    requestMode?: RequestMode;
    standardBaseFee?: number;
    selectedBaseFee?: number;
    govtFee: number;
    serviceFee: number;
    gstAmount: number;
    totalAmount: number;
    currency?: 'INR';
    feeCalculationVersion?: string;
    serviceRoute: 'self_service' | 'assisted' | 'centre_visit' | 'partner';
    recommendedAssignee: string;
    capturedAtIso: string;
  };
}

export interface ServerNotification {
  id: string;
  recipientScope: 'all' | 'role:customer' | 'role:admin' | 'role:partner' | `user:${string}`;
  kind:
    | 'status'
    | 'action_required'
    | 'payment'
    | 'assignment'
    | 'partner'
    | 'payout'
    | 'message'
    | 'escalation';
  title: string;
  message: string;
  targetScreen: 'home' | 'services' | 'applications' | 'profile' | 'admin' | 'partner' | 'help';
  timestamp: string;
  createdAtMs?: number;
  createdAtIso?: string;
  readBy: Set<string>;
}

export interface ServerAppMessage {
  id: string;
  appId: string;
  senderId: string;
  senderName: string;
  senderRole: 'customer' | 'partner' | 'admin';
  body: string;
  timestamp: string;
  createdAtMs?: number;
}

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
  idempotencyKey?: string;
}

export interface ServerSupportTicket {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  subject: string;
  category: 'Application' | 'Payment' | 'Document Vault' | 'Account' | 'Other';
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

export interface PasswordResetTokenRecord {
  id: string;
  tokenHash: string;
  userId: string;
  email: string;
  status?: 'active' | 'used' | 'revoked';
  deliveryState?:
    | 'persisted'
    | 'provider_accepted'
    | 'provider_rejected'
    | 'provider_unavailable';
  providerMessageId?: string;
  createdAtMs: number;
  expiresAtMs: number;
  usedAtMs?: number;
  revokedAtMs?: number;
  updatedAtIso?: string;
}

export interface EncryptedVaultFile {
  fileId: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  originalSizeBytes: number;
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
  sha256Short: string;
  uploadedAt: string;
  linkedAppId?: string;
  storageBackend?: 'local_encrypted' | 'firebase_storage';
  storageObjectPath?: string;
}

export interface ManualPaymentVerificationRecord {
  method: 'manual';
  referenceNumber: string;
  referenceNormalized: string;
  evidenceNote?: string;
  evidenceVaultFileId?: string;
  reason: string;
  verifiedById: string;
  verifiedByLabel: string;
  verifiedAtIso: string;
}

export interface RecordedRefundEvent {
  refundId: string;
  paymentId: string;
  amountPaise: number;
  currency: 'INR';
  recordedAtIso: string;
  kind: 'partial' | 'full';
}

export interface UtrReservationRecord {
  /** SHA-256 hex hash of normalized UTR/reference number (avoids storing raw sensitive bank ref as doc ID). */
  id: string;
  maskedRef: string;
  applicationId: string;
  actorId: string;
  status: 'reserved' | 'verified';
  createdAtIso: string;
  updatedAtIso: string;
}

export type RefundRequestStatus =
  | 'created'
  | 'submitting'
  | 'pending'
  | 'processed'
  | 'failed'
  | 'unknown_outcome'
  | 'reconciliation_required';

export interface RefundStatusHistoryEntry {
  status: RefundRequestStatus;
  atIso: string;
  note?: string;
  actorId?: string;
}

export interface RefundRequestRecord {
  id: string;
  idempotencyKey: string;
  orderId: string;
  paymentId: string;
  applicationId?: string;
  customerId?: string;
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
  reconciledById?: string;
  reconciledByLabel?: string;
  reconciledAtIso?: string;
  statusHistory?: RefundStatusHistoryEntry[];
}

export interface UnmatchedRefundEvent {
  id: string;
  eventType: 'refund.processed' | 'refund.failed';
  providerRefundId: string;
  paymentId: string;
  orderId?: string;
  amountPaise?: number;
  currency?: string;
  reason:
    | 'no_matching_request_id'
    | 'ambiguous_match'
    | 'currency_mismatch'
    | 'amount_mismatch'
    | 'order_mismatch'
    | 'unknown_payment';
  detail: string;
  receivedAtIso: string;
  resolved?: boolean;
}

export type PaymentReconciliationStatus =
  | 'not_captured'
  | 'reconciled'
  | 'partial_refund_pending'
  | 'full_refund_reconciled'
  | 'refund_failed'
  | 'unknown_outcome'
  | 'reconciliation_required'
  | 'manual_review_required';

export interface PaymentTransaction {
  id: string;
  orderId: string;
  paymentId?: string;
  applicationId?: string;
  ownerId: string;
  serviceId: string;
  serviceOptionId: string;
  serviceTitle: string;
  requestMode?: RequestMode;
  expectedAmountPaise: number;
  currency: 'INR';
  mode: 'test' | 'live';
  status: PaymentStatus;
  receipt: string;
  govtFee: number;
  serviceFee: number;
  gstAmount: number;
  totalAmount: number;
  failureReason?: string;
  failedPaymentIds?: string[];
  refundId?: string;
  refundAmountPaise?: number;
  refundedTotalPaise?: number;
  refundEvents?: RecordedRefundEvent[];
  refundRequests?: RefundRequestRecord[];
  unmatchedRefundEvents?: UnmatchedRefundEvent[];
  refundState?: 'none' | 'partial_pending_reconciliation' | 'full_refunded';
  reconciliationStatus?: PaymentReconciliationStatus;
  createdAtIso: string;
  updatedAtIso: string;
  verifiedAtIso?: string;
}

export interface CallerIdentity {
  id: string;
  fullName: string;
  email: string;
  role: AccountRole;
  viaFirebase?: boolean;
  emailVerified?: boolean;
  authSource?: 'firebase' | 'session';
}

export interface AuthedRequest extends Request {
  user?: ServerUser;
  session?: ServerSession;
  caller?: CallerIdentity;
  rawBody?: Buffer;
}

export interface ResolvedServiceFee {
  serviceId: string;
  optionId: string;
  title: string;
  optionLabel: string;
  categoryLabel: string;
  requestMode: RequestMode;
  standardBaseFee: number;
  selectedBaseFee: number;
  govtFee: number;
  serviceFee: number;
  gstAmount: number;
  totalAmount: number;
  currency: 'INR';
  feeCalculationVersion: string;
  calculatedAtIso: string;
  recommendedAssignee: string;
  serviceRoute: 'self_service' | 'assisted' | 'centre_visit' | 'partner';
  catalogueVersion?: number;
}
