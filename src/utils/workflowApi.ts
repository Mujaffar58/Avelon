import {
  AdminAnalyticsPayload,
  ApplicationRecord,
  ApplicationStatus,
  NotificationItem,
  PayoutLedgerRow,
  PayoutStatus,
  UploadedDocMeta,
} from '../types/avelon';
import { ApiResult, getIdentityHeaders, notifySessionMismatch } from './authApi';

async function workflowRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<ApiResult<T>> {
  const scopeHeaders: Record<string, string> = path.startsWith('/api/admin/')
    ? { 'X-Avelon-Scope': 'admin' }
    : {};
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...getIdentityHeaders(),
    ...scopeHeaders,
    ...((options.headers as Record<string, string>) || {}),
  };

  try {
    const res = await fetch(path, { ...options, headers, credentials: 'include' });
    const text = await res.text();
    let payload: Record<string, unknown> = {};
    try {
      payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      payload = {};
    }

    if (!res.ok) {
      const mismatch = res.status === 409 && payload.sessionMismatch === true;
      if (mismatch) {
        notifySessionMismatch();
      }
      return {
        ok: false,
        err: {
          status: res.status,
          error:
            typeof payload.error === 'string'
              ? payload.error
              : 'Request failed. Please try again.',
          sessionMismatch: mismatch,
        },
      };
    }

    return { ok: true, data: payload as T };
  } catch {
    return {
      ok: false,
      err: {
        status: 0,
        error: 'Unable to reach Avelon workflow server.',
      },
    };
  }
}

export async function fetchPreviewApplications() {
  return workflowRequest<{ applications: ApplicationRecord[] }>(
    '/api/applications/preview'
  );
}

export async function fetchMyApplications(options?: { firebaseIdToken?: string }) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ applications: ApplicationRecord[] }>(
    '/api/applications/mine',
    { headers: extraHeaders }
  );
}

export async function syncApplicationsToServer(
  applications: ApplicationRecord[],
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ syncedCount: number; applications: ApplicationRecord[] }>(
    '/api/applications/sync',
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify({ applications }),
    }
  );
}

export interface PaginationQueryParams {
  limit?: number;
  offset?: number;
  search?: string;
  status?: string;
}

function buildQueryString(params?: Record<string, string | number | undefined>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '' || v === 'All' || v === 'all') continue;
    sp.set(k, String(v));
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

export async function fetchAdminApplications(params?: PaginationQueryParams) {
  return workflowRequest<{
    applications: ApplicationRecord[];
    deletedIds?: string[];
    approvedPartners: { id: string; fullName: string; businessName: string; specialty: string; city?: string }[];
    total?: number;
    hasMore?: boolean;
    nextOffset?: number | null;
  }>(`/api/admin/applications${buildQueryString(params as Record<string, string | number | undefined>)}`);
}

export async function fetchPartnerApplications(params?: PaginationQueryParams) {
  return workflowRequest<{
    applications: ApplicationRecord[];
    total?: number;
    hasMore?: boolean;
    nextOffset?: number | null;
  }>(`/api/partner/applications${buildQueryString(params as Record<string, string | number | undefined>)}`);
}

export interface SubmitApplicationPayload {
  applicationId?: string;
  serviceId: string;
  serviceTitle?: string;
  applicantName: string;
  phone: string;
  email: string;
  stateCity: string;
  idRef: string;
  notes?: string;
  upiRef?: string;
  consentAccepted: boolean;
  documents: UploadedDocMeta[];
  panServiceType?: string;
  panFormType?: string;
  panApplicantType?: string;
  panCategory?: string;
  panProcessingMethod?: string;
  panDispatchMode?: string;
  panAckNumber?: string;
  panDetails?: Record<string, unknown>;
  serviceModule?: string;
  serviceOption?: string;
  serviceRoute?: string;
  officialRefNumber?: string;
  appointmentDetails?: string;
  requestMode?: 'pay_now' | 'consult_first';
  contactFollowUpConsent?: boolean;
  contactFollowUpChannel?: 'whatsapp_manual' | 'phone_manual';
  serviceDetails?: Record<string, unknown>;
}

