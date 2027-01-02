import crypto from 'crypto';
import { getPersistenceBackendMode, getRazorpayConfig } from '../config/env.js';
import {
  TERMINAL_APPLICATION_STATUSES,
  canAccessPayment,
} from '../middleware/authorization.js';
import {
  normalizeRequestMode,
  resolveServiceFeeDetailed,
} from '../repositories/catalogueRepo.js';
import {
  applicationsStore,
  auditLogStore,
  flushOperationalState,
  flushOperationalStateAsync,
  logAudit,
  markApplicationDirty,
  markPaymentDirty,
  markWebhookProcessedDirty,
  paymentTransactionsStore,
  processedWebhookPayments,
  pushNotification,
  usersStore,
} from '../repositories/store.js';
import { paginateRecords } from '../repositories/persistence.js';
import type {
  PaymentReconciliationStatus,
  PaymentTransaction,
  RecordedRefundEvent,
  RefundRequestRecord,
  RefundRequestStatus,
  RequestMode,
  ServerApplication,
  ServerUser,
  UnmatchedRefundEvent,
  WorkflowStatus,
} from '../types/index.js';
import { verifyHmacSha256 } from '../utils/crypto.js';
import { displayDate, shortTimestamp } from '../utils/formatting.js';

const INELIGIBLE_PAYMENT_STATUSES = new Set<WorkflowStatus>([
  ...TERMINAL_APPLICATION_STATUSES,
  'PAN Allotted',
  'Approved / Issued / Updated',
  'Refund Pending',
  'Refunded',
]);

const SUPPORTED_PAYMENT_CURRENCY = 'INR';

// In-process concurrency guard to prevent racing verify calls on the same order
const verifyingOrders = new Set<string>();

function describeCurrencyForAudit(rawCurrency: unknown): string {
  if (rawCurrency === undefined) return 'missing';
  if (rawCurrency === null) return 'null';
  if (typeof rawCurrency !== 'string') return `type:${typeof rawCurrency}`;
  if (rawCurrency.length === 0) return 'empty';
  const cleaned = rawCurrency.replace(/[\r\n\t]+/g, ' ').slice(0, 16);
  return `"${cleaned}"`;
}

function validateWebhookCurrency(
  rawCurrency: unknown,
  expectedTxCurrency: string
): { ok: true; currency: 'INR' } | { ok: false; error: string } {
  if (typeof rawCurrency !== 'string' || rawCurrency.length === 0) {
    return {
      ok: false,
      error: 'Webhook payload is missing required currency field.',
    };
  }
  if (rawCurrency !== rawCurrency.trim() || !/^[A-Z]{3}$/.test(rawCurrency)) {
    return {
      ok: false,
      error: 'Webhook payment currency is malformed.',
    };
  }
  if (expectedTxCurrency !== SUPPORTED_PAYMENT_CURRENCY) {
    return {
      ok: false,
      error: 'Stored transaction currency is unsupported.',
    };
  }
  if (rawCurrency !== expectedTxCurrency) {
    return {
      ok: false,
      error: 'Webhook payment currency does not match expected transaction currency.',
    };
  }
  return { ok: true, currency: SUPPORTED_PAYMENT_CURRENCY };
}

const WEBHOOK_EVENT_PATTERN = /^[a-z][a-z0-9_.]{1,63}$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function validatePositiveIntegerPaise(
  rawAmount: unknown,
  fieldLabel: string
): { ok: true; amountPaise: number } | { ok: false; error: string } {
  if (rawAmount === undefined || rawAmount === null) {
    return { ok: false, error: `Webhook payload is missing required ${fieldLabel}.` };
  }
  if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount) || !Number.isInteger(rawAmount)) {
    return { ok: false, error: `Webhook ${fieldLabel} must be an integer number of paise.` };
  }
  if (rawAmount <= 0) {
    return { ok: false, error: `Webhook ${fieldLabel} must be a positive integer number of paise.` };
  }
  return { ok: true, amountPaise: rawAmount };
}

function validateNonNegativeIntegerPaise(
  rawAmount: unknown,
  fieldLabel: string
): { ok: true; amountPaise: number } | { ok: false; error: string } {
  if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount) || !Number.isInteger(rawAmount)) {
    return { ok: false, error: `Webhook ${fieldLabel} must be an integer number of paise.` };
  }
  if (rawAmount < 0) {
    return { ok: false, error: `Webhook ${fieldLabel} cannot be negative.` };
  }
  return { ok: true, amountPaise: rawAmount };
}

function findTxByPaymentId(paymentId: string): PaymentTransaction | undefined {
  if (!paymentId) return undefined;
  for (const existingTx of paymentTransactionsStore.values()) {
    if (existingTx.paymentId === paymentId) {
      return existingTx;
    }
  }
  return undefined;
}

function isPaymentIdBoundToOtherOrder(paymentId: string, expectedOrderId: string): boolean {
  if (!paymentId) return false;
  for (const [ordId, existingTx] of paymentTransactionsStore.entries()) {
    if (ordId !== expectedOrderId && existingTx.paymentId === paymentId) {
      return true;
    }
  }
  return false;
}

function isFailedPaymentIdBoundToOtherOrder(paymentId: string, expectedOrderId: string): boolean {
  if (!paymentId) return false;
  for (const [ordId, existingTx] of paymentTransactionsStore.entries()) {
    if (
      ordId !== expectedOrderId &&
      Array.isArray(existingTx.failedPaymentIds) &&
      existingTx.failedPaymentIds.includes(paymentId)
    ) {
      return true;
    }
  }
  return false;
}

function isRefundIdBoundToOtherOrder(refundId: string, expectedOrderId: string): boolean {
  if (!refundId) return false;
  for (const [ordId, existingTx] of paymentTransactionsStore.entries()) {
    if (ordId === expectedOrderId) continue;
    if (existingTx.refundId === refundId) return true;
    if (
      Array.isArray(existingTx.refundEvents) &&
      existingTx.refundEvents.some((evt) => evt.refundId === refundId)
    ) {
      return true;
    }
  }
  return false;
}

function getCumulativeRefundedPaise(tx: PaymentTransaction): number {
  const existingEvents = Array.isArray(tx.refundEvents) ? tx.refundEvents : [];
  const eventsSum = existingEvents.reduce(
    (sum, evt) => sum + (Number.isInteger(evt.amountPaise) && evt.amountPaise > 0 ? evt.amountPaise : 0),
    0
  );
  const trackedTotal =
    typeof tx.refundedTotalPaise === 'number' && Number.isInteger(tx.refundedTotalPaise) && tx.refundedTotalPaise > 0
      ? tx.refundedTotalPaise
      : 0;
  const legacySingle =
    typeof tx.refundAmountPaise === 'number' && Number.isInteger(tx.refundAmountPaise) && tx.refundAmountPaise > 0
      ? tx.refundAmountPaise
      : 0;
  return Math.max(eventsSum, trackedTotal, legacySingle);
}

function rejectWebhook(
  targetSummary: string,
  status: number,
  error: string,
  conflict = false
) {
  logAudit({
    actorId: 'webhook',
    actorLabel: 'Razorpay Webhook',
    actorRole: 'system',
    action: conflict ? 'payment_conflict' : 'webhook_rejected',
    targetSummary,
    outcome: 'blocked',
  });
  return { ok: false as const, status, error };
}

function validateWebhookBoundApplication(
  tx: PaymentTransaction,
  orderId: string,
  paymentIdForStrictMatch?: string
): { ok: true; boundApp?: ServerApplication } | { ok: false; status: number; error: string; conflict: boolean } {
  if (!tx.applicationId) {
    return { ok: true };
  }
  const boundApp = applicationsStore.get(tx.applicationId);
  if (!boundApp) {
    return {
      ok: false,
      status: 404,
      error: 'Bound application not found.',
      conflict: false,
    };
  }
  const binding = validateTxApplicationBinding(tx, boundApp, orderId);
  if (!binding.ok) {
    return binding;
  }
  if (
    paymentIdForStrictMatch &&
    boundApp.razorpayPaymentId &&
    boundApp.razorpayPaymentId !== paymentIdForStrictMatch
  ) {
    return {
      ok: false,
      status: 409,
      error: 'Application is already bound to a different Razorpay payment ID.',
      conflict: true,
    };
  }
  return { ok: true, boundApp };
}

function findActiveOrderForApplication(appId: string): PaymentTransaction | undefined {
  for (const tx of paymentTransactionsStore.values()) {
    if (
      tx.applicationId === appId &&
      (tx.status === 'initiated' || tx.status === 'pending')
    ) {
      return tx;
    }
  }
  return undefined;
}

function validateTxApplicationBinding(
  tx: PaymentTransaction,
  appRecord: ServerApplication,
  orderId: string
): { ok: true } | { ok: false; status: number; error: string; conflict: boolean } {
  if (appRecord.ownerId !== tx.ownerId) {
    return {
      ok: false,
      status: 409,
      error: 'Payment order owner does not match application owner.',
      conflict: true,
    };
  }
  if (appRecord.serviceId !== tx.serviceId) {
    return {
      ok: false,
      status: 409,
      error: 'Payment order service does not match this application.',
      conflict: true,
    };
  }
  const appOption = appRecord.serviceOption || 'default';
  const txOption = tx.serviceOptionId || 'default';
  if (appOption !== txOption) {
    return {
      ok: false,
      status: 409,
      error: 'Payment order option does not match this application.',
      conflict: true,
    };
  }
  if (tx.requestMode && appRecord.requestMode && tx.requestMode !== appRecord.requestMode) {
    return {
      ok: false,
      status: 409,
      error: 'Payment order request mode does not match this application.',
      conflict: true,
    };
  }
  if (appRecord.currency && appRecord.currency !== tx.currency) {
    return {
      ok: false,
      status: 400,
      error: 'Payment currency does not match this application.',
      conflict: false,
    };
  }
  if (appRecord.razorpayOrderId && appRecord.razorpayOrderId !== orderId) {
    return {
      ok: false,
      status: 409,
      error: 'Application is already bound to a different Razorpay order.',
      conflict: true,
    };
  }
  const expectedPaise = Math.round(appRecord.totalAmount * 100);
  if (tx.expectedAmountPaise !== expectedPaise) {
    return {
      ok: false,
      status: 400,
      error: 'Payment amount does not match this application fee.',
      conflict: false,
    };
  }
  return { ok: true };
}

function markApplicationPaymentVerified(
  appRecord: ServerApplication,
  tx: PaymentTransaction,
  orderId: string,
  paymentId: string,
  sourceLabel: string
): void {
  const alreadyVerified =
    appRecord.paymentStatus === 'verified' &&
    appRecord.razorpayPaymentId === paymentId &&
    appRecord.razorpayOrderId === orderId;
  appRecord.paymentStatus = 'verified';
  appRecord.razorpayOrderId = orderId;
  appRecord.razorpayPaymentId = paymentId;
  appRecord.paymentMode = `Razorpay Verified (${tx.mode.toUpperCase()})`;
  appRecord.updatedAt = displayDate();
  if (appRecord.status === 'Submitted' || appRecord.status === 'Payment Pending') {
    appRecord.status = 'Admin Verified';
  }
  if (!alreadyVerified) {
    appRecord.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: 'system',
      authorLabel: sourceLabel,
      statusTag: appRecord.status,
      message: `Online payment verified (${paymentId.slice(-6)}).`,
      timestamp: shortTimestamp(),
    });
    pushNotification({
      recipientScope: `user:${appRecord.ownerId}`,
      kind: 'payment',
      title: `Payment verified · ${appRecord.id}`,
      message: `₹${tx.totalAmount} received and verified securely.`,
      targetScreen: 'applications',
    });
  }
  markApplicationDirty(appRecord);
}

export function getPublicPaymentConfig() {
  const rzp = getRazorpayConfig();
  return {
    provider: 'razorpay',
    mode: rzp.mode,
    configured: rzp.configured,
    liveBlocked: rzp.liveBlocked,
    keyId: rzp.configured ? rzp.keyId : null,
  };
}

