import type { Response } from 'express';
import { flushOperationalStateAsync } from '../repositories/store.js';
import {
  createRazorpayOrder,
  getPublicPaymentConfig,
  getVerifiedReceipt,
  processRazorpayWebhook,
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
  } else if (!result.ok && result.status !== 409 && result.status !== 403) {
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
  await flushOperationalStateAsync();
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ received: true, duplicate: result.duplicate });
}

export function handlePaymentReceipt(req: AuthedRequest, res: Response) {
  const result = getVerifiedReceipt(req.user!, String(req.params.orderId || ''));
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ receipt: result.receipt });
}