export async function submitServerApplication(
  payload: SubmitApplicationPayload,
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ application: ApplicationRecord }>('/api/applications', {
    method: 'POST',
    headers: extraHeaders,
    body: JSON.stringify(payload),
  });
}

export async function resubmitApplicationDocument(
  appId: string,
  input: {
    docLabel: string;
    fileName: string;
    fileSizeBytes: number;
    mimeType: string;
    note: string;
    vaultFileId?: string;
  },
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/applications/${encodeURIComponent(appId)}/resubmit`,
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify(input),
    }
  );
}

export async function assignApplicationHandler(
  appId: string,
  input: {
    assignedTo: string;
    assignedTeamType: string;
    partnerUserId?: string;
    assignedPartnerUserId?: string;
  }
) {
  const canonicalPartnerId = input.partnerUserId ?? input.assignedPartnerUserId;
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/admin/applications/${encodeURIComponent(appId)}/assign`,
    {
      method: 'POST',
      body: JSON.stringify({
        assignedTo: input.assignedTo,
        assignedTeamType: input.assignedTeamType,
        ...(canonicalPartnerId ? { partnerUserId: canonicalPartnerId } : {}),
      }),
    }
  );
}

export async function verifyApplicationPayment(
  appId: string,
  decision: 'verify' | 'reject',
  details?: {
    referenceNumber?: string;
    reason?: string;
    evidenceNote?: string;
    evidenceVaultFileId?: string;
  }
) {
  return workflowRequest<{ application: ApplicationRecord; duplicate?: boolean }>(
    `/api/admin/applications/${encodeURIComponent(appId)}/verify-payment`,
    {
      method: 'POST',
      body: JSON.stringify({
        decision,
        ...(details?.referenceNumber ? { referenceNumber: details.referenceNumber } : {}),
        ...(details?.reason ? { reason: details.reason } : {}),
        ...(details?.evidenceNote ? { evidenceNote: details.evidenceNote } : {}),
        ...(details?.evidenceVaultFileId ? { evidenceVaultFileId: details.evidenceVaultFileId } : {}),
      }),
    }
  );
}

export async function updateWorkflowStatus(
  roleScope: 'admin' | 'partner',
  appId: string,
  input: {
    status: ApplicationStatus;
    note?: string;
    remark?: string;
    actionRequiredDocLabel?: string;
    panAckNumber?: string;
    adminRemarks?: string;
    correctionRequestNote?: string;
    ackDocName?: string;
    finalPanDocName?: string;
    officialRefNumber?: string;
    appointmentDetails?: string;
  }
) {
  const note = input.note ?? input.remark;
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/${roleScope}/applications/${encodeURIComponent(appId)}/status`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...input,
        ...(note ? { note, remark: note } : {}),
      }),
    }
  );
}

export async function saveAdminPanDetails(
  appId: string,
  input: {
    panAckNumber?: string;
    adminRemarks?: string;
    correctionRequestNote?: string;
    actionRequiredDocLabel?: string;
    ackDocName?: string;
    finalPanDocName?: string;
    officialRefNumber?: string;
    appointmentDetails?: string;
  }
) {
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/admin/applications/${encodeURIComponent(appId)}/pan-details`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
}

export async function postPublicRemark(
  roleScope: 'admin' | 'partner',
  appId: string,
  message: string
) {
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/${roleScope}/applications/${encodeURIComponent(appId)}/remarks`,
    {
      method: 'POST',
      body: JSON.stringify({ message }),
    }
  );
}

export async function postInternalNote(
  roleScope: 'admin' | 'partner',
  appId: string,
  message: string
) {
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/${roleScope}/applications/${encodeURIComponent(appId)}/internal-notes`,
    {
      method: 'POST',
      body: JSON.stringify({ message }),
    }
  );
}