export async function createRazorpayOrder(
  caller: ServerUser,
  input: {
    serviceId: string;
    serviceOption?: string;
    applicationId?: string;
    requestMode?: unknown;
  }
) {
  const rzp = getRazorpayConfig();
  if (rzp.liveBlocked) {
    return {
      ok: false as const,
      status: 403,
      error:
        'Live Razorpay keys are disabled in this development phase. Configure Razorpay TEST mode keys (rzp_test_...).',
      configured: false,
    };
  }
  if (!rzp.configured) {
    return {
      ok: false as const,
      status: 503,
      error:
        'Razorpay test merchant keys are not configured yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings -> Secrets.',
      configured: false,
    };
  }

  const requestedMode = normalizeRequestMode(input.requestMode);
  if (!requestedMode.ok) {
    return { ok: false as const, status: 400, error: requestedMode.error };
  }

  let boundApp: ServerApplication | undefined;
  let effectiveRequestMode: RequestMode = requestedMode.mode;
  let authoritativeServiceId = (input.serviceId || '').trim();
  let authoritativeOptionId = input.serviceOption?.trim();
  let serviceTitle = '';
  let govtFee = 0;
  let serviceFee = 0;
  let gstAmount = 0;
  let totalAmount = 0;
  let ownerId = caller.id;

  if (input.applicationId) {
    boundApp = applicationsStore.get(input.applicationId.trim());
    if (!boundApp) {
      return { ok: false as const, status: 404, error: 'Application not found.' };
    }
    if (boundApp.ownerId !== caller.id && caller.role !== 'admin') {
      return {
        ok: false as const,
        status: 403,
        error: 'Not authorized to pay for this application.',
      };
    }
    if (boundApp.paymentStatus === 'verified' || boundApp.paymentStatus === 'successful') {
      return {
        ok: false as const,
        status: 409,
        error: 'This application has already been paid and verified.',
      };
    }
    if (INELIGIBLE_PAYMENT_STATUSES.has(boundApp.status)) {
      return {
        ok: false as const,
        status: 409,
        error: `Applications in "${boundApp.status}" status are not eligible for payment.`,
      };
    }
    if (boundApp.currency && boundApp.currency !== 'INR') {
      return {
        ok: false as const,
        status: 400,
        error: 'Unsupported application currency for Razorpay order creation.',
      };
    }
    if (authoritativeServiceId && authoritativeServiceId !== boundApp.serviceId) {
      return {
        ok: false as const,
        status: 400,
        error: 'Requested service does not match the bound application.',
      };
    }
    if (
      authoritativeOptionId &&
      boundApp.serviceOption &&
      authoritativeOptionId !== boundApp.serviceOption
    ) {
      return {
        ok: false as const,
        status: 400,
        error: 'Requested service option does not match the bound application.',
      };
    }
    if (requestedMode.explicit && boundApp.requestMode && requestedMode.mode !== boundApp.requestMode) {
      return {
        ok: false as const,
        status: 400,
        error: 'Requested payment mode does not match the bound application.',
      };
    }

    const activeExisting = findActiveOrderForApplication(boundApp.id);
    if (activeExisting) {
      return {
        ok: false as const,
        status: 409,
        error: 'An active payment order already exists for this application.',
        existingOrderId: activeExisting.orderId,
      };
    }

    // Bind against authoritative immutable application snapshot (preserves historical pricing)
    ownerId = boundApp.ownerId;
    authoritativeServiceId = boundApp.serviceId;
    authoritativeOptionId = boundApp.serviceOption || 'default';
    effectiveRequestMode = boundApp.requestMode || (requestedMode.explicit ? requestedMode.mode : 'pay_now');
    serviceTitle = boundApp.serviceTitle;
    govtFee = boundApp.govtFee;
    serviceFee = boundApp.serviceFee;
    gstAmount = boundApp.gstAmount;
    totalAmount = boundApp.totalAmount;
  } else {
    const feeRes = resolveServiceFeeDetailed(
      authoritativeServiceId,
      authoritativeOptionId,
      effectiveRequestMode
    );
    if (!feeRes.ok) {
      return { ok: false as const, status: feeRes.status, error: feeRes.error };
    }
    authoritativeServiceId = feeRes.fee.serviceId;
    authoritativeOptionId = feeRes.fee.optionId;
    effectiveRequestMode = feeRes.fee.requestMode;
    serviceTitle = feeRes.fee.title;
    govtFee = feeRes.fee.govtFee;
    serviceFee = feeRes.fee.serviceFee;
    gstAmount = feeRes.fee.gstAmount;
    totalAmount = feeRes.fee.totalAmount;
  }

  const amountPaise = Math.round(totalAmount * 100);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    return {
      ok: false as const,
      status: 400,
      error: 'No online payment is required for a ₹0 assistance request.',
    };
  }

  const receipt = `avl_${Date.now()}_${crypto.randomInt(100, 999)}`;

  try {
    const basicAuth = Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString('base64');
    const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          serviceId: authoritativeServiceId,
          optionId: authoritativeOptionId || 'default',
          applicationId: boundApp?.id || '',
          requestMode: effectiveRequestMode,
        },
      }),
    });

    const orderData = (await rzpRes.json().catch(() => ({}))) as {
      id?: string;
      amount?: number;
      currency?: string;
      error?: { description?: string };
    };
    if (!rzpRes.ok || !orderData.id) {
      return {
        ok: false as const,
        status: 502,
        error: orderData.error?.description || 'Razorpay order creation failed.',
      };
    }
    if (orderData.amount !== undefined && Number(orderData.amount) !== amountPaise) {
      return {
        ok: false as const,
        status: 502,
        error: 'Gateway returned an order amount mismatch.',
      };
    }
    if (orderData.currency && String(orderData.currency).toUpperCase() !== 'INR') {
      return {
        ok: false as const,
        status: 502,
        error: 'Gateway returned an unexpected order currency.',
      };
    }

    const nowIso = new Date().toISOString();
    const tx: PaymentTransaction = {
      id: `TXN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      orderId: orderData.id,
      ...(boundApp ? { applicationId: boundApp.id } : {}),
      ownerId,
      serviceId: authoritativeServiceId,
      serviceOptionId: authoritativeOptionId || 'default',
      serviceTitle,
      requestMode: effectiveRequestMode,
      expectedAmountPaise: amountPaise,
      currency: 'INR',
      mode: rzp.mode,
      status: 'initiated',
      receipt,
      govtFee,
      serviceFee,
      gstAmount,
      totalAmount,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const prevAppOrderId = boundApp?.razorpayOrderId;
    paymentTransactionsStore.set(orderData.id, tx);
    markPaymentDirty(tx);
    if (boundApp) {
      boundApp.razorpayOrderId = orderData.id;
      boundApp.updatedAt = displayDate();
      markApplicationDirty(boundApp);
    }

    try {
      await flushOperationalStateAsync();
    } catch {
      paymentTransactionsStore.delete(orderData.id);
      if (boundApp) {
        boundApp.razorpayOrderId = prevAppOrderId;
        markApplicationDirty(boundApp);
      }
      logAudit({
        actorId: caller.id,
        actorLabel: 'Payment Gateway',
        actorRole: caller.role,
        action: 'persistence_error',
        targetSummary: `${orderData.id} binding persistence failed`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 500,
        error: 'Could not securely persist payment order binding. Please try again.',
      };
    }

    logAudit({
      actorId: caller.id,
      actorLabel: 'Payment Gateway',
      actorRole: caller.role,
      action: 'razorpay_order_created',
      targetSummary: `${orderData.id} (${serviceTitle} · ${effectiveRequestMode} · ₹${totalAmount} · ${rzp.mode})`,
      outcome: 'success',
    });

    return {
      ok: true as const,
      data: {
        orderId: orderData.id,
        transactionId: tx.id,
        amountPaise,
        currency: 'INR',
        requestMode: effectiveRequestMode,
        mode: rzp.mode,
        keyId: rzp.keyId,
        serviceTitle,
        breakdown: {
          govtFee,
          serviceFee,
          gstAmount,
          totalAmount,
        },
      },
    };
  } catch {
    return {
      ok: false as const,
      status: 502,
      error: 'Could not reach Razorpay API.',
    };
  }
}

export function verifyRazorpayPayment(
  caller: ServerUser,
  input: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
    applicationId?: string;
  }
) {
  const rzp = getRazorpayConfig();
  if (!rzp.configured) {
    return {
      ok: false as const,
      status: 503,
      error: 'Razorpay secret key is not configured.',
    };
  }

  const orderId = (input.razorpay_order_id || '').trim();
  const paymentId = (input.razorpay_payment_id || '').trim();
  const signature = (input.razorpay_signature || '').trim();
  const submittedAppId = (input.applicationId || '').trim();

  if (!orderId || !paymentId || !signature) {
    return { ok: false as const, status: 400, error: 'Missing Razorpay verification fields.' };
  }

  if (verifyingOrders.has(orderId)) {
    return {
      ok: false as const,
      status: 409,
      error: 'Payment verification is already in progress for this order.',
    };
  }

  verifyingOrders.add(orderId);
  try {
    const tx = paymentTransactionsStore.get(orderId);
    if (!tx) {
      return {
        ok: false as const,
        status: 400,
        error: 'Payment order is missing, expired, or was not created through this server.',
      };
    }
    if (!canAccessPayment(caller, tx)) {
      logAudit({
        actorId: caller.id,
        actorLabel: 'Payment Verification',
        actorRole: caller.role,
        action: 'payment_conflict',
        targetSummary: `${orderId} cross-account verify blocked`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 403,
        error: 'This payment order belongs to a different account.',
      };
    }
    if (tx.currency !== 'INR') {
      return {
        ok: false as const,
        status: 400,
        error: 'Unsupported payment transaction currency.',
      };
    }

    // Strict duplicate verification check (Finding 5.1-C):
    // Return duplicate success ONLY when orderId, paymentId, applicationId, and owner ALL match.
    if (tx.status === 'successful' || tx.status === 'verified') {
      const paymentMatches = Boolean(tx.paymentId) && tx.paymentId === paymentId;
      const appMatches = tx.applicationId
        ? submittedAppId === tx.applicationId
        : !submittedAppId;

      if (!paymentMatches || !appMatches) {
        logAudit({
          actorId: caller.id,
          actorLabel: 'Payment Verification',
          actorRole: caller.role,
          action: 'payment_conflict',
          targetSummary: `${orderId} duplicate verification mismatch (paymentMatch=${paymentMatches}, appMatch=${appMatches})`,
          outcome: 'blocked',
        });
        return {
          ok: false as const,
          status: 409,
          error: 'Payment verification conflicts with the already verified transaction binding.',
        };
      }

      return {
        ok: true as const,
        data: {
          verified: true,
          orderId,
          paymentId: tx.paymentId!,
          transactionId: tx.id,
          duplicate: true,
        },
      };
    }

    if (submittedAppId && tx.applicationId && submittedAppId !== tx.applicationId) {
      logAudit({
        actorId: caller.id,
        actorLabel: 'Payment Verification',
        actorRole: caller.role,
        action: 'payment_conflict',
        targetSummary: `${orderId} bound to ${tx.applicationId}, received ${submittedAppId}`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 409,
        error: 'Payment order is bound to a different application.',
      };
    }

    if (isPaymentIdBoundToOtherOrder(paymentId, orderId)) {
      logAudit({
        actorId: caller.id,
        actorLabel: 'Payment Verification',
        actorRole: caller.role,
        action: 'payment_conflict',
        targetSummary: `${paymentId} already bound to another order`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 409,
        error: 'This payment ID is already bound to another transaction.',
      };
    }

    const appId = tx.applicationId || submittedAppId;
    let appRecord: ServerApplication | undefined;
    if (appId) {
      appRecord = applicationsStore.get(appId);
      if (!appRecord) {
        return {
          ok: false as const,
          status: 404,
          error: 'Application not found for payment verification.',
        };
      }
      if (caller.id !== appRecord.ownerId && caller.role !== 'admin') {
        return {
          ok: false as const,
          status: 403,
          error: 'Not authorized to verify payment for this application.',
        };
      }
      if (appRecord.paymentStatus === 'verified' || appRecord.paymentStatus === 'successful') {
        logAudit({
          actorId: caller.id,
          actorLabel: 'Payment Verification',
          actorRole: caller.role,
          action: 'payment_conflict',
          targetSummary: `${appId} already verified via another payment`,
          outcome: 'blocked',
        });
        return {
          ok: false as const,
          status: 409,
          error: 'This application has already been paid and verified.',
        };
      }
      const binding = validateTxApplicationBinding(tx, appRecord, orderId);
      if (!binding.ok) {
        if (binding.conflict) {
          logAudit({
            actorId: caller.id,
            actorLabel: 'Payment Verification',
            actorRole: caller.role,
            action: 'payment_conflict',
            targetSummary: `${orderId} / ${appId}: ${binding.error}`,
            outcome: 'blocked',
          });
        }
        return { ok: false as const, status: binding.status, error: binding.error };
      }
    }

    const validSig = verifyHmacSha256(`${orderId}|${paymentId}`, rzp.keySecret, signature);
    if (!validSig) {
      // Finding 5.2-B: An invalid client verification signature does NOT prove gateway failure.
      // Leave transaction, paymentId, order binding, and application state completely unchanged
      // so legitimate verification or retry can still succeed.
      logAudit({
        actorId: caller.id,
        actorLabel: 'Payment Verification',
        actorRole: caller.role,
        action: 'payment_conflict',
        targetSummary: `${orderId} rejected (invalid client signature; state unchanged)`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 400,
        error: 'Payment signature verification failed.',
      };
    }

    if (appRecord) {
      markApplicationPaymentVerified(appRecord, tx, orderId, paymentId, 'Razorpay Verified');
    }

    const nowIso = new Date().toISOString();
    tx.paymentId = paymentId;
    tx.status = 'successful';
    tx.verifiedAtIso = nowIso;
    tx.updatedAtIso = nowIso;
    markPaymentDirty(tx);
    if (getPersistenceBackendMode() === 'local_journal') {
      flushOperationalState();
    }

    logAudit({
      actorId: caller.id,
      actorLabel: 'Razorpay Verification',
      actorRole: caller.role,
      action: 'razorpay_payment_verified',
      targetSummary: `${appId || orderId} verified (${tx.mode})`,
      outcome: 'success',
    });

    return {
      ok: true as const,
      data: { verified: true, orderId, paymentId, transactionId: tx.id, receipt: tx.receipt },
    };
  } finally {
    verifyingOrders.delete(orderId);
  }
}

export function processRazorpayWebhook(
  rawBody: Buffer | undefined,
  signatureHex: string,
  body: Record<string, unknown>
) {
  const { webhookSecret } = getRazorpayConfig();
  if (!webhookSecret) {
    return { ok: false as const, status: 503, error: 'Webhook secret not configured.' };
  }

  // Step 1: Verify HMAC signature against original raw request body before any payload processing.
  if (!rawBody || !verifyHmacSha256(rawBody, webhookSecret, signatureHex)) {
    return rejectWebhook('Rejected webhook with invalid HMAC signature', 401, 'Invalid webhook signature.');
  }

  // Step 2: Validate envelope, event identifier/type, and payload container.
  if (!isPlainObject(body)) {
    return rejectWebhook('Rejected webhook with non-object body', 400, 'Invalid webhook payload structure.');
  }
  const event = readTrimmedString(body.event);
  if (!event || !WEBHOOK_EVENT_PATTERN.test(event)) {
    return rejectWebhook('Rejected webhook with missing or malformed event type', 400, 'Webhook payload missing valid event type.');
  }
  if (!isPlainObject(body.payload)) {
    return rejectWebhook(`Rejected ${event} with missing payload object`, 400, 'Webhook payload object is missing or malformed.');
  }
  const payload = body.payload;

  // Helpers to finalize valid duplicate acknowledgement (ONLY called after full validation).
  const ackDuplicate = (summary: string) => {
    logAudit({
      actorId: 'webhook',
      actorLabel: 'Razorpay Webhook',
      actorRole: 'system',
      action: 'webhook_duplicate',
      targetSummary: summary,
      outcome: 'warning',
    });
    return { ok: true as const, duplicate: true };
  };

  if (event === 'payment.captured' || event === 'order.paid') {
    const paymentWrapper = payload.payment;
    if (!isPlainObject(paymentWrapper) || !isPlainObject(paymentWrapper.entity)) {
      return rejectWebhook(`Rejected ${event} missing payment entity`, 400, 'Webhook payload missing payment entity.');
    }
    const entity = paymentWrapper.entity;
    const paymentId = readTrimmedString(entity.id);
    const orderId = readTrimmedString(entity.order_id);
    if (!paymentId) {
      return rejectWebhook(`Rejected ${event} missing payment id`, 400, 'Webhook payload missing payment id.');
    }
    if (!orderId) {
      return rejectWebhook(`Rejected ${event} missing order id`, 400, 'Webhook payload missing order id.');
    }

    // Cross-order binding checks run BEFORE duplicate acknowledgement.
    if (isPaymentIdBoundToOtherOrder(paymentId, orderId)) {
      return rejectWebhook(
        `Webhook payment ${paymentId} already bound to another order`,
        409,
        'Webhook payment ID is already bound to another transaction.',
        true
      );
    }
    if (isFailedPaymentIdBoundToOtherOrder(paymentId, orderId)) {
      return rejectWebhook(
        `Webhook payment ${paymentId} already recorded as failed on another order`,
        409,
        'Webhook payment ID is already bound to another transaction.',
        true
      );
    }

    const tx = paymentTransactionsStore.get(orderId);
    if (!tx) {
      return rejectWebhook(
        `Rejected ${event} for untracked order ${orderId}`,
        400,
        'Webhook references an unknown or untracked payment order.'
      );
    }

    // Finding 5.2-A: Require explicit, exact INR currency matching the stored transaction.
    const currencyCheck = validateWebhookCurrency(entity.currency, tx.currency);
    if (!currencyCheck.ok) {
      return rejectWebhook(
        `${orderId} invalid currency (${describeCurrencyForAudit(entity.currency)} vs ${tx.currency})`,
        400,
        currencyCheck.error
      );
    }

    const amountCheck = validatePositiveIntegerPaise(entity.amount, 'amount');
    if (!amountCheck.ok) {
      return rejectWebhook(`${orderId} ${event} invalid amount`, 400, amountCheck.error);
    }
    if (amountCheck.amountPaise !== tx.expectedAmountPaise) {
      return rejectWebhook(
        `${orderId} amount mismatch (${amountCheck.amountPaise} vs ${tx.expectedAmountPaise})`,
        400,
        'Webhook payment amount mismatch.'
      );
    }

    // If order.paid includes payload.order.entity, cross-validate order ID, currency, and amount.
    if (event === 'order.paid' && payload.order !== undefined) {
      if (!isPlainObject(payload.order) || !isPlainObject(payload.order.entity)) {
        return rejectWebhook(`${orderId} order.paid malformed order entity`, 400, 'Webhook order entity is malformed.');
      }
      const orderEntity = payload.order.entity;
      if (orderEntity.id !== undefined) {
        const payloadOrderId = readTrimmedString(orderEntity.id);
        if (!payloadOrderId || payloadOrderId !== orderId) {
          return rejectWebhook(
            `${orderId} order.paid order entity mismatch`,
            409,
            'Webhook order entity does not match payment order ID.',
            true
          );
        }
      }
      if (orderEntity.currency !== undefined) {
        const orderCurrCheck = validateWebhookCurrency(orderEntity.currency, tx.currency);
        if (!orderCurrCheck.ok) {
          return rejectWebhook(
            `${orderId} order.paid invalid order currency (${describeCurrencyForAudit(orderEntity.currency)} vs ${tx.currency})`,
            400,
            orderCurrCheck.error
          );
        }
      }
      if (orderEntity.amount !== undefined) {
        const orderAmtCheck = validatePositiveIntegerPaise(orderEntity.amount, 'order amount');
        if (!orderAmtCheck.ok) {
          return rejectWebhook(`${orderId} order.paid invalid order amount`, 400, orderAmtCheck.error);
        }
        if (orderAmtCheck.amountPaise !== tx.expectedAmountPaise) {
          return rejectWebhook(
            `${orderId} order.paid order amount mismatch (${orderAmtCheck.amountPaise} vs ${tx.expectedAmountPaise})`,
            400,
            'Webhook order amount mismatch.'
          );
        }
      }
    }

    if (tx.paymentId && tx.paymentId !== paymentId) {
      return rejectWebhook(
        `${orderId} already verified with different payment ID`,
        409,
        'Payment order is already verified with a different payment ID.',
        true
      );
    }

    const appBinding = validateWebhookBoundApplication(tx, orderId, paymentId);
    if (!appBinding.ok) {
      return rejectWebhook(
        `${orderId} / ${tx.applicationId || 'unlinked'}: ${appBinding.error}`,
        appBinding.status,
        appBinding.error,
        appBinding.conflict
      );
    }

    const idempotencyKey = `${event}:${paymentId}`;

    // Validate state transition (exact valid duplicate of already-refunded event is still acked safely).
    if (tx.status === 'cancelled') {
      return rejectWebhook(
        `${orderId} ${event} rejected on cancelled transaction`,
        409,
        'Cannot capture a cancelled payment transaction.',
        true
      );
    }
    if (
      (tx.status === 'refund_initiated' || tx.status === 'refund_completed') &&
      !(tx.paymentId === paymentId && processedWebhookPayments.has(idempotencyKey))
    ) {
      return rejectWebhook(
        `${orderId} ${event} rejected on refunded transaction`,
        409,
        'Cannot capture a refunded payment transaction.',
        true
      );
    }

    // Step 8 (Finding 5.2.1-A): Duplicate check runs strictly AFTER all validations succeed.
    if (processedWebhookPayments.has(idempotencyKey)) {
      return ackDuplicate(`Ignored duplicate webhook ${event} for ${orderId}`);
    }

    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);

    const nowIso = new Date().toISOString();
    tx.paymentId = paymentId;
    if (tx.status !== 'refund_initiated' && tx.status !== 'refund_completed') {
      tx.status = 'successful';
      tx.failureReason = undefined;
    }
    tx.verifiedAtIso = tx.verifiedAtIso || nowIso;
    tx.updatedAtIso = nowIso;
    markPaymentDirty(tx);

    if (appBinding.boundApp) {
      markApplicationPaymentVerified(appBinding.boundApp, tx, orderId, paymentId, 'Razorpay Webhook');
    }
  } else if (event === 'payment.failed') {
    const paymentWrapper = payload.payment;
    if (!isPlainObject(paymentWrapper) || !isPlainObject(paymentWrapper.entity)) {
      return rejectWebhook('Rejected payment.failed missing payment entity', 400, 'Webhook payload missing payment entity.');
    }
    const entity = paymentWrapper.entity;
    const paymentId = readTrimmedString(entity.id);
    const orderId = readTrimmedString(entity.order_id);
    if (!paymentId) {
      return rejectWebhook('Rejected payment.failed missing payment id', 400, 'Webhook payload missing payment id.');
    }
    if (!orderId) {
      return rejectWebhook('Rejected payment.failed missing order id', 400, 'Webhook payload missing order id.');
    }

    // Prevent cross-order paymentId reuse on failure events.
    if (isPaymentIdBoundToOtherOrder(paymentId, orderId)) {
      return rejectWebhook(
        `Webhook payment.failed ${paymentId} already bound to another order`,
        409,
        'Webhook payment ID is already bound to another transaction.',
        true
      );
    }
    if (isFailedPaymentIdBoundToOtherOrder(paymentId, orderId)) {
      return rejectWebhook(
        `Webhook payment.failed ${paymentId} already recorded on another order`,
        409,
        'Webhook payment ID is already bound to another transaction.',
        true
      );
    }

    const tx = paymentTransactionsStore.get(orderId);
    if (!tx) {
      return rejectWebhook(
        `Rejected payment.failed for untracked order ${orderId}`,
        400,
        'Webhook references an unknown or untracked payment order.'
      );
    }

    const currencyCheck = validateWebhookCurrency(entity.currency, tx.currency);
    if (!currencyCheck.ok) {
      return rejectWebhook(
        `${orderId} payment.failed invalid currency (${describeCurrencyForAudit(entity.currency)} vs ${tx.currency})`,
        400,
        currencyCheck.error
      );
    }

    // Finding 5.2.1-C: Razorpay payment.failed requires positive integer paise matching expected order amount.
    const amountCheck = validatePositiveIntegerPaise(entity.amount, 'amount');
    if (!amountCheck.ok) {
      return rejectWebhook(
        `${orderId} payment.failed invalid amount`,
        400,
        amountCheck.error
      );
    }
    if (amountCheck.amountPaise !== tx.expectedAmountPaise) {
      return rejectWebhook(
        `${orderId} payment.failed amount mismatch (${amountCheck.amountPaise} vs ${tx.expectedAmountPaise})`,
        400,
        'Webhook payment amount mismatch.'
      );
    }

    const appBinding = validateWebhookBoundApplication(tx, orderId);
    if (!appBinding.ok) {
      return rejectWebhook(
        `${orderId} / ${tx.applicationId || 'unlinked'}: ${appBinding.error}`,
        appBinding.status,
        appBinding.error,
        appBinding.conflict
      );
    }

    if (tx.status === 'cancelled') {
      return rejectWebhook(
        `${orderId} payment.failed rejected on cancelled transaction`,
        409,
        'Cannot mark a cancelled payment transaction as failed.',
        true
      );
    }

    const alreadyFinalized =
      tx.status === 'successful' ||
      tx.status === 'verified' ||
      tx.status === 'refund_initiated' ||
      tx.status === 'refund_completed';

    if (!alreadyFinalized && tx.paymentId && tx.paymentId !== paymentId) {
      return rejectWebhook(
        `${orderId} payment.failed conflicts with existing payment ID`,
        409,
        'Webhook payment ID does not match the bound transaction payment ID.',
        true
      );
    }
    if (
      !alreadyFinalized &&
      appBinding.boundApp?.razorpayPaymentId &&
      appBinding.boundApp.razorpayPaymentId !== paymentId
    ) {
      return rejectWebhook(
        `${orderId} payment.failed conflicts with application payment ID`,
        409,
        'Webhook payment ID does not match the bound application payment ID.',
        true
      );
    }

    const idempotencyKey = `${event}:${paymentId}`;

    // Step 8 (Finding 5.2.1-A): Duplicate check runs strictly AFTER all validations succeed.
    if (processedWebhookPayments.has(idempotencyKey)) {
      return ackDuplicate(`Ignored duplicate webhook ${event} for ${orderId}`);
    }

    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);

    if (alreadyFinalized) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'payment_conflict',
        targetSummary: `${orderId} ignored late payment.failed (transaction already ${tx.status})`,
        outcome: 'warning',
      });
    } else {
      tx.status = 'failed';
      tx.failureReason = String(entity.error_description || 'Payment failed').slice(0, 240);
      const existingFailedIds = Array.isArray(tx.failedPaymentIds) ? tx.failedPaymentIds : [];
      if (!existingFailedIds.includes(paymentId)) {
        tx.failedPaymentIds = [...existingFailedIds, paymentId];
      }
      tx.updatedAtIso = new Date().toISOString();
      markPaymentDirty(tx);
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'payment_failed',
        targetSummary: `${orderId} marked failed via authenticated gateway webhook`,
        outcome: 'warning',
      });
    }
  } else if (event === 'refund.processed') {
    // Finding 5.2.1-B: Full refund payload, binding, currency, positive paise, cumulative cap, and idempotency checks.
    const refundWrapper = payload.refund;
    if (!isPlainObject(refundWrapper) || !isPlainObject(refundWrapper.entity)) {
      return rejectWebhook('Rejected refund.processed missing refund entity', 400, 'Webhook payload missing refund entity.');
    }
    const refundEntity = refundWrapper.entity;
    const refundId = readTrimmedString(refundEntity.id);
    const refundPaymentId = readTrimmedString(refundEntity.payment_id);
    if (!refundId) {
      return rejectWebhook('Rejected refund.processed missing refund id', 400, 'Webhook payload missing refund id.');
    }
    if (!refundPaymentId) {
      return rejectWebhook(
        `Rejected refund.processed ${refundId} missing payment_id`,
        400,
        'Webhook refund payload missing payment_id.'
      );
    }
    if (refundEntity.status !== undefined && refundEntity.status !== 'processed') {
      return rejectWebhook(
        `Rejected refund.processed ${refundId} unexpected status`,
        400,
        'Webhook refund status must be "processed".'
      );
    }

    const refundCurrencyCheck = validateWebhookCurrency(refundEntity.currency, SUPPORTED_PAYMENT_CURRENCY);
    if (!refundCurrencyCheck.ok) {
      return rejectWebhook(
        `refund ${refundId} invalid currency (${describeCurrencyForAudit(refundEntity.currency)} vs INR)`,
        400,
        refundCurrencyCheck.error
      );
    }

    const refundAmountCheck = validatePositiveIntegerPaise(refundEntity.amount, 'refund amount');
    if (!refundAmountCheck.ok) {
      return rejectWebhook(`refund ${refundId} invalid amount`, 400, refundAmountCheck.error);
    }
    const refundAmountPaise = refundAmountCheck.amountPaise;

    let paymentOrderId = '';
    let paymentAmountPaise: number | undefined;
    let paymentAmountRefundedPaise: number | undefined;

    if (payload.payment !== undefined) {
      if (!isPlainObject(payload.payment) || !isPlainObject(payload.payment.entity)) {
        return rejectWebhook(
          `refund ${refundId} malformed payment entity`,
          400,
          'Webhook payment entity is malformed.'
        );
      }
      const paymentEntity = payload.payment.entity;
      if (paymentEntity.id !== undefined) {
        const suppliedPayId = readTrimmedString(paymentEntity.id);
        if (!suppliedPayId || suppliedPayId !== refundPaymentId) {
          return rejectWebhook(
            `refund ${refundId} payment entity id mismatch`,
            409,
            'Webhook refund payment_id does not match payment entity id.',
            true
          );
        }
      }
      if (paymentEntity.order_id !== undefined) {
        paymentOrderId = readTrimmedString(paymentEntity.order_id);
        if (!paymentOrderId) {
          return rejectWebhook(
            `refund ${refundId} malformed order_id`,
            400,
            'Webhook payment order_id is malformed.'
          );
        }
      }
      if (paymentEntity.currency !== undefined) {
        const payCurrCheck = validateWebhookCurrency(paymentEntity.currency, SUPPORTED_PAYMENT_CURRENCY);
        if (!payCurrCheck.ok) {
          return rejectWebhook(
            `refund ${refundId} invalid payment currency (${describeCurrencyForAudit(paymentEntity.currency)} vs INR)`,
            400,
            payCurrCheck.error
          );
        }
      }
      if (paymentEntity.amount !== undefined) {
        const payAmtCheck = validatePositiveIntegerPaise(paymentEntity.amount, 'payment amount');
        if (!payAmtCheck.ok) {
          return rejectWebhook(`refund ${refundId} invalid payment amount`, 400, payAmtCheck.error);
        }
        paymentAmountPaise = payAmtCheck.amountPaise;
      }
      if (paymentEntity.amount_refunded !== undefined) {
        const refundedCheck = validateNonNegativeIntegerPaise(
          paymentEntity.amount_refunded,
          'payment amount_refunded'
        );
        if (!refundedCheck.ok) {
          return rejectWebhook(
            `refund ${refundId} invalid payment amount_refunded`,
            400,
            refundedCheck.error
          );
        }
        paymentAmountRefundedPaise = refundedCheck.amountPaise;
      }
    }

    const txByOrder = paymentOrderId ? paymentTransactionsStore.get(paymentOrderId) : undefined;
    if (paymentOrderId && !txByOrder) {
      return rejectWebhook(
        `Rejected refund.processed ${refundId} for untracked order ${paymentOrderId}`,
        400,
        'Webhook references an unknown or untracked payment order.'
      );
    }
    const txByPayment = findTxByPaymentId(refundPaymentId);
    if (txByOrder && txByPayment && txByOrder.orderId !== txByPayment.orderId) {
      return rejectWebhook(
        `refund ${refundId} cross-order mismatch (${paymentOrderId} vs ${txByPayment.orderId})`,
        409,
        'Refund payment ID is bound to a different order.',
        true
      );
    }
    const tx = txByOrder || txByPayment;
    if (!tx) {
      return rejectWebhook(
        `Rejected refund.processed ${refundId} for untracked payment ${refundPaymentId}`,
        400,
        'Webhook references an unknown or untracked payment transaction.'
      );
    }
    const orderId = tx.orderId;

    if (tx.currency !== SUPPORTED_PAYMENT_CURRENCY) {
      return rejectWebhook(
        `${orderId} refund ${refundId} unsupported stored tx currency`,
        400,
        'Stored transaction currency is unsupported.'
      );
    }
    if (!tx.paymentId || tx.paymentId !== refundPaymentId) {
      return rejectWebhook(
        `${orderId} refund ${refundId} payment binding mismatch`,
        409,
        'Refund payment ID does not match the captured transaction payment ID.',
        true
      );
    }
    if (paymentAmountPaise !== undefined && paymentAmountPaise !== tx.expectedAmountPaise) {
      return rejectWebhook(
        `${orderId} refund ${refundId} payment amount mismatch (${paymentAmountPaise} vs ${tx.expectedAmountPaise})`,
        400,
        'Webhook payment amount does not match original captured amount.'
      );
    }
    if (paymentAmountRefundedPaise !== undefined && paymentAmountRefundedPaise > tx.expectedAmountPaise) {
      return rejectWebhook(
        `${orderId} refund ${refundId} provider amount_refunded exceeds captured amount`,
        400,
        'Provider amount_refunded exceeds original captured amount.'
      );
    }
    if (isRefundIdBoundToOtherOrder(refundId, orderId)) {
      return rejectWebhook(
        `refund ${refundId} already bound to another order`,
        409,
        'Refund ID is already bound to another transaction.',
        true
      );
    }

    const appBinding = validateWebhookBoundApplication(tx, orderId, refundPaymentId);
    if (!appBinding.ok) {
      return rejectWebhook(
        `${orderId} / ${tx.applicationId || 'unlinked'}: ${appBinding.error}`,
        appBinding.status,
        appBinding.error,
        appBinding.conflict
      );
    }

    const refundEligible =
      tx.status === 'successful' ||
      tx.status === 'verified' ||
      tx.status === 'refund_initiated' ||
      tx.status === 'refund_completed';
    if (!refundEligible) {
      return rejectWebhook(
        `${orderId} refund ${refundId} rejected on ineligible status ${tx.status}`,
        409,
        'Cannot apply a refund to an uncaptured or ineligible transaction.',
        true
      );
    }

    const idempotencyKey = `${event}:${refundId}`;
    const existingEvents = Array.isArray(tx.refundEvents) ? tx.refundEvents : [];
    const existingEvent = existingEvents.find((evt) => evt.refundId === refundId);

    // Step 8 (Finding 5.2.1-A): Duplicate check runs strictly AFTER all validations succeed.
    if (processedWebhookPayments.has(idempotencyKey)) {
      if (
        existingEvent &&
        (existingEvent.paymentId !== refundPaymentId ||
          existingEvent.amountPaise !== refundAmountPaise ||
          existingEvent.currency !== SUPPORTED_PAYMENT_CURRENCY)
      ) {
        return rejectWebhook(
          `${orderId} mutated replay for refund ${refundId}`,
          409,
          'Duplicate refund event conflicts with the previously recorded refund.',
          true
        );
      }
      if (
        !existingEvent &&
        tx.refundId === refundId &&
        tx.refundAmountPaise !== undefined &&
        tx.refundAmountPaise !== refundAmountPaise
      ) {
        return rejectWebhook(
          `${orderId} mutated replay for refund ${refundId}`,
          409,
          'Duplicate refund event conflicts with the previously recorded refund.',
          true
        );
      }
      return ackDuplicate(`Ignored duplicate webhook refund.processed for ${orderId} (${refundId})`);
    }

    if (existingEvent) {
      if (
        existingEvent.paymentId === refundPaymentId &&
        existingEvent.amountPaise === refundAmountPaise
      ) {
        processedWebhookPayments.add(idempotencyKey);
        markWebhookProcessedDirty(idempotencyKey);
        return ackDuplicate(
          `Acknowledged delayed webhook refund.processed for already-recorded ${orderId} (${refundId})`
        );
      }
      return rejectWebhook(
        `${orderId} refund ${refundId} conflicts with previously recorded refund event`,
        409,
        'Refund ID conflicts with a previously recorded refund event for this transaction.',
        true
      );
    }

    const existingRefundTotal = getCumulativeRefundedPaise(tx);
    if (refundAmountPaise > tx.expectedAmountPaise) {
      return rejectWebhook(
        `${orderId} refund ${refundId} exceeds captured amount (${refundAmountPaise} > ${tx.expectedAmountPaise})`,
        400,
        'Refund amount exceeds original captured payment amount.'
      );
    }
    const newCumulativePaise = existingRefundTotal + refundAmountPaise;
    if (newCumulativePaise > tx.expectedAmountPaise) {
      return rejectWebhook(
        `${orderId} cumulative refund exceeds captured amount (${newCumulativePaise} > ${tx.expectedAmountPaise})`,
        400,
        'Cumulative refund amount exceeds original captured payment amount.'
      );
    }
    if (paymentAmountRefundedPaise !== undefined && paymentAmountRefundedPaise < newCumulativePaise) {
      return rejectWebhook(
        `${orderId} refund ${refundId} inconsistent provider amount_refunded (${paymentAmountRefundedPaise} < ${newCumulativePaise})`,
        400,
        'Provider amount_refunded is inconsistent with cumulative refund total.'
      );
    }

    // Stage 6.3.1.1: Strict providerRefundId-only webhook matching — NEVER fall back to amount-only guessing!
    const hasAdminRefundRequests = Array.isArray(tx.refundRequests) && tx.refundRequests.length > 0;
    let matchedReq: RefundRequestRecord | undefined;
    if (hasAdminRefundRequests) {
      const idMatches = tx.refundRequests!.filter((r) => r.providerRefundId === refundId);
      const recordUnmatched = (
        reason: UnmatchedRefundEvent['reason'],
        detail: string
      ) => {
        const nowUnmatchedIso = new Date().toISOString();
        const unmatched: UnmatchedRefundEvent = {
          id: `UMR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          eventType: 'refund.processed',
          providerRefundId: refundId,
          paymentId: refundPaymentId,
          orderId: paymentOrderId || tx.orderId,
          amountPaise: refundAmountPaise,
          currency: SUPPORTED_PAYMENT_CURRENCY,
          reason,
          detail,
          receivedAtIso: nowUnmatchedIso,
          resolved: false,
        };
        tx.unmatchedRefundEvents = [...(tx.unmatchedRefundEvents || []), unmatched];
        tx.reconciliationStatus = 'reconciliation_required';
        tx.updatedAtIso = nowUnmatchedIso;
        processedWebhookPayments.add(idempotencyKey);
        markWebhookProcessedDirty(idempotencyKey);
        markPaymentDirty(tx);
        pushNotification({
          recipientScope: 'role:admin',
          kind: 'payment',
          title: `Unmatched refund webhook · ${tx.orderId}`,
          message: `Refund ${refundId} could not be reliably matched (${reason}). Financial totals were NOT mutated; manual reconciliation required.`,
          targetScreen: 'admin',
        });
        logAudit({
          actorId: 'webhook',
          actorLabel: 'Razorpay Webhook',
          actorRole: 'system',
          action: 'payment_refund_webhook_unmatched',
          targetSummary: `${tx.orderId} unmatched refund.processed (${refundId}): ${reason} — ${detail}`,
          outcome: 'warning',
        });
        if (getPersistenceBackendMode() === 'local_journal') {
          flushOperationalState();
        }
        return { ok: true as const, duplicate: false, unmatched: true as const };
      };

      if (idMatches.length > 1) {
        return recordUnmatched(
          'ambiguous_match',
          `${idMatches.length} refund requests share providerRefundId ${refundId}`
        );
      }
      if (idMatches.length === 0) {
        return recordUnmatched(
          'no_matching_request_id',
          `No admin refund request on ${tx.orderId} has verified providerRefundId ${refundId}; refusing amount-only fallback.`
        );
      }
      matchedReq = idMatches[0];
      if (matchedReq.paymentId !== refundPaymentId) {
        return recordUnmatched(
          'order_mismatch',
          `Request ${matchedReq.id} paymentId mismatch (${matchedReq.paymentId} !== ${refundPaymentId}).`
        );
      }
      if (matchedReq.orderId !== tx.orderId) {
        return recordUnmatched(
          'order_mismatch',
          `Request ${matchedReq.id} orderId mismatch (${matchedReq.orderId} !== ${tx.orderId}).`
        );
      }
      if (matchedReq.amountPaise !== refundAmountPaise) {
        return recordUnmatched(
          'amount_mismatch',
          `Request ${matchedReq.id} expected ${matchedReq.amountPaise} paise but webhook reported ${refundAmountPaise} paise.`
        );
      }
    }

    const isFullRefund = newCumulativePaise === tx.expectedAmountPaise;
    const nowIso = new Date().toISOString();
    const record: RecordedRefundEvent = {
      refundId,
      paymentId: refundPaymentId,
      amountPaise: refundAmountPaise,
      currency: SUPPORTED_PAYMENT_CURRENCY,
      recordedAtIso: nowIso,
      kind: isFullRefund ? 'full' : 'partial',
    };

    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);

    tx.refundEvents = [...existingEvents, record];
    tx.refundId = refundId;
    tx.refundedTotalPaise = newCumulativePaise;
    tx.refundAmountPaise = newCumulativePaise;
    tx.updatedAtIso = nowIso;

    if (matchedReq) {
      matchedReq.status = 'processed';
      matchedReq.providerStatus = 'processed';
      matchedReq.updatedAtIso = nowIso;
      matchedReq.statusHistory = [
        ...(matchedReq.statusHistory || []),
        { status: 'processed', atIso: nowIso, note: `Confirmed via webhook refund.processed (${refundId})` },
      ];
    }

    const boundApp = tx.applicationId ? applicationsStore.get(tx.applicationId) : undefined;

    if (isFullRefund) {
      tx.refundState = 'full_refunded';
      tx.reconciliationStatus = 'full_refund_reconciled';
      tx.status = 'refund_completed';
      if (boundApp) {
        boundApp.paymentStatus = 'refund_completed';
        boundApp.updatedAt = displayDate();
        const wasSettled = boundApp.payoutStatus === 'settled';
        if (!wasSettled) {
          boundApp.payoutStatus = 'not_applicable';
        }
        boundApp.publicTimeline.push({
          id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          authorRole: 'system',
          authorLabel: 'Payment Reconciliation',
          statusTag: boundApp.status,
          message: `Full refund confirmed (${refundId}) for ₹${Math.round(newCumulativePaise / 100)}.`,
          timestamp: shortTimestamp(),
        });
        markApplicationDirty(boundApp);
        pushNotification({
          recipientScope: `user:${boundApp.ownerId}`,
          kind: 'payment',
          title: `Refund completed · ${boundApp.id}`,
          message: `Your full refund of ₹${Math.round(newCumulativePaise / 100)} has been processed.`,
          targetScreen: 'applications',
        });
        pushNotification({
          recipientScope: 'role:admin',
          kind: 'payment',
          title: wasSettled
            ? `Clawback review required · ${boundApp.id}`
            : `Full refund reconciled · ${boundApp.id}`,
          message: wasSettled
            ? `Full refund (${refundId}) processed AFTER partner payout was already settled. Manual clawback review required.`
            : `Full refund (${refundId}) synced to application; unpaid partner payout cancelled.`,
          targetScreen: 'admin',
        });
        if (wasSettled) {
          logAudit({
            actorId: 'webhook',
            actorLabel: 'Razorpay Webhook',
            actorRole: 'system',
            action: 'payment_refund_completed',
            targetSummary: `${orderId} / ${boundApp.id} full refund processed AFTER partner payout settled — manual clawback review required`,
            outcome: 'warning',
          });
        }
      }
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'payment_refund_completed',
        targetSummary: `${orderId} full refund recorded (${refundId}, ${newCumulativePaise}/${tx.expectedAmountPaise} paise)`,
        outcome: 'success',
      });
    } else {
      // Preserve verified payment record on partial refund; do NOT force inaccurate full reversal.
      tx.refundState = 'partial_pending_reconciliation';
      tx.reconciliationStatus = 'partial_refund_pending';
      if (boundApp) {
        boundApp.updatedAt = displayDate();
        if (boundApp.payoutStatus !== 'settled') {
          boundApp.payoutStatus = 'on_hold';
        }
        boundApp.publicTimeline.push({
          id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          authorRole: 'system',
          authorLabel: 'Payment Reconciliation',
          statusTag: boundApp.status,
          message: `Partial refund recorded (${refundId}): ₹${Math.round(refundAmountPaise / 100)} refunded (cumulative ₹${Math.round(newCumulativePaise / 100)}). Final reconciliation pending.`,
          timestamp: shortTimestamp(),
        });
        markApplicationDirty(boundApp);
        pushNotification({
          recipientScope: 'role:admin',
          kind: 'payment',
          title: `Partial refund reconciliation · ${boundApp.id}`,
          message: `Cumulative ₹${Math.round(newCumulativePaise / 100)} / ₹${Math.round(tx.expectedAmountPaise / 100)} refunded (${refundId}). Partner payout held.`,
          targetScreen: 'admin',
        });
      }
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'payment_refund_initiated',
        targetSummary: `${orderId} partial refund recorded (${refundId}, ${newCumulativePaise}/${tx.expectedAmountPaise} paise; reconciliation pending)`,
        outcome: 'warning',
      });
    }
    markPaymentDirty(tx);
  } else if (event === 'refund.failed') {
    const refundEntityRaw = isPlainObject(payload.refund)
      ? payload.refund.entity
      : undefined;
    const refundEntity = isPlainObject(refundEntityRaw) ? refundEntityRaw : null;
    if (!refundEntity) {
      return rejectWebhook('refund.failed missing refund.entity', 400, 'Invalid refund.failed payload.');
    }
    const refundId = readTrimmedString(refundEntity.id);
    const refundPaymentId = readTrimmedString(refundEntity.payment_id);
    const reason =
      readTrimmedString(refundEntity.status_details) ||
      readTrimmedString(refundEntity.error_description) ||
      'Provider reported refund failure.';
    if (!refundId || !refundPaymentId) {
      return rejectWebhook('refund.failed missing id or payment_id', 400, 'Refund ID and payment ID are required.');
    }
    const tx = findTxByPaymentId(refundPaymentId);
    if (!tx) {
      return rejectWebhook(`refund.failed unknown payment ${refundPaymentId}`, 404, 'Payment transaction not found.');
    }
    const idempotencyKey = `${event}:${refundId}`;
    if (processedWebhookPayments.has(idempotencyKey)) {
      return ackDuplicate(`Ignored duplicate webhook refund.failed for ${tx.orderId} (${refundId})`);
    }
    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);
    const nowIso = new Date().toISOString();
    const hasAdminRequests = Array.isArray(tx.refundRequests) && tx.refundRequests.length > 0;
    if (hasAdminRequests) {
      const idMatches = tx.refundRequests!.filter((r) => r.providerRefundId === refundId);
      if (idMatches.length !== 1) {
        const unmatchedReason: UnmatchedRefundEvent['reason'] =
          idMatches.length > 1 ? 'ambiguous_match' : 'no_matching_request_id';
        const unmatched: UnmatchedRefundEvent = {
          id: `UMR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          eventType: 'refund.failed',
          providerRefundId: refundId,
          paymentId: refundPaymentId,
          orderId: tx.orderId,
          reason: unmatchedReason,
          detail:
            idMatches.length > 1
              ? `${idMatches.length} requests share providerRefundId ${refundId}`
              : `No admin refund request on ${tx.orderId} matches providerRefundId ${refundId}.`,
          receivedAtIso: nowIso,
          resolved: false,
        };
        tx.unmatchedRefundEvents = [...(tx.unmatchedRefundEvents || []), unmatched];
        tx.reconciliationStatus = 'reconciliation_required';
        tx.updatedAtIso = nowIso;
        markPaymentDirty(tx);
        logAudit({
          actorId: 'webhook',
          actorLabel: 'Razorpay Webhook',
          actorRole: 'system',
          action: 'payment_refund_webhook_unmatched',
          targetSummary: `${tx.orderId} unmatched refund.failed (${refundId}): ${unmatchedReason}`,
          outcome: 'warning',
        });
        if (getPersistenceBackendMode() === 'local_journal') {
          flushOperationalState();
        }
        return { ok: true as const, duplicate: false, unmatched: true as const };
      }
      const matched = idMatches[0];
      matched.status = 'failed';
      matched.providerStatus = 'failed';
      matched.failureReason = reason.slice(0, 240);
      matched.updatedAtIso = nowIso;
      matched.statusHistory = [
        ...(matched.statusHistory || []),
        { status: 'failed', atIso: nowIso, note: `Confirmed via webhook refund.failed (${refundId}): ${reason.slice(0, 120)}` },
      ];
    }
    if (
      tx.refundState !== 'full_refunded' &&
      tx.refundState !== 'partial_pending_reconciliation' &&
      !hasActiveUncertainRefund(tx)
    ) {
      tx.reconciliationStatus = 'refund_failed';
    }
    tx.updatedAtIso = nowIso;
    markPaymentDirty(tx);
    logAudit({
      actorId: 'webhook',
      actorLabel: 'Razorpay Webhook',
      actorRole: 'system',
      action: 'payment_refund_failed',
      targetSummary: `${tx.orderId} refund failed (${refundId}): ${reason.slice(0, 120)}`,
      outcome: 'warning',
    });
  } else {
    // Unsupported well-formed event types are acknowledged without mutating transactions or idempotency state.
    logAudit({
      actorId: 'webhook',
      actorLabel: 'Razorpay Webhook',
      actorRole: 'system',
      action: 'webhook_received',
      targetSummary: `Ignored unsupported webhook event ${event}`,
      outcome: 'warning',
    });
    return { ok: true as const, duplicate: false, ignored: true };
  }

  if (getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }
  logAudit({
    actorId: 'webhook',
    actorLabel: 'Razorpay Webhook',
    actorRole: 'system',
    action: 'webhook_received',
    targetSummary: `Processed ${event} webhook`,
    outcome: 'success',
  });
  return { ok: true as const, duplicate: false };
}

export function getVerifiedReceipt(caller: ServerUser, orderId: string) {
  const tx = paymentTransactionsStore.get(orderId);
  if (!tx) return { ok: false as const, status: 404, error: 'Payment transaction not found.' };
  if (!canAccessPayment(caller, tx)) {
    return { ok: false as const, status: 403, error: 'Not authorized to access this receipt.' };
  }
  if (tx.status !== 'successful' && tx.status !== 'verified') {
    return {
      ok: false as const,
      status: 400,
      error: 'Receipts can only be generated from verified payment records.',
    };
  }
  return { ok: true as const, receipt: tx };
}

// ---- Stage 6.3.1 FIN-02: Admin Payment Reconciliation Ledger ----

const BLOCKING_REFUND_STATES = new Set<RefundRequestStatus>([
  'created',
  'submitting',
  'unknown_outcome',
  'reconciliation_required',
]);

const RESERVED_REFUND_STATES = new Set<RefundRequestStatus>([
  'created',
  'submitting',
  'pending',
  'unknown_outcome',
  'reconciliation_required',
]);

function getBlockingRefundRequest(tx: PaymentTransaction): RefundRequestRecord | null {
  if (!Array.isArray(tx.refundRequests)) return null;
  return tx.refundRequests.find((r) => BLOCKING_REFUND_STATES.has(r.status)) || null;
}

function hasActiveUncertainRefund(tx: PaymentTransaction): boolean {
  return Boolean(getBlockingRefundRequest(tx));
}

function computeReconciliationStatus(tx: PaymentTransaction): PaymentReconciliationStatus {
  if (Array.isArray(tx.unmatchedRefundEvents) && tx.unmatchedRefundEvents.some((e) => !e.resolved)) {
    return 'reconciliation_required';
  }
  if (Array.isArray(tx.refundRequests)) {
    if (tx.refundRequests.some((r) => r.status === 'reconciliation_required')) {
      return 'reconciliation_required';
    }
    if (
      tx.refundRequests.some(
        (r) => r.status === 'unknown_outcome' || r.status === 'submitting' || r.status === 'created'
      )
    ) {
      return 'unknown_outcome';
    }
  }
  if (tx.refundState === 'full_refunded' || tx.status === 'refund_completed') {
    return 'full_refund_reconciled';
  }
  if (tx.refundState === 'partial_pending_reconciliation') {
    return 'partial_refund_pending';
  }
  if (Array.isArray(tx.refundRequests)) {
    if (tx.refundRequests.some((r) => r.status === 'pending')) {
      return 'partial_refund_pending';
    }
    if (tx.refundRequests.some((r) => r.status === 'failed')) {
      return 'refund_failed';
    }
  }
  if (tx.reconciliationStatus) {
    return tx.reconciliationStatus;
  }
  if (tx.status === 'successful' || tx.status === 'verified') {
    return 'reconciled';
  }
  return 'not_captured';
}

function getPendingReservedRefundPaise(tx: PaymentTransaction): number {
  if (!Array.isArray(tx.refundRequests)) return 0;
  return tx.refundRequests
    .filter((r) => RESERVED_REFUND_STATES.has(r.status))
    .reduce(
      (sum, r) => sum + (Number.isFinite(r.amountPaise) ? Math.max(0, Math.round(r.amountPaise)) : 0),
      0
    );
}

export function listAdminPaymentLedger(query: {
  search?: string;
  paymentStatus?: string;
  refundStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
  offset?: number;
}) {
  const searchTerm = (query.search || '').trim().toLowerCase();
  const paymentStatusFilter = (query.paymentStatus || '').trim().toLowerCase();
  const refundStatusFilter = (query.refundStatus || '').trim().toLowerCase();
  const dateFromMs = query.dateFrom ? Date.parse(`${query.dateFrom.slice(0, 10)}T00:00:00.000Z`) : NaN;
  const dateToMs = query.dateTo ? Date.parse(`${query.dateTo.slice(0, 10)}T23:59:59.999Z`) : NaN;
  const minPaise =
    typeof query.minAmount === 'number' && Number.isFinite(query.minAmount) && query.minAmount >= 0
      ? Math.round(query.minAmount * 100)
      : null;
  const maxPaise =
    typeof query.maxAmount === 'number' && Number.isFinite(query.maxAmount) && query.maxAmount >= 0
      ? Math.round(query.maxAmount * 100)
      : null;

  const entries = Array.from(paymentTransactionsStore.values())
    .sort((a, b) => {
      const tb = Date.parse(b.updatedAtIso || b.createdAtIso || '') || 0;
      const ta = Date.parse(a.updatedAtIso || a.createdAtIso || '') || 0;
      if (tb !== ta) return tb - ta;
      return b.orderId.localeCompare(a.orderId);
    })
    .map((tx) => {
      const app = tx.applicationId ? applicationsStore.get(tx.applicationId) : undefined;
      const owner = usersStore.get(tx.ownerId);
      const isCaptured =
        tx.status === 'successful' ||
        tx.status === 'verified' ||
        tx.status === 'refund_completed' ||
        tx.status === 'refund_initiated' ||
        getCumulativeRefundedPaise(tx) > 0;
      const originalAmountPaise = Math.max(0, Math.round(tx.expectedAmountPaise || 0));
      const capturedAmountPaise = isCaptured ? originalAmountPaise : 0;
      const refundedAmountPaise = getCumulativeRefundedPaise(tx);
      const pendingReservedPaise = getPendingReservedRefundPaise(tx);
      const remainingRefundablePaise = isCaptured
        ? Math.max(0, capturedAmountPaise - refundedAmountPaise - pendingReservedPaise)
        : 0;
      const refundStatus = tx.refundState || 'none';
      const reconciliationStatus = computeReconciliationStatus(tx);
      const blockingReq = getBlockingRefundRequest(tx);
      const hasUnmatched =
        Array.isArray(tx.unmatchedRefundEvents) && tx.unmatchedRefundEvents.some((e) => !e.resolved);

      let blockingRefundReason: string | null = null;
      if (tx.mode === 'live') {
        blockingRefundReason = 'Live-mode refunds are disabled in this environment.';
      } else if (!isCaptured) {
        blockingRefundReason = 'Payment has not been captured.';
      } else if (!tx.paymentId) {
        blockingRefundReason = 'No provider payment ID is linked to this order.';
      } else if (refundStatus === 'full_refunded') {
        blockingRefundReason = 'Payment is already fully refunded.';
      } else if (blockingReq) {
        blockingRefundReason = `Refund request ${blockingReq.id} is in "${blockingReq.status}" state and must be reconciled before initiating another refund.`;
      } else if (hasUnmatched) {
        blockingRefundReason = 'Unmatched refund webhook event requires admin reconciliation first.';
      } else if (remainingRefundablePaise <= 0) {
        blockingRefundReason = 'No remaining refundable balance (reserved or already refunded).';
      }

      const auditHistory = auditLogStore
        .filter((ev) => {
          const summary = ev.targetSummary || '';
          return (
            summary.includes(tx.orderId) ||
            (Boolean(tx.paymentId) && summary.includes(tx.paymentId!)) ||
            (Boolean(tx.applicationId) && summary.includes(tx.applicationId!))
          );
        })
        .slice(-30)
        .map((ev) => ({
          id: ev.id,
          action: ev.action,
          actorLabel: ev.actorLabel,
          actorRole: ev.actorRole,
          outcome: ev.outcome,
          summary: ev.targetSummary,
          timestamp: ev.timestamp,
          createdAtIso: ev.createdAtIso,
        }));

      return {
        id: tx.id,
        orderId: tx.orderId,
        paymentId: tx.paymentId || null,
        applicationId: tx.applicationId || null,
        receipt: tx.receipt,
        mode: tx.mode,
        currency: tx.currency,
        serviceTitle: tx.serviceTitle,
        serviceOption: tx.serviceOptionId || app?.serviceOption || null,
        paymentStatus: tx.status,
        paymentVerificationSource: app?.paymentVerificationSource || (isCaptured ? 'gateway' : null),
        refundStatus,
        reconciliationStatus,
        originalAmountPaise,
        capturedAmountPaise,
        refundedAmountPaise,
        pendingReservedRefundPaise: pendingReservedPaise,
        remainingRefundablePaise,
        netRealizedAmountPaise: Math.max(0, capturedAmountPaise - refundedAmountPaise),
        originalAmount: Math.round(originalAmountPaise / 100),
        capturedAmount: Math.round(capturedAmountPaise / 100),
        refundedAmount: Math.round(refundedAmountPaise / 100),
        netRealizedAmount: Math.round(Math.max(0, capturedAmountPaise - refundedAmountPaise) / 100),
        remainingRefundableAmount: Math.round(remainingRefundablePaise / 100),
        govtFee: tx.govtFee,
        serviceFee: tx.serviceFee,
        gstAmount: tx.gstAmount,
        canInitiateRefund: blockingRefundReason === null,
        blockingRefundReason,
        blockingRefundRequestId: blockingReq?.id || null,
        hasUncertainRefund: Boolean(blockingReq) || hasUnmatched,
        customer: {
          id: tx.ownerId,
          fullName: owner?.fullName || app?.applicantName || 'Unknown',
          email: owner?.email || app?.email || '',
        },
        application: app
          ? {
              id: app.id,
              status: app.status,
              paymentStatus: app.paymentStatus,
              payoutStatus: app.payoutStatus,
              assignedTo: app.assignedTo,
            }
          : null,
        refundEvents: Array.isArray(tx.refundEvents) ? tx.refundEvents : [],
        refundRequests: Array.isArray(tx.refundRequests) ? tx.refundRequests : [],
        unmatchedRefundEvents: Array.isArray(tx.unmatchedRefundEvents) ? tx.unmatchedRefundEvents : [],
        auditHistory,
        createdAtIso: tx.createdAtIso,
        updatedAtIso: tx.updatedAtIso,
        verifiedAtIso: tx.verifiedAtIso || null,
      };
    })
    .filter((entry) => {
      if (paymentStatusFilter && paymentStatusFilter !== 'all') {
        if (entry.paymentStatus.toLowerCase() !== paymentStatusFilter) return false;
      }
      if (refundStatusFilter && refundStatusFilter !== 'all') {
        const matchesRefundState = entry.refundStatus.toLowerCase() === refundStatusFilter;
        const matchesReconState = entry.reconciliationStatus.toLowerCase() === refundStatusFilter;
        const matchesAnyReq = entry.refundRequests.some(
          (r) => r.status.toLowerCase() === refundStatusFilter
        );
        if (!matchesRefundState && !matchesReconState && !matchesAnyReq) return false;
      }
      if (Number.isFinite(dateFromMs)) {
        const createdMs = Date.parse(entry.createdAtIso || '') || 0;
        if (createdMs < dateFromMs) return false;
      }
      if (Number.isFinite(dateToMs)) {
        const createdMs = Date.parse(entry.createdAtIso || '') || 0;
        if (createdMs > dateToMs) return false;
      }
      if (minPaise !== null && entry.originalAmountPaise < minPaise) return false;
      if (maxPaise !== null && entry.originalAmountPaise > maxPaise) return false;
      if (searchTerm) {
        const hay = [
          entry.applicationId || '',
          entry.orderId || '',
          entry.paymentId || '',
          entry.receipt || '',
          entry.customer.fullName || '',
          entry.customer.email || '',
          entry.serviceTitle || '',
          entry.serviceOption || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    });

  const summary = {
    totalTransactions: entries.length,
    grossCapturedAmountPaise: entries.reduce((s, e) => s + e.capturedAmountPaise, 0),
    refundedAmountPaise: entries.reduce((s, e) => s + e.refundedAmountPaise, 0),
    netRealizedAmountPaise: entries.reduce((s, e) => s + e.netRealizedAmountPaise, 0),
    pendingReconciliationAmountPaise: entries
      .filter(
        (e) =>
          e.reconciliationStatus === 'partial_refund_pending' ||
          e.reconciliationStatus === 'unknown_outcome' ||
          e.reconciliationStatus === 'reconciliation_required'
      )
      .reduce((s, e) => s + e.netRealizedAmountPaise, 0),
    uncertainRefundCount: entries.filter((e) => e.hasUncertainRefund).length,
    unmatchedWebhookCount: entries.reduce(
      (s, e) => s + e.unmatchedRefundEvents.filter((u) => !u.resolved).length,
      0
    ),
  };

  const page = paginateRecords(entries, {
    limit: query.limit ?? 50,
    offset: query.offset ?? 0,
  });

  return {
    payments: page.items,
    summary,
    pagination: {
      total: page.total,
      limit: Math.min(200, Math.max(1, Math.floor(query.limit ?? 50))),
      offset: Math.max(0, Math.floor(query.offset ?? 0)),
      hasMore: page.hasMore,
      nextOffset: page.nextOffset,
    },
    total: page.total,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
  };
}

// ---- Stage 6.3.1 / 6.3.1.1 FIN-03: Admin-Initiated Razorpay TEST-Mode Refund Workflow ----

export interface RazorpayRefundTransportRequest {
  paymentId: string;
  amountPaise: number;
  receipt: string;
  idempotencyKey: string;
  notes: Record<string, string>;
}

export interface RazorpayRefundTransportResponse {
  ok: boolean;
  status: number;
  providerRefundId?: string;
  providerStatus?: 'processed' | 'pending' | 'failed';
  /** Distinguishes confirmed provider rejection from uncertain network timeout / lost response. */
  transportOutcome?: 'confirmed_rejected' | 'unknown_outcome';
  error?: string;
}

export type RazorpayRefundTransportFn = (
  req: RazorpayRefundTransportRequest
) => Promise<RazorpayRefundTransportResponse>;

let testRefundTransport: RazorpayRefundTransportFn | null = null;

/** Strictly for automated tests under NODE_ENV=test or AVELON_TEST_MODE=1. Never active in production. */
export function setRazorpayRefundTransportForTest(fn: RazorpayRefundTransportFn | null): void {
  if (process.env.NODE_ENV !== 'test' && process.env.AVELON_TEST_MODE !== '1') {
    throw new Error('Test refund transport hook is disabled outside test mode.');
  }
  testRefundTransport = fn;
}

const refundingOrders = new Set<string>();

function applyConfirmedRefundToTxAndApp(
  tx: PaymentTransaction,
  boundApp: ServerApplication | undefined,
  params: {
    providerRefundId: string;
    amountPaise: number;
    doneIso: string;
    actorRole: 'admin' | 'system';
    actorLabel: string;
    actorId: string;
  }
) {
  const existingEvents = Array.isArray(tx.refundEvents) ? tx.refundEvents : [];
  if (existingEvents.some((e) => e.refundId === params.providerRefundId)) {
    return;
  }
  const currentTotal = getCumulativeRefundedPaise(tx);
  const newTotal = currentTotal + params.amountPaise;
  const isNowFull = newTotal >= tx.expectedAmountPaise;
  tx.refundEvents = [
    ...existingEvents,
    {
      refundId: params.providerRefundId,
      paymentId: tx.paymentId || '',
      amountPaise: params.amountPaise,
      currency: SUPPORTED_PAYMENT_CURRENCY,
      recordedAtIso: params.doneIso,
      kind: isNowFull ? 'full' : 'partial',
    },
  ];
  tx.refundId = params.providerRefundId;
  tx.refundedTotalPaise = newTotal;
  tx.refundAmountPaise = newTotal;
  tx.refundState = isNowFull ? 'full_refunded' : 'partial_pending_reconciliation';
  tx.reconciliationStatus = isNowFull ? 'full_refund_reconciled' : 'partial_refund_pending';
  if (isNowFull) {
    tx.status = 'refund_completed';
  }
  if (boundApp) {
    boundApp.updatedAt = displayDate();
    if (isNowFull) {
      boundApp.paymentStatus = 'refund_completed';
      if (boundApp.payoutStatus !== 'settled') boundApp.payoutStatus = 'not_applicable';
    } else if (boundApp.payoutStatus !== 'settled') {
      boundApp.payoutStatus = 'on_hold';
    }
    boundApp.publicTimeline.push({
      id: `TL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      authorRole: params.actorRole,
      authorLabel: params.actorLabel,
      statusTag: boundApp.status,
      message: isNowFull
        ? `Full refund processed (${params.providerRefundId}) for ₹${Math.round(newTotal / 100)}.`
        : `Partial refund processed (${params.providerRefundId}) for ₹${Math.round(params.amountPaise / 100)}.`,
      timestamp: shortTimestamp(),
    });
    markApplicationDirty(boundApp);
  }
  logAudit({
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    actorRole: params.actorRole,
    action: isNowFull ? 'payment_refund_completed' : 'payment_refund_initiated',
    targetSummary: `${tx.orderId} refund processed (${params.providerRefundId}, ${params.amountPaise} paise)`,
    outcome: 'success',
  });
}

