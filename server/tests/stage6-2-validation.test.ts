/**
 * AVELON — Stage 6.2 Complete Application Functional, Business Workflow
 * & Customer-Journey Validation Test Suite
 *
 * Covers:
 * 1. Catalogue integrity (31 categories, 31 services, 157 active options) & zero-fee option checks
 * 2. Customer journey: register, login, Pay Now, Consult First, ₹0 request, duplicate idempotency
 * 3. Stage 6.2 Fix A: Vault upload validates linkedAppId (404/403/409) BEFORE saving encrypted blob
 * 4. Stage 6.2 Fix B: Link vault file strips encryptedContactPhone for customer & team responses
 * 5. Stage 6.2 Fix C: Replacing a document via link-vault-file refreshes metadata, status & clears reuploadNote
 * 6. Stage 6.2 Fix D: Resubmit without vaultFileId normalizes untrusted MIME types safely
 * 7. Stage 6.2 Fix E: Admin partner decision requires strict 'approve' | 'reject' (400 otherwise, no silent reject)
 * 8. Stage 6.2 Fix F: Contact-consent grant without phone and without stored phone returns 400
 * 9. Stage 6.2 Fix G: Cancelled / Rejected / Refunded apps produce partnerShare=0 & payoutStatus='not_applicable'
 * 10. Account isolation, staff/partner/admin RBAC, manual WhatsApp Business consent/reveal audit trail
 * 11. Failure & recovery checks (invalid inputs, missing records, unauthorized access, health/ready)
 *
 * Uses an isolated temp directory via AVELON_STATE_PATH. Zero real PII or live Razorpay keys.
 * Run: npx tsx server/tests/stage6-2-validation.test.ts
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
  } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.body !== undefined) {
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

function makePdfBuffer(tag = 'AVELON-STAGE6-2'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${tag}\n%%EOF\n`, 'utf8');
}

function makePngBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('AVELON-STAGE6-2-PNG-BYTES'),
  ]);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-2-'));
  const statePath = path.join(tmpDir, 'avelon-state-v1.json');

  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.ADMIN_BOOTSTRAP_TOKEN = 'bt_stage6_2_token_654321';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_stage6_2_key';
  process.env.RAZORPAY_KEY_SECRET = 'sec_stage6_2_rzp_test_111';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_stage6_2_rzp_test_222';
  process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  delete process.env.ADMIN_PASSCODE;

  const {
    initializePersistence,
    applicationsStore,
    auditLogStore,
    usersStore,
    vaultMetaStore,
    flushOperationalStateAsync,
  } = await import('../repositories/store.js');
  const { getActiveCatalogue } = await import('../repositories/catalogueRepo.js');
  const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const { buildPayoutRow } = await import('../utils/formatting.js');

  await initializePersistence();
  resetRateLimitersForTest();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  app.use('/api', errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Seed actors
    const adminClaim = await apiFetch(baseUrl, '/api/auth/admin/claim', {
      method: 'POST',
      body: {
        bootstrapToken: 'bt_stage6_2_token_654321',
        fullName: 'Stage 6.2 Admin',
        passcode: 'AdminPass@6200',
        confirmPasscode: 'AdminPass@6200',
        consentAccepted: true,
      },
    });
    assert.equal(adminClaim.status, 201, JSON.stringify(adminClaim.json));
    const adminToken = adminClaim.json.token as string;

    const regA = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Alpha',
        email: 'alpha62@avelon.test',
        password: 'CustomerPass@6200',
        phone: '9876543210',
        consentAccepted: true,
      },
    });
    assert.equal(regA.status, 201, JSON.stringify(regA.json));
    const tokenA = regA.json.token as string;

    const regB = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Beta',
        email: 'beta62@avelon.test',
        password: 'CustomerPass@6201',
        phone: '9876543211',
        consentAccepted: true,
      },
    });
    assert.equal(regB.status, 201, JSON.stringify(regB.json));
    const tokenB = regB.json.token as string;

    const partnerApply = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Partner Desk One',
        email: 'partner62@avelon.test',
        password: 'PartnerPass@6200',
        phone: '9876543212',
        businessName: 'Bharat Facilitation Center',
        specialty: 'Cyber Cafe Agent',
        city: 'Ahmedabad',
        consentAccepted: true,
      },
    });
    assert.equal(partnerApply.status, 201, JSON.stringify(partnerApply.json));
    const partnerUserId = partnerApply.json.user.id as string;

    // 1. Catalogue integrity (31 / 31 / 157)
    await test('catalogue', '31 active categories, 31 active services, 157 active options with zero duplicates', () => {
      const cat = getActiveCatalogue();
      const activeCategories = cat.categories.filter((c) => c.active);
      const activeServices = cat.services.filter((s) => s.active);
      assert.equal(activeCategories.length, 31);
      assert.equal(activeServices.length, 31);

      const catIds = new Set(activeCategories.map((c) => c.id));
      const serviceIds = new Set<string>();
      const slugs = new Set<string>();
      let optionCount = 0;
      let zeroFeeOptions = 0;

      for (const svc of activeServices) {
        assert.ok(catIds.has(svc.categoryId), `Orphan category ${svc.categoryId}`);
        assert.ok(!serviceIds.has(svc.id), `Duplicate service id ${svc.id}`);
        assert.ok(!slugs.has(svc.slug), `Duplicate service slug ${svc.slug}`);
        serviceIds.add(svc.id);
        slugs.add(svc.slug);
        assert.ok(svc.payNowEnabled && svc.consultFirstEnabled, `${svc.id} missing flow flags`);
        assert.ok(svc.description.trim().length > 0, `${svc.id} missing description`);

        const optIds = new Set<string>();
        for (const opt of svc.options.filter((o) => o.active !== false)) {
          assert.ok(!optIds.has(opt.id), `Duplicate option ${opt.id} in ${svc.id}`);
          optIds.add(opt.id);
          optionCount += 1;
          if ((opt.feeAmount ?? 0) === 0) zeroFeeOptions += 1;
        }
      }
      assert.equal(optionCount, 157);
      assert.equal(zeroFeeOptions, 9);
    });

    // 2. Partner decision strict validation (Fix E)
    await test('admin-partner', 'Rejects missing or invalid decision with 400 without silently rejecting applicant', async () => {
      const bad1 = await apiFetch(baseUrl, `/api/admin/partners/${partnerUserId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: {},
      });
      assert.equal(bad1.status, 400);

      const bad2 = await apiFetch(baseUrl, `/api/admin/partners/${partnerUserId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'approv' },
      });
      assert.equal(bad2.status, 400);

      const userBefore = usersStore.get(partnerUserId);
      assert.equal(userBefore?.role, 'partner_pending');
      assert.equal(userBefore?.partnerDetails?.status, 'pending');

      const ok = await apiFetch(baseUrl, `/api/admin/partners/${partnerUserId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'approve' },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.partner.role, 'partner');
      assert.equal(ok.json.partner.partnerDetails.status, 'approved');
    });

    const partnerLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'partner62@avelon.test', password: 'PartnerPass@6200' },
    });
    assert.equal(partnerLogin.status, 200);
    const partnerToken = partnerLogin.json.token as string;

    // 3. Submit ₹0 option + verify online payment order is properly refused
    let appAId = '';
    let appZeroId = '';
    await test('customer-journey', 'Submits paid Pay Now request, duplicate submit is idempotent, and ₹0 request skips Razorpay', async () => {
      const paid = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S62-PAID-1',
          serviceId: 'pan-card',
          serviceOption: 'new-pan',
          requestMode: 'pay_now',
          applicantName: 'Customer Alpha',
          stateCity: 'Ahmedabad, Gujarat',
          phone: '9876543210',
          consentAccepted: true,
          contactFollowUpConsent: true,
          contactFollowUpChannel: 'whatsapp_manual',
        },
      });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      appAId = paid.json.application.id;
      assert.equal(paid.json.application.encryptedContactPhone, undefined);
      assert.equal(paid.json.application.contactConsent?.channel, 'whatsapp_manual');

      const dup = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S62-PAID-1',
          serviceId: 'pan-card',
          serviceOption: 'new-pan',
          requestMode: 'pay_now',
          applicantName: 'Customer Alpha',
          stateCity: 'Ahmedabad, Gujarat',
          consentAccepted: true,
        },
      });
      assert.equal(dup.status, 200, JSON.stringify(dup.json));
      assert.equal(dup.json.duplicate, true);

      const zero = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S62-ZERO-1',
          serviceId: 'aadhaar',
          serviceOption: 'eaadhaar-help',
          requestMode: 'pay_now',
          applicantName: 'Customer Alpha',
          stateCity: 'Ahmedabad, Gujarat',
          consentAccepted: true,
        },
      });
      assert.equal(zero.status, 201, JSON.stringify(zero.json));
      appZeroId = zero.json.application.id;
      assert.equal(zero.json.application.totalAmount, 0);

      const orderForZero = await apiFetch(baseUrl, '/api/payments/create-order', {
        method: 'POST',
        token: tokenA,
        body: { applicationId: appZeroId },
      });
      assert.equal(orderForZero.status, 400);
    });

    // 4. Fix F: Contact-consent grant without phone and without stored phone returns 400
    await test('privacy-consent', 'Granting follow-up consent without any phone returns 400; grant+reveal+withdraw works cleanly', async () => {
      const noPhoneApp = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S62-NOPHONE-1',
          serviceId: 'pan-card',
          serviceOption: 'new-pan',
          requestMode: 'consult_first',
          applicantName: 'Customer Alpha',
          stateCity: 'Surat, Gujarat',
          consentAccepted: true,
        },
      });
      assert.equal(noPhoneApp.status, 201);
      const npId = noPhoneApp.json.application.id;

      const badGrant = await apiFetch(baseUrl, `/api/applications/${npId}/contact-consent`, {
        method: 'POST',
        token: tokenA,
        body: { granted: true, channel: 'whatsapp_manual' },
      });
      assert.equal(badGrant.status, 400);

      const validGrant = await apiFetch(baseUrl, `/api/applications/${npId}/contact-consent`, {
        method: 'POST',
        token: tokenA,
        body: { granted: true, channel: 'whatsapp_manual', phone: '9822001122' },
      });
      assert.equal(validGrant.status, 200);
      assert.equal(validGrant.json.application.encryptedContactPhone, undefined);
      assert.equal(validGrant.json.application.contactConsent.granted, true);

      // Cross-customer reveal/consent blocked
      const crossConsent = await apiFetch(baseUrl, `/api/applications/${npId}/contact-consent`, {
        method: 'POST',
        token: tokenB,
        body: { granted: false },
      });
      assert.equal(crossConsent.status, 403);

      // Admin reveals via manual Avelon Services desk with audit log
      const revealed = await apiFetch(baseUrl, `/api/applications/${npId}/reveal-contact`, {
        method: 'POST',
        token: adminToken,
        body: { purpose: 'Manual WhatsApp Business update via Avelon Services' },
      });
      assert.equal(revealed.status, 200);
      assert.equal(revealed.json.phone, '9822001122');
      assert.ok(auditLogStore.some((e) => e.action === 'contact_revealed'));

      // Withdraw wipes encrypted phone & blocks future reveal
      const withdraw = await apiFetch(baseUrl, `/api/applications/${npId}/contact-consent`, {
        method: 'POST',
        token: tokenA,
        body: { granted: false, channel: 'whatsapp_manual' },
      });
      assert.equal(withdraw.status, 200);
      assert.equal(applicationsStore.get(npId)?.encryptedContactPhone, undefined);

      const afterWithdraw = await apiFetch(baseUrl, `/api/applications/${npId}/reveal-contact`, {
        method: 'POST',
        token: adminToken,
        body: { purpose: 'Follow-up check' },
      });
      assert.equal(afterWithdraw.status, 403);
    });

    // 5. Fix A: Vault upload validates linkedAppId BEFORE saving blob
    let file1Id = '';
    let file2Id = '';
    await test('vault-integrity', 'Upload with missing/cross-customer/terminal linkedAppId rejects BEFORE persisting blob', async () => {
      const beforeCount = vaultMetaStore.size;
      const pdfB64 = makePdfBuffer('FIRST').toString('base64');

      const missing = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: {
          fileName: 'id-proof.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfB64,
          linkedAppId: 'AVL-DOES-NOT-EXIST',
        },
      });
      assert.equal(missing.status, 404);
      assert.equal(vaultMetaStore.size, beforeCount);

      const crossCustomer = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenB,
        body: {
          fileName: 'sneaky.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfB64,
          linkedAppId: appAId,
        },
      });
      assert.equal(crossCustomer.status, 403);
      assert.equal(vaultMetaStore.size, beforeCount);

      // Terminal app upload rejected before save
      const termApp = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S62-TERM-1',
          serviceId: 'pan-card',
          serviceOption: 'new-pan',
          requestMode: 'consult_first',
          applicantName: 'Customer Alpha',
          stateCity: 'Vadodara, Gujarat',
          consentAccepted: true,
        },
      });
      assert.equal(termApp.status, 201);
      const termId = termApp.json.application.id;
      const cancelRes = await apiFetch(baseUrl, `/api/admin/applications/${termId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Cancelled', note: 'Customer cancelled' },
      });
      assert.equal(cancelRes.status, 200);

      const terminalUpload = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: {
          fileName: 'late.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfB64,
          linkedAppId: termId,
        },
      });
      assert.equal(terminalUpload.status, 409);
      assert.equal(vaultMetaStore.size, beforeCount);

      // Valid uploads succeed
      const up1 = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: {
          fileName: 'pan-proof-v1.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfB64,
          linkedAppId: appAId,
        },
      });
      assert.equal(up1.status, 201);
      file1Id = up1.json.fileId;

      const up2 = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: {
          fileName: 'pan-proof-v2.png',
          mimeType: 'image/png',
          dataBase64: makePngBuffer().toString('base64'),
        },
      });
      assert.equal(up2.status, 201);
      file2Id = up2.json.fileId;
    });

    // 6. Fix B & C: Link vault file sanitizes encryptedContactPhone & refreshes replacement metadata
    await test('vault-link', 'Link/replace strips encryptedContactPhone for customer & admin, updates metadata, status, and clears reuploadNote', async () => {
      const link1 = await apiFetch(baseUrl, `/api/applications/${appAId}/link-vault-file`, {
        method: 'POST',
        token: tokenA,
        body: { fileId: file1Id, docLabel: 'Identity Proof' },
      });
      assert.equal(link1.status, 200);
      assert.equal(link1.json.application.encryptedContactPhone, undefined);
      assert.equal(link1.json.application.internalNotes, undefined);

      // Simulate partner flagging document for reupload
      const storedApp = applicationsStore.get(appAId)!;
      const docRef = storedApp.documents.find((d) => d.label === 'Identity Proof')!;
      docRef.status = 'Re-upload Requested';
      docRef.reuploadNote = 'Image was blurry';
      await flushOperationalStateAsync();

      // Replace via admin link-vault-file and confirm admin response ALSO omits encryptedContactPhone
      const link2 = await apiFetch(baseUrl, `/api/applications/${appAId}/link-vault-file`, {
        method: 'POST',
        token: adminToken,
        body: { fileId: file2Id, docLabel: 'Identity Proof' },
      });
      assert.equal(link2.status, 200);
      assert.equal(link2.json.application.encryptedContactPhone, undefined);
      const replaced = link2.json.application.documents.find((d: any) => d.label === 'Identity Proof');
      assert.equal(replaced.vaultFileId, file2Id);
      assert.equal(replaced.fileName, 'pan-proof-v2.png');
      assert.equal(replaced.mimeType, 'image/png');
      assert.equal(replaced.status, 'Replaced');
      assert.equal(replaced.reuploadNote, undefined);
    });

    // 7. Fix D: Resubmit without vaultFileId normalizes untrusted MIME types
    await test('resubmit-mime', 'Normalizes untrusted MIME type on resubmit without vaultFileId', async () => {
      const flagRes = await apiFetch(baseUrl, `/api/admin/applications/${appAId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Action Required', actionRequiredDocLabel: 'Address Proof', note: 'Please upload address proof' },
      });
      assert.equal(flagRes.status, 200, JSON.stringify(flagRes.json));

      const res = await apiFetch(baseUrl, `/api/applications/${appAId}/resubmit`, {
        method: 'POST',
        token: tokenA,
        body: {
          docLabel: 'Address Proof',
          fileName: 'address-scan.jpg',
          mimeType: 'text/html; charset=utf-8',
          fileSizeBytes: 2048,
        },
      });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.application.encryptedContactPhone, undefined);
      const added = res.json.application.documents.find((d: any) => d.label === 'Address Proof');
      assert.equal(added.mimeType, 'image/jpeg');
    });

    // 8. Fix G: Voided assigned applications do NOT inflate partner payout totals
    await test('payout-integrity', 'Cancelled, Rejected, and Refunded assigned apps produce partnerShare=0 and not_applicable', async () => {
      const assignRes = await apiFetch(baseUrl, `/api/admin/applications/${appAId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId, partnerName: 'Bharat Facilitation Center' },
      });
      assert.equal(assignRes.status, 200);

      const stored = applicationsStore.get(appAId)!;
      const inProgressRow = buildPayoutRow({ ...stored, status: 'In Review', payoutStatus: 'on_hold' }, 60);
      assert.ok(inProgressRow.partnerShare > 0);
      assert.equal(inProgressRow.payoutStatus, 'on_hold');

      for (const voidStatus of ['Cancelled', 'Rejected', 'Refunded'] as const) {
        const row = buildPayoutRow({ ...stored, status: voidStatus, payoutStatus: 'on_hold' }, 60);
        assert.equal(row.partnerShare, 0, `${voidStatus} should have 0 partnerShare`);
        assert.equal(row.payoutStatus, 'not_applicable', `${voidStatus} should be not_applicable`);
      }

      // Already-settled historical row stays settled
      const settledRow = buildPayoutRow({ ...stored, status: 'Refunded', payoutStatus: 'settled' }, 60);
      assert.equal(settledRow.payoutStatus, 'settled');

      // Cancel an assigned app and verify live API endpoints exclude it from pending payouts
      const cancelAssigned = await apiFetch(baseUrl, `/api/admin/applications/${appAId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Cancelled', note: 'Voided for test' },
      });
      assert.equal(cancelAssigned.status, 200);

      const partnerPayouts = await apiFetch(baseUrl, '/api/partner/payouts', {
        token: partnerToken,
      });
      assert.equal(partnerPayouts.status, 200);
      const cancelledRow = partnerPayouts.json.rows.find((r: any) => r.appId === appAId);
      assert.equal(cancelledRow.partnerShare, 0);
      assert.equal(cancelledRow.payoutStatus, 'not_applicable');
      assert.equal(partnerPayouts.json.pendingAmount, 0);

      const analytics = await apiFetch(baseUrl, '/api/admin/analytics', {
        token: adminToken,
      });
      assert.equal(analytics.status, 200);
      assert.equal(analytics.json.totals.pendingPayouts, 0);
    });

    // 9. Cross-customer & RBAC isolation + support ticket internal-note separation
    await test('security-isolation', 'Cross-customer access denied (403), internal notes stripped, health/ready operational', async () => {
      const tktCreate = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: tokenA,
        body: {
          subject: 'PAN status question',
          category: 'Application',
          relatedAppId: appZeroId,
          message: 'Please share next step for my request.',
        },
      });
      assert.equal(tktCreate.status, 201);
      const tktId = tktCreate.json.ticket.id as string;

      const internalNote = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: { body: 'Internal triage note — private', visibility: 'internal' },
      });
      assert.equal(internalNote.status, 201, JSON.stringify(internalNote.json));

      const mineA = await apiFetch(baseUrl, '/api/tickets', { token: tokenA });
      assert.equal(mineA.status, 200);
      const aTkt = mineA.json.tickets.find((t: any) => t.id === tktId);
      assert.ok(aTkt.messages.every((m: any) => m.visibility !== 'internal'));

      const mineB = await apiFetch(baseUrl, '/api/tickets', { token: tokenB });
      assert.equal(mineB.status, 200);
      assert.equal(mineB.json.tickets.length, 0);

      const crossVaultGet = await apiFetch(baseUrl, `/api/vault/files/${file1Id}`, { token: tokenB });
      assert.equal(crossVaultGet.status, 403);

      const customerAdminAnalytics = await apiFetch(baseUrl, '/api/admin/analytics', { token: tokenA });
      assert.equal(customerAdminAnalytics.status, 403);

      const partnerAdminPartners = await apiFetch(baseUrl, '/api/admin/partners', { token: partnerToken });
      assert.equal(partnerAdminPartners.status, 403);

      const health = await apiFetch(baseUrl, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);

      const ready = await apiFetch(baseUrl, '/api/ready');
      assert.equal(ready.status, 200);
      assert.equal(ready.json.ready, true);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.2 Validation Summary: ${passed} passed, ${failed} failed (total ${results.length})`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Stage 6.2 suite crashed:', err);
  process.exit(1);
});
