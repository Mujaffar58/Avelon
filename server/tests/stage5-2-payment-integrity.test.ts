/**
 * AVELON — Stage 5.2 Final Payment Integrity Test Suite
 *
 * Covers every mandatory case for:
 * - 5.2-A: Explicit INR currency requirement in authenticated webhooks
 *          (valid INR, missing currency, empty currency, whitespace/malformed/lowercase/numeric,
 *           USD, EUR, stored tx currency mismatch, invalid signature with INR, zero mutation on reject,
 *           safe audit logging without secrets)
 * - 5.2-B: Invalid client payment signature must NOT poison transaction state
 *          (HTTP 400, pending tx stays pending, app paymentStatus/status/orderId/paymentId unchanged,
 *           no success notification, safe audit event without leaking secret/signature,
 *           complete retry scenario: pending -> invalid sig -> still pending -> valid sig -> verified once,
 *           genuine authenticated payment.failed webhook still records failure & cannot overwrite verified tx,
 *           exact valid duplicate preserved, mismatched duplicate rejected without mutation)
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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage5-2-'));
process.env.AVELON_STATE_PATH = path.join(tmpDir, 'state.json');
process.env.AVELON_PERSISTENCE_MODE = 'local_journal';
process.env.RAZORPAY_KEY_ID = 'rzp_test_stage52_mock';
process.env.RAZORPAY_KEY_SECRET = 'sec_stage52_test_secret_98765';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_stage52_test_secret_54321';
process.env.AVELON_ADMIN_SETUP_CODE = 'SETUP52TEST';

const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;

import express from 'express';
import { apiRouter } from '../routes/index.js';
import { getActiveCatalogue } from '../repositories/catalogueRepo.js';
import {
  applicationsStore,
  auditLogStore,
  notificationsStore,
  paymentTransactionsStore,
  processedWebhookPayments,
  usersStore,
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

function signRazorpay(orderId: string, paymentId: string): string {
  return crypto
    .createHmac('sha256', KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function signWebhook(rawBody: string): string {
  return crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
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
          id: `order_s52_mock_${seq}`,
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
        fullName: 'Stage52 Customer',
        email: 'stage52@example.test',
        phone: '9876543210',
        password: 'TestPassword@52',
        consentAccepted: true,
      },
    });
    assert.equal(reg.status, 201, reg.text);
    const token = reg.json.token as string;
    const userId = reg.json.user.id as string;

    const cat = getActiveCatalogue();
    const panSvc = cat.services.find((s) => s.id === 'pan-card')!;
    const panOpt = panSvc.options.find((o) => o.active !== false)!;

    const createAppAndOrder = async () => {
      const appRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panOpt.id,
          requestMode: 'pay_now',
          applicantName: 'Stage52 Applicant',
          phone: '9876543210',
          email: 'stage52@example.test',
          consentAccepted: true,
        },
      });
      assert.equal(appRes.status, 201, appRes.text);
      const app = appRes.json.application;

      const orderRes = await apiFetch(baseUrl, '/api/payments/create-order', {
        method: 'POST',
        token,
        body: {
          serviceId: app.serviceId,
          serviceOption: app.serviceOption,
          applicationId: app.id,
          requestMode: 'pay_now',
        },
      });
      assert.equal(orderRes.status, 201, orderRes.text);
      return { app, order: orderRes.json };
    };

    const postWebhook = async (
      event: string,
      entity: Record<string, unknown>,
      overrideSig?: string
    ) => {
      const rawBody = JSON.stringify({
        event,
        payload: { payment: { entity } },
      });
      const sig = overrideSig ?? signWebhook(rawBody);
      return apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody,
        headers: { 'X-Razorpay-Signature': sig },
      });
    };

    // =========================================================================
    // 5.2-A: EXPLICIT INR CURRENCY IN WEBHOOKS
    // =========================================================================
    await test('5.2-A.1: Catalogue baseline preserved (31 categories, 31 services, 157 active options)', () => {
      assert.equal(cat.categories.length, 31);
      assert.equal(cat.services.length, 31);
      const activeOptions = cat.services.reduce(
        (sum, s) => sum + s.options.filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeOptions, 157);
    });

    await test('5.2-A.2: Signed webhooks reject missing, empty, whitespace, malformed, lowercase, numeric, USD, and EUR currency with HTTP 400 and zero mutation', async () => {
      const { app, order } = await createAppAndOrder();
      const amount = order.amountPaise as number;
      const beforeTx = structuredClone(paymentTransactionsStore.get(order.orderId)!);
      const beforeApp = structuredClone(applicationsStore.get(app.id)!);
      const beforeNotifs = notificationsStore.length;

      const invalidCases: Array<{ label: string; entity: Record<string, unknown> }> = [
        {
          label: 'missing currency',
          entity: { id: 'pay_s52_missing', order_id: order.orderId, amount },
        },
        {
          label: 'null currency',
          entity: { id: 'pay_s52_null', order_id: order.orderId, amount, currency: null },
        },
        {
          label: 'empty currency',
          entity: { id: 'pay_s52_empty', order_id: order.orderId, amount, currency: '' },
        },
        {
          label: 'whitespace currency',
          entity: { id: 'pay_s52_ws', order_id: order.orderId, amount, currency: ' INR ' },
        },
        {
          label: 'lowercase inr',
          entity: { id: 'pay_s52_lower', order_id: order.orderId, amount, currency: 'inr' },
        },
        {
          label: 'malformed INRR',
          entity: { id: 'pay_s52_malformed', order_id: order.orderId, amount, currency: 'INRR' },
        },
        {
          label: 'numeric currency',
          entity: { id: 'pay_s52_num', order_id: order.orderId, amount, currency: 356 },
        },
        {
          label: 'USD currency',
          entity: { id: 'pay_s52_usd', order_id: order.orderId, amount, currency: 'USD' },
        },
        {
          label: 'EUR currency',
          entity: { id: 'pay_s52_eur', order_id: order.orderId, amount, currency: 'EUR' },
        },
      ];

      for (const tc of invalidCases) {
        const auditBefore = auditLogStore.length;
        const res = await postWebhook('payment.captured', tc.entity);
        assert.equal(res.status, 400, `Expected 400 for ${tc.label}, got ${res.status}: ${res.text}`);

        const afterTx = paymentTransactionsStore.get(order.orderId)!;
        const afterApp = applicationsStore.get(app.id)!;
        assert.equal(afterTx.status, beforeTx.status, `tx.status mutated on ${tc.label}`);
        assert.equal(afterTx.paymentId, beforeTx.paymentId, `tx.paymentId mutated on ${tc.label}`);
        assert.equal(afterTx.verifiedAtIso, beforeTx.verifiedAtIso, `tx.verifiedAtIso mutated on ${tc.label}`);
        assert.equal(afterApp.paymentStatus, beforeApp.paymentStatus, `app.paymentStatus mutated on ${tc.label}`);
        assert.equal(afterApp.status, beforeApp.status, `app.status mutated on ${tc.label}`);
        assert.equal(afterApp.razorpayOrderId, beforeApp.razorpayOrderId, `app.razorpayOrderId mutated on ${tc.label}`);
        assert.equal(notificationsStore.length, beforeNotifs, `notification emitted on ${tc.label}`);
        assert.equal(
          processedWebhookPayments.has(`payment.captured:${String(tc.entity.id)}`),
          false,
          `idempotency key polluted on ${tc.label}`
        );

        const newAudits = auditLogStore.slice(0, auditLogStore.length - auditBefore);
        assert.ok(
          newAudits.some((a) => a.action === 'webhook_rejected' && a.outcome === 'blocked'),
          `Expected webhook_rejected audit event for ${tc.label}`
        );
        for (const a of newAudits) {
          assert.ok(!a.targetSummary.includes(WEBHOOK_SECRET), 'Audit leaked webhook secret');
          assert.ok(!a.targetSummary.includes(KEY_SECRET), 'Audit leaked key secret');
        }
      }

      // Invalid signature with valid INR currency -> 401 and zero mutation
      const badSigRes = await postWebhook(
        'payment.captured',
        { id: 'pay_s52_badsig', order_id: order.orderId, amount, currency: 'INR' },
        'deadbeef0000'
      );
      assert.equal(badSigRes.status, 401);
      assert.equal(paymentTransactionsStore.get(order.orderId)!.status, 'initiated');
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'pending');

      // Valid signed webhook with exact INR currency -> 200 and verifies tx + app
      const okRes = await postWebhook('payment.captured', {
        id: 'pay_s52_valid_inr',
        order_id: order.orderId,
        amount,
        currency: 'INR',
      });
      assert.equal(okRes.status, 200, okRes.text);
      assert.equal(okRes.json.received, true);
      assert.equal(okRes.json.duplicate, false);
      assert.equal(paymentTransactionsStore.get(order.orderId)!.status, 'successful');
      assert.equal(paymentTransactionsStore.get(order.orderId)!.paymentId, 'pay_s52_valid_inr');
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'verified');
      assert.equal(applicationsStore.get(app.id)!.status, 'Admin Verified');
      assert.equal(notificationsStore.length, beforeNotifs + 1);
    });

    await test('5.2-A.3: Rejects webhook when stored transaction currency does not match INR payload', async () => {
      const { app, order } = await createAppAndOrder();
      const tx = paymentTransactionsStore.get(order.orderId)!;
      (tx as { currency: string }).currency = 'USD';

      const res = await postWebhook('payment.captured', {
        id: 'pay_s52_tx_mismatch',
        order_id: order.orderId,
        amount: order.amountPaise,
        currency: 'INR',
      });
      assert.equal(res.status, 400);
      assert.equal(tx.status, 'initiated');
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'pending');
    });

    await test('5.2-A.4: payment.failed webhook also enforces explicit INR currency before recording failure', async () => {
      const { app, order } = await createAppAndOrder();
      const missingRes = await postWebhook('payment.failed', {
        id: 'pay_s52_fail_nocurr',
        order_id: order.orderId,
        error_description: 'Insufficient funds',
      });
      assert.equal(missingRes.status, 400);
      assert.equal(paymentTransactionsStore.get(order.orderId)!.status, 'initiated');
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'pending');
    });

    // =========================================================================
    // 5.2-B: INVALID SIGNATURE MUST NOT POISON TRANSACTION STATE
    // =========================================================================
    await test('5.2-B.1: Mandatory retry scenario — invalid signature leaves tx pending, then valid signature succeeds once', async () => {
      const { app, order } = await createAppAndOrder();
      const legitPayId = 'pay_s52_retry_001';
      const badSignature = '0'.repeat(64);
      const validSignature = signRazorpay(order.orderId, legitPayId);

      const beforeTx = structuredClone(paymentTransactionsStore.get(order.orderId)!);
      const beforeApp = structuredClone(applicationsStore.get(app.id)!);
      const beforeNotifs = notificationsStore.length;
      const beforeAudits = auditLogStore.length;

      // Step 1: Invalid signature attempt
      const badRes = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token,
        body: {
          razorpay_order_id: order.orderId,
          razorpay_payment_id: legitPayId,
          razorpay_signature: badSignature,
          applicationId: app.id,
        },
      });
      assert.equal(badRes.status, 400, badRes.text);

      // Step 2: Confirm ZERO state mutation on tx and app
      const midTx = paymentTransactionsStore.get(order.orderId)!;
      const midApp = applicationsStore.get(app.id)!;
      assert.equal(midTx.status, beforeTx.status, 'tx.status must remain initiated/pending');
      assert.equal(midTx.failureReason, undefined, 'tx.failureReason must not be set on bad sig');
      assert.equal(midTx.paymentId, beforeTx.paymentId, 'tx.paymentId must remain unchanged');
      assert.equal(midTx.verifiedAtIso, undefined, 'tx.verifiedAtIso must remain unset');
      assert.equal(midTx.updatedAtIso, beforeTx.updatedAtIso, 'tx.updatedAtIso must remain unchanged');
      assert.equal(midApp.paymentStatus, beforeApp.paymentStatus, 'app.paymentStatus unchanged');
      assert.equal(midApp.status, beforeApp.status, 'app.status unchanged');
      assert.equal(midApp.razorpayOrderId, order.orderId, 'order binding unchanged');
      assert.equal(midApp.razorpayPaymentId, beforeApp.razorpayPaymentId, 'app.razorpayPaymentId unchanged');
      assert.equal(notificationsStore.length, beforeNotifs, 'no success notification emitted');

      // Audit recorded safely without exposing secret or full signature
      const badAudits = auditLogStore.slice(0, auditLogStore.length - beforeAudits);
      assert.ok(
        badAudits.some((a) => a.outcome === 'blocked' && a.targetSummary.includes(order.orderId)),
        'Expected blocked audit record for invalid signature'
      );
      for (const a of badAudits) {
        assert.ok(!a.targetSummary.includes(KEY_SECRET), 'Audit leaked KEY_SECRET');
        assert.ok(!a.targetSummary.includes(badSignature), 'Audit leaked full signature');
      }

      // Step 3: Valid signature retry succeeds
      const okRes = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token,
        body: {
          razorpay_order_id: order.orderId,
          razorpay_payment_id: legitPayId,
          razorpay_signature: validSignature,
          applicationId: app.id,
        },
      });
      assert.equal(okRes.status, 200, okRes.text);
      assert.equal(okRes.json.verified, true);
      assert.equal(okRes.json.paymentId, legitPayId);

      const finalTx = paymentTransactionsStore.get(order.orderId)!;
      const finalApp = applicationsStore.get(app.id)!;
      assert.equal(finalTx.status, 'successful');
      assert.equal(finalTx.paymentId, legitPayId);
      assert.ok(finalTx.verifiedAtIso);
      assert.equal(finalApp.paymentStatus, 'verified');
      assert.equal(finalApp.status, 'Admin Verified');
      assert.equal(finalApp.razorpayPaymentId, legitPayId);
      assert.equal(notificationsStore.length, beforeNotifs + 1, 'Exactly one success notification');
      const timelineCount = finalApp.publicTimeline.filter((e) => e.authorLabel === 'Razorpay Verified').length;
      assert.equal(timelineCount, 1, 'Application updated exactly once');

      // Step 4: Exact matching duplicate preserved (200 duplicate:true, no extra notification)
      const dupRes = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token,
        body: {
          razorpay_order_id: order.orderId,
          razorpay_payment_id: legitPayId,
          razorpay_signature: validSignature,
          applicationId: app.id,
        },
      });
      assert.equal(dupRes.status, 200);
      assert.equal(dupRes.json.duplicate, true);
      assert.equal(notificationsStore.length, beforeNotifs + 1);

      // Step 5: Mismatched duplicate rejected without mutation (409)
      const mismatchDup = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token,
        body: {
          razorpay_order_id: order.orderId,
          razorpay_payment_id: 'pay_s52_spoof_999',
          razorpay_signature: badSignature,
          applicationId: app.id,
        },
      });
      assert.equal(mismatchDup.status, 409);
      assert.equal(paymentTransactionsStore.get(order.orderId)!.status, 'successful');
      assert.equal(paymentTransactionsStore.get(order.orderId)!.paymentId, legitPayId);
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'verified');
      assert.equal(notificationsStore.length, beforeNotifs + 1);
    });

    await test('5.2-B.2: Genuine authenticated payment.failed webhook records failure on pending tx and cannot overwrite verified tx', async () => {
      const { app, order } = await createAppAndOrder();
      const beforeTx = structuredClone(paymentTransactionsStore.get(order.orderId)!);
      const beforeNotifs = notificationsStore.length;

      const failRes = await postWebhook('payment.failed', {
        id: 'pay_s52_gw_fail_1',
        order_id: order.orderId,
        amount: order.amountPaise,
        currency: 'INR',
        error_description: 'Bank declined transaction',
      });
      assert.equal(failRes.status, 200, failRes.text);
      const failedTx = paymentTransactionsStore.get(order.orderId)!;
      assert.equal(failedTx.status, 'failed');
      assert.equal(failedTx.failureReason, 'Bank declined transaction');
      assert.notEqual(failedTx.status, beforeTx.status);
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'pending');
      assert.equal(notificationsStore.length, beforeNotifs, 'No success notification on failure');

      // Now verify an already-successful tx cannot be overwritten by a late payment.failed webhook
      const { app: app2, order: order2 } = await createAppAndOrder();
      const capRes = await postWebhook('payment.captured', {
        id: 'pay_s52_keep_ok',
        order_id: order2.orderId,
        amount: order2.amountPaise,
        currency: 'INR',
      });
      assert.equal(capRes.status, 200);
      assert.equal(paymentTransactionsStore.get(order2.orderId)!.status, 'successful');

      const lateFail = await postWebhook('payment.failed', {
        id: 'pay_s52_late_fail',
        order_id: order2.orderId,
        amount: order2.amountPaise,
        currency: 'INR',
        error_description: 'Delayed failure event',
      });
      assert.equal(lateFail.status, 200);
      assert.equal(paymentTransactionsStore.get(order2.orderId)!.status, 'successful');
      assert.equal(applicationsStore.get(app2.id)!.paymentStatus, 'verified');
    });

    await test('5.2-B.3: Verify account ownership check remains intact (cross-account 403, state unchanged)', async () => {
      const reg2 = await apiFetch(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: {
          fullName: 'Other User',
          email: 'other52@example.test',
          phone: '9876500001',
          password: 'TestPassword@52',
          consentAccepted: true,
        },
      });
      assert.equal(reg2.status, 201);
      assert.ok(usersStore.get(userId));
      const { order, app } = await createAppAndOrder();
      const crossRes = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token: reg2.json.token,
        body: {
          razorpay_order_id: order.orderId,
          razorpay_payment_id: 'pay_s52_cross',
          razorpay_signature: signRazorpay(order.orderId, 'pay_s52_cross'),
          applicationId: app.id,
        },
      });
      assert.equal(crossRes.status, 403);
      assert.equal(paymentTransactionsStore.get(order.orderId)!.status, 'initiated');
      assert.equal(applicationsStore.get(app.id)!.paymentStatus, 'pending');
    });

    console.log(`\nStage 5.2 Payment Integrity Summary: ${passed} passed, ${failed} failed`);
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