export async function fetchNotifications() {
  return workflowRequest<{ notifications: NotificationItem[]; unreadCount: number }>(
    '/api/notifications'
  );
}

export async function markNotificationRead(id: string) {
  return workflowRequest<{ ok: boolean }>(
    `/api/notifications/${encodeURIComponent(id)}/read`,
    { method: 'POST' }
  );
}

export async function markAllNotificationsRead() {
  return workflowRequest<{ ok: boolean }>('/api/notifications/read-all', {
    method: 'POST',
  });
}

export async function fetchAdminAnalytics() {
  return workflowRequest<AdminAnalyticsPayload>('/api/admin/analytics');
}

export async function updateCommissionRate(commissionRatePercent: number) {
  return workflowRequest<{ commissionRatePercent: number }>(
    '/api/admin/commission-rate',
    {
      method: 'POST',
      body: JSON.stringify({ commissionRatePercent }),
    }
  );
}

export async function settlePartnerPayout(
  appId: string,
  payoutStatus: Exclude<PayoutStatus, 'not_applicable'>
) {
  return workflowRequest<{ row: PayoutLedgerRow }>(
    `/api/admin/payouts/${encodeURIComponent(appId)}/settle`,
    {
      method: 'POST',
      body: JSON.stringify({ payoutStatus }),
    }
  );
}

export async function fetchPartnerPayouts(params?: PaginationQueryParams) {
  return workflowRequest<{
    commissionRatePercent: number;
    totalEarned: number;
    settledAmount: number;
    pendingAmount: number;
    rows: PayoutLedgerRow[];
    total?: number;
    hasMore?: boolean;
    nextOffset?: number | null;
  }>(`/api/partner/payouts${buildQueryString(params as Record<string, string | number | undefined>)}`);
}

export interface AdminPaymentsQuery {
  search?: string;
  paymentStatus?: string;
  refundStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  minAmount?: number | string;
  maxAmount?: number | string;
  limit?: number;
  offset?: number;
}

export async function fetchAdminPayments(params?: AdminPaymentsQuery) {
  return workflowRequest<import('../types/avelon').AdminPaymentLedgerResponse>(
    `/api/admin/payments${buildQueryString(params as Record<string, string | number | undefined>)}`
  );
}

export async function initiateAdminRefund(
  orderId: string,
  input: {
    amountInr?: number;
    amountPaise?: number;
    reason: string;
    idempotencyKey: string;
  }
) {
  return workflowRequest<{
    duplicate?: boolean;
    refundRequest: import('../types/avelon').AdminPaymentRefundRequest;
    transaction: {
      orderId: string;
      paymentId?: string;
      status: string;
      refundState?: string;
      reconciliationStatus?: string;
      refundedTotalPaise: number;
      expectedAmountPaise: number;
    };
  }>(`/api/admin/payments/${encodeURIComponent(orderId)}/refund`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function reconcileAdminRefund(
  orderId: string,
  requestId: string,
  input: {
    outcome: 'processed' | 'failed';
    providerRefundId?: string;
    note: string;
  }
) {
  return workflowRequest<{
    refundRequest: import('../types/avelon').AdminPaymentRefundRequest;
    transaction: {
      orderId: string;
      paymentId?: string;
      status: string;
      refundState?: string;
      reconciliationStatus?: string;
      refundedTotalPaise: number;
      expectedAmountPaise: number;
    };
  }>(
    `/api/admin/payments/${encodeURIComponent(orderId)}/refunds/${encodeURIComponent(requestId)}/reconcile`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
}

export async function fetchCaseMessages(appId: string) {
  return workflowRequest<{ messages: import('../types/avelon').AppMessage[] }>(
    `/api/applications/${encodeURIComponent(appId)}/messages`
  );
}

export async function postCaseMessage(appId: string, body: string) {
  return workflowRequest<{
    message: import('../types/avelon').AppMessage;
    messages: import('../types/avelon').AppMessage[];
  }>(`/api/applications/${encodeURIComponent(appId)}/messages`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
}

export async function escalateApplication(appId: string, reason?: string) {
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/applications/${encodeURIComponent(appId)}/escalate`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }
  );
}

export async function updateContactConsent(
  appId: string,
  input: {
    granted: boolean;
    channel?: 'whatsapp_manual' | 'phone_manual';
    phone?: string;
  },
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/applications/${encodeURIComponent(appId)}/contact-consent`,
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify(input),
    }
  );
}

export async function revealApplicationContact(
  appId: string,
  purpose: string,
  roleScope?: 'admin' | 'partner'
) {
  return workflowRequest<{
    applicationId: string;
    phone: string;
    channel: 'whatsapp_manual' | 'phone_manual';
    deskDisplayName: string;
    consentedAtIso?: string;
  }>(`/api/applications/${encodeURIComponent(appId)}/reveal-contact`, {
    method: 'POST',
    headers: roleScope ? { 'X-Avelon-Scope': roleScope } : undefined,
    body: JSON.stringify({ purpose }),
  });
}

export async function fetchTickets(options?: { firebaseIdToken?: string }) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ tickets: import('../types/avelon').SupportTicket[] }>(
    '/api/tickets',
    Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}
  );
}