export async function initiateAdminRazorpayRefund(
  admin: ServerUser,
  orderIdRaw: string,
  input: {
    amountPaise?: number;
    amountInr?: number;
    reason?: string;
    idempotencyKey?: string;
  }
) {
  const orderId = orderIdRaw.trim();
  if (!orderId) {
    return { ok: false as const, status: 400, error: 'Order ID is required.' };
  }
  const tx = paymentTransactionsStore.get(orderId);
  if (!tx) {
    return { ok: false as const, status: 404, error: 'Payment transaction not found.' };
  }
  if (tx.mode === 'live') {
    return {
      ok: false as const,
      status: 403,
      error: 'Live-mode Razorpay refunds are disabled in this build. Only TEST-mode refunds are permitted.',
    };
  }
  const cfg = getRazorpayConfig();
  if (cfg.isLiveKey) {
    return {
      ok: false as const,
      status: 403,
      error: 'Live Razorpay keys are blocked for refunds in Stage 6.3.1.',
    };
  }
  const usingTestTransport =
    Boolean(testRefundTransport) &&
    (process.env.NODE_ENV === 'test' || process.env.AVELON_TEST_MODE === '1');
  if (!usingTestTransport && !cfg.configured) {
    return {
      ok: false as const,
      status: 503,
      error: 'Razorpay TEST-mode credentials are not configured on the server. Refund cannot be initiated.',
    };
  }

  const eligible =
    tx.status === 'successful' ||
    tx.status === 'verified' ||
    tx.status === 'refund_initiated';
  if (!eligible || tx.refundState === 'full_refunded') {
    return {
      ok: false as const,
      status: 409,
      error: 'This payment is not eligible for refund (must be captured and not fully refunded).',
    };
  }
  if (!tx.paymentId) {
    return {
      ok: false as const,
      status: 409,
      error: 'No captured Razorpay payment ID is bound to this order.',
    };
  }

  // Verify linked application ownership integrity if linked
  const boundApp = tx.applicationId ? applicationsStore.get(tx.applicationId) : undefined;
  if (tx.applicationId && boundApp && boundApp.ownerId !== tx.ownerId) {
    return {
      ok: false as const,
      status: 409,
      error: 'Payment owner does not match the linked application owner.',
    };
  }

  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 240) : '';
  if (reason.length < 4) {
    return { ok: false as const, status: 400, error: 'A refund reason (at least 4 characters) is required.' };
  }
  const idempotencyKey =
    typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim().slice(0, 120) : '';
  if (idempotencyKey.length < 6) {
    return {
      ok: false as const,
      status: 400,
      error: 'A unique idempotencyKey (at least 6 characters) is required to prevent duplicate refunds.',
    };
  }

  if (!Array.isArray(tx.refundRequests)) tx.refundRequests = [];
  const existingReq = tx.refundRequests.find((r) => r.idempotencyKey === idempotencyKey);
  if (existingReq) {
    return {
      ok: true as const,
      duplicate: true,
      refundRequest: existingReq,
      transaction: tx,
    };
  }

  // Block creating ANY new refund request while an earlier request is in created/submitting/unknown_outcome/reconciliation_required
  const blockingReq = getBlockingRefundRequest(tx);
  if (blockingReq) {
    return {
      ok: false as const,
      status: 409,
      code: 'reconciliation_required',
      error: `Cannot initiate a new refund while request ${blockingReq.id} is in "${blockingReq.status}" state. Reconcile the uncertain outcome first.`,
    };
  }
  if (Array.isArray(tx.unmatchedRefundEvents) && tx.unmatchedRefundEvents.some((e) => !e.resolved)) {
    return {
      ok: false as const,
      status: 409,
      code: 'unmatched_webhook_pending',
      error: 'An unmatched refund webhook event is pending review on this payment. Reconcile it before initiating another refund.',
    };
  }

  const alreadyRefundedPaise = getCumulativeRefundedPaise(tx);
  const pendingReservedPaise = getPendingReservedRefundPaise(tx);
  const remainingPaise = Math.max(0, tx.expectedAmountPaise - alreadyRefundedPaise - pendingReservedPaise);

  let amountPaise: number;
  if (typeof input.amountPaise === 'number' && Number.isFinite(input.amountPaise)) {
    amountPaise = Math.round(input.amountPaise);
    if (!Number.isInteger(input.amountPaise)) {
      return { ok: false as const, status: 400, error: 'amountPaise must be an integer.' };
    }
  } else if (typeof input.amountInr === 'number' && Number.isFinite(input.amountInr)) {
    amountPaise = Math.round(input.amountInr * 100);
  } else {
    return { ok: false as const, status: 400, error: 'Specify amountPaise or amountInr for refund.' };
  }

  if (amountPaise <= 0) {
    return { ok: false as const, status: 400, error: 'Refund amount must be greater than zero.' };
  }
  if (amountPaise > remainingPaise) {
    return {
      ok: false as const,
      status: 409,
      error: `Requested refund (${amountPaise} paise) exceeds remaining refundable amount (${remainingPaise} paise).`,
    };
  }

  if (refundingOrders.has(orderId)) {
    return {
      ok: false as const,
      status: 409,
      error: 'Another refund request is currently in progress for this order. Please retry shortly.',
    };
  }

  refundingOrders.add(orderId);
  try {
    const createdIso = new Date().toISOString();
    const isFullTarget = alreadyRefundedPaise + amountPaise === tx.expectedAmountPaise;
    const reqRecord: RefundRequestRecord = {
      id: `RREQ-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      idempotencyKey,
      orderId: tx.orderId,
      paymentId: tx.paymentId,
      applicationId: tx.applicationId,
      customerId: tx.ownerId,
      amountPaise,
      currency: SUPPORTED_PAYMENT_CURRENCY,
      kind: isFullTarget ? 'full' : 'partial',
      status: 'created',
      reason,
      requestedById: admin.id,
      requestedByLabel: admin.fullName,
      requestedAtIso: createdIso,
      updatedAtIso: createdIso,
      statusHistory: [
        { status: 'created', atIso: createdIso, note: reason, actorId: admin.id },
      ],
    };

    // Phase 1: Persist durable intent (`created`) BEFORE touching the provider
    tx.refundRequests.push(reqRecord);
    tx.reconciliationStatus = 'unknown_outcome';
    tx.updatedAtIso = createdIso;
    markPaymentDirty(tx);
    logAudit({
      actorId: admin.id,
      actorLabel: admin.fullName,
      actorRole: 'admin',
      action: 'payment_refund_requested',
      targetSummary: `${tx.orderId} (${tx.paymentId}) refund created (${reqRecord.id}): ${amountPaise} paise (${reqRecord.kind}) · ${reason}`,
      outcome: 'success',
    });
    await flushOperationalStateAsync();

    // Phase 2: Transition to `submitting` durably before outbound HTTP request
    const submittingIso = new Date().toISOString();
    reqRecord.status = 'submitting';
    reqRecord.updatedAtIso = submittingIso;
    reqRecord.statusHistory = [
      ...(reqRecord.statusHistory || []),
      { status: 'submitting', atIso: submittingIso, note: 'Dispatching request to Razorpay TEST API', actorId: admin.id },
    ];
    tx.updatedAtIso = submittingIso;
    markPaymentDirty(tx);
    await flushOperationalStateAsync();

    // Phase 3: Dispatch to provider.
    // NOTE: Standard Razorpay /v1/payments/:id/refund does NOT guarantee header-based idempotency across retries;
    // safety relies on our durable internal reservation (`submitting`/`unknown_outcome`) + `receipt` correlation + reconciliation.
    let providerResult: RazorpayRefundTransportResponse;
    if (usingTestTransport && testRefundTransport) {
      try {
        providerResult = await testRefundTransport({
          paymentId: tx.paymentId,
          amountPaise,
          receipt: reqRecord.id,
          idempotencyKey,
          notes: { orderId: tx.orderId, reason, requestedBy: admin.id, requestId: reqRecord.id },
        });
      } catch (err) {
        providerResult = {
          ok: false,
          status: 504,
          transportOutcome: 'unknown_outcome',
          error: err instanceof Error ? err.message : 'Network error or timeout while calling refund provider.',
        };
      }
    } else {
      const authHeader = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64');
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), 15_000);
      try {
        const resp = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(tx.paymentId)}/refund`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${authHeader}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              amount: amountPaise,
              notes: { orderId: tx.orderId, reason, requestedBy: admin.id, requestId: reqRecord.id },
              receipt: reqRecord.id,
            }),
            signal: controller.signal,
          }
        );
        const body = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
        if (!resp.ok) {
          const isConfirmedRejection =
            (resp.status === 400 || resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status === 422) &&
            body !== null;
          const errObj = body?.error as { description?: string } | undefined;
          providerResult = {
            ok: false,
            status: resp.status,
            transportOutcome: isConfirmedRejection ? 'confirmed_rejected' : 'unknown_outcome',
            error: errObj?.description || `Razorpay refund request returned HTTP ${resp.status}.`,
          };
        } else if (!body || typeof body.id !== 'string' || !body.id.trim()) {
          // 2xx response missing verifiable provider refund ID -> NEVER assume failed or succeeded!
          providerResult = {
            ok: false,
            status: 502,
            transportOutcome: 'unknown_outcome',
            error: 'Provider returned success status without a verifiable refund ID. Manual reconciliation required.',
          };
        } else {
          const rawStatus = typeof body.status === 'string' ? body.status.toLowerCase() : 'pending';
          providerResult = {
            ok: true,
            status: resp.status,
            providerRefundId: body.id.trim(),
            providerStatus:
              rawStatus === 'processed'
                ? 'processed'
                : rawStatus === 'failed'
                  ? 'failed'
                  : 'pending',
            ...(rawStatus === 'failed' ? { transportOutcome: 'confirmed_rejected' as const } : {}),
          };
        }
      } catch (err) {
        // Timeout, abort, connection reset, lost response -> ALWAYS unknown_outcome (keep funds reserved!)
        providerResult = {
          ok: false,
          status: 504,
          transportOutcome: 'unknown_outcome',
          error:
            err instanceof Error
              ? err.message
              : 'Network error or timeout waiting for Razorpay TEST API response.',
        };
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    const doneIso = new Date().toISOString();
    reqRecord.updatedAtIso = doneIso;
    if (providerResult.providerRefundId) {
      reqRecord.providerRefundId = providerResult.providerRefundId;
    }

    // Confirmed provider rejection ONLY -> safe to mark `failed` and release reserved refundable balance
    const isConfirmedFailure =
      providerResult.transportOutcome === 'confirmed_rejected' ||
      (providerResult.ok && providerResult.providerStatus === 'failed') ||
      (!providerResult.ok &&
        providerResult.transportOutcome !== 'unknown_outcome' &&
        (providerResult.status === 400 ||
          providerResult.status === 401 ||
          providerResult.status === 403 ||
          providerResult.status === 404 ||
          providerResult.status === 422));

    if (!providerResult.ok && !isConfirmedFailure) {
      // UNCERTAIN OUTCOME: keep reserved balance locked and block duplicate refund submissions!
      reqRecord.status = 'unknown_outcome';
      reqRecord.providerStatus = 'unknown';
      reqRecord.failureReason = (
        providerResult.error || 'Provider outcome could not be confirmed due to network error or timeout.'
      ).slice(0, 240);
      reqRecord.statusHistory = [
        ...(reqRecord.statusHistory || []),
        { status: 'unknown_outcome', atIso: doneIso, note: reqRecord.failureReason },
      ];
      tx.reconciliationStatus = 'unknown_outcome';
      tx.updatedAtIso = doneIso;
      markPaymentDirty(tx);
      pushNotification({
        recipientScope: 'role:admin',
        kind: 'payment',
        title: `Refund outcome uncertain · ${tx.orderId}`,
        message: `Refund ${reqRecord.id} returned an uncertain outcome. Reserved funds remain locked; reconcile with Razorpay before retrying.`,
        targetScreen: 'admin',
      });
      logAudit({
        actorId: admin.id,
        actorLabel: admin.fullName,
        actorRole: 'admin',
        action: 'payment_refund_unknown_outcome',
        targetSummary: `${tx.orderId} refund ${reqRecord.id} unknown_outcome (reserved ${amountPaise} paise locked): ${reqRecord.failureReason}`,
        outcome: 'warning',
      });
      await flushOperationalStateAsync();
      return {
        ok: false as const,
        status: 502,
        code: 'unknown_outcome',
        error: `${reqRecord.failureReason} Reserved refundable balance remains locked until reconciled.`,
        refundRequest: reqRecord,
      };
    }

    if (isConfirmedFailure) {
      reqRecord.status = 'failed';
      reqRecord.providerStatus = 'failed';
      reqRecord.failureReason = (providerResult.error || 'Provider rejected refund.').slice(0, 240);
      reqRecord.statusHistory = [
        ...(reqRecord.statusHistory || []),
        { status: 'failed', atIso: doneIso, note: reqRecord.failureReason },
      ];
      const currentRefundState: string | undefined = tx.refundState;
      const currentReconStatus: string | undefined = tx.reconciliationStatus;
      if (
        currentRefundState !== 'partial_pending_reconciliation' &&
        currentRefundState !== 'full_refunded' &&
        currentReconStatus !== 'reconciliation_required' &&
        currentReconStatus !== 'unknown_outcome'
      ) {
        tx.reconciliationStatus = 'refund_failed';
      }
      tx.updatedAtIso = doneIso;
      markPaymentDirty(tx);
      logAudit({
        actorId: admin.id,
        actorLabel: admin.fullName,
        actorRole: 'admin',
        action: 'payment_refund_failed',
        targetSummary: `${tx.orderId} refund ${reqRecord.id} confirmed failed: ${reqRecord.failureReason}`,
        outcome: 'warning',
      });
      await flushOperationalStateAsync();
      return {
        ok: false as const,
        status: providerResult.status >= 400 && providerResult.status < 600 ? providerResult.status : 400,
        code: 'provider_rejected',
        error: reqRecord.failureReason,
        refundRequest: reqRecord,
      };
    }

    if (providerResult.providerStatus === 'processed' && providerResult.providerRefundId) {
      reqRecord.status = 'processed';
      reqRecord.providerStatus = 'processed';
      reqRecord.statusHistory = [
        ...(reqRecord.statusHistory || []),
        {
          status: 'processed',
          atIso: doneIso,
          note: `Confirmed processed by provider (${providerResult.providerRefundId})`,
        },
      ];
      applyConfirmedRefundToTxAndApp(tx, boundApp, {
        providerRefundId: providerResult.providerRefundId,
        amountPaise,
        doneIso,
        actorRole: 'admin',
        actorLabel: admin.fullName,
        actorId: admin.id,
      });
    } else {
      // Provider accepted request as pending/delayed; await strictly matched refund.processed webhook
      reqRecord.status = 'pending';
      reqRecord.providerStatus = 'pending';
      reqRecord.statusHistory = [
        ...(reqRecord.statusHistory || []),
        {
          status: 'pending',
          atIso: doneIso,
          note: `Accepted as pending (${reqRecord.providerRefundId || reqRecord.id}); awaiting verified webhook`,
        },
      ];
      tx.reconciliationStatus = 'partial_refund_pending';
      logAudit({
        actorId: admin.id,
        actorLabel: admin.fullName,
        actorRole: 'admin',
        action: 'payment_refund_initiated',
        targetSummary: `${tx.orderId} refund pending provider settlement (${reqRecord.providerRefundId || reqRecord.id})`,
        outcome: 'warning',
      });
    }

    tx.updatedAtIso = doneIso;
    markPaymentDirty(tx);
    await flushOperationalStateAsync();
    return {
      ok: true as const,
      duplicate: false,
      refundRequest: reqRecord,
      transaction: tx,
    };
  } finally {
    refundingOrders.delete(orderId);
  }
}

