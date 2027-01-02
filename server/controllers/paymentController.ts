import type { Response } from 'express';
import { flushOperationalStateAsync } from '../repositories/store.js';
import {
  createRazorpayOrder,
  getPublicPaymentConfig,
  getVerifiedReceipt,
  initiateAdminRazorpayRefund,
  listAdminPaymentLedger,
  processRazorpayWebhook,
  reconcileAdminRefundRequest,
  verifyRazorpayPayment,
} from '../services/paymentService.js';
import type { AuthedRequest } from '../types/index.js';

export function handlePaymentConfig(_req: AuthedRequest, res: Response) {
  return res.json(getPublicPaymentConfig());
}

export async function handleCreateOrder(req: AuthedRequest, res: Response) {
  const result = await createRazorpayOrder(req.user!, {
    serviceId: typeof req.body?.serviceId === 'string' ? req.body.serviceId : '',
    serviceOption: typeof req.body?.serviceOption === 'string' ? req.body.serviceOption : undefined,
    applicationId: typeof req.body?.applicationId === 'string' ? req.body.applicationId : undefined,
    requestMode: req.body?.requestMode,
  });
  if (!result.ok) {
    return res.status(result.status).json({
      error: result.error,
      ...(result.configured === false ? { configured: false } : {}),
      ...(result.existingOrderId ? { existingOrderId: result.existingOrderId } : {}),
    });
  }
  return res.status(201).json(result.data);
}

export async function handleVerifyPayment(req: AuthedRequest, res: Response) {
  const result = verifyRazorpayPayment(req.user!, {
    razorpay_order_id: String(req.body?.razorpay_order_id || ''),
    razorpay_payment_id: String(req.body?.razorpay_payment_id || ''),
    razorpay_signature: String(req.body?.razorpay_signature || ''),
    applicationId: typeof req.body?.applicationId === 'string' ? req.body.applicationId : undefined,
  });
  if (result.ok && !result.data.duplicate) {
    await flushOperationalStateAsync();
  }
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json(result.data);
}

export async function handlePaymentWebhook(req: AuthedRequest, res: Response) {
  const sig = String(req.headers['x-razorpay-signature'] || '');
  const result = processRazorpayWebhook(
    req.rawBody,
    sig,
    (req.body || {}) as Record<string, unknown>
  );
  if (result.ok && !result.duplicate && !('ignored' in result && result.ignored)) {
    await flushOperationalStateAsync();
  }
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ received: true, duplicate: result.duplicate });
}

export function handlePaymentReceipt(req: AuthedRequest, res: Response) {
  const result = getVerifiedReceipt(req.user!, String(req.params.orderId || ''));
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ receipt: result.receipt });
}

export function handleAdminListPayments(req: AuthedRequest, res: Response) {
  const rawLimit = Number(req.query.limit ?? 50);
  const rawOffset = Number(req.query.offset ?? 0);
  const rawMin = req.query.minAmount !== undefined && req.query.minAmount !== '' ? Number(req.query.minAmount) : undefined;
  const rawMax = req.query.maxAmount !== undefined && req.query.maxAmount !== '' ? Number(req.query.maxAmount) : undefined;
  const result = listAdminPaymentLedger({
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    paymentStatus:
      typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus : undefined,
    refundStatus:
      typeof req.query.refundStatus === 'string' ? req.query.refundStatus : undefined,
    dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
    dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
    minAmount: rawMin !== undefined && Number.isFinite(rawMin) ? rawMin : undefined,
    maxAmount: rawMax !== undefined && Number.isFinite(rawMax) ? rawMax : undefined,
    limit: Number.isFinite(rawLimit) ? rawLimit : 50,
    offset: Number.isFinite(rawOffset) ? rawOffset : 0,
  });
  return res.json(result);
}

export async function handleAdminInitiateRefund(req: AuthedRequest, res: Response) {
  const result = await initiateAdminRazorpayRefund(
    req.user!,
    String(req.params.orderId || ''),
    {
      amountPaise:
        typeof req.body?.amountPaise === 'number' ? req.body.amountPaise : undefined,
      amountInr:
        typeof req.body?.amountInr === 'number' ? req.body.amountInr : undefined,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      idempotencyKey:
        typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined,
    }
  );
  if (!result.ok) {
    return res.status(result.status).json({
      error: result.error,
      ...('code' in result && result.code ? { code: result.code } : {}),
      ...('refundRequest' in result && result.refundRequest
        ? { refundRequest: result.refundRequest }
        : {}),
    });
  }
  return res.status(result.duplicate ? 200 : 201).json({
    duplicate: result.duplicate,
    refundRequest: result.refundRequest,
    transaction: {
      orderId: result.transaction.orderId,
      paymentId: result.transaction.paymentId,
      status: result.transaction.status,
      refundState: result.transaction.refundState,
      reconciliationStatus: result.transaction.reconciliationStatus,
      refundedTotalPaise: result.transaction.refundedTotalPaise ?? 0,
      expectedAmountPaise: result.transaction.expectedAmountPaise,
    },
  });
}

export async function handleAdminReconcileRefund(req: AuthedRequest, res: Response) {
  const outcomeRaw = typeof req.body?.outcome === 'string' ? req.body.outcome.trim().toLowerCase() : '';
  if (outcomeRaw !== 'processed' && outcomeRaw !== 'failed') {
    return res.status(400).json({ error: 'Reconciliation outcome must be "processed" or "failed".' });
  }
  const result = await reconcileAdminRefundRequest(
    req.user!,
    String(req.params.orderId || ''),
    String(req.params.requestId || ''),
    {
      outcome: outcomeRaw,
      providerRefundId:
        typeof req.body?.providerRefundId === 'string' ? req.body.providerRefundId : undefined,
      note: typeof req.body?.note === 'string' ? req.body.note : '',
    }
  );
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  return res.json({
    refundRequest: result.refundRequest,
    transaction: {
      orderId: result.transaction.orderId,
      paymentId: result.transaction.paymentId,
      status: result.transaction.status,
      refundState: result.transaction.refundState,
      reconciliationStatus: result.transaction.reconciliationStatus,
      refundedTotalPaise: result.transaction.refundedTotalPaise ?? 0,
      expectedAmountPaise: result.transaction.expectedAmountPaise,
    },
  });
}