export async function createSupportTicket(
  input: {
    subject: string;
    category: import('../types/avelon').SupportTicketCategory;
    relatedAppId?: string;
    message: string;
  },
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ ticket: import('../types/avelon').SupportTicket }>(
    '/api/tickets',
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify(input),
    }
  );
}

export async function updateAdminTicketStatus(
  ticketId: string,
  status: import('../types/avelon').SupportTicketStatus,
  adminReply?: string,
  assignedStaffId?: string
) {
  return workflowRequest<{
    ticket: import('../types/avelon').SupportTicket;
    notificationSent?: boolean;
  }>(`/api/admin/tickets/${encodeURIComponent(ticketId)}/status`, {
    method: 'POST',
    body: JSON.stringify({
      status,
      adminReply,
      ...(assignedStaffId !== undefined ? { assignedStaffId } : {}),
    }),
  });
}

export async function postCustomerTicketMessage(
  ticketId: string,
  body: string,
  idempotencyKey?: string,
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{
    ticket: import('../types/avelon').SupportTicket;
    message: import('../types/avelon').SupportTicketMessage;
    duplicate?: boolean;
    notificationSent?: boolean;
  }>(`/api/tickets/${encodeURIComponent(ticketId)}/messages`, {
    method: 'POST',
    headers: extraHeaders,
    body: JSON.stringify({ body, ...(idempotencyKey ? { idempotencyKey } : {}) }),
  });
}

