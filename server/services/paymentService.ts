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
  flushOperationalState,
  flushOperationalStateAsync,
  logAudit,
  markApplicationDirty,
  markPaymentDirty,
  markWebhookProcessedDirty,
  paymentTransactionsStore,
  processedWebhookPayments,
  pushNotification,
} from '../repositories/store.js';
import type {
  PaymentTransaction,
  RequestMode,
  ServerApplication,
  ServerUser,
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

function isPaymentIdBoundToOtherOrder(paymentId: string, expectedOrderId: string): boolean {
  if (!paymentId) return false;
  for (const [ordId, existingTx] of paymentTransactionsStore.entries()) {
    if (ordId !== expectedOrderId && existingTx.paymentId === paymentId) {
      return true;
    }
  }
  return false;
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
  if (!rawBody || !verifyHmacSha256(rawBody, webhookSecret, signatureHex)) {
    logAudit({
      actorId: 'webhook',
      actorLabel: 'Razorpay Webhook',
      actorRole: 'system',
      action: 'webhook_rejected',
      targetSummary: 'Rejected webhook with invalid HMAC signature',
      outcome: 'blocked',
    });
    return { ok: false as const, status: 401, error: 'Invalid webhook signature.' };
  }

  const event = typeof body?.event === 'string' ? body.event : '';
  const payload = body?.payload as { payment?: { entity?: Record<string, unknown> } } | undefined;
  const entity = payload?.payment?.entity;
  const paymentId = typeof entity?.id === 'string' ? entity.id.trim() : '';
  const orderId = typeof entity?.order_id === 'string' ? entity.order_id.trim() : '';
  const amountPaise = Number(entity?.amount || 0);
  const rawCurrency = entity?.currency;
  const idempotencyKey = `${event}:${paymentId}`;

  if (!paymentId) {
    return { ok: false as const, status: 400, error: 'Webhook payload missing payment id.' };
  }

  // Prevent cross-order paymentId reuse even on duplicate replay checks
  if (orderId && isPaymentIdBoundToOtherOrder(paymentId, orderId)) {
    logAudit({
      actorId: 'webhook',
      actorLabel: 'Razorpay Webhook',
      actorRole: 'system',
      action: 'payment_conflict',
      targetSummary: `Webhook payment ${paymentId} already bound to another order`,
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 409,
      error: 'Webhook payment ID is already bound to another transaction.',
    };
  }

  if (processedWebhookPayments.has(idempotencyKey)) {
    logAudit({
      actorId: 'webhook',
      actorLabel: 'Razorpay Webhook',
      actorRole: 'system',
      action: 'webhook_duplicate',
      targetSummary: `Ignored duplicate webhook ${event}`,
      outcome: 'warning',
    });
    return { ok: true as const, duplicate: true };
  }

  const tx = orderId ? paymentTransactionsStore.get(orderId) : undefined;
  if (event === 'payment.captured' || event === 'order.paid') {
    if (!orderId || !tx) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'webhook_rejected',
        targetSummary: `Rejected ${event} for untracked order ${orderId || 'missing'}`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 400,
        error: 'Webhook references an unknown or untracked payment order.',
      };
    }

    // Finding 5.2-A: Require explicit, exact INR currency matching the stored transaction.
    // Never infer currency from defaults, application records, or client requests.
    const currencyCheck = validateWebhookCurrency(rawCurrency, tx.currency);
    if (!currencyCheck.ok) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'webhook_rejected',
        targetSummary: `${orderId} invalid currency (${describeCurrencyForAudit(rawCurrency)} vs ${tx.currency})`,
        outcome: 'blocked',
      });
      return { ok: false as const, status: 400, error: currencyCheck.error };
    }

    if (!Number.isInteger(amountPaise) || amountPaise !== tx.expectedAmountPaise) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'payment_failed',
        targetSummary: `${orderId} amount mismatch (${amountPaise} vs ${tx.expectedAmountPaise})`,
        outcome: 'blocked',
      });
      return { ok: false as const, status: 400, error: 'Webhook payment amount mismatch.' };
    }

    if (
      (tx.status === 'successful' || tx.status === 'verified') &&
      tx.paymentId &&
      tx.paymentId !== paymentId
    ) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'payment_conflict',
        targetSummary: `${orderId} already verified with different payment ID`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 409,
        error: 'Payment order is already verified with a different payment ID.',
      };
    }

    let boundApp: ServerApplication | undefined;
    if (tx.applicationId) {
      boundApp = applicationsStore.get(tx.applicationId);
      if (!boundApp) {
        logAudit({
          actorId: 'webhook',
          actorLabel: 'Razorpay Webhook',
          actorRole: 'system',
          action: 'webhook_rejected',
          targetSummary: `${orderId} bound application ${tx.applicationId} missing`,
          outcome: 'blocked',
        });
        return { ok: false as const, status: 404, error: 'Bound application not found.' };
      }
      const binding = validateTxApplicationBinding(tx, boundApp, orderId);
      if (!binding.ok) {
        logAudit({
          actorId: 'webhook',
          actorLabel: 'Razorpay Webhook',
          actorRole: 'system',
          action: binding.conflict ? 'payment_conflict' : 'webhook_rejected',
          targetSummary: `${orderId} / ${boundApp.id}: ${binding.error}`,
          outcome: 'blocked',
        });
        return { ok: false as const, status: binding.status, error: binding.error };
      }
    }

    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);

    const nowIso = new Date().toISOString();
    tx.paymentId = paymentId;
    tx.status = 'successful';
    tx.verifiedAtIso = tx.verifiedAtIso || nowIso;
    tx.updatedAtIso = nowIso;
    markPaymentDirty(tx);

    if (boundApp) {
      markApplicationPaymentVerified(boundApp, tx, orderId, paymentId, 'Razorpay Webhook');
    }
  } else if (event === 'payment.failed') {
    if (!orderId || !tx) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'webhook_rejected',
        targetSummary: `Rejected payment.failed for untracked order ${orderId || 'missing'}`,
        outcome: 'blocked',
      });
      return {
        ok: false as const,
        status: 400,
        error: 'Webhook references an unknown or untracked payment order.',
      };
    }
    const currencyCheck = validateWebhookCurrency(rawCurrency, tx.currency);
    if (!currencyCheck.ok) {
      logAudit({
        actorId: 'webhook',
        actorLabel: 'Razorpay Webhook',
        actorRole: 'system',
        action: 'webhook_rejected',
        targetSummary: `${orderId} payment.failed invalid currency (${describeCurrencyForAudit(rawCurrency)} vs ${tx.currency})`,
        outcome: 'blocked',
      });
      return { ok: false as const, status: 400, error: currencyCheck.error };
    }
    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);
    if (tx.status !== 'successful' && tx.status !== 'verified') {
      tx.status = 'failed';
      tx.failureReason = String(entity?.error_description || 'Payment failed').slice(0, 240);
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
    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);
    if (tx) {
      tx.status = 'refund_completed';
      tx.updatedAtIso = new Date().toISOString();
      markPaymentDirty(tx);
    }
  } else {
    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);
  }

  if (getPersistenceBackendMode() === 'local_journal') {
    flushOperationalState();
  }
  logAudit({
    actorId: 'webhook',
    actorLabel: 'Razorpay Webhook',
    actorRole: 'system',
    action: 'webhook_received',
    targetSummary: `Processed ${event} for ${orderId || 'unknown-order'}`,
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
