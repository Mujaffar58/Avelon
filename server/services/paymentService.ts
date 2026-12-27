import crypto from 'crypto';
import { getPersistenceBackendMode, getRazorpayConfig } from '../config/env.js';
import { canAccessPayment } from '../middleware/authorization.js';
import { resolveServiceFee } from '../repositories/catalogueRepo.js';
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
import type { PaymentTransaction, ServerApplication, ServerUser } from '../types/index.js';
import { verifyHmacSha256 } from '../utils/crypto.js';
import { displayDate, shortTimestamp } from '../utils/formatting.js';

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

  const fee = resolveServiceFee(input.serviceId, input.serviceOption);
  if (!fee) {
    return {
      ok: false as const,
      status: 400,
      error: 'Selected service or option is not valid in the active catalogue.',
    };
  }
  if (fee.totalAmount <= 0) {
    return {
      ok: false as const,
      status: 400,
      error: 'No online payment is required for a ₹0 assistance request.',
    };
  }

  // Optional application ownership & duplicate-payment guard
  if (input.applicationId) {
    const app = applicationsStore.get(input.applicationId);
    if (!app) {
      return { ok: false as const, status: 404, error: 'Application not found.' };
    }
    if (app.ownerId !== caller.id && caller.role !== 'admin') {
      return {
        ok: false as const,
        status: 403,
        error: 'Not authorized to pay for this application.',
      };
    }
    if (app.paymentStatus === 'verified' || app.paymentStatus === 'successful') {
      return {
        ok: false as const,
        status: 409,
        error: 'This application has already been paid and verified.',
      };
    }
  }

  const amountPaise = fee.totalAmount * 100;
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
          serviceId: fee.serviceId,
          optionId: fee.optionId,
          applicationId: input.applicationId || '',
        },
      }),
    });

    const orderData = (await rzpRes.json().catch(() => ({}))) as {
      id?: string;
      error?: { description?: string };
    };
    if (!rzpRes.ok || !orderData.id) {
      return {
        ok: false as const,
        status: 502,
        error: orderData.error?.description || 'Razorpay order creation failed.',
      };
    }

    const nowIso = new Date().toISOString();
    const tx: PaymentTransaction = {
      id: `TXN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      orderId: orderData.id,
      applicationId: input.applicationId,
      ownerId: caller.id,
      serviceId: fee.serviceId,
      serviceOptionId: fee.optionId,
      serviceTitle: fee.title,
      expectedAmountPaise: amountPaise,
      currency: 'INR',
      mode: rzp.mode,
      status: 'initiated',
      receipt,
      govtFee: fee.govtFee,
      serviceFee: fee.serviceFee,
      gstAmount: fee.gstAmount,
      totalAmount: fee.totalAmount,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    paymentTransactionsStore.set(orderData.id, tx);
    markPaymentDirty(tx);

    logAudit({
      actorId: caller.id,
      actorLabel: 'Payment Gateway',
      actorRole: caller.role,
      action: 'razorpay_order_created',
      targetSummary: `${orderData.id} (${fee.title} · ₹${fee.totalAmount} · ${rzp.mode})`,
      outcome: 'success',
    });
    await flushOperationalStateAsync();

    return {
      ok: true as const,
      data: {
        orderId: orderData.id,
        transactionId: tx.id,
        amountPaise,
        currency: 'INR',
        mode: rzp.mode,
        keyId: rzp.keyId,
        serviceTitle: fee.title,
        breakdown: {
          govtFee: fee.govtFee,
          serviceFee: fee.serviceFee,
          gstAmount: fee.gstAmount,
          totalAmount: fee.totalAmount,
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
  if (!orderId || !paymentId || !signature) {
    return { ok: false as const, status: 400, error: 'Missing Razorpay verification fields.' };
  }

  const tx = paymentTransactionsStore.get(orderId);
  if (!tx) {
    return {
      ok: false as const,
      status: 400,
      error: 'Payment order is missing, expired, or was not created through this server.',
    };
  }
  if (!canAccessPayment(caller, tx)) {
    return {
      ok: false as const,
      status: 403,
      error: 'This payment order belongs to a different account.',
    };
  }
  if (input.applicationId && tx.applicationId && input.applicationId !== tx.applicationId) {
    return {
      ok: false as const,
      status: 400,
      error: 'Payment order is bound to a different application.',
    };
  }
  if (tx.status === 'successful' || tx.status === 'verified') {
    return {
      ok: true as const,
      data: {
        verified: true,
        orderId,
        paymentId: tx.paymentId || paymentId,
        transactionId: tx.id,
        duplicate: true,
      },
    };
  }

  const validSig = verifyHmacSha256(`${orderId}|${paymentId}`, rzp.keySecret, signature);
  if (!validSig) {
    tx.status = 'failed';
    tx.failureReason = 'Invalid payment signature';
    tx.updatedAtIso = new Date().toISOString();
    markPaymentDirty(tx);
    if (getPersistenceBackendMode() === 'local_journal') {
      flushOperationalState();
    }
    logAudit({
      actorId: caller.id,
      actorLabel: 'Payment Verification',
      actorRole: caller.role,
      action: 'payment_failed',
      targetSummary: `${orderId} rejected (invalid signature)`,
      outcome: 'blocked',
    });
    return {
      ok: false as const,
      status: 400,
      error: 'Payment signature verification failed.',
    };
  }

  const appId = tx.applicationId || input.applicationId || '';
  if (appId) {
    const appRecord = applicationsStore.get(appId);
    if (!appRecord) {
      return { ok: false as const, status: 404, error: 'Application not found for payment verification.' };
    }
    if (caller.id !== appRecord.ownerId && caller.role !== 'admin') {
      return { ok: false as const, status: 403, error: 'Not authorized to verify payment for this application.' };
    }
    if (tx.expectedAmountPaise !== appRecord.totalAmount * 100) {
      return { ok: false as const, status: 400, error: 'Payment amount does not match this application fee.' };
    }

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
  const paymentId = typeof entity?.id === 'string' ? entity.id : '';
  const orderId = typeof entity?.order_id === 'string' ? entity.order_id : '';
  const amountPaise = Number(entity?.amount || 0);
  const idempotencyKey = `${event}:${paymentId}`;

  if (!paymentId) {
    return { ok: false as const, status: 400, error: 'Webhook payload missing payment id.' };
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
    // Reject missing or mismatched amount webhooks when bound to a server order
    if (tx && (!Number.isFinite(amountPaise) || amountPaise !== tx.expectedAmountPaise)) {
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
    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);
    if (tx) {
      tx.paymentId = paymentId;
      tx.status = 'successful';
      tx.verifiedAtIso = new Date().toISOString();
      tx.updatedAtIso = tx.verifiedAtIso;
      markPaymentDirty(tx);
    }
    if (orderId && tx) {
      for (const app of applicationsStore.values()) {
        if (app.razorpayOrderId === orderId || (tx.applicationId && app.id === tx.applicationId)) {
          markApplicationPaymentVerified(app, tx, orderId, paymentId, 'Razorpay Webhook');
          break;
        }
      }
    }
  } else if (event === 'payment.failed') {
    processedWebhookPayments.add(idempotencyKey);
    markWebhookProcessedDirty(idempotencyKey);
    if (tx && tx.status !== 'successful') {
      tx.status = 'failed';
      tx.failureReason = String(entity?.error_description || 'Payment failed');
      tx.updatedAtIso = new Date().toISOString();
      markPaymentDirty(tx);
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