export async function postAdminTicketMessage(
  ticketId: string,
  input: {
    body: string;
    visibility: 'public' | 'internal';
    status?: import('../types/avelon').SupportTicketStatus;
    idempotencyKey?: string;
  }
) {
  return workflowRequest<{
    ticket: import('../types/avelon').SupportTicket;
    message: import('../types/avelon').SupportTicketMessage;
    duplicate?: boolean;
    notificationSent?: boolean;
  }>(`/api/admin/tickets/${encodeURIComponent(ticketId)}/messages`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function assignAdminTicket(ticketId: string, assignedStaffId: string) {
  return workflowRequest<{ ticket: import('../types/avelon').SupportTicket }>(
    `/api/admin/tickets/${encodeURIComponent(ticketId)}/assign`,
    {
      method: 'POST',
      body: JSON.stringify({ assignedStaffId }),
    }
  );
}

export async function fetchAdminTickets(params?: PaginationQueryParams) {
  return workflowRequest<{
    tickets: import('../types/avelon').SupportTicket[];
    counts: {
      open: number;
      inProgress: number;
      waitingForCustomer?: number;
      resolved: number;
      closed?: number;
      total?: number;
    };
    total?: number;
    hasMore?: boolean;
    nextOffset?: number | null;
  }>(`/api/admin/tickets${buildQueryString(params as Record<string, string | number | undefined>)}`);
}

export async function sendAdminBroadcast(input: {
  title: string;
  message: string;
  audience: 'all' | 'customer' | 'partner' | 'admin';
  targetScreen: 'applications' | 'profile' | 'help' | 'admin' | 'partner';
}) {
  return workflowRequest<{
    notificationId: string;
    notification: {
      id: string;
      title: string;
      message: string;
      audience: 'all' | 'customer' | 'partner' | 'admin';
      recipientScope: string;
      targetScreen: string;
      timestamp: string;
    };
  }>('/api/admin/broadcast', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function uploadEncryptedVaultFile(
  input: {
    fileName: string;
    mimeType: string;
    dataBase64: string;
    title?: string;
    linkedAppId?: string;
  },
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{
    fileId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sha256Short: string;
    encrypted: boolean;
  }>('/api/vault/files', {
    method: 'POST',
    headers: extraHeaders,
    body: JSON.stringify(input),
  });
}

export async function fetchEncryptedVaultBlob(
  fileId: string,
  options?: { firebaseIdToken?: string }
): Promise<{ ok: true; blob: Blob; mimeType: string; fileName: string } | { ok: false; error: string }> {
  const headers: Record<string, string> = {
    ...getIdentityHeaders(),
  };
  if (options?.firebaseIdToken) {
    headers.Authorization = `Bearer ${options.firebaseIdToken}`;
    headers['X-Avelon-Auth-Type'] = 'firebase';
  }
  try {
    const res = await fetch(`/api/vault/files/${encodeURIComponent(fileId)}`, {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      let message = 'Unable to decrypt or access this file.';
      try {
        const json = (await res.json()) as { error?: string; sessionMismatch?: boolean };
        if (res.status === 409 && json.sessionMismatch) {
          notifySessionMismatch();
        }
        if (json.error) message = json.error;
      } catch {
        // ignore JSON parse error
      }
      return { ok: false, error: message };
    }
    const blob = await res.blob();
    const mimeType = res.headers.get('Content-Type') || blob.type || 'application/octet-stream';
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    return {
      ok: true,
      blob,
      mimeType,
      fileName: match?.[1] || `vault-${fileId}`,
    };
  } catch {
    return { ok: false, error: 'Network error while downloading encrypted file.' };
  }
}

export async function deleteEncryptedVaultFile(
  fileId: string,
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ deleted: boolean; fileId: string }>(
    `/api/vault/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE', headers: extraHeaders }
  );
}

export async function linkVaultFileToApplication(
  appId: string,
  docLabel: string,
  fileId: string
) {
  return workflowRequest<{ application: ApplicationRecord }>(
    `/api/applications/${encodeURIComponent(appId)}/link-vault-file`,
    {
      method: 'POST',
      body: JSON.stringify({ docLabel, fileId }),
    }
  );
}

export async function fetchPaymentConfig() {
  return workflowRequest<import('../types/avelon').PaymentGatewayConfig>(
    '/api/payments/config'
  );
}

export async function createRazorpayOrder(
  input:
    | string
    | {
        serviceId: string;
        serviceOption?: string;
        applicationId?: string;
        requestMode?: 'pay_now' | 'consult_first';
      },
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  const payload = typeof input === 'string' ? { serviceId: input } : input;
  return workflowRequest<import('../types/avelon').RazorpayOrderPayload>(
    '/api/payments/create-order',
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify(payload),
    }
  );
}

export async function verifyRazorpayPayment(
  input: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
    applicationId?: string;
  },
  options?: { firebaseIdToken?: string }
) {
  const extraHeaders: Record<string, string> = {};
  if (options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  return workflowRequest<{ verified: boolean; orderId: string; paymentId: string }>(
    '/api/payments/verify',
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify(input),
    }
  );
}

