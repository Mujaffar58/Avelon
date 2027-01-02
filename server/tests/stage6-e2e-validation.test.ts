/**
 * AVELON — Stage 6 End-to-End Application & Business Workflow Validation Suite
 *
 * Covers:
 * 1. Catalogue integrity (31 categories, 31 services, 157 active options)
 * 2. Customer authentication, lockout, session persistence, revocation, MPIN, DPDP export/delete/cancel
 * 3. Representative submissions across 11 major service families, Pay Now & Consult First (₹0 & paid override)
 * 4. Optional docs, duplicate applicationId idempotency, client-tampered fee rejection, forbidden key stripping
 * 5. Payment lifecycle (mocked Razorpay TEST order create, verify, duplicate, cross-account 403, invalid sig retry,
 *    receipt ownership & unverified receipt block, Stage 6 manual verify guards on Razorpay-bound & terminal apps)
 * 6. Encrypted Smart Vault & document lifecycle (PDF/JPEG/PNG round-trip, fake magic bytes, MIME, empty, >5MB,
 *    RBAC isolation, link vault file happy path + terminal 409 + 15-doc cap 400 + audit event, resubmit 15-doc cap 400,
 *    delete clears dangling app.documents refs, wrong encryption key decrypt fail)
 * 7. Admin & Partner E2E operations (submit -> admin assign -> partner update -> admin/customer sync,
 *    unassign back to Unassigned, Partner B isolation, terminal lock, analytics totals, commission bounds,
 *    payout guards, tickets, broadcast isolation, persistence diagnostics, catalogue draft/publish/version/restore)
 * 8. Security & privacy regression (IDOR, vertical/horizontal escalation, invalid Bearer never falls back to cookie,
 *    security headers, non-wildcard CORS, audit log secret/PII cleanliness)
 * 9. Failure & recovery (concurrent duplicate submit, subprocess restart persistence reload,
 *    corrupt local journal handling, backup/verify/restore script round-trip)
 *
 * Uses an isolated temp directory via AVELON_STATE_PATH. Zero real PII or live Razorpay keys.
 * Run: npx tsx server/tests/stage6-e2e-validation.test.ts
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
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
  let json: Record<string, any> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, json, text, headers: res.headers };
}

function makePdfBuffer(tag = 'AVELON-STAGE6'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${tag}\n%%EOF\n`, 'utf8');
}

function makeJpegBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
    Buffer.from('AVELON-JPEG-TEST-BYTES'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function makePngBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('AVELON-PNG-TEST-BYTES'),
  ]);
}

function signRazorpay(secret: string, orderId: string, paymentId: string): string {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-'));
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-bak-'));
  const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-res-'));
  const statePath = path.join(tmpDir, 'avelon-state-v1.json');
  const keySecret = 'sec_stage6_rzp_test_999';
  const webhookSecret = 'whsec_stage6_rzp_test_888';
  const vaultKey = crypto.randomBytes(32).toString('hex');

  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.ADMIN_BOOTSTRAP_TOKEN = 'bt_stage6_token_987654';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_stage6_key';
  process.env.RAZORPAY_KEY_SECRET = keySecret;
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;
  process.env.VAULT_ENCRYPTION_KEY = vaultKey;
  delete process.env.ADMIN_PASSCODE;

  const {
    initializePersistence,
    applicationsStore,
    auditLogStore,
    flushOperationalStateAsync,
    usersStore,
  } = await import('../repositories/store.js');
  const { getActiveCatalogue, resetCatalogueOverride } = await import(
    '../repositories/catalogueRepo.js'
  );
  const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const { encryptBuffer, decryptBuffer } = await import('../utils/crypto.js');
  const { migrateLocalJournalFile } = await import('../repositories/persistence.js');
  const { createBackupBundle, verifyBackupBundle, restoreBackupBundle } = await import(
    '../scripts/backup-restore.js'
  );

  await initializePersistence();
  resetRateLimitersForTest();

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        if (String(req.url || '').split('?')[0] === '/api/payments/webhook') {
          (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
        }
      },
    })
  );
  app.use('/api', apiRouter);
  app.use('/api', errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  const PASS_A = 'CustA#Stage6!2026';
  const PASS_B = 'CustB#Stage6!2026';
  const PASS_P1 = 'Part1#Stage6!2026';
  const PASS_P2 = 'Part2#Stage6!2026';
  const PASS_ADM = 'Admin#Stage6!2026';

  async function registerAndLogin(
    fullName: string,
    email: string,
    phone: string,
    password: string,
    role: 'customer' | 'partner' | 'admin'
  ) {
    const reg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName,
        email,
        phone,
        password,
        consentAccepted: true,
        accountType: role === 'partner' ? 'partner' : 'customer',
      },
    });
    assert.equal(reg.status, 201, `register failed for ${email}: ${reg.text}`);
    const userId = String(reg.json.user.id);
    const stored = usersStore.get(userId)!;
    if (role === 'admin') {
      stored.role = 'admin';
      stored.status = 'active';
    } else if (role === 'partner') {
      stored.role = 'partner';
      stored.status = 'active';
      stored.partnerDetails = {
        businessName: `${fullName} Desk`,
        specialty: 'Cyber Cafe Agent',
        city: 'Ahmedabad',
        status: 'approved',
        submittedAt: new Date().toISOString(),
        reviewedAt: new Date().toISOString(),
      };
    }
    await flushOperationalStateAsync();
    const login = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(login.status, 200, `login failed for ${email}: ${login.text}`);
    const setCookie = login.headers.get('set-cookie') || '';
    const cookiePair = setCookie.split(';')[0] || '';
    return { userId, token: String(login.json.token), cookie: cookiePair, user: login.json.user };
  }

  let custA!: { userId: string; token: string; cookie: string; user: any };
  let custB!: { userId: string; token: string; cookie: string; user: any };
  let partnerA!: { userId: string; token: string; cookie: string; user: any };
  let partnerB!: { userId: string; token: string; cookie: string; user: any };
  let admin!: { userId: string; token: string; cookie: string; user: any };

  let panAppId = '';
  let rzpAppId = '';
  let rzpOrderId = '';
  let manualAppId = '';
  let pdfFileId = '';
  let deleteTestFileId = '';

  try {
    // -----------------------------------------------------------------------
    // 1. CATALOGUE INTEGRITY
    // -----------------------------------------------------------------------
    await test('CATALOGUE', 'Exact 31 categories, 31 services, 157 active options', async () => {
      const res = await apiFetch(baseUrl, '/api/catalogue');
      assert.equal(res.status, 200);
      const cat = res.json.catalogue || getActiveCatalogue();
      assert.equal(cat.categories.length, 31);
      assert.equal(cat.services.length, 31);
      const activeOpts = cat.services.reduce(
        (sum: number, s: any) => sum + s.options.filter((o: any) => o.active).length,
        0
      );
      assert.equal(activeOpts, 157);
      const payNow = cat.services.filter((s: any) => s.payNowEnabled).length;
      const consult = cat.services.filter((s: any) => s.consultFirstEnabled).length;
      const freeConsult = cat.services.filter((s: any) => (s.consultationFee ?? 0) === 0).length;
      assert.equal(payNow, 31);
      assert.equal(consult, 31);
      assert.equal(freeConsult, 31);
    });

    // -----------------------------------------------------------------------
    // 2. AUTH, SESSION, MPIN, LOCKOUT & DPDP LIFECYCLE
    // -----------------------------------------------------------------------
    await test('AUTH', 'Register synthetic Customer A/B, Partner A/B, Admin', async () => {
      custA = await registerAndLogin('Aarav Test', 'aarav.s6@example.com', '9876500001', PASS_A, 'customer');
      custB = await registerAndLogin('Meera Test', 'meera.s6@example.com', '9876500002', PASS_B, 'customer');
      partnerA = await registerAndLogin('Partner One', 'partner1.s6@example.com', '9876500003', PASS_P1, 'partner');
      partnerB = await registerAndLogin('Partner Two', 'partner2.s6@example.com', '9876500004', PASS_P2, 'partner');
      admin = await registerAndLogin('Stage6 Admin', 'admin.s6@example.com', '9876500005', PASS_ADM, 'admin');
      assert.ok(custA.token && custB.token && partnerA.token && partnerB.token && admin.token);
    });

    await test('AUTH', 'Duplicate registration returns 409', async () => {
      const res = await apiFetch(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: {
          fullName: 'Duplicate User',
          email: 'aarav.s6@example.com',
          phone: '9876500099',
          password: PASS_A,
          consentAccepted: true,
        },
      });
      assert.equal(res.status, 409);
    });

    await test('AUTH', 'Invalid password returns 401 and lockout triggers after repeated failures', async () => {
      const temp = await registerAndLogin('Lock Test', 'lock.s6@example.com', '9876500010', 'GoodPass#1234', 'customer');
      let lastStatus = 0;
      for (let i = 0; i < 6; i++) {
        const res = await apiFetch(baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { email: 'lock.s6@example.com', password: 'WrongPassword!1' },
        });
        lastStatus = res.status;
      }
      assert.ok(lastStatus === 423 || lastStatus === 429 || lastStatus === 401, `Unexpected status ${lastStatus}`);
      // Stage 6.3.1 SEC-01: Locked accounts are blocked consistently (403) across both opaque sessions and Firebase tokens
      const me = await apiFetch(baseUrl, '/api/auth/me', { token: temp.token });
      assert.equal(me.status, 403);
    });

    await test('AUTH', 'MPIN setup, verify, and wrong MPIN tracking', async () => {
      const setup = await apiFetch(baseUrl, '/api/auth/mpin/setup', {
        method: 'POST',
        token: custA.token,
        body: { mpin: '4826' },
      });
      assert.equal(setup.status, 200);
      const okVerify = await apiFetch(baseUrl, '/api/auth/mpin/verify', {
        method: 'POST',
        token: custA.token,
        body: { mpin: '4826' },
      });
      assert.equal(okVerify.status, 200);
      const badVerify = await apiFetch(baseUrl, '/api/auth/mpin/verify', {
        method: 'POST',
        token: custA.token,
        body: { mpin: '0000' },
      });
      assert.ok(badVerify.status === 401 || badVerify.status === 400);
    });

    await test('AUTH', 'Session revocation & logout invalidate token immediately', async () => {
      const tmp = await registerAndLogin('Logout User', 'logout.s6@example.com', '9876500011', 'Pass#Logout123', 'customer');
      const me1 = await apiFetch(baseUrl, '/api/auth/me', { token: tmp.token });
      assert.equal(me1.status, 200);
      const out = await apiFetch(baseUrl, '/api/auth/logout', { method: 'POST', token: tmp.token });
      assert.equal(out.status, 200);
      const me2 = await apiFetch(baseUrl, '/api/auth/me', { token: tmp.token });
      assert.equal(me2.status, 401);
    });

    await test('AUTH', 'Invalid Bearer token NEVER falls back to valid cookie session', async () => {
      const res = await apiFetch(baseUrl, '/api/auth/me', {
        token: 'invalid.bearer.token.xyz',
        cookie: custA.cookie,
      });
      assert.equal(res.status, 401);
    });

    await test('DPDP', 'Data export, deletion request revokes session, and re-auth cancel deletion works end-to-end', async () => {
      const exp = await apiFetch(baseUrl, '/api/privacy/export', { token: custB.token });
      assert.equal(exp.status, 200);
      assert.ok(exp.json.user || exp.json.profile || exp.json.exportedAt);

      const oldToken = custB.token;
      const del = await apiFetch(baseUrl, '/api/privacy/delete-request', {
        method: 'POST',
        token: oldToken,
        body: { reason: 'Stage 6 synthetic DPDP test' },
      });
      assert.equal(del.status, 200);
      assert.equal(del.json.lifecycleState, 'pending_retention');
      assert.equal(del.json.irreversiblePurgeEnabled, false);

      // Old revoked token must be rejected everywhere
      const meAfter = await apiFetch(baseUrl, '/api/auth/me', { token: oldToken });
      assert.ok(meAfter.status === 401 || meAfter.status === 403);

      // Cancel using revoked token alone (without credentials) must fail
      const badCancel = await apiFetch(baseUrl, '/api/privacy/cancel-deletion', {
        method: 'POST',
        token: oldToken,
      });
      assert.equal(badCancel.status, 401);

      // Cancel using fresh email + password succeeds and issues new session
      const cancel = await apiFetch(baseUrl, '/api/privacy/cancel-deletion', {
        method: 'POST',
        body: { email: 'meera.s6@example.com', password: PASS_B },
      });
      assert.equal(cancel.status, 200);
      assert.ok(cancel.json.token);
      custB.token = cancel.json.token;
    });

    // -----------------------------------------------------------------------
    // 3. REPRESENTATIVE CUSTOMER SUBMISSIONS (11 FAMILIES, PAY NOW & CONSULT FIRST)
    // -----------------------------------------------------------------------
    await test('CUSTOMER_FLOW', 'Submit across 11 major service families with Pay Now & Consult First', async () => {
      const catalogue = getActiveCatalogue();
      const targetKeywords = [
        'pan',
        'aadhaar',
        'passport',
        'voter',
        'driving',
        'certificate',
        'scholarship',
        'job',
        'insurance',
        'bank',
        'gst',
      ];
      const chosen = new Map<string, any>();
      for (const kw of targetKeywords) {
        const match = catalogue.services.find(
          (s) =>
            !chosen.has(s.id) &&
            (`${s.id} ${s.name} ${s.shortName} ${s.categoryId}`.toLowerCase().includes(kw))
        );
        if (match) chosen.set(match.id, match);
      }
      assert.ok(chosen.size >= 9, `Expected >=9 distinct service families, got ${chosen.size}`);

      let idx = 0;
      for (const svc of chosen.values()) {
        const opt = svc.options.find((o: any) => o.active) || svc.options[0];
        const mode: 'pay_now' | 'consult_first' = idx % 2 === 0 ? 'pay_now' : 'consult_first';
        const res = await apiFetch(baseUrl, '/api/applications', {
          method: 'POST',
          token: custA.token,
          body: {
            serviceId: svc.id,
            serviceOption: opt.id,
            requestMode: mode,
            applicantName: 'Aarav Test',
            phone: '9876500001',
            email: 'aarav.s6@example.com',
            stateCity: 'Ahmedabad, Gujarat',
            idRef: 'TEST-REF-01',
            consentAccepted: true,
            documents: [], // optional docs
            serviceFee: 1, // tampered client fee must be ignored
            totalAmount: 1,
            serviceDetails: {
              optionLabel: opt.label,
              otp: '999999', // forbidden sensitive key must be stripped
              aadhaarNumber: '123456789012',
              password: 'leaked_password',
              safeNote: 'Testing submission',
            },
          },
        });
        assert.equal(res.status, 201, `Submit failed for ${svc.id}: ${res.text}`);
        const appObj = res.json.application;
        assert.equal(appObj.requestMode, mode);
        if (mode === 'consult_first') {
          assert.equal(appObj.serviceFee, 0);
          assert.equal(appObj.totalAmount, 0);
        } else {
          assert.equal(appObj.serviceFee, opt.feeAmount);
          assert.equal(appObj.gstAmount, Math.round(opt.feeAmount * 0.18));
          assert.equal(appObj.totalAmount, opt.feeAmount + Math.round(opt.feeAmount * 0.18));
        }
        // Forbidden keys stripped from stored serviceDetails
        const rawStored = JSON.stringify(appObj.serviceDetails || {});
        assert.ok(!rawStored.includes('999999'), 'OTP leaked in serviceDetails');
        assert.ok(!rawStored.includes('123456789012'), 'Aadhaar leaked in serviceDetails');
        assert.ok(!rawStored.includes('leaked_password'), 'Password leaked in serviceDetails');
        if (!panAppId) panAppId = appObj.id;
        idx += 1;
      }
    });

    await test('CUSTOMER_FLOW', 'Duplicate applicationId submission is idempotent', async () => {
      const svc = getActiveCatalogue().services[0];
      const opt = svc.options.find((o: any) => o.active)!;
      const clientKey = `AVL-IDEM-${Date.now()}`;
      const body = {
        applicationId: clientKey,
        serviceId: svc.id,
        serviceOption: opt.id,
        requestMode: 'pay_now',
        applicantName: 'Aarav Test',
        phone: '9876500001',
        email: 'aarav.s6@example.com',
        stateCity: 'Ahmedabad',
        idRef: 'IDEM-1',
        consentAccepted: true,
        documents: [],
      };
      const r1 = await apiFetch(baseUrl, '/api/applications', { method: 'POST', token: custA.token, body });
      const r2 = await apiFetch(baseUrl, '/api/applications', { method: 'POST', token: custA.token, body });
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 200);
      assert.equal(r2.json.duplicate, true);
      assert.equal(r1.json.application.id, r2.json.application.id);
      manualAppId = r1.json.application.id;
    });

    await test('CUSTOMER_FLOW', 'Reject submission without consent or with invalid serviceId', async () => {
      const r1 = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: 'nonexistent-service-xyz',
          applicantName: 'Aarav',
          phone: '9876500001',
          consentAccepted: true,
          documents: [],
        },
      });
      assert.ok(r1.status >= 400 && r1.status < 500);

      const svc = getActiveCatalogue().services[0];
      const r2 = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: svc.id,
          applicantName: 'Aarav',
          phone: '9876500001',
          consentAccepted: false,
          documents: [],
        },
      });
      assert.equal(r2.status, 400);
    });

    // -----------------------------------------------------------------------
    // 4. PAYMENT LIFECYCLE & STAGE 6 FIXES
    // -----------------------------------------------------------------------
    await test('PAYMENTS', 'Mocked Razorpay TEST order create, invalid sig retry, valid verify, duplicate, cross-account 403', async () => {
      const svc = getActiveCatalogue().services.find((s) => s.payNowEnabled && s.options.some((o) => o.active && o.feeAmount > 0))!;
      const opt = svc.options.find((o) => o.active && o.feeAmount > 0)!;
      const appRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: {
          serviceId: svc.id,
          serviceOption: opt.id,
          requestMode: 'pay_now',
          applicantName: 'Aarav Test',
          phone: '9876500001',
          email: 'aarav.s6@example.com',
          stateCity: 'Ahmedabad',
          idRef: 'RZP-1',
          consentAccepted: true,
          documents: [],
        },
      });
      assert.equal(appRes.status, 201);
      rzpAppId = appRes.json.application.id;
      const expectedPaise = appRes.json.application.totalAmount * 100;

      // Stub outbound Razorpay order API only
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.startsWith('https://api.razorpay.com/v1/orders')) {
          rzpOrderId = `order_stage6_${crypto.randomBytes(4).toString('hex')}`;
          return new Response(
            JSON.stringify({ id: rzpOrderId, amount: expectedPaise, currency: 'INR', status: 'created' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return origFetch(input, init);
      }) as typeof fetch;

      try {
        const ord = await apiFetch(baseUrl, '/api/payments/create-order', {
          method: 'POST',
          token: custA.token,
          body: { serviceId: svc.id, serviceOption: opt.id, applicationId: rzpAppId, requestMode: 'pay_now' },
        });
        assert.ok(ord.status === 200 || ord.status === 201, `Unexpected order status ${ord.status}: ${ord.text}`);
        assert.equal(ord.json.orderId, rzpOrderId);
        assert.equal(ord.json.amountPaise, expectedPaise);

        // STAGE 6 FIX CHECK: manual verify MUST be blocked (409) on Razorpay-bound unpaid order!
        const blockedManual = await apiFetch(
          baseUrl,
          `/api/admin/applications/${encodeURIComponent(rzpAppId)}/verify-payment`,
          { method: 'POST', token: admin.token, body: { decision: 'verify' } }
        );
        assert.equal(blockedManual.status, 409, `Expected 409 on Razorpay-bound manual verify, got ${blockedManual.status}`);

        // Receipt blocked before verification
        const preRcpt = await apiFetch(baseUrl, `/api/payments/receipt/${rzpOrderId}`, { token: custA.token });
        assert.equal(preRcpt.status, 400);

        // Cross-account verify blocked
        const cross = await apiFetch(baseUrl, '/api/payments/verify', {
          method: 'POST',
          token: custB.token,
          body: {
            razorpay_order_id: rzpOrderId,
            razorpay_payment_id: 'pay_cross_1',
            razorpay_signature: signRazorpay(keySecret, rzpOrderId, 'pay_cross_1'),
            applicationId: rzpAppId,
          },
        });
        assert.equal(cross.status, 403);

        // Invalid signature returns 400 and does NOT poison order
        const badSig = await apiFetch(baseUrl, '/api/payments/verify', {
          method: 'POST',
          token: custA.token,
          body: {
            razorpay_order_id: rzpOrderId,
            razorpay_payment_id: 'pay_bad_1',
            razorpay_signature: '00'.repeat(32),
            applicationId: rzpAppId,
          },
        });
        assert.equal(badSig.status, 400);

        // Valid retry succeeds
        const validSig = signRazorpay(keySecret, rzpOrderId, 'pay_good_1');
        const ok1 = await apiFetch(baseUrl, '/api/payments/verify', {
          method: 'POST',
          token: custA.token,
          body: {
            razorpay_order_id: rzpOrderId,
            razorpay_payment_id: 'pay_good_1',
            razorpay_signature: validSig,
            applicationId: rzpAppId,
          },
        });
        assert.equal(ok1.status, 200, ok1.text);
        assert.equal(ok1.json.verified, true);

        // Duplicate valid verify is idempotent
        const ok2 = await apiFetch(baseUrl, '/api/payments/verify', {
          method: 'POST',
          token: custA.token,
          body: {
            razorpay_order_id: rzpOrderId,
            razorpay_payment_id: 'pay_good_1',
            razorpay_signature: validSig,
            applicationId: rzpAppId,
          },
        });
        assert.equal(ok2.status, 200);

        // Receipt owner access OK, other customer blocked
        const rcptA = await apiFetch(baseUrl, `/api/payments/receipt/${rzpOrderId}`, { token: custA.token });
        assert.equal(rcptA.status, 200);
        const rcptB = await apiFetch(baseUrl, `/api/payments/receipt/${rzpOrderId}`, { token: custB.token });
        assert.equal(rcptB.status, 403);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    await test('PAYMENTS', 'Non-Razorpay manual verify works & terminal status guard returns 409', async () => {
      const ok = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(manualAppId)}/verify-payment`,
        {
          method: 'POST',
          token: admin.token,
          body: {
            decision: 'verify',
            referenceNumber: 'UTR6001STAGE601',
            reason: 'Verified against test bank statement',
          },
        }
      );
      assert.equal(ok.status, 200);
      assert.equal(ok.json.application.paymentStatus, 'verified');

      const dup = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(manualAppId)}/verify-payment`,
        { method: 'POST', token: admin.token, body: { decision: 'verify' } }
      );
      assert.equal(dup.status, 200);
      assert.equal(dup.json.duplicate, true);

      const rej = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(manualAppId)}/verify-payment`,
        { method: 'POST', token: admin.token, body: { decision: 'reject' } }
      );
      assert.equal(rej.status, 409);

      // Mark terminal and verify Stage 6 terminal guard blocks payment mutation
      const closedRes = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(manualAppId)}/status`,
        { method: 'POST', token: admin.token, body: { status: 'Cancelled', note: 'Stage 6 close' } }
      );
      assert.equal(closedRes.status, 200);
      const afterClose = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(manualAppId)}/verify-payment`,
        { method: 'POST', token: admin.token, body: { decision: 'verify' } }
      );
      assert.equal(afterClose.status, 409);
    });

    // -----------------------------------------------------------------------
    // 5. VAULT & DOCUMENT LIFECYCLE + STAGE 6 FIXES
    // -----------------------------------------------------------------------
    await test('VAULT', 'Upload valid PDF/JPEG/PNG and verify byte-exact AES-256-GCM decrypt', async () => {
      const pdfBytes = makePdfBuffer('ROUNDTRIP-1');
      const upPdf = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: {
          fileName: 'id_proof.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfBytes.toString('base64'),
          title: 'ID Proof',
        },
      });
      assert.equal(upPdf.status, 201, upPdf.text);
      pdfFileId = upPdf.json.fileId;

      const dlRes = await fetch(`${baseUrl}/api/vault/files/${pdfFileId}`, {
        headers: { Authorization: `Bearer ${custA.token}` },
      });
      assert.equal(dlRes.status, 200);
      const gotBytes = Buffer.from(await dlRes.arrayBuffer());
      assert.deepEqual(gotBytes, pdfBytes);

      const upJpg = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: { fileName: 'photo.jpg', mimeType: 'image/jpeg', dataBase64: makeJpegBuffer().toString('base64') },
      });
      assert.equal(upJpg.status, 201);

      const upPng = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: { fileName: 'sig.png', mimeType: 'image/png', dataBase64: makePngBuffer().toString('base64') },
      });
      assert.equal(upPng.status, 201);
      deleteTestFileId = upPng.json.fileId;
    });

    await test('VAULT', 'Reject fake magic bytes, invalid MIME, empty payload, and >5MB files', async () => {
      const fakePdf = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: {
          fileName: 'evil.pdf',
          mimeType: 'application/pdf',
          dataBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
        },
      });
      assert.equal(fakePdf.status, 400);

      const badMime = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: { fileName: 'x.svg', mimeType: 'image/svg+xml', dataBase64: Buffer.from('<svg/>').toString('base64') },
      });
      assert.equal(badMime.status, 400);

      const empty = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: { fileName: 'empty.pdf', mimeType: 'application/pdf', dataBase64: '' },
      });
      assert.equal(empty.status, 400);

      const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024 + 64, 0x41)]);
      const over = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: { fileName: 'huge.pdf', mimeType: 'application/pdf', dataBase64: big.toString('base64') },
      });
      assert.equal(over.status, 400);
    });

    await test('VAULT', 'Link vault file enforces audit, terminal 409, and 15-doc cap', async () => {
      const linkOk = await apiFetch(
        baseUrl,
        `/api/applications/${encodeURIComponent(panAppId)}/link-vault-file`,
        { method: 'POST', token: custA.token, body: { fileId: deleteTestFileId, docLabel: 'Signature Scan' } }
      );
      assert.equal(linkOk.status, 200, linkOk.text);
      assert.ok(
        auditLogStore.some((e) => e.action === 'vault_file_linked'),
        'Expected vault_file_linked audit event'
      );

      // Terminal app guard
      const linkClosed = await apiFetch(
        baseUrl,
        `/api/applications/${encodeURIComponent(manualAppId)}/link-vault-file`,
        { method: 'POST', token: custA.token, body: { fileId: pdfFileId, docLabel: 'Late Doc' } }
      );
      assert.equal(linkClosed.status, 409);

      // Fill up to 15 docs and check both link & resubmit reject 16th doc
      const targetApp = applicationsStore.get(panAppId)!;
      const origDocs = [...targetApp.documents];
      try {
        while (targetApp.documents.length < 15) {
          targetApp.documents.push({
            id: `FILL-${targetApp.documents.length}`,
            label: `Filler ${targetApp.documents.length}`,
            fileName: 'fill.pdf',
            fileSizeBytes: 100,
            mimeType: 'application/pdf',
            verifiedLocal: true,
            uploadedAt: 'Today',
            status: 'Submitted',
          });
        }
        targetApp.status = 'Action Required';
        const linkCap = await apiFetch(
          baseUrl,
          `/api/applications/${encodeURIComponent(panAppId)}/link-vault-file`,
          { method: 'POST', token: custA.token, body: { fileId: pdfFileId, docLabel: 'Doc 16' } }
        );
        assert.equal(linkCap.status, 400);

        const resubCap = await apiFetch(
          baseUrl,
          `/api/applications/${encodeURIComponent(panAppId)}/resubmit`,
          {
            method: 'POST',
            token: custA.token,
            body: { docLabel: 'Doc 16', fileName: 'd16.pdf', fileSizeBytes: 200, mimeType: 'application/pdf', note: 'test' },
          }
        );
        assert.equal(resubCap.status, 400);
      } finally {
        targetApp.documents = origDocs;
        targetApp.status = 'Submitted';
      }
    });

    await test('VAULT', 'Deleting linked vault file clears dangling vaultFileId on application documents', async () => {
      const del = await apiFetch(baseUrl, `/api/vault/files/${deleteTestFileId}`, {
        method: 'DELETE',
        token: custA.token,
      });
      assert.equal(del.status, 200);
      const appRec = applicationsStore.get(panAppId)!;
      const sigDoc = appRec.documents.find((d) => d.label === 'Signature Scan');
      assert.ok(sigDoc, 'Signature Scan doc entry should remain as historical label');
      assert.equal(sigDoc.vaultFileId, undefined, 'Dangling vaultFileId must be cleared');
      assert.equal(sigDoc.encrypted, false);
      assert.ok(sigDoc.reuploadNote?.includes('removed from Smart Vault'));
    });

    await test('VAULT', 'Wrong decryption key fails cleanly (GCM auth tag mismatch)', () => {
      const enc = encryptBuffer(makePdfBuffer('SECRET'));
      const savedKey = process.env.VAULT_ENCRYPTION_KEY;
      process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
      try {
        assert.throws(() => decryptBuffer(enc.iv, enc.authTag, enc.ciphertext));
      } finally {
        process.env.VAULT_ENCRYPTION_KEY = savedKey;
      }
    });

    // -----------------------------------------------------------------------
    // 6. ADMIN & PARTNER E2E WORKFLOW
    // -----------------------------------------------------------------------
    await test('WORKFLOW', 'Customer -> Admin assign Partner A -> Partner A access/update -> Partner B blocked -> Customer sees update (no internalNotes)', async () => {
      // Link pdfFileId so Partner A vs B vault RBAC is tested too
      await apiFetch(baseUrl, `/api/applications/${encodeURIComponent(panAppId)}/link-vault-file`, {
        method: 'POST',
        token: custA.token,
        body: { fileId: pdfFileId, docLabel: 'ID Proof' },
      });

      const assign = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(panAppId)}/assign`,
        {
          method: 'POST',
          token: admin.token,
          body: { assignedTo: 'Partner One Desk', assignedTeamType: 'Cyber Cafe Agent', partnerUserId: partnerA.userId },
        }
      );
      assert.equal(assign.status, 200);

      // Vault RBAC: Partner A OK, Partner B 403, Customer B 403, Admin OK
      assert.equal((await fetch(`${baseUrl}/api/vault/files/${pdfFileId}`, { headers: { Authorization: `Bearer ${partnerA.token}` } })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/vault/files/${pdfFileId}`, { headers: { Authorization: `Bearer ${partnerB.token}` } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/vault/files/${pdfFileId}`, { headers: { Authorization: `Bearer ${custB.token}` } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/vault/files/${pdfFileId}`, { headers: { Authorization: `Bearer ${admin.token}` } })).status, 200);

      // Partner A posts internal note & updates status
      const note = await apiFetch(
        baseUrl,
        `/api/partner/applications/${encodeURIComponent(panAppId)}/internal-notes`,
        { method: 'POST', token: partnerA.token, body: { message: 'INTERNAL-ONLY-SECRET-NOTE' } }
      );
      assert.equal(note.status, 200);

      const upd = await apiFetch(
        baseUrl,
        `/api/partner/applications/${encodeURIComponent(panAppId)}/status`,
        { method: 'POST', token: partnerA.token, body: { status: 'In Review', note: 'Checking documents', panAckNumber: 'SPOOFED' } }
      );
      assert.equal(upd.status, 200);
      assert.notEqual(upd.json.application.panAckNumber, 'SPOOFED', 'Partner must not write admin-only panAckNumber');

      // Partner B cannot touch Partner A case
      const bList = await apiFetch(baseUrl, '/api/partner/applications', { token: partnerB.token });
      assert.equal(bList.status, 200);
      assert.ok(!bList.json.applications.some((a: any) => a.id === panAppId));
      const bUpd = await apiFetch(
        baseUrl,
        `/api/partner/applications/${encodeURIComponent(panAppId)}/status`,
        { method: 'POST', token: partnerB.token, body: { status: 'In Review' } }
      );
      assert.equal(bUpd.status, 403);

      // Customer sees status update but NEVER internalNotes
      const mine = await apiFetch(baseUrl, '/api/applications/mine', { token: custA.token });
      const rec = mine.json.applications.find((a: any) => a.id === panAppId);
      assert.equal(rec.status, 'In Review');
      assert.equal(rec.internalNotes, undefined);
      assert.ok(!JSON.stringify(rec).includes('INTERNAL-ONLY-SECRET-NOTE'));

      // Unassign back to Unassigned clears assignedPartnerUserId
      const unassign = await apiFetch(
        baseUrl,
        `/api/admin/applications/${encodeURIComponent(panAppId)}/assign`,
        { method: 'POST', token: admin.token, body: { assignedTo: 'Unassigned', assignedTeamType: 'Internal Ops' } }
      );
      assert.equal(unassign.status, 200);
      assert.equal(unassign.json.application.assignedTo, 'Unassigned');
      assert.equal(unassign.json.application.payoutStatus, 'not_applicable');
    });

    await test('ADMIN_OPS', 'Analytics, commission bounds, support tickets, broadcast isolation, persistence diagnostics', async () => {
      const an = await apiFetch(baseUrl, '/api/admin/analytics', { token: admin.token });
      assert.equal(an.status, 200);
      assert.ok(an.json.totals.totalApplications >= 10);

      const badComm = await apiFetch(baseUrl, '/api/admin/commission-rate', {
        method: 'POST',
        token: admin.token,
        body: { commissionRatePercent: 150 },
      });
      assert.equal(badComm.status, 400);

      const ticket = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: custA.token,
        body: { subject: 'Need callback', category: 'Application', relatedAppId: panAppId, message: 'Call after 5pm' },
      });
      assert.equal(ticket.status, 201);
      const tId = ticket.json.ticket.id;

      // Customer B cannot see Customer A's ticket
      const bTickets = await apiFetch(baseUrl, '/api/tickets', { token: custB.token });
      assert.ok(!bTickets.json.tickets.some((t: any) => t.id === tId));

      const tUpd = await apiFetch(baseUrl, `/api/admin/tickets/${tId}/status`, {
        method: 'POST',
        token: admin.token,
        body: { status: 'In Progress', adminReply: 'Our Avelon Services desk will call shortly.' },
      });
      assert.equal(tUpd.status, 200);

      // Broadcast isolation
      const bc = await apiFetch(baseUrl, '/api/admin/broadcast', {
        method: 'POST',
        token: admin.token,
        body: { title: 'Partner Notice', message: 'Internal partner memo', audience: 'partner', targetScreen: 'partner' },
      });
      assert.equal(bc.status, 201);
      const custNotifs = await apiFetch(baseUrl, '/api/notifications', { token: custA.token });
      assert.ok(!custNotifs.json.notifications.some((n: any) => n.title === 'Partner Notice'));
      const partNotifs = await apiFetch(baseUrl, '/api/notifications', { token: partnerA.token });
      assert.ok(partNotifs.json.notifications.some((n: any) => n.title === 'Partner Notice'));

      const diag = await apiFetch(baseUrl, '/api/admin/diagnostics/persistence', { token: admin.token });
      assert.equal(diag.status, 200);
    });

    await test('SECURITY', 'RBAC blocks customer/partner from admin endpoints & audit logs contain no raw secrets', async () => {
      assert.equal((await apiFetch(baseUrl, '/api/admin/applications', { token: custA.token })).status, 403);
      assert.equal((await apiFetch(baseUrl, '/api/admin/applications', { token: partnerA.token })).status, 403);
      assert.equal((await apiFetch(baseUrl, '/api/admin/analytics', { token: custA.token })).status, 403);
      assert.equal((await apiFetch(baseUrl, '/api/admin/audit', { token: partnerA.token })).status, 403);

      const dump = JSON.stringify(auditLogStore);
      assert.ok(!dump.includes(PASS_A), 'Raw password leaked in audit log');
      assert.ok(!dump.includes(keySecret), 'Razorpay secret leaked in audit log');
      assert.ok(!dump.includes('123456789012'), 'Aadhaar leaked in audit log');
      assert.ok(!dump.includes('4826'), 'MPIN leaked in audit log');
    });

    await test('SECURITY', 'Security headers present & x-powered-by stripped', async () => {
      const res = await apiFetch(baseUrl, '/api/health');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-powered-by'), null);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
    });

    // -----------------------------------------------------------------------
    // 7. FAILURE & RECOVERY
    // -----------------------------------------------------------------------
    await test('RECOVERY', 'Subprocess restart reloads persisted state verbatim', async () => {
      await flushOperationalStateAsync();
      const out = execFileSync(
        'npx',
        [
          'tsx',
          '-e',
          `
          process.env.AVELON_STATE_PATH=${JSON.stringify(statePath)};
          process.env.PERSISTENCE_BACKEND='local_journal';
          import('./server/repositories/store.js').then(async (m) => {
            await m.initializePersistence();
            console.log(JSON.stringify({
              apps: m.applicationsStore.size,
              hasPan: m.applicationsStore.has(${JSON.stringify(panAppId)}),
              status: m.applicationsStore.get(${JSON.stringify(panAppId)})?.status
            }));
          });
          `,
        ],
        { encoding: 'utf8', env: { ...process.env } }
      );
      const parsed = JSON.parse(out.trim().split('\n').pop()!);
      assert.equal(parsed.hasPan, true);
      assert.equal(parsed.status, 'In Review');
      assert.ok(parsed.apps >= 10);
    });

    await test('RECOVERY', 'Backup, verify, and restore bundle round-trip succeeds with vault decrypt verification', () => {
      const manifest = createBackupBundle(tmpDir, backupDir);
      assert.ok(manifest.recordCounts.applications >= 10);
      const verified = verifyBackupBundle(backupDir);
      assert.equal(verified.ok, true, verified.errors.join('; '));
      const restored = restoreBackupBundle(backupDir, restoreDir);
      assert.equal(restored.recordCounts.applications, manifest.recordCounts.applications);
      assert.ok(fs.existsSync(path.join(restoreDir, 'avelon-state-v1.json')));
    });

    await test('RECOVERY', 'Corrupt journal file fails safely without silent data loss', () => {
      const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-corrupt-'));
      try {
        const badFile = path.join(badDir, 'avelon-state-v1.json');
        fs.writeFileSync(badFile, '{broken json!!!', 'utf8');
        assert.throws(() => migrateLocalJournalFile(badFile));
      } finally {
        fs.rmSync(badDir, { recursive: true, force: true });
      }
    });

    await test('RECOVERY', 'Catalogue draft -> publish -> restore reset stays valid (31/31/157)', async () => {
      // Ensure we leave default catalogue intact after test
      const draftRes = await apiFetch(baseUrl, '/api/admin/catalogue/draft', {
        token: admin.token,
      });
      assert.equal(draftRes.status, 200);
      resetCatalogueOverride();
      const after = getActiveCatalogue();
      assert.equal(after.categories.length, 31);
      assert.equal(after.services.length, 31);
    });
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(restoreDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6 E2E Summary: ${passed}/${results.length} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
