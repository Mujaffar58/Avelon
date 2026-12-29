/**
 * AVELON — Stage 6.3 End-to-End Business Operations, Financial Integrity
 * & Release-Readiness Regression Test Suite
 *
 * Tests (sandbox / local_journal — zero real PII, zero live Razorpay):
 * 1. Catalogue baseline integrity (31 categories / 31 services / 157 active options)
 * 2. Partner ops: rejects pending partner assignment (400), allows after Admin approval
 * 3. FIN-01: Partial & full refund.processed webhooks reconcile linked application
 *    paymentStatus, payoutStatus, timeline, notifications, and block payout settlement
 * 4. FIN-01b: Full refund arriving AFTER payout already settled logs clawback warning
 * 5. OPS-01: Completing unpaid, failed, cancelled, or refunded assigned apps never marks
 *    partner payout as payable ("pending") and never passes settlement guard
 * 6. FIN-02: Admin analytics separates realized verified revenue from pending,
 *    refunded, and cancelled/rejected applications
 * 7. SEC-01: Smart Vault decrypted document access records vault_file_accessed audit event
 *    with strict cache/nosniff headers and zero plaintext leakage
 * 8. Support ops: public support config uses manual desk mode (no fabricated contact info)
 *    and ticket internal notes stay stripped from customer responses
 *
 * Run: npx tsx server/tests/stage6-3-business-ops.test.ts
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

function makePdfBuffer(tag = 'AVELON-STAGE6-3'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${tag}\n%%EOF\n`, 'utf8');
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-3-'));
  const webhookSecret = 'whsec_stage6_3_test_secret_123456';
  const adminPasscode = 'Stage63AdminPass!99';

  process.env.NODE_ENV = 'test';
  process.env.AVELON_TEST_MODE = '1';
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.AVELON_STATE_PATH = path.join(tmpDir, 'operational-state.json');
  process.env.AVELON_VAULT_DIR = path.join(tmpDir, 'vault');
  process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;
  process.env.RAZORPAY_KEY_ID = '';
  process.env.RAZORPAY_KEY_SECRET = '';
  process.env.ADMIN_BOOTSTRAP_TOKEN = 'bt_stage6_3_token_987654';
  process.env.AVELON_ADMIN_PASSCODE = adminPasscode;
  process.env.PUBLIC_SUPPORT_EMAIL = '';
  process.env.PUBLIC_SUPPORT_PHONE = '';

  const {
    applicationsStore,
    auditLogStore,
    initializePersistence,
    markApplicationDirty,
    markPaymentDirty,
    notificationsStore,
    paymentTransactionsStore,
    flushOperationalState,
  } = await import('../repositories/store.js');
  const { getActiveCatalogue } = await import('../repositories/catalogueRepo.js');
  const { buildPayoutRow } = await import('../utils/formatting.js');
  const { apiRouter } = await import('../routes/index.js');

  await initializePersistence();

  const app = express();
  app.use(
    express.json({
      limit: '10mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );
  app.use('/api', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  console.log('\n=== AVELON Stage 6.3 Business Operations & Financial Integrity Suite ===\n');

  try {
    const adminClaim = await apiFetch(baseUrl, '/api/auth/admin/claim', {
      method: 'POST',
      body: {
        bootstrapToken: 'bt_stage6_3_token_987654',
        fullName: 'Stage 63 Admin',
        passcode: adminPasscode,
        confirmPasscode: adminPasscode,
        consentAccepted: true,
      },
    });
    assert.equal(adminClaim.status, 201, JSON.stringify(adminClaim.json));
    const adminToken: string = adminClaim.json.token;

    const custReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Priya Test Customer',
        email: 'priya63@example.test',
        password: 'CustomerPassword!63',
        phone: '9811112222',
        consentAccepted: true,
      },
    });
    assert.equal(custReg.status, 201);
    const custToken: string = custReg.json.token;
    const custId: string = custReg.json.user.id;

    const applyPartner = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Vikram Partner',
        email: 'partner63@example.test',
        password: 'PartnerPassword!63',
        phone: '9822223333',
        businessName: 'Vikram Kendra',
        specialty: 'CA Partner',
        city: 'Pune',
        consentAccepted: true,
      },
    });
    assert.equal(applyPartner.status, 201, JSON.stringify(applyPartner.json));
    const partnerUserId: string = applyPartner.json.user.id;

    await test('catalogue', 'Maintains exact 31 categories / 31 services / 157 active options baseline', async () => {
      const cat = getActiveCatalogue();
      const activeCats = cat.categories.filter((c) => c.active !== false);
      const activeSvcs = cat.services.filter((s) => s.active !== false);
      const activeOpts = activeSvcs.reduce(
        (sum, s) => sum + s.options.filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeCats.length, 31);
      assert.equal(activeSvcs.length, 31);
      assert.equal(activeOpts, 157);

      const badSvc = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: 'nonexistent-service-63',
          applicantName: 'Priya Test',
          consentAccepted: true,
        },
      });
      assert.ok(badSvc.status === 400 || badSvc.status === 404);
    });

    const catalogue = getActiveCatalogue();
    const paidService = catalogue.services.find(
      (s) => s.active !== false && s.options.some((o) => o.active !== false && o.feeAmount > 0)
    )!;
    const paidOption = paidService.options.find((o) => o.active !== false && o.feeAmount > 0)!;

    await test('partner-ops', 'Rejects assigning pending partner (400), allows after Admin approval', async () => {
      const subRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'pay_now',
          applicantName: 'Priya Test',
          phone: '9811112222',
          consentAccepted: true,
          contactFollowUpConsent: true,
          contactFollowUpChannel: 'whatsapp_manual',
        },
      });
      assert.equal(subRes.status, 201);
      const tmpAppId = subRes.json.application.id as string;

      const assignPending = await apiFetch(
        baseUrl,
        `/api/admin/applications/${tmpAppId}/assign`,
        { method: 'POST', token: adminToken, body: { partnerUserId } }
      );
      assert.equal(assignPending.status, 400);

      const approve = await apiFetch(
        baseUrl,
        `/api/admin/partners/${partnerUserId}/decision`,
        { method: 'POST', token: adminToken, body: { decision: 'approve' } }
      );
      assert.equal(approve.status, 200);

      const assignApproved = await apiFetch(
        baseUrl,
        `/api/admin/applications/${tmpAppId}/assign`,
        { method: 'POST', token: adminToken, body: { partnerUserId } }
      );
      assert.equal(assignApproved.status, 200);

      await apiFetch(baseUrl, `/api/admin/applications/${tmpAppId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Cancelled', note: 'Setup cleanup' },
      });
    });

    await test('FIN-01', 'Partial & full refund webhooks reconcile application state and block payout settlement', async () => {
      const sub = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'pay_now',
          applicantName: 'Priya Refund Case',
          phone: '9811112222',
          consentAccepted: true,
        },
      });
      assert.equal(sub.status, 201);
      const appId = sub.json.application.id as string;
      const storedApp = applicationsStore.get(appId)!;
      const orderId = 'order_s63_refund_01';
      const paymentId = 'pay_s63_refund_01';
      const amountPaise = Math.round(storedApp.totalAmount * 100);

      storedApp.razorpayOrderId = orderId;
      storedApp.paymentStatus = 'verified';
      markApplicationDirty(storedApp);
      const tx = {
        id: orderId,
        orderId,
        paymentId,
        applicationId: appId,
        ownerId: custId,
        serviceId: storedApp.serviceId,
        serviceTitle: storedApp.serviceTitle,
        serviceOptionId: storedApp.serviceOption || 'default',
        requestMode: storedApp.requestMode,
        govtFee: storedApp.govtFee,
        serviceFee: storedApp.serviceFee,
        gstAmount: storedApp.gstAmount,
        totalAmount: storedApp.totalAmount,
        expectedAmountPaise: amountPaise,
        currency: 'INR' as const,
        mode: 'test' as const,
        receipt: `rcpt_${orderId}`,
        status: 'successful' as const,
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      };
      paymentTransactionsStore.set(orderId, tx);
      markPaymentDirty(tx);
      flushOperationalState();

      await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId },
      });
      const completeRes = await apiFetch(baseUrl, `/api/admin/applications/${appId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Completed', note: 'Work delivered before refund' },
      });
      assert.equal(completeRes.status, 200);
      assert.equal(completeRes.json.application.payoutStatus, 'pending');

      const manualVerify = await apiFetch(
        baseUrl,
        `/api/admin/applications/${appId}/verify-payment`,
        { method: 'POST', token: adminToken, body: { decision: 'verify' } }
      );
      assert.equal(manualVerify.status, 409);

      const part1Paise = 100;
      const part1Raw = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s63_p1', payment_id: paymentId, amount: part1Paise, currency: 'INR' } },
          payment: { entity: { id: paymentId, order_id: orderId, amount: amountPaise, amount_refunded: part1Paise, currency: 'INR' } },
        },
      });
      const wh1 = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(part1Raw, webhookSecret) },
        rawBody: part1Raw,
      });
      assert.equal(wh1.status, 200, JSON.stringify(wh1.json));
      assert.equal(storedApp.paymentStatus, 'verified');
      assert.equal(storedApp.payoutStatus, 'on_hold');

      const settleDuringPartial = await apiFetch(
        baseUrl,
        `/api/admin/payouts/${appId}/settle`,
        { method: 'POST', token: adminToken, body: { payoutStatus: 'settled' } }
      );
      assert.equal(settleDuringPartial.status, 409);
      assert.match(String(settleDuringPartial.json?.error || ''), /partial refund/i);

      const part2Paise = amountPaise - part1Paise;
      const part2Raw = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s63_p2', payment_id: paymentId, amount: part2Paise, currency: 'INR' } },
          payment: { entity: { id: paymentId, order_id: orderId, amount: amountPaise, amount_refunded: amountPaise, currency: 'INR' } },
        },
      });
      const wh2 = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(part2Raw, webhookSecret) },
        rawBody: part2Raw,
      });
      assert.equal(wh2.status, 200, JSON.stringify(wh2.json));
      assert.equal(storedApp.paymentStatus, 'refund_completed');
      assert.equal(storedApp.payoutStatus, 'not_applicable');
      assert.ok(
        notificationsStore.some(
          (n) => n.recipientScope === `user:${custId}` && n.title.includes(appId) && /Refund completed/i.test(n.title)
        )
      );

      const row = buildPayoutRow(storedApp, 60);
      assert.equal(row.partnerShare, 0);
      assert.equal(row.payoutStatus, 'not_applicable');

      const settleAfterFull = await apiFetch(
        baseUrl,
        `/api/admin/payouts/${appId}/settle`,
        { method: 'POST', token: adminToken, body: { payoutStatus: 'settled' } }
      );
      assert.equal(settleAfterFull.status, 409);
    });

    await test('FIN-01b', 'Full refund after settled payout preserves historical settlement and flags clawback review', async () => {
      const sub = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'pay_now',
          applicantName: 'Priya Clawback Case',
          consentAccepted: true,
        },
      });
      const appId = sub.json.application.id as string;
      const storedApp = applicationsStore.get(appId)!;
      const orderId = 'order_s63_clawback';
      const paymentId = 'pay_s63_clawback';
      const amountPaise = Math.round(storedApp.totalAmount * 100);
      storedApp.razorpayOrderId = orderId;
      storedApp.paymentStatus = 'verified';
      markApplicationDirty(storedApp);
      paymentTransactionsStore.set(orderId, {
        id: orderId,
        orderId,
        paymentId,
        applicationId: appId,
        ownerId: custId,
        serviceId: storedApp.serviceId,
        serviceTitle: storedApp.serviceTitle,
        serviceOptionId: storedApp.serviceOption || 'default',
        requestMode: storedApp.requestMode,
        govtFee: storedApp.govtFee,
        serviceFee: storedApp.serviceFee,
        gstAmount: storedApp.gstAmount,
        totalAmount: storedApp.totalAmount,
        expectedAmountPaise: amountPaise,
        currency: 'INR' as const,
        mode: 'test' as const,
        receipt: `rcpt_${orderId}`,
        status: 'successful',
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      });
      markPaymentDirty(paymentTransactionsStore.get(orderId)!);
      flushOperationalState();

      await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId },
      });
      await apiFetch(baseUrl, `/api/admin/applications/${appId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Completed' },
      });
      const settleOk = await apiFetch(baseUrl, `/api/admin/payouts/${appId}/settle`, {
        method: 'POST',
        token: adminToken,
        body: { payoutStatus: 'settled' },
      });
      assert.equal(settleOk.status, 200);

      const raw = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_s63_claw', payment_id: paymentId, amount: amountPaise, currency: 'INR' } },
          payment: { entity: { id: paymentId, order_id: orderId, amount: amountPaise, amount_refunded: amountPaise, currency: 'INR' } },
        },
      });
      const wh = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(raw, webhookSecret) },
        rawBody: raw,
      });
      assert.equal(wh.status, 200);
      assert.equal(storedApp.paymentStatus, 'refund_completed');
      assert.equal(storedApp.payoutStatus, 'settled');
      assert.ok(
        auditLogStore.some(
          (e) => e.action === 'payment_refund_completed' && e.outcome === 'warning' && /clawback/i.test(e.targetSummary)
        )
      );
    });

    await test('OPS-01', 'Completing unpaid/failed assigned app never flags partner payout as pending', async () => {
      const sub = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'consult_first',
          applicantName: 'Priya Unpaid Case',
          consentAccepted: true,
        },
      });
      assert.equal(sub.status, 201);
      const appId = sub.json.application.id as string;
      await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId },
      });
      const complete = await apiFetch(baseUrl, `/api/admin/applications/${appId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Completed', note: 'Completed without verified payment' },
      });
      assert.equal(complete.status, 200);
      assert.equal(complete.json.application.payoutStatus, 'on_hold');

      const row = buildPayoutRow(applicationsStore.get(appId)!, 60);
      assert.equal(row.payoutStatus, 'on_hold');

      const settleFail = await apiFetch(baseUrl, `/api/admin/payouts/${appId}/settle`, {
        method: 'POST',
        token: adminToken,
        body: { payoutStatus: 'settled' },
      });
      assert.equal(settleFail.status, 409);

      const failedRow = buildPayoutRow(
        { ...applicationsStore.get(appId)!, paymentStatus: 'failed', payoutStatus: 'on_hold' },
        60
      );
      assert.equal(failedRow.partnerShare, 0);
      assert.equal(failedRow.payoutStatus, 'not_applicable');
    });

    await test('FIN-02', 'Analytics totals count only realized verified non-voided applications', async () => {
      const realizedAppSub = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'pay_now',
          applicantName: 'Priya Realized Revenue',
          consentAccepted: true,
        },
      });
      const realizedApp = applicationsStore.get(realizedAppSub.json.application.id as string)!;
      realizedApp.paymentStatus = 'verified';
      markApplicationDirty(realizedApp);

      const pendingPaidSub = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custToken,
        body: {
          serviceId: paidService.id,
          serviceOption: paidOption.id,
          requestMode: 'pay_now',
          applicantName: 'Priya Pending Payment',
          consentAccepted: true,
        },
      });
      assert.equal(pendingPaidSub.status, 201);
      const pendingPaidApp = applicationsStore.get(pendingPaidSub.json.application.id as string)!;
      flushOperationalState();

      const an = await apiFetch(baseUrl, '/api/admin/analytics', { token: adminToken });
      assert.equal(an.status, 200);
      assert.equal(an.json.totals.totalServiceRevenue, realizedApp.serviceFee);
      assert.equal(an.json.totals.totalGovtFees, realizedApp.govtFee);
      assert.equal(an.json.totals.totalGst, realizedApp.gstAmount);
      assert.ok(an.json.totals.refundedApplications >= 2);
      assert.ok(an.json.totals.cancelledOrRejectedApplications >= 1);
      assert.ok(an.json.totals.pendingPaymentApplications >= 2);
      assert.equal(an.json.totals.pendingOrderValue, pendingPaidApp.totalAmount);
    });

    await test('SEC-01', 'Vault file access records vault_file_accessed audit event with no-store & nosniff', async () => {
      const pdfBuf = makePdfBuffer('UNIQUE-SECRET-PAYLOAD-63');
      const upload = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custToken,
        body: {
          fileName: 'id-proof.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfBuf.toString('base64'),
        },
      });
      assert.equal(upload.status, 201);
      const fileId = upload.json.fileId as string;

      const dl = await fetch(`${baseUrl}/api/vault/files/${encodeURIComponent(fileId)}`, {
        headers: { Authorization: `Bearer ${custToken}` },
      });
      assert.equal(dl.status, 200);
      assert.equal(dl.headers.get('cache-control'), 'no-store, private');
      assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
      const gotBytes = Buffer.from(await dl.arrayBuffer());
      assert.ok(gotBytes.equals(pdfBuf));

      const ev = auditLogStore.find(
        (e) => e.action === 'vault_file_accessed' && e.targetSummary.includes(fileId)
      );
      assert.ok(ev, 'Expected vault_file_accessed audit event');
      assert.ok(!ev!.targetSummary.includes('UNIQUE-SECRET-PAYLOAD-63'));
    });

    await test('support-ops', 'Public support config uses manual desk mode and ticket internal notes stay hidden', async () => {
      const cfg = await apiFetch(baseUrl, '/api/support/config');
      assert.equal(cfg.status, 200);
      assert.equal(cfg.json.whatsappMode, 'manual_desk');
      assert.equal(cfg.json.deskName, 'Avelon Services');
      assert.equal(cfg.json.email, null);
      assert.equal(cfg.json.phone, null);

      const tkt = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: custToken,
        body: { subject: 'Billing inquiry', category: 'Payment', message: 'Check refund timeline' },
      });
      assert.equal(tkt.status, 201);
      const tktId = tkt.json.ticket.id as string;
      const internal = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: { body: 'PRIVATE-OPS-NOTE-63', visibility: 'internal' },
      });
      assert.equal(internal.status, 201);
      const custTickets = await apiFetch(baseUrl, '/api/tickets', { token: custToken });
      const raw = JSON.stringify(custTickets.json);
      assert.ok(!raw.includes('PRIVATE-OPS-NOTE-63'));
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.3 Summary: ${passed} passed, ${failed} failed (${results.length} total)\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
