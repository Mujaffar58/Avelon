/**
 * AVELON — Stage 5.2.1 Webhook Integrity Hardening Test Suite
 *
 * Covers every mandatory case for:
 * - 5.2.1-A: Validate strictly BEFORE duplicate/idempotency acknowledgement
 *            (valid first event, exact valid duplicate, zero dup notifications/mutations,
 *             already-processed event with missing currency, incorrect currency, wrong amount,
 *             mismatched order binding, mismatched payment binding, invalid signature,
 *             order.paid cross-validation, malformed/unsupported event handling)
 * - 5.2.1-B: Refund webhook integrity (refund.processed)
 *            (valid full INR refund, valid partial refund preserving verified payment status,
 *             multiple partial refunds within captured amount, cumulative refund exceeding
 *             captured amount, single refund > captured amount, missing currency, wrong currency,
 *             missing payment binding, incorrect order binding, unknown transaction, invalid amounts,
 *             exact duplicate refund, mutated refund replay, cross-transaction refund replay,
 *             refund on uncaptured/pending tx, refund against unrelated application)
 * - 5.2.1-C: Payment failure webhook amount validation (payment.failed)
 *            (valid authenticated INR failure with matching amount, missing currency, wrong currency,
 *             missing amount, malformed/string/float/zero/negative amount, amount mismatch,
 *             incorrect order binding, incorrect payment binding, cross-order failed payment replay,
 *             failure on already captured tx, invalid signature, duplicate failure replay,
 *             invalid duplicate failure rejected)
 *
 * Runs against an isolated temporary directory (never mutates .avelon-data/).
 * Uses synthetic test credentials only — zero real PII or live Razorpay keys.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage5-2-1-'));
process.env.AVELON_STATE_PATH = path.join(tmpDir, 'state.json');
process.env.AVELON_PERSISTENCE_MODE = 'local_journal';
process.env.RAZORPAY_KEY_ID = 'rzp_test_stage521_mock';
process.env.RAZORPAY_KEY_SECRET = 'sec_stage521_test_secret_98765';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_stage521_test_secret_54321';
process.env.AVELON_ADMIN_SETUP_CODE = 'SETUP521TEST';

const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;

import express from 'express';
import { apiRouter } from '../routes/index.js';
import { getActiveCatalogue } from '../repositories/catalogueRepo.js';
import { processRazorpayWebhook } from '../services/paymentService.js';
import {
  applicationsStore,
  auditLogStore,
  notificationsStore,
  paymentTransactionsStore,
  processedWebhookPayments,
} from '../repositories/store.js';

type ApiRes = { status: number; json: Record<string, any>; text: string };

async function apiFetch(
  baseUrl: string,
  urlPath: string,
  opts: {
    method?: string;
    token?: string;
    body?: Record<string, unknown>;
    rawBody?: string;
    headers?: Record<string, string>;
  } = {}
): Promise<ApiRes> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.headers || {}),
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const payload = opts.rawBody ?? (opts.body ? JSON.stringify(opts.body) : undefined);

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: opts.method || 'GET',
    headers,
    body: payload,
  });
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

function buildApp() {
  const app = express();
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  app.use('/api', apiRouter);
  return app;
}

function signWebhook(rawBody: string): string {
  return crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
}

function assertAuditsClean(beforeLen: number) {
  const created = auditLogStore.slice(0, auditLogStore.length - beforeLen);
  for (const evt of created) {
    assert.ok(!evt.targetSummary.includes(WEBHOOK_SECRET), 'Audit leaked webhook secret');
    assert.ok(!evt.targetSummary.includes(KEY_SECRET), 'Audit leaked key secret');
  }
  return created;
}

function snapshotTxAndApp(orderId: string, appId: string) {
  return {
    tx: structuredClone(paymentTransactionsStore.get(orderId)!),
    app: structuredClone(applicationsStore.get(appId)!),
    notifCount: notificationsStore.length,
  };
}

function assertUnchanged(
  label: string,
  orderId: string,
  appId: string,
  before: ReturnType<typeof snapshotTxAndApp>
) {
  const afterTx = paymentTransactionsStore.get(orderId)!;
  const afterApp = applicationsStore.get(appId)!;
  assert.deepEqual(afterTx, before.tx, `${label}: transaction mutated unexpectedly`);
  assert.deepEqual(afterApp, before.app, `${label}: application mutated unexpectedly`);
  assert.equal(notificationsStore.length, before.notifCount, `${label}: notification count changed`);
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

async function main() {
  const server = http.createServer(buildApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Intercept Razorpay order creation HTTP calls with deterministic synthetic responses
  const origFetch = globalThis.fetch;
  let seq = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url === 'https://api.razorpay.com/v1/orders') {
      seq += 1;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(
        JSON.stringify({
          id: `order_s521_mock_${seq}`,
          amount: body.amount,
          currency: body.currency ?? 'INR',
          receipt: body.receipt,
          status: 'created',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return origFetch(input, init);
  }) as typeof fetch;

  try {
    const reg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Stage521 Customer',
        email: 'stage521@example.test',
        phone: '9876543211',
        password: 'TestPassword@521',
        consentAccepted: true,
      },
    });
    assert.equal(reg.status, 201, reg.text);
    const token = reg.json.token as string;

    const cat = getActiveCatalogue();
    const panSvc = cat.services.find((s) => s.id === 'pan-card')!;
    const panOpt = panSvc.options.find((o) => o.active !== false)!;

    const createAppAndOrder = async (ownerToken = token, email = 'stage521@example.test') => {
      const appRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: ownerToken,
        body: {
          serviceId: panSvc.id,
          serviceOption: panOpt.id,
          requestMode: 'pay_now',
          applicantName: 'Stage521 Applicant',
          phone: '9876543211',
          email,
          consentAccepted: true,
        },
      });
      assert.equal(appRes.status, 201, appRes.text);
      const app = appRes.json.application;

      const orderRes = await apiFetch(baseUrl, '/api/payments/create-order', {
        method: 'POST',
        token: ownerToken,
        body: {
          serviceId: app.serviceId,
          serviceOption: app.serviceOption,
          applicationId: app.id,
          requestMode: 'pay_now',
        },
      });
      assert.equal(orderRes.status, 201, orderRes.text);
      return { app, order: orderRes.json as { orderId: string; amountPaise: number } };
    };

    const sendRawWebhook = async (
      payloadObj: Record<string, unknown>,
      overrideSig?: string
    ) => {
      const rawBody = JSON.stringify(payloadObj);
      const sig = overrideSig ?? signWebhook(rawBody);
      return apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody,
        headers: { 'X-Razorpay-Signature': sig },
      });
    };

    const invokeWebhookService = (
      payloadObj: Record<string, unknown>,
      overrideSig?: string
    ): ApiRes => {
      const rawBody = JSON.stringify(payloadObj);
      const sig = overrideSig ?? signWebhook(rawBody);
      const res = processRazorpayWebhook(Buffer.from(rawBody), sig, payloadObj);
      if (!res.ok) {
        return { status: res.status, json: { error: res.error }, text: res.error };
      }
      return {
        status: 200,
        json: { received: true, duplicate: res.duplicate },
        text: JSON.stringify({ received: true, duplicate: res.duplicate }),
      };
    };

    const captureOrder = async (orderId: string, paymentId: string, amount: number) => {
      const res = await sendRawWebhook({
        event: 'payment.captured',
        payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, currency: 'INR' } } },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.duplicate, false);
      return res;
    };

    // =========================================================================
    // BASELINE
    // =========================================================================
    await test('Baseline: Catalogue unchanged (31 categories, 31 services, 157 active options)', () => {
      assert.equal(cat.categories.length, 31);
      assert.equal(cat.services.length, 31);
      const activeOptions = cat.services.reduce(
        (sum, s) => sum + s.options.filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeOptions, 157);
    });

    // =========================================================================
    // 5.2.1-A: VALIDATE STRICTLY BEFORE DUPLICATE ACKNOWLEDGEMENT
    // =========================================================================
    await test('5.2.1-A.1: First valid webhook processes once; exact duplicate is acked without extra mutations or notifications', async () => {
      const { app, order } = await createAppAndOrder();
      const payId = 'pay_s521_dup_ok_1';
      const notifBefore = notificationsStore.length;

      const first = await sendRawWebhook({
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(first.status, 200, first.text);
      assert.equal(first.json.received, true);
      assert.equal(first.json.duplicate, false);
      assert.equal(notificationsStore.length, notifBefore + 1);

      const snap = snapshotTxAndApp(order.orderId, app.id);
      const auditBefore = auditLogStore.length;

      const dup = await sendRawWebhook({
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(dup.status, 200, dup.text);
      assert.equal(dup.json.received, true);
      assert.equal(dup.json.duplicate, true);
      assertUnchanged('exact valid duplicate', order.orderId, app.id, snap);

      const audits = assertAuditsClean(auditBefore);
      assert.ok(audits.some((a) => a.action === 'webhook_duplicate'));
    });

    await test('5.2.1-A.2: Already-processed webhook rejects missing currency, wrong currency, wrong amount, mismatched order binding, mismatched payment binding, and invalid signature', async () => {
      const { app: app1, order: order1 } = await createAppAndOrder();
      const { app: app2, order: order2 } = await createAppAndOrder();
      const payId1 = 'pay_s521_duprej_1';
      const payId2 = 'pay_s521_duprej_2';

      await captureOrder(order1.orderId, payId1, order1.amountPaise);
      await captureOrder(order2.orderId, payId2, order2.amountPaise);

      const snap1 = snapshotTxAndApp(order1.orderId, app1.id);
      const snap2 = snapshotTxAndApp(order2.orderId, app2.id);

      const cases: Array<{ label: string; body: Record<string, unknown>; expectedStatus: number; sig?: string }> = [
        {
          label: 'duplicate missing currency',
          expectedStatus: 400,
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: payId1, order_id: order1.orderId, amount: order1.amountPaise } } },
          },
        },
        {
          label: 'duplicate incorrect currency (USD)',
          expectedStatus: 400,
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: payId1, order_id: order1.orderId, amount: order1.amountPaise, currency: 'USD' } } },
          },
        },
        {
          label: 'duplicate wrong amount',
          expectedStatus: 400,
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: payId1, order_id: order1.orderId, amount: 100, currency: 'INR' } } },
          },
        },
        {
          label: 'duplicate mismatched order binding (pay1 on order2)',
          expectedStatus: 409,
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: payId1, order_id: order2.orderId, amount: order2.amountPaise, currency: 'INR' } } },
          },
        },
        {
          label: 'duplicate mismatched payment binding (pay_other on order1)',
          expectedStatus: 409,
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: 'pay_s521_unmatched', order_id: order1.orderId, amount: order1.amountPaise, currency: 'INR' } } },
          },
        },
        {
          label: 'duplicate missing order_id',
          expectedStatus: 400,
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: payId1, amount: order1.amountPaise, currency: 'INR' } } },
          },
        },
        {
          label: 'duplicate invalid HMAC signature',
          expectedStatus: 401,
          sig: 'bad0deadbeef',
          body: {
            event: 'payment.captured',
            payload: { payment: { entity: { id: payId1, order_id: order1.orderId, amount: order1.amountPaise, currency: 'INR' } } },
          },
        },
      ];

      for (const tc of cases) {
        const auditBefore = auditLogStore.length;
        const res = await sendRawWebhook(tc.body, tc.sig);
        assert.equal(res.status, tc.expectedStatus, `${tc.label}: expected ${tc.expectedStatus}, got ${res.status} (${res.text})`);
        assert.notEqual(res.json.duplicate, true, `${tc.label}: must not ack as duplicate`);
        assertUnchanged(tc.label, order1.orderId, app1.id, snap1);
        assertUnchanged(tc.label, order2.orderId, app2.id, snap2);
        const audits = assertAuditsClean(auditBefore);
        assert.ok(!audits.some((a) => a.action === 'webhook_duplicate'), `${tc.label}: must not log webhook_duplicate`);
        assert.ok(audits.some((a) => a.outcome === 'blocked'), `${tc.label}: expected blocked audit`);
      }
    });

    await test('5.2.1-A.3: Malformed event type rejected (400) and unsupported well-formed event ignored without polluting idempotency', async () => {
      const badEvt = await sendRawWebhook({ event: 'bad event!', payload: {} });
      assert.equal(badEvt.status, 400);

      const missingPayload = await sendRawWebhook({ event: 'payment.captured' });
      assert.equal(missingPayload.status, 400);

      const unsupported = await sendRawWebhook({
        event: 'payment.authorized',
        payload: { payment: { entity: { id: 'pay_s521_unsup_1' } } },
      });
      assert.equal(unsupported.status, 200);
      assert.equal(processedWebhookPayments.has('payment.authorized:pay_s521_unsup_1'), false);
    });

    await test('5.2.1-A.4: order.paid cross-validates optional payload.order.entity id, currency, and amount', async () => {
      const { app, order } = await createAppAndOrder();
      const snap = snapshotTxAndApp(order.orderId, app.id);

      const badOrderId = await sendRawWebhook({
        event: 'order.paid',
        payload: {
          payment: { entity: { id: 'pay_s521_op_1', order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
          order: { entity: { id: 'order_other_mismatch', amount: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(badOrderId.status, 409);
      assertUnchanged('order.paid order id mismatch', order.orderId, app.id, snap);

      const badOrderCurr = await sendRawWebhook({
        event: 'order.paid',
        payload: {
          payment: { entity: { id: 'pay_s521_op_1', order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
          order: { entity: { id: order.orderId, amount: order.amountPaise, currency: 'USD' } },
        },
      });
      assert.equal(badOrderCurr.status, 400);
      assertUnchanged('order.paid order currency mismatch', order.orderId, app.id, snap);

      const ok = await sendRawWebhook({
        event: 'order.paid',
        payload: {
          payment: { entity: { id: 'pay_s521_op_1', order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
          order: { entity: { id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(ok.status, 200);
      assert.equal(paymentTransactionsStore.get(order.orderId)!.status, 'successful');
    });

    // =========================================================================
    // 5.2.1-B: REFUND WEBHOOK INTEGRITY (refund.processed)
    // =========================================================================
    await test('5.2.1-B.1: Valid full INR refund marks tx refund_completed, tracks refundEvents, and deduplicates exact replay', async () => {
      const { app, order } = await createAppAndOrder();
      const payId = 'pay_s521_ref_full';
      await captureOrder(order.orderId, payId, order.amountPaise);
      const beforeApp = structuredClone(applicationsStore.get(app.id)!);

      const payload = {
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_s521_full_1',
              amount: order.amountPaise,
              currency: 'INR',
              payment_id: payId,
              status: 'processed',
            },
          },
          payment: {
            entity: {
              id: payId,
              order_id: order.orderId,
              amount: order.amountPaise,
              amount_refunded: order.amountPaise,
              currency: 'INR',
            },
          },
        },
      };
      const res = await sendRawWebhook(payload);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.duplicate, false);

      const tx = paymentTransactionsStore.get(order.orderId)!;
      assert.equal(tx.status, 'refund_completed');
      assert.equal(tx.refundState, 'full_refunded');
      assert.equal(tx.refundedTotalPaise, order.amountPaise);
      assert.equal(tx.refundEvents?.length, 1);
      assert.equal(tx.refundEvents?.[0].kind, 'full');
      const afterApp = applicationsStore.get(app.id)!;
      assert.equal(afterApp.paymentStatus, 'refund_completed', 'Stage 6.3 FIN-01: full refund reconciles linked app paymentStatus');
      assert.equal(afterApp.status, beforeApp.status, 'Workflow status preserved on refund webhook');
      assert.deepEqual(afterApp.serviceConfigSnapshot, beforeApp.serviceConfigSnapshot, 'Historical pricing snapshot preserved');
      assert.equal(afterApp.totalAmount, beforeApp.totalAmount);
      assert.deepEqual(afterApp.documents, beforeApp.documents);

      // Exact duplicate refund event -> 200 duplicate:true without double counting
      const snap = snapshotTxAndApp(order.orderId, app.id);
      const dup = await sendRawWebhook(payload);
      assert.equal(dup.status, 200);
      assert.equal(dup.json.duplicate, true);
      assertUnchanged('exact duplicate refund', order.orderId, app.id, snap);

      // Mutated replay of same refundId with different amount -> 409
      const mutated = await sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_s521_full_1',
              amount: 100,
              currency: 'INR',
              payment_id: payId,
              status: 'processed',
            },
          },
          payment: {
            entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, currency: 'INR' },
          },
        },
      });
      assert.equal(mutated.status, 409);
      assertUnchanged('mutated refund replay', order.orderId, app.id, snap);
    });

    await test('5.2.1-B.2: Partial refunds preserve verified payment status, accumulate safely, and reject cumulative overflow', async () => {
      const { app, order } = await createAppAndOrder();
      const payId = 'pay_s521_ref_part';
      await captureOrder(order.orderId, payId, order.amountPaise);

      const part1 = 5000;
      const overflowAttempt = order.amountPaise - part1 + 100;
      const part2 = order.amountPaise - part1;

      // Partial refund 1 -> tx remains 'successful' with explicit partial_pending_reconciliation state
      const r1 = await sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s521_p1', amount: part1, currency: 'INR', payment_id: payId, status: 'processed' } },
          payment: { entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, amount_refunded: part1, currency: 'INR' } },
        },
      });
      assert.equal(r1.status, 200, r1.text);
      let tx = paymentTransactionsStore.get(order.orderId)!;
      assert.equal(tx.status, 'successful', 'Partial refund must NOT force refund_completed');
      assert.equal(tx.refundState, 'partial_pending_reconciliation');
      assert.equal(tx.refundedTotalPaise, part1);
      assert.equal(tx.refundEvents?.length, 1);
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'verified');

      // Cumulative overflow rejected -> 400 with zero mutation
      const snapMid = snapshotTxAndApp(order.orderId, app.id);
      const badOverflow = await sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s521_over', amount: overflowAttempt, currency: 'INR', payment_id: payId, status: 'processed' } },
          payment: { entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(badOverflow.status, 400, badOverflow.text);
      assertUnchanged('cumulative refund overflow', order.orderId, app.id, snapMid);
      assert.equal(processedWebhookPayments.has('refund.processed:rfnd_s521_over'), false);

      // Partial refund 2 completes exact captured total -> transitions to refund_completed
      const r2 = await sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s521_p2', amount: part2, currency: 'INR', payment_id: payId, status: 'processed' } },
          payment: { entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, amount_refunded: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(r2.status, 200, r2.text);
      tx = paymentTransactionsStore.get(order.orderId)!;
      assert.equal(tx.status, 'refund_completed');
      assert.equal(tx.refundState, 'full_refunded');
      assert.equal(tx.refundedTotalPaise, order.amountPaise);
      assert.equal(tx.refundEvents?.length, 2);

      // Any further refund after 100% refunded rejected -> 400
      const snapFull = snapshotTxAndApp(order.orderId, app.id);
      const extra = await sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s521_extra', amount: 1, currency: 'INR', payment_id: payId, status: 'processed' } },
          payment: { entity: { id: payId, order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(extra.status, 400);
      assertUnchanged('extra refund after full', order.orderId, app.id, snapFull);
    });

    await test('5.2.1-B.3: Refund rejects missing/wrong currency, missing payment binding, wrong order, unknown tx, invalid amounts, cross-app/tx replay, and uncaptured tx', async () => {
      const { app: appA, order: orderA } = await createAppAndOrder();
      const { app: appB, order: orderB } = await createAppAndOrder();
      const { app: appPending, order: orderPending } = await createAppAndOrder();
      const payA = 'pay_s521_ref_a';
      const payB = 'pay_s521_ref_b';

      await captureOrder(orderA.orderId, payA, orderA.amountPaise);
      await captureOrder(orderB.orderId, payB, orderB.amountPaise);

      // Record one valid partial refund on orderA to test cross-transaction replay
      const seedRef = await sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s521_bound_a', amount: 1000, currency: 'INR', payment_id: payA, status: 'processed' } },
          payment: { entity: { id: payA, order_id: orderA.orderId, amount: orderA.amountPaise, currency: 'INR' } },
        },
      });
      assert.equal(seedRef.status, 200);

      const snapA = snapshotTxAndApp(orderA.orderId, appA.id);
      const snapB = snapshotTxAndApp(orderB.orderId, appB.id);
      const snapP = snapshotTxAndApp(orderPending.orderId, appPending.id);

      const invalidCases: Array<{ label: string; expectedStatus: number; body: Record<string, unknown> }> = [
        {
          label: 'missing currency',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x1', amount: 1000, payment_id: payA } } },
          },
        },
        {
          label: 'incorrect currency USD',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x2', amount: 1000, currency: 'USD', payment_id: payA } } },
          },
        },
        {
          label: 'missing payment_id',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x3', amount: 1000, currency: 'INR' } } },
          },
        },
        {
          label: 'incorrect order binding (payA with orderB)',
          expectedStatus: 409,
          body: {
            event: 'refund.processed',
            payload: {
              refund: { entity: { id: 'rfnd_x4', amount: 1000, currency: 'INR', payment_id: payA } },
              payment: { entity: { id: payA, order_id: orderB.orderId, amount: orderB.amountPaise, currency: 'INR' } },
            },
          },
        },
        {
          label: 'unknown transaction',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: {
              refund: { entity: { id: 'rfnd_x5', amount: 1000, currency: 'INR', payment_id: 'pay_unknown_999' } },
              payment: { entity: { id: 'pay_unknown_999', order_id: 'order_unknown_999', amount: 1000, currency: 'INR' } },
            },
          },
        },
        {
          label: 'zero refund amount',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x6', amount: 0, currency: 'INR', payment_id: payA } } },
          },
        },
        {
          label: 'negative refund amount',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x7', amount: -500, currency: 'INR', payment_id: payA } } },
          },
        },
        {
          label: 'float refund amount',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x8', amount: 500.5, currency: 'INR', payment_id: payA } } },
          },
        },
        {
          label: 'string refund amount',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x9', amount: '500', currency: 'INR', payment_id: payA } } },
          },
        },
        {
          label: 'single refund greater than captured amount',
          expectedStatus: 400,
          body: {
            event: 'refund.processed',
            payload: { refund: { entity: { id: 'rfnd_x10', amount: orderB.amountPaise + 1, currency: 'INR', payment_id: payB } } },
          },
        },
        {
          label: 'cross-transaction refund replay (rfnd bound to A applied to B)',
          expectedStatus: 409,
          body: {
            event: 'refund.processed',
            payload: {
              refund: { entity: { id: 'rfnd_s521_bound_a', amount: 1000, currency: 'INR', payment_id: payB } },
              payment: { entity: { id: payB, order_id: orderB.orderId, amount: orderB.amountPaise, currency: 'INR' } },
            },
          },
        },
        {
          label: 'refund against uncaptured pending transaction',
          expectedStatus: 409,
          body: {
            event: 'refund.processed',
            payload: {
              refund: { entity: { id: 'rfnd_x12', amount: 1000, currency: 'INR', payment_id: 'pay_never_captured' } },
              payment: { entity: { id: 'pay_never_captured', order_id: orderPending.orderId, amount: orderPending.amountPaise, currency: 'INR' } },
            },
          },
        },
        {
          label: 'refund payload payment entity id mismatch',
          expectedStatus: 409,
          body: {
            event: 'refund.processed',
            payload: {
              refund: { entity: { id: 'rfnd_x13', amount: 1000, currency: 'INR', payment_id: payA } },
              payment: { entity: { id: payB, order_id: orderB.orderId, amount: orderB.amountPaise, currency: 'INR' } },
            },
          },
        },
      ];

      for (const tc of invalidCases) {
        const res = await sendRawWebhook(tc.body);
        assert.equal(res.status, tc.expectedStatus, `${tc.label}: expected ${tc.expectedStatus}, got ${res.status} (${res.text})`);
        assertUnchanged(tc.label + ' [A]', orderA.orderId, appA.id, snapA);
        assertUnchanged(tc.label + ' [B]', orderB.orderId, appB.id, snapB);
        assertUnchanged(tc.label + ' [Pending]', orderPending.orderId, appPending.id, snapP);
      }

      // Duplicate of valid refund with missing currency must also be rejected BEFORE duplicate ack
      const dupBadCurr = sendRawWebhook({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s521_bound_a', amount: 1000, payment_id: payA } },
        },
      });
      assert.equal((await dupBadCurr).status, 400);
      assertUnchanged('refund duplicate missing currency', orderA.orderId, appA.id, snapA);

      // Refund against unrelated application (tx.applicationId tampered to another app) -> 409
      const txB = paymentTransactionsStore.get(orderB.orderId)!;
      const origAppIdB = txB.applicationId;
      txB.applicationId = appA.id;
      try {
        const unrelatedRes = invokeWebhookService({
          event: 'refund.processed',
          payload: {
            refund: { entity: { id: 'rfnd_s521_unrelated_app', amount: 500, currency: 'INR', payment_id: payB, status: 'processed' } },
            payment: { entity: { id: payB, order_id: orderB.orderId, amount: orderB.amountPaise, currency: 'INR' } },
          },
        });
        assert.equal(unrelatedRes.status, 409);
      } finally {
        txB.applicationId = origAppIdB;
      }
      assertUnchanged('refund against unrelated application [A]', orderA.orderId, appA.id, snapA);
      assertUnchanged('refund against unrelated application [B]', orderB.orderId, appB.id, snapB);
    });

    // =========================================================================
    // 5.2.1-C: PAYMENT FAILURE AMOUNT VALIDATION (payment.failed)
    // =========================================================================
    await test('5.2.1-C.1: payment.failed rejects missing/wrong currency, missing/malformed/mismatched amount, bad bindings, and invalid signature with zero mutation', async () => {
      const { app, order } = await createAppAndOrder();
      const { app: capApp, order: capOrder } = await createAppAndOrder();
      await captureOrder(capOrder.orderId, 'pay_s521_cap_guard', capOrder.amountPaise);

      const snap = snapshotTxAndApp(order.orderId, app.id);
      const snapCap = snapshotTxAndApp(capOrder.orderId, capApp.id);

      const invalidCases: Array<{ label: string; expectedStatus: number; sig?: string; body: Record<string, unknown> }> = [
        {
          label: 'missing currency',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f1', order_id: order.orderId, amount: order.amountPaise } } },
          },
        },
        {
          label: 'wrong currency EUR',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f2', order_id: order.orderId, amount: order.amountPaise, currency: 'EUR' } } },
          },
        },
        {
          label: 'missing amount',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f3', order_id: order.orderId, currency: 'INR' } } },
          },
        },
        {
          label: 'string amount',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f4', order_id: order.orderId, amount: String(order.amountPaise), currency: 'INR' } } },
          },
        },
        {
          label: 'float amount',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f5', order_id: order.orderId, amount: order.amountPaise + 0.5, currency: 'INR' } } },
          },
        },
        {
          label: 'zero amount',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f6', order_id: order.orderId, amount: 0, currency: 'INR' } } },
          },
        },
        {
          label: 'negative amount',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f7', order_id: order.orderId, amount: -order.amountPaise, currency: 'INR' } } },
          },
        },
        {
          label: 'amount mismatch',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f8', order_id: order.orderId, amount: order.amountPaise - 100, currency: 'INR' } } },
          },
        },
        {
          label: 'unknown order binding',
          expectedStatus: 400,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f9', order_id: 'order_missing_521', amount: order.amountPaise, currency: 'INR' } } },
          },
        },
        {
          label: 'captured paymentId reused on pending order',
          expectedStatus: 409,
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_s521_cap_guard', order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } } },
          },
        },
        {
          label: 'invalid signature',
          expectedStatus: 401,
          sig: 'badbadsignature',
          body: {
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_f11', order_id: order.orderId, amount: order.amountPaise, currency: 'INR' } } },
          },
        },
      ];

      for (const tc of invalidCases) {
        const res = invokeWebhookService(tc.body, tc.sig);
        assert.equal(res.status, tc.expectedStatus, `${tc.label}: expected ${tc.expectedStatus}, got ${res.status} (${res.text})`);
        assertUnchanged(tc.label, order.orderId, app.id, snap);
        assertUnchanged(tc.label + ' [captured]', capOrder.orderId, capApp.id, snapCap);
      }
    });

    await test('5.2.1-C.2: Genuine failure records cleanly, deduplicates exact replay, rejects invalid duplicate & cross-order replay, and preserves captured tx', async () => {
      const { app, order } = await createAppAndOrder();
      const { app: otherApp, order: otherOrder } = await createAppAndOrder();
      const { app: capApp, order: capOrder } = await createAppAndOrder();
      await captureOrder(capOrder.orderId, 'pay_s521_keep_cap', capOrder.amountPaise);
      const beforeNotifs = notificationsStore.length;

      const failPayload = {
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_s521_real_fail_1',
              order_id: order.orderId,
              amount: order.amountPaise,
              currency: 'INR',
              error_description: 'Card declined by issuer',
            },
          },
        },
      };

      const failRes = await sendRawWebhook(failPayload);
      assert.equal(failRes.status, 200, failRes.text);
      assert.equal(failRes.json.duplicate, false);

      const failedTx = paymentTransactionsStore.get(order.orderId)!;
      assert.equal(failedTx.status, 'failed');
      assert.equal(failedTx.failureReason, 'Card declined by issuer');
      assert.ok(failedTx.failedPaymentIds?.includes('pay_s521_real_fail_1'));
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'pending');
      assert.equal(notificationsStore.length, beforeNotifs);

      // Exact duplicate replay -> 200 duplicate:true
      const snapFailed = snapshotTxAndApp(order.orderId, app.id);
      const dupFail = await sendRawWebhook(failPayload);
      assert.equal(dupFail.status, 200);
      assert.equal(dupFail.json.duplicate, true);
      assertUnchanged('exact duplicate failure', order.orderId, app.id, snapFailed);

      // Duplicate failure with wrong amount -> 400 (must NOT ack as duplicate)
      const dupBadAmt = await sendRawWebhook({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_s521_real_fail_1',
              order_id: order.orderId,
              amount: 100,
              currency: 'INR',
            },
          },
        },
      });
      assert.equal(dupBadAmt.status, 400);
      assertUnchanged('duplicate failure bad amount', order.orderId, app.id, snapFailed);

      // Cross-order replay of failed paymentId on another pending order -> 409
      const snapOther = snapshotTxAndApp(otherOrder.orderId, otherApp.id);
      const crossFail = await sendRawWebhook({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_s521_real_fail_1',
              order_id: otherOrder.orderId,
              amount: otherOrder.amountPaise,
              currency: 'INR',
            },
          },
        },
      });
      assert.equal(crossFail.status, 409);
      assertUnchanged('cross-order failed replay', otherOrder.orderId, otherApp.id, snapOther);

      // Late payment.failed against already captured order -> does NOT overwrite verified tx/app
      const lateRes = await sendRawWebhook({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_s521_late_attempt',
              order_id: capOrder.orderId,
              amount: capOrder.amountPaise,
              currency: 'INR',
              error_description: 'Delayed decline notification',
            },
          },
        },
      });
      assert.equal(lateRes.status, 200);
      assert.equal(paymentTransactionsStore.get(capOrder.orderId)!.status, 'successful');
      assert.equal(paymentTransactionsStore.get(capOrder.orderId)!.paymentId, 'pay_s521_keep_cap');
      assert.equal(applicationsStore.get(capApp.id)!.paymentStatus, 'verified');
    });

    console.log(`\nStage 5.2.1 Webhook Integrity Summary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    globalThis.fetch = origFetch;
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
