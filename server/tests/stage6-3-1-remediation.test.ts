/**
 * AVELON — Stage 6.3.1 Financial Integrity, Security Consistency,
 * Partner Operations, Pagination, PWA Optimization & Production Startup Test Suite
 *
 * Covers ALL 15 required Stage 6.3.1 regression scenarios (isolated local_journal, zero live charges, zero real PII):
 *  1. Partial-refund revenue reconciliation (FIN-01)
 *  2. Full-refund accounting (FIN-01)
 *  3. Duplicate refund prevention (FIN-01 & FIN-03 idempotency key)
 *  4. Admin refund authorization & unconfigured 503 honesty + live-mode block (FIN-03)
 *  5. Refund webhook reconciliation (refund.processed settling pending refund & refund.failed)
 *  6. Manual payment verification evidence & duplicate reference prevention (OPS-01)
 *  7. Locked-account enforcement for Firebase auth (SEC-01)
 *  8. Locked-account enforcement for opaque sessions (SEC-01)
 *  9. Partner suspension (OPS-02)
 * 10. Partner reactivation (OPS-02)
 * 11. Existing assignment restrictions & explicit reassignment policy (OPS-02)
 * 12. Paginated application listings (SCALE-01: admin, partner, customer)
 * 13. Paginated payout records, payment ledger & support tickets (SCALE-01 + FIN-02 secret hygiene)
 * 14. PWA caching behaviour (PERF-01: admin & heavy PDF/chart chunks excluded; /api/* NetworkOnly)
 * 15. Production build and startup env validation (OPS-03: safe fail on invalid/missing config)
 *
 * Run: npx tsx server/tests/stage6-3-1-remediation.test.ts
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

interface TestResult {
  group: string;
  name: string;
  passed: boolean;
  detail?: string;
}

const results: TestResult[] = [];

async function test(group: string, name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ group, name, passed: true });
    console.log(`  PASS  [${group}] ${name}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ group, name, passed: false, detail });
    console.error(`  FAIL  [${group}] ${name}: ${detail}`);
  }
}

async function apiFetch(
  baseUrl: string,
  urlPath: string,
  opts: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.rawBody !== undefined) {
    body = opts.rawBody;
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: opts.method || 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

function signWebhook(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-3-1-'));
  const webhookSecret = 'whsec_stage6_3_1_test_secret_987654';
  const adminBootstrapToken = 'bt_stage6_3_1_token_123456';

  process.env.NODE_ENV = 'test';
  process.env.AVELON_TEST_MODE = '1';
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.AVELON_STATE_PATH = path.join(tmpDir, 'operational-state.json');
  process.env.AVELON_VAULT_DIR = path.join(tmpDir, 'vault');
  process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;
  process.env.RAZORPAY_KEY_ID = '';
  process.env.RAZORPAY_KEY_SECRET = '';
  process.env.ADMIN_BOOTSTRAP_TOKEN = adminBootstrapToken;

  const { validateStartupEnvironment } = await import('../config/env.js');
  const { setFirebaseTokenVerifierForTest } = await import('../middleware/auth.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const {
    getActiveCatalogue,
    initializeCataloguePersistence,
  } = await import('../repositories/catalogueRepo.js');
  const {
    accountRestrictionsStore,
    applicationsStore,
    auditLogStore,
    flushOperationalStateAsync,
    initializePersistence,
    markAccountRestrictionDirty,
    markApplicationDirty,
    markPaymentDirty,
    markUserDirty,
    paymentTransactionsStore,
    usersStore,
  } = await import('../repositories/store.js');
  const { apiRouter } = await import('../routes/index.js');
  const { setRazorpayRefundTransportForTest } = await import('../services/paymentService.js');

  await initializePersistence();
  await initializeCataloguePersistence();

  const expressApp = express();
  expressApp.use(
    express.json({
      limit: '4mb',
      verify: (req, _res, buf) => {
        const urlPath = String(req.url || '').split('?')[0];
        if (urlPath === '/api/payments/webhook') {
          (req as any).rawBody = Buffer.from(buf);
        }
      },
    })
  );
  expressApp.use('/api', apiRouter);
  expressApp.use('/api', errorHandler);

  const server = http.createServer(expressApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Seed Admin
    const adminPasscode = 'AdminPass!631Strong';
    const adminClaim = await apiFetch(baseUrl, '/api/auth/admin/claim', {
      method: 'POST',
      body: {
        bootstrapToken: adminBootstrapToken,
        fullName: 'Stage 6.3.1 Admin',
        passcode: adminPasscode,
        confirmPasscode: adminPasscode,
        consentAccepted: true,
      },
    });
    assert.equal(adminClaim.status, 201, `admin claim failed: ${adminClaim.text}`);
    const adminToken: string = adminClaim.json.token;

    // Seed Customer A & Customer B
    const custAReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Alpha',
        email: 'cust.alpha631@test.avelon.local',
        phone: '9876500111',
        password: 'CustAlpha!631Pass',
        consentAccepted: true,
      },
    });
    assert.equal(custAReg.status, 201, `custA register failed: ${custAReg.text}`);
    const custAToken: string = custAReg.json.token;
    const custAId: string = custAReg.json.user.id;

    const custBReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Beta',
        email: 'cust.beta631@test.avelon.local',
        phone: '9876500222',
        password: 'CustBeta!631Pass',
        consentAccepted: true,
      },
    });
    assert.equal(custBReg.status, 201, `custB register failed: ${custBReg.text}`);
    const custBToken: string = custBReg.json.token;
    const custBId: string = custBReg.json.user.id;

    // Seed Staff (via admin promotion in store for RBAC refund test)
    const staffReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Ops Staff',
        email: 'staff631@test.avelon.local',
        phone: '9876500333',
        password: 'StaffOps!631Pass',
        consentAccepted: true,
      },
    });
    assert.equal(staffReg.status, 201, `staff register failed: ${staffReg.text}`);
    const staffToken: string = staffReg.json.token;
    const staffUser = usersStore.get(staffReg.json.user.id)!;
    staffUser.role = 'staff';
    markUserDirty(staffUser);
    await flushOperationalStateAsync();

    // Seed Partner
    const partnerReg = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Partner One',
        email: 'partner631@test.avelon.local',
        phone: '9876500444',
        password: 'PartnerOne!631Pass',
        businessName: 'Alpha Legal Desk',
        specialty: 'CA Partner',
        city: 'Pune',
        consentAccepted: true,
      },
    });
    assert.equal(partnerReg.status, 201, `partner apply failed: ${partnerReg.text}`);
    const partnerId: string = partnerReg.json.user.id;
    let partnerToken: string = partnerReg.json.token;

    // Approve partner
    const approveRes = await apiFetch(baseUrl, `/api/admin/partners/${partnerId}/decision`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'approve', reason: 'KYC verified' },
    });
    assert.equal(approveRes.status, 200, approveRes.text);
    assert.equal(approveRes.json.partner.partnerDetails.status, 'approved');

    const catalogue = getActiveCatalogue();
    const paidService = catalogue.services.find(
      (s) => s.active !== false && s.options.some((o) => o.active !== false && o.feeAmount > 0)
    )!;
    const paidOption = paidService.options.find((o) => o.active !== false && o.feeAmount > 0)!;

    // Helper: create a basic application for a customer via API
    async function createApp(token: string, applicantName: string) {
      const res = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'pay_now',
          applicantName,
          phone: '9876500111',
          consentAccepted: true,
        },
      });
      assert.equal(res.status, 201, `createApp failed: ${res.text}`);
      return res.json.application;
    }

    // -----------------------------------------------------------------------
    // 1. Partial-refund revenue reconciliation (FIN-01)
    // -----------------------------------------------------------------------
    const partialApp = await createApp(custAToken, 'Partial Refund Applicant');
    const partialOrderId = 'order_631_PARTIAL';
    const partialPaymentId = 'pay_631_PARTIAL';
    const partialTotalInr = 1000;
    const partialTotalPaise = partialTotalInr * 100;

    // Normalize app totals cleanly for exact arithmetic checks
    const appRecPartial = applicationsStore.get(partialApp.id)!;
    appRecPartial.govtFee = 200;
    appRecPartial.serviceFee = 700;
    appRecPartial.gstAmount = 100;
    appRecPartial.totalAmount = partialTotalInr;
    appRecPartial.paymentStatus = 'successful';
    appRecPartial.paymentVerificationSource = 'gateway';
    appRecPartial.razorpayOrderId = partialOrderId;
    appRecPartial.razorpayPaymentId = partialPaymentId;
    markApplicationDirty(appRecPartial);

    paymentTransactionsStore.set(partialOrderId, {
      id: 'TX-631-PARTIAL',
      orderId: partialOrderId,
      paymentId: partialPaymentId,
      applicationId: partialApp.id,
      ownerId: custAId,
      serviceId: appRecPartial.serviceId,
      serviceOptionId: paidOption.id,
      serviceTitle: appRecPartial.serviceTitle,
      expectedAmountPaise: partialTotalPaise,
      currency: 'INR',
      mode: 'test',
      status: 'successful',
      receipt: 'RCPT-631-PARTIAL',
      govtFee: 200,
      serviceFee: 700,
      gstAmount: 100,
      totalAmount: partialTotalInr,
      refundState: 'none',
      reconciliationStatus: 'reconciled',
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      verifiedAtIso: new Date().toISOString(),
    });
    markPaymentDirty(paymentTransactionsStore.get(partialOrderId)!);

    // Also create a second captured order for full refund test
    const fullApp = await createApp(custAToken, 'Full Refund Applicant');
    const fullOrderId = 'order_631_FULL';
    const fullPaymentId = 'pay_631_FULL';
    const appRecFull = applicationsStore.get(fullApp.id)!;
    appRecFull.govtFee = 100;
    appRecFull.serviceFee = 400;
    appRecFull.gstAmount = 0;
    appRecFull.totalAmount = 500;
    appRecFull.paymentStatus = 'successful';
    appRecFull.paymentVerificationSource = 'gateway';
    appRecFull.razorpayOrderId = fullOrderId;
    appRecFull.razorpayPaymentId = fullPaymentId;
    markApplicationDirty(appRecFull);

    paymentTransactionsStore.set(fullOrderId, {
      id: 'TX-631-FULL',
      orderId: fullOrderId,
      paymentId: fullPaymentId,
      applicationId: fullApp.id,
      ownerId: custAId,
      serviceId: appRecFull.serviceId,
      serviceOptionId: paidOption.id,
      serviceTitle: appRecFull.serviceTitle,
      expectedAmountPaise: 50000,
      currency: 'INR',
      mode: 'test',
      status: 'successful',
      receipt: 'RCPT-631-FULL',
      govtFee: 100,
      serviceFee: 400,
      gstAmount: 0,
      totalAmount: 500,
      refundState: 'none',
      reconciliationStatus: 'reconciled',
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      verifiedAtIso: new Date().toISOString(),
    });
    markPaymentDirty(paymentTransactionsStore.get(fullOrderId)!);
    await flushOperationalStateAsync();

    // -----------------------------------------------------------------------
    // 4. Admin refund authorization & unconfigured 503 honesty (FIN-03)
    // -----------------------------------------------------------------------
    await test('FIN-03', 'Refund endpoint blocks customer/partner/staff and returns honest 503 when unconfigured', async () => {
      for (const tok of [custAToken, partnerToken, staffToken]) {
        const denied = await apiFetch(baseUrl, `/api/admin/payments/${partialOrderId}/refund`, {
          method: 'POST',
          token: tok,
          body: { amountPaise: 10000, reason: 'Unauthorized attempt', idempotencyKey: 'idem-unauth-1' },
        });
        assert.equal(denied.status, 403, `expected 403, got ${denied.status}`);
      }

      // Admin without Razorpay TEST credentials or test transport must get 503 (never fake success)
      const uncfg = await apiFetch(baseUrl, `/api/admin/payments/${partialOrderId}/refund`, {
        method: 'POST',
        token: adminToken,
        body: { amountPaise: 10000, reason: 'No creds check', idempotencyKey: 'idem-nocreds-1' },
      });
      assert.equal(uncfg.status, 503, `expected 503, got ${uncfg.status}: ${uncfg.text}`);

      // Live-mode payment is explicitly blocked (403)
      const liveTx = {
        ...paymentTransactionsStore.get(partialOrderId)!,
        id: 'TX-631-LIVE',
        orderId: 'order_631_LIVE',
        paymentId: 'pay_631_LIVE',
        mode: 'live' as const,
      };
      paymentTransactionsStore.set(liveTx.orderId, liveTx);
      const liveBlocked = await apiFetch(baseUrl, `/api/admin/payments/${liveTx.orderId}/refund`, {
        method: 'POST',
        token: adminToken,
        body: { amountPaise: 1000, reason: 'Attempt live refund', idempotencyKey: 'idem-live-1' },
      });
      assert.equal(liveBlocked.status, 403);
      paymentTransactionsStore.delete(liveTx.orderId);
    });

    // -----------------------------------------------------------------------
    // 1. Partial-refund revenue reconciliation (FIN-01)
    // -----------------------------------------------------------------------
    await test('FIN-01', 'Partial refund excludes refunded portion from net realized revenue and reconciles ledger', async () => {
      const payload = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_631_PART_1',
              payment_id: partialPaymentId,
              amount: 40000, // ₹400 of ₹1000
              currency: 'INR',
              status: 'processed',
            },
          },
          payment: {
            entity: {
              id: partialPaymentId,
              order_id: partialOrderId,
              amount: partialTotalPaise,
              amount_refunded: 40000,
              currency: 'INR',
            },
          },
        },
      });
      const whRes = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(payload, webhookSecret) },
        rawBody: payload,
      });
      assert.equal(whRes.status, 200, whRes.text);

      const analytics = await apiFetch(baseUrl, '/api/admin/analytics', { token: adminToken });
      assert.equal(analytics.status, 200);
      const r = analytics.json.reconciliation;
      assert.equal(r.grossCapturedAmountPaise, 150000); // ₹1000 + ₹500
      assert.equal(r.refundedAmountPaise, 40000); // ₹400
      assert.equal(r.netRealizedAmountPaise, 110000); // ₹600 + ₹500
      assert.equal(r.pendingReconciliationAmountPaise, 60000); // ₹600 remaining on partial tx
      assert.equal(r.ledgerReconciled, true);
      // Realized service revenue should be 60% of 700 (=420) + 400 = 820 (not 1100!)
      assert.equal(analytics.json.totals.totalServiceRevenue, 820);
      assert.equal(analytics.json.totals.partialRefundApplications, 1);
    });

    // -----------------------------------------------------------------------
    // 2. Full-refund accounting (FIN-01)
    // -----------------------------------------------------------------------
    await test('FIN-01', 'Full refund zeros realized revenue for that payment and preserves gross captured history', async () => {
      const payload = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_631_FULL_1',
              payment_id: fullPaymentId,
              amount: 50000,
              currency: 'INR',
              status: 'processed',
            },
          },
          payment: {
            entity: {
              id: fullPaymentId,
              order_id: fullOrderId,
              amount: 50000,
              amount_refunded: 50000,
              currency: 'INR',
            },
          },
        },
      });
      const whRes = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(payload, webhookSecret) },
        rawBody: payload,
      });
      assert.equal(whRes.status, 200, whRes.text);

      const analytics = await apiFetch(baseUrl, '/api/admin/analytics', { token: adminToken });
      const r = analytics.json.reconciliation;
      assert.equal(r.grossCapturedAmountPaise, 150000); // historical preserved
      assert.equal(r.refundedAmountPaise, 90000); // ₹400 + ₹500
      assert.equal(r.netRealizedAmountPaise, 60000); // ₹600 remaining
      assert.equal(r.ledgerReconciled, true);
      assert.equal(analytics.json.totals.refundedApplications, 1);
      assert.equal(analytics.json.totals.totalServiceRevenue, 420); // only 60% of ₹700
    });

    // -----------------------------------------------------------------------
    // 3 & 5. Duplicate refund prevention + webhook reconciliation (FIN-03)
    // -----------------------------------------------------------------------
    await test('FIN-03', 'Duplicate refund prevention via idempotency key & webhook reconciliation (pending -> processed, failed)', async () => {
      let transportCalls = 0;
      setRazorpayRefundTransportForTest(async (req) => {
        transportCalls += 1;
        if (req.idempotencyKey === 'idem-fail-631') {
          return { ok: false, status: 400, providerStatus: 'failed', error: 'Insufficient balance in test pool' };
        }
        return {
          ok: true,
          status: 200,
          providerRefundId: 'rfnd_631_PENDING_2',
          providerStatus: 'pending',
        };
      });

      try {
        // Initiate pending partial refund of ₹200 (20000 paise) on partialOrderId
        const req1 = await apiFetch(baseUrl, `/api/admin/payments/${partialOrderId}/refund`, {
          method: 'POST',
          token: adminToken,
          body: {
            amountPaise: 20000,
            reason: 'Customer fee adjustment',
            idempotencyKey: 'idem-pend-631',
          },
        });
        assert.equal(req1.status, 201, req1.text);
        assert.equal(req1.json.refundRequest.status, 'pending');
        assert.equal(transportCalls, 1);

        // Retry with same idempotencyKey MUST return duplicate without calling provider again
        const reqDup = await apiFetch(baseUrl, `/api/admin/payments/${partialOrderId}/refund`, {
          method: 'POST',
          token: adminToken,
          body: {
            amountPaise: 20000,
            reason: 'Customer fee adjustment',
            idempotencyKey: 'idem-pend-631',
          },
        });
        assert.equal(reqDup.status, 200);
        assert.equal(reqDup.json.duplicate, true);
        assert.equal(transportCalls, 1);

        // Exceeding remaining refundable amount (1000 - 400 refunded - 200 pending = 400 remaining) must be blocked (409)
        const tooHigh = await apiFetch(baseUrl, `/api/admin/payments/${partialOrderId}/refund`, {
          method: 'POST',
          token: adminToken,
          body: {
            amountPaise: 50000,
            reason: 'Over-refund attempt',
            idempotencyKey: 'idem-over-631',
          },
        });
        assert.equal(tooHigh.status, 409);

        // Provider failure marks refund request failed cleanly
        const failRes = await apiFetch(baseUrl, `/api/admin/payments/${partialOrderId}/refund`, {
          method: 'POST',
          token: adminToken,
          body: {
            amountPaise: 10000,
            reason: 'Test failure path',
            idempotencyKey: 'idem-fail-631',
          },
        });
        assert.equal(failRes.status, 400);
        assert.equal(failRes.json.refundRequest.status, 'failed');

        // Reconcile pending refund via signed refund.processed webhook
        const whPayload = JSON.stringify({
          event: 'refund.processed',
          payload: {
            refund: {
              entity: {
                id: 'rfnd_631_PENDING_2',
                payment_id: partialPaymentId,
                amount: 20000,
                currency: 'INR',
                status: 'processed',
              },
            },
            payment: {
              entity: {
                id: partialPaymentId,
                order_id: partialOrderId,
                amount: partialTotalPaise,
                amount_refunded: 60000,
                currency: 'INR',
              },
            },
          },
        });
        const whOk = await apiFetch(baseUrl, '/api/payments/webhook', {
          method: 'POST',
          headers: { 'x-razorpay-signature': signWebhook(whPayload, webhookSecret) },
          rawBody: whPayload,
        });
        assert.equal(whOk.status, 200, whOk.text);

        // Duplicate webhook delivery must be acknowledged idempotently (no double counting!)
        const whDup = await apiFetch(baseUrl, '/api/payments/webhook', {
          method: 'POST',
          headers: { 'x-razorpay-signature': signWebhook(whPayload, webhookSecret) },
          rawBody: whPayload,
        });
        assert.equal(whDup.status, 200);
        assert.equal(whDup.json.duplicate, true);

        const txAfter = paymentTransactionsStore.get(partialOrderId)!;
        assert.equal(txAfter.refundedTotalPaise, 60000);
        assert.equal(txAfter.refundRequests?.find((r) => r.idempotencyKey === 'idem-pend-631')?.status, 'processed');

        // Reconcile a refund.failed webhook event gracefully
        const failWhPayload = JSON.stringify({
          event: 'refund.failed',
          payload: {
            refund: {
              entity: {
                id: 'rfnd_631_ASYNC_FAIL',
                payment_id: partialPaymentId,
                error_description: 'Bank rejected async credit',
              },
            },
          },
        });
        const whFail = await apiFetch(baseUrl, '/api/payments/webhook', {
          method: 'POST',
          headers: { 'x-razorpay-signature': signWebhook(failWhPayload, webhookSecret) },
          rawBody: failWhPayload,
        });
        assert.equal(whFail.status, 200, whFail.text);
        assert.ok(auditLogStore.some((e) => e.action === 'payment_refund_failed'));
      } finally {
        setRazorpayRefundTransportForTest(null);
      }
    });

    // -----------------------------------------------------------------------
    // 6. Manual payment verification evidence & duplicate reference blocking (OPS-01)
    // -----------------------------------------------------------------------
    await test('OPS-01', 'Manual payment verification requires UTR & reason, stores metadata, and blocks duplicate reference reuse', async () => {
      const mApp1 = await createApp(custAToken, 'Manual Pay One');
      const mApp2 = await createApp(custBToken, 'Manual Pay Two');

      const missingEvidence = await apiFetch(
        baseUrl,
        `/api/admin/applications/${mApp1.id}/verify-payment`,
        { method: 'POST', token: adminToken, body: { decision: 'verify' } }
      );
      assert.equal(missingEvidence.status, 400);

      const verify1 = await apiFetch(
        baseUrl,
        `/api/admin/applications/${mApp1.id}/verify-payment`,
        {
          method: 'POST',
          token: adminToken,
          body: {
            decision: 'verify',
            referenceNumber: 'UTR631000999888',
            reason: 'Matched HDFC statement line 42',
            evidenceNote: 'Screenshot archived offline',
          },
        }
      );
      assert.equal(verify1.status, 200, verify1.text);
      assert.equal(verify1.json.application.paymentVerificationSource, 'manual');
      assert.equal(verify1.json.application.manualPaymentVerification.verifiedByLabel, 'Stage 6.3.1 Admin');

      // Duplicate UTR on another application (even lowercase with spaces) MUST be blocked (409)
      const dupRef = await apiFetch(
        baseUrl,
        `/api/admin/applications/${mApp2.id}/verify-payment`,
        {
          method: 'POST',
          token: adminToken,
          body: {
            decision: 'verify',
            referenceNumber: 'utr 631000999888',
            reason: 'Attempting reuse',
          },
        }
      );
      assert.equal(dupRef.status, 409, dupRef.text);
      assert.ok(auditLogStore.some((e) => e.action === 'manual_payment_duplicate_ref_blocked'));
    });

    // -----------------------------------------------------------------------
    // 7 & 8. Locked-account consistency across BOTH Firebase & Opaque Session auth (SEC-01)
    // -----------------------------------------------------------------------
    await test('SEC-01', 'Locked account is blocked identically (403) on BOTH opaque sessions and Firebase bearer tokens', async () => {
      const custBUser = usersStore.get(custBId)!;
      const origStatus = custBUser.status;
      custBUser.status = 'locked';
      markUserDirty(custBUser);
      await flushOperationalStateAsync();

      setFirebaseTokenVerifierForTest(async (tok) => {
        if (tok === 'mock.firebase.locked') {
          return {
            uid: custBId,
            email: custBUser.email,
            name: custBUser.fullName,
            emailVerified: true,
            authTimeMs: Date.now(),
            iatMs: Date.now(),
          };
        }
        return null;
      });

      try {
        // Test 8: Opaque session
        const opaqueRes = await apiFetch(baseUrl, '/api/auth/me', { token: custBToken });
        assert.equal(opaqueRes.status, 403, `expected 403 for locked opaque session, got ${opaqueRes.status}`);

        // Test 7: Firebase auth
        const fbRes = await apiFetch(baseUrl, '/api/auth/me', {
          headers: {
            Authorization: 'Bearer mock.firebase.locked',
            'X-Avelon-Auth-Type': 'firebase',
          },
        });
        assert.equal(fbRes.status, 403, `expected 403 for locked Firebase token, got ${fbRes.status}`);
        assert.equal(opaqueRes.json.error, fbRes.json.error);

        // Also test restriction store locked flag while user.status === 'active'
        custBUser.status = 'active';
        markUserDirty(custBUser);
        accountRestrictionsStore.set(custBId, {
          uid: custBId,
          status: 'locked',
          reason: 'Risk review hold',
          requestedAtIso: new Date().toISOString(),
          lifecycleState: 'none',
          retentionDays: 30,
        });
        markAccountRestrictionDirty(accountRestrictionsStore.get(custBId)!);
        await flushOperationalStateAsync();

        const opaqueRestr = await apiFetch(baseUrl, '/api/auth/me', { token: custBToken });
        const fbRestr = await apiFetch(baseUrl, '/api/auth/me', {
          headers: {
            Authorization: 'Bearer mock.firebase.locked',
            'X-Avelon-Auth-Type': 'firebase',
          },
        });
        assert.equal(opaqueRestr.status, 403);
        assert.equal(fbRestr.status, 403);
      } finally {
        setFirebaseTokenVerifierForTest(null);
        accountRestrictionsStore.delete(custBId);
        custBUser.status = origStatus;
        markUserDirty(custBUser);
        await flushOperationalStateAsync();
      }
    });

    // -----------------------------------------------------------------------
    // 9, 10, 11. Partner suspension, reactivation & existing assignment restrictions (OPS-02)
    // -----------------------------------------------------------------------
    await test('OPS-02', 'Partner suspend revokes access/sessions, blocks assignments, handles open cases & reactivates cleanly', async () => {
      const assignedApp = await createApp(custAToken, 'Partner Lifecycle Case');
      const assignRes = await apiFetch(baseUrl, `/api/admin/applications/${assignedApp.id}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId: partnerId },
      });
      assert.equal(assignRes.status, 200, assignRes.text);

      // Partner can read assigned app while approved
      const preSuspendList = await apiFetch(baseUrl, '/api/partner/applications', { token: partnerToken });
      assert.equal(preSuspendList.status, 200);
      assert.ok(preSuspendList.json.applications.some((a: any) => a.id === assignedApp.id));

      // Suspend partner (without reassignTo -> explicit admin_reassignment_required policy)
      const suspendRes = await apiFetch(baseUrl, `/api/admin/partners/${partnerId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'suspend', reason: 'Temporary compliance check' },
      });
      assert.equal(suspendRes.status, 200, suspendRes.text);
      assert.equal(suspendRes.json.partner.partnerDetails.status, 'suspended');
      assert.ok(suspendRes.json.openAssignmentIds.includes(assignedApp.id));
      assert.equal(suspendRes.json.assignmentPolicy, 'admin_reassignment_required');
      assert.ok(suspendRes.json.revokedSessionsCount >= 1);

      // Old session revoked (401)
      const oldSessRes = await apiFetch(baseUrl, '/api/partner/applications', { token: partnerToken });
      assert.equal(oldSessRes.status, 401);

      // Re-login as suspended partner -> operational routes MUST return 403
      const suspendedLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: {
          email: 'partner631@test.avelon.local',
          password: 'PartnerOne!631Pass',
          portal: 'partner',
        },
      });
      if (suspendedLogin.status === 200 && suspendedLogin.json?.token) {
        const suspToken = suspendedLogin.json.token;
        const blockedList = await apiFetch(baseUrl, '/api/partner/applications', { token: suspToken });
        assert.equal(blockedList.status, 403);
        const blockedMut = await apiFetch(
          baseUrl,
          `/api/partner/applications/${assignedApp.id}/status`,
          { method: 'POST', token: suspToken, body: { status: 'Processing' } }
        );
        assert.equal(blockedMut.status, 403);
        const blockedPayouts = await apiFetch(baseUrl, '/api/partner/payouts', { token: suspToken });
        assert.equal(blockedPayouts.status, 403);
      }

      // Admin cannot assign new app to suspended partner (400)
      const newApp = await createApp(custAToken, 'Blocked Assign Case');
      const blockedAssign = await apiFetch(baseUrl, `/api/admin/applications/${newApp.id}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId: partnerId },
      });
      assert.equal(blockedAssign.status, 400);

      // Reactivate partner
      const reactRes = await apiFetch(baseUrl, `/api/admin/partners/${partnerId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'reactivate', reason: 'Compliance check cleared' },
      });
      assert.equal(reactRes.status, 200, reactRes.text);
      assert.equal(reactRes.json.partner.partnerDetails.status, 'approved');

      // Re-login after reactivation works and history preserved
      const reactLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: {
          email: 'partner631@test.avelon.local',
          password: 'PartnerOne!631Pass',
        },
      });
      assert.equal(reactLogin.status, 200, reactLogin.text);
      partnerToken = reactLogin.json.token;
      const postReactList = await apiFetch(baseUrl, '/api/partner/applications', { token: partnerToken });
      assert.equal(postReactList.status, 200);
      assert.equal(reactRes.json.partner.partnerDetails.lifecycleHistory.length >= 3, true);

      // Suspend WITH explicit reassignTo: 'Internal Ops'
      const suspendReassign = await apiFetch(baseUrl, `/api/admin/partners/${partnerId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'suspend', reason: 'Offboarding', reassignTo: 'Internal Ops' },
      });
      assert.equal(suspendReassign.status, 200);
      assert.ok(suspendReassign.json.reassignedAppIds.includes(assignedApp.id));
      assert.equal(applicationsStore.get(assignedApp.id)?.assignedTo, 'Internal Ops');
      assert.equal(applicationsStore.get(assignedApp.id)?.assignedPartnerUserId, undefined);
    });

    // -----------------------------------------------------------------------
    // 12 & 13. Pagination across applications, payouts, payment ledger & tickets (SCALE-01 + FIN-02)
    // -----------------------------------------------------------------------
    await test('SCALE-01', 'Server-side pagination returns exact slices with no duplicates/missing rows across apps, payouts, tickets, and payment ledger', async () => {
      // Seed 6 tickets
      for (let i = 0; i < 6; i++) {
        await apiFetch(baseUrl, '/api/tickets', {
          method: 'POST',
          token: custAToken,
          body: { subject: `Pagination Ticket ${i}`, message: 'Testing stable pagination ordering', category: 'Other' },
        });
      }

      // Admin applications pagination (page size 2)
      const seenAppIds = new Set<string>();
      let offset = 0;
      let totalApps = 0;
      for (let page = 0; page < 20; page++) {
        const res = await apiFetch(baseUrl, `/api/admin/applications?limit=2&offset=${offset}`, {
          token: adminToken,
        });
        assert.equal(res.status, 200);
        totalApps = res.json.total;
        for (const a of res.json.applications) {
          assert.equal(seenAppIds.has(a.id), false, `duplicate app id ${a.id}`);
          seenAppIds.add(a.id);
        }
        if (!res.json.hasMore) break;
        offset = res.json.nextOffset;
      }
      assert.equal(seenAppIds.size, totalApps);
      assert.ok(totalApps >= 5);

      // Customer applications pagination
      const myPage = await apiFetch(baseUrl, '/api/applications/mine?limit=2&offset=0', {
        token: custAToken,
      });
      assert.equal(myPage.status, 200);
      assert.equal(myPage.json.applications.length, 2);
      assert.equal(myPage.json.pagination.limit, 2);
      assert.equal(myPage.json.hasMore, true);

      // Admin tickets pagination
      const tktPage1 = await apiFetch(baseUrl, '/api/admin/tickets?limit=4&offset=0', { token: adminToken });
      const tktPage2 = await apiFetch(baseUrl, '/api/admin/tickets?limit=4&offset=4', { token: adminToken });
      assert.equal(tktPage1.status, 200);
      assert.equal(tktPage2.status, 200);
      assert.equal(tktPage1.json.tickets.length, 4);
      assert.equal(tktPage2.json.tickets.length, 2);

      // Admin payouts pagination
      const payOutPage = await apiFetch(baseUrl, '/api/partner/payouts?limit=5&offset=0', {
        token: adminToken,
      });
      assert.equal(payOutPage.status, 200);
      assert.ok('pagination' in payOutPage.json);

      // FIN-02 Admin payment reconciliation ledger: search, filter, zero secret leakage
      const ledgerRes = await apiFetch(
        baseUrl,
        `/api/admin/payments?search=${encodeURIComponent(partialOrderId)}&limit=10&offset=0`,
        { token: adminToken }
      );
      assert.equal(ledgerRes.status, 200, ledgerRes.text);
      assert.equal(ledgerRes.json.payments.length, 1);
      assert.equal(ledgerRes.json.payments[0].orderId, partialOrderId);
      assert.equal(ledgerRes.json.payments[0].refundedAmountPaise, 60000);
      assert.equal(ledgerRes.json.payments[0].remainingRefundablePaise, 40000);
      assert.ok(!ledgerRes.text.includes(webhookSecret), 'webhook secret MUST NEVER leak in payment ledger');
    });

    // -----------------------------------------------------------------------
    // 14. PWA caching optimization check (PERF-01)
    // -----------------------------------------------------------------------
    await test('PERF-01', 'Workbox config excludes admin-only and heavy PDF/chart bundles while keeping /api/* NetworkOnly', () => {
      const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
      for (const pattern of [
        'AdminAnalyticsPanel',
        'AdminCatalogueManager',
        'AdminQueueView',
        'AdminWorkflowManager',
        'jspdf',
        'html2canvas',
        'purify',
        'NetworkOnly',
        "registerType: 'autoUpdate'",
      ]) {
        assert.ok(viteCfg.includes(pattern), `vite.config.ts missing expected PWA rule: ${pattern}`);
      }
    });

    // -----------------------------------------------------------------------
    // 15. Production build & startup environment validation (OPS-03)
    // -----------------------------------------------------------------------
    await test('OPS-03', 'Startup env validation fails safely on bad/missing prod config and package.json uses compiled server', () => {
      const badPort = validateStartupEnvironment({ NODE_ENV: 'production', PORT: 'abc', VAULT_ENCRYPTION_KEY: 'a'.repeat(32) });
      assert.equal(badPort.ok, false);

      const missingVault = validateStartupEnvironment({ NODE_ENV: 'production', PORT: '3000' });
      assert.equal(missingVault.ok, false);

      const blockedLive = validateStartupEnvironment({
        NODE_ENV: 'production',
        PORT: '3000',
        VAULT_ENCRYPTION_KEY: 'x'.repeat(32),
        RAZORPAY_KEY_ID: 'rzp_live_123456',
        RAZORPAY_KEY_SECRET: 'secret_123',
      });
      assert.equal(blockedLive.ok, false);

      const blockedLocalJournal = validateStartupEnvironment({
        NODE_ENV: 'production',
        PORT: '3000',
        VAULT_ENCRYPTION_KEY: 'x'.repeat(32),
        PERSISTENCE_BACKEND: 'local_journal',
      });
      assert.equal(blockedLocalJournal.ok, false);

      const validProd = validateStartupEnvironment({
        NODE_ENV: 'production',
        PORT: '3000',
        VAULT_ENCRYPTION_KEY: 'x'.repeat(32),
        PERSISTENCE_BACKEND: 'firestore',
        FIREBASE_PROJECT_ID: 'profound-robot-h5zxv',
      });
      assert.equal(validProd.ok, true);

      const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
      assert.ok(String(pkg.scripts['build:server']).includes('esbuild'));
      assert.ok(String(pkg.scripts.start).includes('dist-server/server.js'));
      assert.equal(pkg.scripts.dev, 'tsx server.ts');
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.3.1 Remediation Suite: ${passed} passed, ${failed} failed (total ${results.length})`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
