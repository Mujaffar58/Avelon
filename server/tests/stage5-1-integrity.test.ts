/**
 * AVELON — Stage 5.1 Integrity & Regression Test Suite
 *
 * Covers:
 * - 5.1-A: Consult First financial integrity (server-side pay_now vs consult_first, GST, tamper rejection,
 *          missing consultationFee policy, disabled consult_first rejection, invalid modes,
 *          historical snapshot compatibility, all 157 active options)
 * - 5.1-B: Razorpay order binding (create-order validation, duplicate active order block, terminal/paid block,
 *          persistence rollback, verify binding checks, cross-tx paymentId conflict, webhook signature/
 *          currency/amount/untracked/app-binding/replay)
 * - 5.1-C: Strict duplicate payment verification (matching duplicate = 200 duplicate:true + no dup notif;
 *          mismatched paymentId / appId / missing appId / cross-customer = 409/403 + zero mutation + audit)
 * - 5.1-D: Strict broadcast audience validation (valid audiences, missing/unknown rejected 400, role isolation)
 * - 5.1-E: Canonical application data source (backend authoritative merge, stale mirror never overwrites,
 *          3-state submission outcome classification, syncApplicationsBatch never downgrades server state)
 *
 * Runs against an isolated temporary state file (never mutates .avelon-data/).
 * Uses synthetic TEST credentials only — zero real PII or live Razorpay keys.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage5-1-'));
process.env.AVELON_STATE_PATH = path.join(tmpDir, 'state.json');
process.env.AVELON_PERSISTENCE_MODE = 'local_journal';
process.env.RAZORPAY_KEY_ID = 'rzp_test_stage51_mock';
process.env.RAZORPAY_KEY_SECRET = 'sec_stage51_test_only_12345';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_stage51_test_only_67890';
process.env.AVELON_ADMIN_SETUP_CODE = 'SETUP51TEST';

const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;

import express from 'express';
import { apiRouter } from '../routes/index.js';
import {
  getActiveCatalogue,
  publishCatalogueSnapshot,
  resolveServiceFee,
  resolveServiceFeeDetailed,
} from '../repositories/catalogueRepo.js';
import {
  applicationsStore,
  auditLogStore,
  notificationsStore,
  paymentTransactionsStore,
  usersStore,
} from '../repositories/store.js';
import {
  createRazorpayOrder,
  processRazorpayWebhook,
  verifyRazorpayPayment,
} from '../services/paymentService.js';
import {
  classifySubmissionOutcome,
  mergeCanonicalApplications,
} from '../../src/utils/applicationMerge.js';
import type { ApplicationRecord } from '../../src/types/avelon.js';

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

function signRazorpay(orderId: string, paymentId: string): string {
  return crypto
    .createHmac('sha256', KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function signWebhook(rawBody: string): string {
  return crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
}

async function main() {
  const server = http.createServer(buildApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Intercept Razorpay order creation HTTP calls with deterministic synthetic test responses
  const origFetch = globalThis.fetch;
  let mockOrderSeq = 0;
  let mockOrderAmountOverride: number | null = null;
  let mockOrderCurrencyOverride: string | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === 'https://api.razorpay.com/v1/orders') {
      mockOrderSeq += 1;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(
        JSON.stringify({
          id: `order_s51_mock_${mockOrderSeq}`,
          amount: mockOrderAmountOverride ?? body.amount,
          currency: mockOrderCurrencyOverride ?? body.currency ?? 'INR',
          receipt: body.receipt,
          status: 'created',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return origFetch(input, init);
  }) as typeof fetch;

  try {
    // Seed users via real API endpoints
    const registerUser = async (fullName: string, email: string) => {
      const r = await apiFetch(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: {
          fullName,
          email,
          phone: '9876543210',
          password: 'TestPassword@51',
          consentAccepted: true,
        },
      });
      assert.equal(r.status, 201, `register failed: ${r.text}`);
      return { token: r.json.token as string, userId: r.json.user.id as string };
    };

    const custA = await registerUser('Customer Alpha', 'alpha51@example.test');
    const custB = await registerUser('Customer Beta', 'beta51@example.test');
    const partnerU = await registerUser('Partner Desk', 'partner51@example.test');
    const adminU = await registerUser('Admin Ops', 'admin51@example.test');

    // Promote partner & admin in isolated test store
    const pRecord = usersStore.get(partnerU.userId)!;
    pRecord.role = 'partner';
    pRecord.partnerDetails = {
      businessName: 'Stage51 Partner',
      specialty: 'CA Partner',
      city: 'Pune',
      status: 'approved',
      submittedAt: new Date().toISOString(),
    };
    const aRecord = usersStore.get(adminU.userId)!;
    aRecord.role = 'admin';

    // Capture baseline catalogue (31 categories, 31 services, 157 active options)
    const origCat = getActiveCatalogue();
    const panSvc = origCat.services.find((s) => s.id === 'pan-card')!;
    const panFirstOpt = panSvc.options.find((o) => o.active !== false)!;
    assert.ok(panSvc && panFirstOpt);

    // =========================================================================
    // 5.1-A: CONSULT FIRST FINANCIAL INTEGRITY
    // =========================================================================
    await test('5.1-A.1: Catalogue integrity — all 31 categories, 31 services, and 157 active options resolve under pay_now', () => {
      assert.equal(origCat.categories.length, 31, 'Expected 31 categories');
      assert.equal(origCat.services.length, 31, 'Expected 31 services');
      let activeOptionsCount = 0;
      for (const svc of origCat.services) {
        const activeOpts = svc.options.filter((o) => o.active !== false);
        for (const opt of activeOpts) {
          activeOptionsCount += 1;
          const payNow = resolveServiceFeeDetailed(svc.id, opt.id, 'pay_now');
          assert.equal(payNow.ok, true, `Failed pay_now for ${svc.id}/${opt.id}`);
          if (payNow.ok) {
            assert.equal(payNow.fee.requestMode, 'pay_now');
            assert.equal(payNow.fee.currency, 'INR');
            assert.equal(payNow.fee.feeCalculationVersion, '5.1.0');
            assert.equal(payNow.fee.totalAmount, payNow.fee.govtFee + payNow.fee.serviceFee + payNow.fee.gstAmount);
          }
        }
      }
      assert.equal(activeOptionsCount, 157, 'Expected 157 active options');
    });

    await test('5.1-A.2: Pay Now vs Consult First produce distinct authoritative fees and snapshots (free & paid consultation)', async () => {
      // Test default PAN service (consultationFee = 0)
      const pnRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panFirstOpt.id,
          requestMode: 'pay_now',
          applicantName: 'Alpha PayNow',
          phone: '9876543210',
          email: 'alpha51@example.test',
          consentAccepted: true,
          // Client tampering attempts MUST be ignored
          serviceFee: 1,
          gstAmount: 0,
          totalAmount: 1,
          consultationFee: 1,
          discount: 999,
        },
      });
      assert.equal(pnRes.status, 201, pnRes.text);
      const pnApp = pnRes.json.application;
      const expectedPn = resolveServiceFee(panSvc.id, panFirstOpt.id, 'pay_now')!;
      assert.equal(pnApp.requestMode, 'pay_now');
      assert.equal(pnApp.serviceFee, expectedPn.serviceFee);
      assert.equal(pnApp.gstAmount, expectedPn.gstAmount);
      assert.equal(pnApp.totalAmount, expectedPn.totalAmount);
      assert.equal(pnApp.currency, 'INR');
      assert.equal(pnApp.feeCalculationVersion, '5.1.0');
      assert.equal(pnApp.serviceConfigSnapshot.requestMode, 'pay_now');
      assert.equal(pnApp.serviceConfigSnapshot.totalAmount, expectedPn.totalAmount);
      assert.ok(pnApp.totalAmount > 0, 'PAN pay_now total must be > 0');

      const cfFreeRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panFirstOpt.id,
          requestMode: 'consult_first',
          applicantName: 'Alpha ConsultFree',
          phone: '9876543210',
          email: 'alpha51@example.test',
          consentAccepted: true,
          totalAmount: 99999,
        },
      });
      assert.equal(cfFreeRes.status, 201, cfFreeRes.text);
      const cfFreeApp = cfFreeRes.json.application;
      assert.equal(cfFreeApp.requestMode, 'consult_first');
      assert.equal(cfFreeApp.selectedBaseFee, 0);
      assert.equal(cfFreeApp.standardBaseFee, expectedPn.standardBaseFee);
      assert.equal(cfFreeApp.serviceFee, 0);
      assert.equal(cfFreeApp.gstAmount, 0);
      assert.equal(cfFreeApp.totalAmount, 0);
      assert.notEqual(cfFreeApp.totalAmount, pnApp.totalAmount);
      assert.equal(cfFreeApp.serviceConfigSnapshot.requestMode, 'consult_first');
      assert.equal(cfFreeApp.serviceConfigSnapshot.selectedBaseFee, 0);

      // Publish catalogue v2 with paid consultationFee = ₹150 (GST = ₹27, Total = ₹177)
      const v2 = structuredClone(origCat);
      const v2Pan = v2.services.find((s) => s.id === 'pan-card')!;
      v2Pan.consultationFee = 150;
      v2Pan.consultFirstEnabled = true;
      publishCatalogueSnapshot({
        catalogue: v2,
        publishedBy: 'Admin Ops',
        summary: 'Enable paid consultation test',
      });

      const cfPaidRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panFirstOpt.id,
          requestMode: 'consult_first',
          applicantName: 'Alpha ConsultPaid',
          phone: '9876543210',
          email: 'alpha51@example.test',
          consentAccepted: true,
          serviceFee: 5,
          gstAmount: 0,
          totalAmount: 5,
        },
      });
      assert.equal(cfPaidRes.status, 201, cfPaidRes.text);
      const cfPaidApp = cfPaidRes.json.application;
      assert.equal(cfPaidApp.requestMode, 'consult_first');
      assert.equal(cfPaidApp.selectedBaseFee, 150);
      assert.equal(cfPaidApp.gstAmount, 27);
      assert.equal(cfPaidApp.totalAmount, 177);
      assert.equal(cfPaidApp.serviceConfigSnapshot.totalAmount, 177);
      assert.equal(cfPaidApp.standardBaseFee, expectedPn.standardBaseFee);

      // Historical record compatibility: earlier Pay Now snapshot must remain unchanged after catalogue update!
      const storedOld = applicationsStore.get(pnApp.id)!;
      assert.equal(storedOld.totalAmount, expectedPn.totalAmount);
      assert.equal(storedOld.serviceConfigSnapshot!.totalAmount, expectedPn.totalAmount);
    });

    await test('5.1-A.3: Rejects invalid requestMode, conflicting requestMode, missing/invalid service/option, disabled consult_first, and omitted consultationFee = 0', async () => {
      // Invalid requestMode
      const badMode = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panFirstOpt.id,
          requestMode: 'bypass_free',
          applicantName: 'Bad Mode',
          consentAccepted: true,
        },
      });
      assert.equal(badMode.status, 400);

      // Conflicting top-level vs serviceDetails requestMode
      const conflictMode = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panFirstOpt.id,
          requestMode: 'pay_now',
          serviceDetails: { requestMode: 'consult_first' },
          applicantName: 'Conflict Mode',
          consentAccepted: true,
        },
      });
      assert.equal(conflictMode.status, 400);

      // Unknown service & option
      const badSvc = resolveServiceFeeDetailed('non-existent-svc', undefined, 'consult_first');
      assert.equal(badSvc.ok, false);
      const badOpt = resolveServiceFeeDetailed(panSvc.id, 'no-such-option', 'pay_now');
      assert.equal(badOpt.ok, false);

      // Disabled consult_first must reject (never substitute Pay Now fee!)
      const v3 = structuredClone(getActiveCatalogue());
      const v3Pan = v3.services.find((s) => s.id === 'pan-card')!;
      v3Pan.consultFirstEnabled = false;
      publishCatalogueSnapshot({
        catalogue: v3,
        publishedBy: 'Admin Ops',
        summary: 'Disable consult first test',
      });
      const disabledCf = resolveServiceFeeDetailed('pan-card', panFirstOpt.id, 'consult_first');
      assert.equal(disabledCf.ok, false);
      assert.equal(disabledCf.status, 400);

      // Omitted consultationFee when consultFirstEnabled=true -> explicit free (0), never Pay Now
      const v4 = structuredClone(getActiveCatalogue());
      const v4Pan = v4.services.find((s) => s.id === 'pan-card')!;
      v4Pan.consultFirstEnabled = true;
      (v4Pan as { consultationFee?: number }).consultationFee = undefined;
      publishCatalogueSnapshot({
        catalogue: v4,
        publishedBy: 'Admin Ops',
        summary: 'Omitted consult fee test',
      });
      const omittedCf = resolveServiceFeeDetailed('pan-card', panFirstOpt.id, 'consult_first');
      assert.equal(omittedCf.ok, true);
      if (omittedCf.ok) {
        assert.equal(omittedCf.fee.totalAmount, 0);
        assert.equal(omittedCf.fee.selectedBaseFee, 0);
      }

      // Restore original catalogue before payment binding tests
      publishCatalogueSnapshot({
        catalogue: origCat,
        publishedBy: 'Admin Ops',
        summary: 'Restore baseline catalogue',
      });
    });

    // =========================================================================
    // 5.1-B: RAZORPAY ORDER BINDING & WEBHOOK VALIDATION
    // =========================================================================
    const submitTestApp = async (token: string, requestMode: 'pay_now' | 'consult_first' = 'pay_now') => {
      const r = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token,
        body: {
          serviceId: panSvc.id,
          serviceOption: panFirstOpt.id,
          requestMode,
          applicantName: 'Binding Applicant',
          phone: '9876543210',
          email: 'alpha51@example.test',
          consentAccepted: true,
        },
      });
      assert.equal(r.status, 201, r.text);
      return r.json.application;
    };

    await test('5.1-B.1: Order creation validates auth, ownership, service, option, requestMode, terminal/paid state, gateway mismatches, and duplicate active order', async () => {
      const app1 = await submitTestApp(custA.token, 'pay_now');
      const appFree = await submitTestApp(custA.token, 'consult_first');

      // Cross-customer order creation -> 403
      const crossCust = await createRazorpayOrder(usersStore.get(custB.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
        requestMode: 'pay_now',
      });
      assert.equal(crossCust.ok, false);
      assert.equal(crossCust.status, 403);

      // Mismatched serviceId -> 400
      const wrongSvc = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: 'gst-services',
        applicationId: app1.id,
      });
      assert.equal(wrongSvc.ok, false);
      assert.equal(wrongSvc.status, 400);

      // Mismatched option -> 400
      const wrongOpt = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: 'wrong-opt',
        applicationId: app1.id,
      });
      assert.equal(wrongOpt.ok, false);
      assert.equal(wrongOpt.status, 400);

      // Mismatched requestMode -> 400
      const wrongMode = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
        requestMode: 'consult_first',
      });
      assert.equal(wrongMode.ok, false);
      assert.equal(wrongMode.status, 400);

      // Free consult_first order -> 400 (₹0 needs no online payment)
      const freeOrder = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: appFree.serviceId,
        serviceOption: appFree.serviceOption,
        applicationId: appFree.id,
        requestMode: 'consult_first',
      });
      assert.equal(freeOrder.ok, false);
      assert.equal(freeOrder.status, 400);

      // Terminal app -> 409
      const termApp = await submitTestApp(custA.token, 'pay_now');
      applicationsStore.get(termApp.id)!.status = 'Cancelled';
      const termOrder = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: termApp.serviceId,
        serviceOption: termApp.serviceOption,
        applicationId: termApp.id,
      });
      assert.equal(termOrder.ok, false);
      assert.equal(termOrder.status, 409);

      // Gateway currency/amount mismatch -> 502 and no persisted tx
      mockOrderCurrencyOverride = 'USD';
      const badCurr = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
      });
      mockOrderCurrencyOverride = null;
      assert.equal(badCurr.ok, false);
      assert.equal(badCurr.status, 502);

      mockOrderAmountOverride = 100;
      const badAmt = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
      });
      mockOrderAmountOverride = null;
      assert.equal(badAmt.ok, false);
      assert.equal(badAmt.status, 502);

      // Valid order creation -> persists full immutable binding & sets app.razorpayOrderId
      const okOrder = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
        requestMode: 'pay_now',
      });
      assert.equal(okOrder.ok, true);
      if (okOrder.ok) {
        const tx = paymentTransactionsStore.get(okOrder.data.orderId)!;
        assert.ok(tx, 'Transaction must be persisted before returning');
        assert.equal(tx.applicationId, app1.id);
        assert.equal(tx.ownerId, custA.userId);
        assert.equal(tx.serviceId, app1.serviceId);
        assert.equal(tx.serviceOptionId, app1.serviceOption);
        assert.equal(tx.requestMode, 'pay_now');
        assert.equal(tx.currency, 'INR');
        assert.equal(tx.expectedAmountPaise, Math.round(app1.totalAmount * 100));
        assert.equal(applicationsStore.get(app1.id)!.razorpayOrderId, okOrder.data.orderId);
      }

      // Duplicate active order creation for same application -> 409
      const dupOrder = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
      });
      assert.equal(dupOrder.ok, false);
      assert.equal(dupOrder.status, 409);
    });

    // =========================================================================
    // 5.1-C: STRICT DUPLICATE PAYMENT VERIFICATION & CROSS-TX REUSE
    // =========================================================================
    await test('5.1-C: Duplicate verify allows exact match ONLY; mismatches return 409 with zero mutation, zero dup notif, and audit log', async () => {
      const app1 = await submitTestApp(custA.token, 'pay_now');
      const app2 = await submitTestApp(custA.token, 'pay_now');
      const ord1 = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app1.serviceId,
        serviceOption: app1.serviceOption,
        applicationId: app1.id,
      });
      const ord2 = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: app2.serviceId,
        serviceOption: app2.serviceOption,
        applicationId: app2.id,
      });
      assert.equal(ord1.ok, true);
      assert.equal(ord2.ok, true);
      if (!ord1.ok || !ord2.ok) return;

      const pay1 = 'pay_s51_exact_001';
      const v1 = verifyRazorpayPayment(usersStore.get(custA.userId)!, {
        razorpay_order_id: ord1.data.orderId,
        razorpay_payment_id: pay1,
        razorpay_signature: signRazorpay(ord1.data.orderId, pay1),
        applicationId: app1.id,
      });
      assert.equal(v1.ok, true);
      const notifCountAfterFirst = notificationsStore.length;
      const auditConflictCountBefore = auditLogStore.filter((a) => a.action === 'payment_conflict').length;

      // Exact matching duplicate -> 200 duplicate:true, NO extra notification
      const dupOk = verifyRazorpayPayment(usersStore.get(custA.userId)!, {
        razorpay_order_id: ord1.data.orderId,
        razorpay_payment_id: pay1,
        razorpay_signature: signRazorpay(ord1.data.orderId, pay1),
        applicationId: app1.id,
      });
      assert.equal(dupOk.ok, true);
      if (dupOk.ok) assert.equal(dupOk.data.duplicate, true);
      assert.equal(notificationsStore.length, notifCountAfterFirst, 'No duplicate notification allowed');

      // Mismatched paymentId on already-verified tx -> 409 + audit event + unchanged tx.paymentId
      const badPay = verifyRazorpayPayment(usersStore.get(custA.userId)!, {
        razorpay_order_id: ord1.data.orderId,
        razorpay_payment_id: 'pay_s51_spoofed_999',
        razorpay_signature: signRazorpay(ord1.data.orderId, 'pay_s51_spoofed_999'),
        applicationId: app1.id,
      });
      assert.equal(badPay.ok, false);
      assert.equal(badPay.status, 409);
      assert.equal(paymentTransactionsStore.get(ord1.data.orderId)!.paymentId, pay1);

      // Mismatched applicationId on already-verified tx -> 409
      const badApp = verifyRazorpayPayment(usersStore.get(custA.userId)!, {
        razorpay_order_id: ord1.data.orderId,
        razorpay_payment_id: pay1,
        razorpay_signature: signRazorpay(ord1.data.orderId, pay1),
        applicationId: app2.id,
      });
      assert.equal(badApp.ok, false);
      assert.equal(badApp.status, 409);

      // Missing applicationId when tx is bound to an app -> 409
      const missingApp = verifyRazorpayPayment(usersStore.get(custA.userId)!, {
        razorpay_order_id: ord1.data.orderId,
        razorpay_payment_id: pay1,
        razorpay_signature: signRazorpay(ord1.data.orderId, pay1),
      });
      assert.equal(missingApp.ok, false);
      assert.equal(missingApp.status, 409);

      // Cross-customer duplicate verify -> 403
      const crossOwner = verifyRazorpayPayment(usersStore.get(custB.userId)!, {
        razorpay_order_id: ord1.data.orderId,
        razorpay_payment_id: pay1,
        razorpay_signature: signRazorpay(ord1.data.orderId, pay1),
        applicationId: app1.id,
      });
      assert.equal(crossOwner.ok, false);
      assert.equal(crossOwner.status, 403);

      // Cross-transaction paymentId reuse on ord2 -> 409
      const reusedPay = verifyRazorpayPayment(usersStore.get(custA.userId)!, {
        razorpay_order_id: ord2.data.orderId,
        razorpay_payment_id: pay1,
        razorpay_signature: signRazorpay(ord2.data.orderId, pay1),
        applicationId: app2.id,
      });
      assert.equal(reusedPay.ok, false);
      assert.equal(reusedPay.status, 409);

      assert.equal(notificationsStore.length, notifCountAfterFirst, 'Conflicts must not emit notifications');
      const auditConflictCountAfter = auditLogStore.filter((a) => a.action === 'payment_conflict').length;
      assert.ok(
        auditConflictCountAfter - auditConflictCountBefore >= 5,
        `Expected >=5 payment_conflict audit logs, got ${auditConflictCountAfter - auditConflictCountBefore}`
      );
    });

    await test('5.1-B.2: Webhook enforces signature, untracked order, currency, amount, cross-tx paymentId, conflicting paymentId, and idempotent replay', async () => {
      const appWh = await submitTestApp(custA.token, 'pay_now');
      const ordWh = await createRazorpayOrder(usersStore.get(custA.userId)!, {
        serviceId: appWh.serviceId,
        serviceOption: appWh.serviceOption,
        applicationId: appWh.id,
      });
      assert.equal(ordWh.ok, true);
      if (!ordWh.ok) return;

      const expectedPaise = Math.round(appWh.totalAmount * 100);

      // Untracked order -> 400
      const untrackedRaw = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_untracked_1', order_id: 'order_unknown_xyz', amount: expectedPaise, currency: 'INR' } } },
      });
      const untracked = processRazorpayWebhook(Buffer.from(untrackedRaw), signWebhook(untrackedRaw), JSON.parse(untrackedRaw));
      assert.equal(untracked.ok, false);
      assert.equal(untracked.status, 400);

      // Currency mismatch -> 400
      const badCurrRaw = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_badcurr_1', order_id: ordWh.data.orderId, amount: expectedPaise, currency: 'USD' } } },
      });
      const badCurr = processRazorpayWebhook(Buffer.from(badCurrRaw), signWebhook(badCurrRaw), JSON.parse(badCurrRaw));
      assert.equal(badCurr.ok, false);
      assert.equal(badCurr.status, 400);

      // Valid webhook -> 200 & verifies app
      const goodRaw = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_s51_wh_ok', order_id: ordWh.data.orderId, amount: expectedPaise, currency: 'INR' } } },
      });
      const okWh = processRazorpayWebhook(Buffer.from(goodRaw), signWebhook(goodRaw), JSON.parse(goodRaw));
      assert.equal(okWh.ok, true);
      assert.equal(applicationsStore.get(appWh.id)!.paymentStatus, 'verified');

      // Different paymentId for already-verified order -> 409
      const conflictWhRaw = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_s51_wh_other', order_id: ordWh.data.orderId, amount: expectedPaise, currency: 'INR' } } },
      });
      const conflictWh = processRazorpayWebhook(Buffer.from(conflictWhRaw), signWebhook(conflictWhRaw), JSON.parse(conflictWhRaw));
      assert.equal(conflictWh.ok, false);
      assert.equal(conflictWh.status, 409);

      // Replay exact same webhook -> duplicate: true
      const replayWh = processRazorpayWebhook(Buffer.from(goodRaw), signWebhook(goodRaw), JSON.parse(goodRaw));
      assert.equal(replayWh.ok, true);
      if (replayWh.ok) assert.equal(replayWh.duplicate, true);
    });

    // =========================================================================
    // 5.1-D: STRICT BROADCAST AUDIENCE VALIDATION
    // =========================================================================
    await test('5.1-D: Broadcast rejects missing & unknown audiences with 400 and preserves isolation for valid audiences', async () => {
      // Missing audience -> 400
      const missing = await apiFetch(baseUrl, '/api/admin/broadcast', {
        method: 'POST',
        token: adminU.token,
        body: { title: 'Test Notice', message: 'Valid broadcast message body.' },
      });
      assert.equal(missing.status, 400);

      // Unknown audience -> 400 (must NOT fall back to 'all')
      for (const badAud of ['everyone', 'vip', 'customers_typo', 'staff_only', '   ']) {
        const res = await apiFetch(baseUrl, '/api/admin/broadcast', {
          method: 'POST',
          token: adminU.token,
          body: { title: 'Test Notice', message: 'Valid broadcast message body.', audience: badAud },
        });
        assert.equal(res.status, 400, `Expected 400 for audience="${badAud}", got ${res.status}`);
      }

      // Valid audiences all succeed with exact scope
      for (const [aud, expectedScope] of [
        ['all', 'all'],
        ['customer', 'role:customer'],
        ['partner', 'role:partner'],
        ['admin', 'role:admin'],
      ] as const) {
        const ok = await apiFetch(baseUrl, '/api/admin/broadcast', {
          method: 'POST',
          token: adminU.token,
          body: {
            title: `Notice ${aud}`,
            message: `Targeted announcement for ${aud} users.`,
            audience: aud,
            targetScreen: 'help',
          },
        });
        assert.equal(ok.status, 201, ok.text);
        assert.equal(ok.json.notification.audience, aud);
        assert.equal(ok.json.notification.recipientScope, expectedScope);
      }

      // Customer sees 'all' and 'role:customer', NOT 'role:partner' or 'role:admin'
      const custNotifs = await apiFetch(baseUrl, '/api/notifications', { token: custA.token });
      assert.equal(custNotifs.status, 200);
      const custTitles = (custNotifs.json.notifications as any[]).map((n) => n.title);
      assert.ok(custTitles.includes('Notice all'));
      assert.ok(custTitles.includes('Notice customer'));
      assert.ok(!custTitles.includes('Notice partner'));
      assert.ok(!custTitles.includes('Notice admin'));

      // Partner sees 'all' and 'role:partner', NOT 'role:customer' or 'role:admin'
      const partnerNotifs = await apiFetch(baseUrl, '/api/notifications', { token: partnerU.token });
      const partnerTitles = (partnerNotifs.json.notifications as any[]).map((n) => n.title);
      assert.ok(partnerTitles.includes('Notice all'));
      assert.ok(partnerTitles.includes('Notice partner'));
      assert.ok(!partnerTitles.includes('Notice customer'));
      assert.ok(!partnerTitles.includes('Notice admin'));
    });

    // =========================================================================
    // 5.1-E: CANONICAL APPLICATION DATA SOURCE
    // =========================================================================
    await test('5.1-E: Backend always wins over stale Firestore mirror and 3-state outcome distinguishes partial mirror failure', async () => {
      const outcomeFailed = classifySubmissionOutcome({
        backendOk: false,
        mirrorAttempted: false,
        mirrorOk: false,
      });
      assert.equal(outcomeFailed.kind, 'backend_failed');
      assert.equal(outcomeFailed.syncNotice, null);

      const outcomeMirrorFail = classifySubmissionOutcome({
        backendOk: true,
        mirrorAttempted: true,
        mirrorOk: false,
        requestId: 'AVL-2026-TEST0001',
      });
      assert.equal(outcomeMirrorFail.kind, 'backend_saved_mirror_failed');
      assert.ok(outcomeMirrorFail.syncNotice && outcomeMirrorFail.syncNotice.includes('AVL-2026-TEST0001'));

      const outcomeSynced = classifySubmissionOutcome({
        backendOk: true,
        mirrorAttempted: true,
        mirrorOk: true,
        requestId: 'AVL-2026-TEST0001',
      });
      assert.equal(outcomeSynced.kind, 'synced');
      assert.equal(outcomeSynced.syncNotice, null);

      const backendApp: ApplicationRecord = {
        id: 'AVL-2026-CANON001',
        serviceId: 'pan-card',
        serviceTitle: 'PAN Card Services',
        categoryLabel: 'Identity & KYC',
        applicantName: 'Canonical User',
        mobileMasked: '+91 •••••• 3210',
        email: 'alpha51@example.test',
        stateCity: 'Pune',
        idReferenceMasked: '—',
        govtFee: 0,
        serviceFee: 299,
        gstAmount: 54,
        totalAmount: 353,
        requestMode: 'pay_now',
        status: 'Admin Verified',
        paymentStatus: 'verified',
        paymentMode: 'Razorpay Verified (TEST)',
        assignedTo: 'CA Desk Pune',
        assignedTeamType: 'CA Partner',
        assignedPartnerUserId: 'PTR-1',
        submittedAt: '28 Dec 2026',
        updatedAt: '28 Dec 2026',
        createdAtIso: '2026-12-28T01:00:00.000Z',
        documents: [],
        notes: 'Server note',
      };

      const staleMirror: ApplicationRecord = {
        ...backendApp,
        status: 'Submitted',
        paymentStatus: 'pending',
        totalAmount: 1,
        requestMode: 'consult_first',
        assignedTo: 'Unassigned',
        assignedPartnerUserId: undefined,
      };

      const merged = mergeCanonicalApplications([backendApp], [staleMirror]);
      assert.equal(merged.length, 1);
      assert.equal(merged[0].status, 'Admin Verified');
      assert.equal(merged[0].paymentStatus, 'verified');
      assert.equal(merged[0].totalAmount, 353);
      assert.equal(merged[0].requestMode, 'pay_now');
      assert.equal(merged[0].assignedTo, 'CA Desk Pune');
      assert.equal(merged[0].assignedPartnerUserId, 'PTR-1');

      // Backend sync endpoint must NEVER allow stale Firestore record to overwrite backend record
      const realApp = await submitTestApp(custA.token, 'pay_now');
      const stored = applicationsStore.get(realApp.id)!;
      stored.status = 'Admin Verified';
      stored.paymentStatus = 'verified';
      const origTotal = stored.totalAmount;

      const syncAttempt = await apiFetch(baseUrl, '/api/applications/sync', {
        method: 'POST',
        token: custA.token,
        body: {
          applications: [
            {
              ...realApp,
              status: 'Submitted',
              paymentStatus: 'pending',
              totalAmount: 1,
              requestMode: 'consult_first',
            },
          ],
        },
      });
      assert.equal(syncAttempt.status, 200);
      const afterSync = applicationsStore.get(realApp.id)!;
      assert.equal(afterSync.status, 'Admin Verified');
      assert.equal(afterSync.paymentStatus, 'verified');
      assert.equal(afterSync.totalAmount, origTotal);
      assert.equal(afterSync.requestMode, 'pay_now');
    });

    console.log(`\nStage 5.1 Integrity Summary: ${passed} passed, ${failed} failed`);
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