export async function reconcileAdminRefundRequest(
  admin: ServerUser,
  orderIdRaw: string,
  requestIdRaw: string,
  input: {
    outcome: 'processed' | 'failed';
    providerRefundId?: string;
    note: string;
  }
) {
  const orderId = orderIdRaw.trim();
  const requestId = requestIdRaw.trim();
  const note = (input.note || '').trim().slice(0, 300);
  if (note.length < 8) {
    return {
      ok: false as const,
      status: 400,
      error: 'A verification note (at least 8 characters) explaining the provider check is required.',
    };
  }
  const tx = paymentTransactionsStore.get(orderId);
  if (!tx) {
    return { ok: false as const, status: 404, error: 'Payment transaction not found.' };
  }
  const reqRecord = (tx.refundRequests || []).find((r) => r.id === requestId);
  if (!reqRecord) {
    return { ok: false as const, status: 404, error: 'Refund request not found on this order.' };
  }
  if (
    reqRecord.status !== 'unknown_outcome' &&
    reqRecord.status !== 'reconciliation_required' &&
    reqRecord.status !== 'submitting' &&
    reqRecord.status !== 'pending' &&
    reqRecord.status !== 'created'
  ) {
    return {
      ok: false as const,
      status: 409,
      error: `Refund request ${reqRecord.id} is already finalized in "${reqRecord.status}" state.`,
    };
  }

  const nowIso = new Date().toISOString();
  const boundApp = tx.applicationId ? applicationsStore.get(tx.applicationId) : undefined;

  if (input.outcome === 'processed') {
    const providerRefundId = (input.providerRefundId || reqRecord.providerRefundId || '').trim();
    if (providerRefundId.length < 6) {
      return {
        ok: false as const,
        status: 400,
        error: 'A verified provider refund ID (e.g. rfnd_...) is required to reconcile a refund as processed.',
      };
    }
    const alreadyRecorded = (tx.refundEvents || []).some((e) => e.refundId === providerRefundId);
    if (alreadyRecorded) {
      return {
        ok: false as const,
        status: 409,
        error: `Provider refund ID ${providerRefundId} is already accounted for on this order.`,
      };
    }
    reqRecord.providerRefundId = providerRefundId;
    reqRecord.status = 'processed';
    reqRecord.providerStatus = 'processed';
    reqRecord.reconciliationNote = note;
    reqRecord.reconciledById = admin.id;
    reqRecord.reconciledByLabel = admin.fullName;
    reqRecord.reconciledAtIso = nowIso;
    reqRecord.updatedAtIso = nowIso;
    reqRecord.statusHistory = [
      ...(reqRecord.statusHistory || []),
      { status: 'processed', atIso: nowIso, note: `Manually reconciled: ${note}`, actorId: admin.id },
    ];
    if (Array.isArray(tx.unmatchedRefundEvents)) {
      for (const um of tx.unmatchedRefundEvents) {
        if (um.providerRefundId === providerRefundId) {
          um.resolved = true;
        }
      }
    }
    applyConfirmedRefundToTxAndApp(tx, boundApp, {
      providerRefundId,
      amountPaise: reqRecord.amountPaise,
      doneIso: nowIso,
      actorRole: 'admin',
      actorLabel: admin.fullName,
      actorId: admin.id,
    });
  } else {
    reqRecord.status = 'failed';
    reqRecord.providerStatus = 'failed';
    reqRecord.failureReason = `Reconciled as not processed: ${note}`;
    reqRecord.reconciliationNote = note;
    reqRecord.reconciledById = admin.id;
    reqRecord.reconciledByLabel = admin.fullName;
    reqRecord.reconciledAtIso = nowIso;
    reqRecord.updatedAtIso = nowIso;
    reqRecord.statusHistory = [
      ...(reqRecord.statusHistory || []),
      { status: 'failed', atIso: nowIso, note: `Reconciled as failed/not executed: ${note}`, actorId: admin.id },
    ];
  }

  tx.reconciliationStatus = computeReconciliationStatus(tx);
  tx.updatedAtIso = nowIso;
  markPaymentDirty(tx);
  logAudit({
    actorId: admin.id,
    actorLabel: admin.fullName,
    actorRole: 'admin',
    action: 'payment_refund_reconciled',
    targetSummary: `${tx.orderId} refund ${reqRecord.id} reconciled as ${input.outcome} · ${note}`,
    outcome: 'success',
  });
  await flushOperationalStateAsync();
  return {
    ok: true as const,
    refundRequest: reqRecord,
    transaction: tx,
  };
}
