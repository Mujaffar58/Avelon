import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

/**
 * AVELON Stage 5 Automated Remediation & Regression Verification Suite.
 * Uses an isolated temp directory via AVELON_STATE_PATH so live preview data is untouched.
 *
 * Run: npx tsx server/tests/stage5-remediation.test.ts
 */

interface TestResult {
  name: string;
  passed: boolean;
  detail?: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, detail });
    console.error(`  FAIL  ${name}: ${detail}`);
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
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage5-'));
  const statePath = path.join(tmpDir, 'state.json');
  const webhookSecret = 'whsec_stage5_test_999';
  const keySecret = 'rzp_test_stage5_secret';
  const vaultKey = crypto.randomBytes(32).toString('hex');

  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.ADMIN_BOOTSTRAP_TOKEN = 'bt_stage5_token_123456';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_stage5_key';
  process.env.RAZORPAY_KEY_SECRET = keySecret;
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;
  process.env.VAULT_ENCRYPTION_KEY = vaultKey;
  delete process.env.ADMIN_PASSCODE;

  const {
    initializePersistence,
    applicationsStore,
    flushOperationalState,
    paymentTransactionsStore,
    usersStore,
  } = await import('../repositories/store.js');
  const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const { validateCataloguePayload } = await import('../validators/index.js');
  const {
    assertVaultKeyReadyForProduction,
    generateAppRefId,
    getVaultEncryptionKey,
  } = await import('../utils/crypto.js');
  const { DEFAULT_CATALOGUE_V2 } = await import('../../src/data/newCatalogue.js');
  const { FIELD_TYPE_META } = await import('../../src/types/catalogue.js');

  await initializePersistence();
  resetRateLimitersForTest();

  const app = express();
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        const urlPath = String(req.url || '').split('?')[0];
        if (urlPath === '/api/payments/webhook') {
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

  const adminPass = 'Admin#Stage5!123';
  const custPass = 'Customer#Stage5!123';
  const partnerPass = 'Partner#Stage5!123';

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
    const userObj = reg.json.user as { id: string };
    const stored = usersStore.get(userObj.id);
    assert.ok(stored, `user missing in store: ${userObj.id}`);
    if (role === 'admin') {
      stored.role = 'admin';
      stored.status = 'active';
    } else if (role === 'partner') {
      stored.role = 'partner';
      stored.status = 'active';
      stored.partnerDetails = {
        businessName: 'Stage5 Seva Kendra',
        city: 'Pune',
        specialty: 'CA Partner',
        status: 'approved',
        submittedAt: new Date().toISOString(),
        reviewedAt: new Date().toISOString(),
      };
    }
    flushOperationalState();
    const login = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: role === 'admin' ? { 'X-Avelon-Scope': 'admin' } : {},
      body: { email, password },
    });
    assert.equal(login.status, 200, `login failed for ${email}: ${login.text}`);
    return { token: String(login.json.token), userId: userObj.id };
  }

  try {
    const admin = await registerAndLogin('Stage5 Admin', 'admin5@example.com', '9800000001', adminPass, 'admin');
    const custA = await registerAndLogin('Stage5 Customer A', 'cust5a@example.com', '9800000002', custPass, 'customer');
    const custB = await registerAndLogin('Stage5 Customer B', 'cust5b@example.com', '9800000003', custPass, 'customer');
    const partnerA = await registerAndLogin('Stage5 Partner A', 'part5a@example.com', '9800000004', partnerPass, 'partner');

    const firstSvc = DEFAULT_CATALOGUE_V2.services[0];
    const paidOpt = firstSvc.options.find((o) => o.feeAmount > 0) || firstSvc.options[0];

    let appId1 = '';
    let appId2 = '';
    let vaultFileA = '';

    await test('CAT-COUNT-01: Default catalogue preserves 31 categories, 31 services, 157 active options', () => {
      assert.equal(DEFAULT_CATALOGUE_V2.categories.length, 31);
      assert.equal(DEFAULT_CATALOGUE_V2.services.length, 31);
      const activeOptions = DEFAULT_CATALOGUE_V2.services.reduce(
        (sum, s) => sum + s.options.filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeOptions, 157);
    });

    await test('ID-01: generateAppRefId returns CSPRNG AVL-YYYY-[0-9A-F]{8} and avoids collisions', () => {
      const seen = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const id = generateAppRefId();
        assert.match(id, /^AVL-\d{4}-[0-9A-F]{8}$/);
        assert.ok(!seen.has(id), `collision detected: ${id}`);
        seen.add(id);
      }
    });

    await test('ID-01 + Concurrent submit: 10 parallel submissions produce unique server IDs', async () => {
      const reqs = Array.from({ length: 10 }, (_, idx) =>
        apiFetch(baseUrl, '/api/applications', {
          method: 'POST',
          token: custA.token,
          body: {
            serviceId: firstSvc.id,
            serviceOption: paidOpt.id,
            serviceTitle: `${firstSvc.shortName} · Batch ${idx}`,
            applicantName: 'Batch Applicant',
            phone: '9800000002',
            email: 'cust5a@example.com',
            stateCity: 'Pune, MH',
            idRef: '—',
            consentAccepted: true,
            documents: [],
            serviceDetails: {
              requestMode: 'pay_now',
              basicInfo: { TestKey: `Val${idx}` },
            },
          },
        })
      );
      const responses = await Promise.all(reqs);
      const ids = new Set<string>();
      for (const r of responses) {
        assert.equal(r.status, 201, r.text);
        const id = String((r.json.application as { id: string }).id);
        assert.match(id, /^AVL-\d{4}-[0-9A-F]{8}$/);
        assert.ok(!ids.has(id));
        ids.add(id);
      }
      assert.equal(ids.size, 10);
      const list = Array.from(ids);
      appId1 = list[0];
      appId2 = list[1];
    });

    await test('SEC-02: Malformed JSON returns 400 INVALID_JSON and oversized body returns 413 PAYLOAD_TOO_LARGE', async () => {
      const bad = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        rawBody: '{"broken": ',
      });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.code, 'INVALID_JSON');

      const big = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custA.token,
        body: { padding: 'x'.repeat(2_200_000) },
      });
      assert.equal(big.status, 413);
      assert.equal(big.json.code, 'PAYLOAD_TOO_LARGE');
    });

    await test('VAULT-06: Production mode rejects missing or short VAULT_ENCRYPTION_KEY', () => {
      const prevEnv = process.env.NODE_ENV;
      const prevKey = process.env.VAULT_ENCRYPTION_KEY;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.VAULT_ENCRYPTION_KEY;
        assert.throws(() => getVaultEncryptionKey(), /VAULT_ENCRYPTION_KEY/i);
        assert.throws(() => assertVaultKeyReadyForProduction(), /VAULT_ENCRYPTION_KEY/i);

        process.env.VAULT_ENCRYPTION_KEY = 'too-short';
        assert.throws(() => getVaultEncryptionKey(), /VAULT_ENCRYPTION_KEY/i);

        process.env.VAULT_ENCRYPTION_KEY = vaultKey;
        assert.doesNotThrow(() => assertVaultKeyReadyForProduction());
      } finally {
        if (prevEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevEnv;
        if (prevKey === undefined) delete process.env.VAULT_ENCRYPTION_KEY;
        else process.env.VAULT_ENCRYPTION_KEY = prevKey;
      }
    });

    await test('STUDIO-02: Catalogue validator enforces fees, unique IDs, field types, step kinds, showWhenFieldId, and accepts all 18 FIELD_TYPE_META types', () => {
      const allMetaTypes = Object.keys(FIELD_TYPE_META);
      assert.equal(allMetaTypes.length, 18);

      const base = JSON.parse(JSON.stringify(DEFAULT_CATALOGUE_V2)) as typeof DEFAULT_CATALOGUE_V2;
      base.services[0].fields = allMetaTypes.map((type, idx) => ({
        id: `meta_field_${idx}`,
        label: `Field ${type}`,
        type: type as (typeof base.services)[0]['fields'][0]['type'],
        required: false,
      }));
      const validRes = validateCataloguePayload(base);
      assert.equal(validRes.ok, true, `expected all 18 types valid, got: ${JSON.stringify(validRes)}`);

      // Negative fee
      const negFee = JSON.parse(JSON.stringify(DEFAULT_CATALOGUE_V2)) as typeof DEFAULT_CATALOGUE_V2;
      negFee.services[0].options[0].feeAmount = -10;
      assert.equal(validateCataloguePayload(negFee).ok, false);

      // Duplicate category ID
      const dupCat = JSON.parse(JSON.stringify(DEFAULT_CATALOGUE_V2)) as typeof DEFAULT_CATALOGUE_V2;
      dupCat.categories.push({ ...dupCat.categories[0] });
      assert.equal(validateCataloguePayload(dupCat).ok, false);

      // Invalid field type
      const badType = JSON.parse(JSON.stringify(DEFAULT_CATALOGUE_V2)) as typeof DEFAULT_CATALOGUE_V2;
      badType.services[0].fields.push({
        id: 'bad_type_1',
        label: 'Bad',
        type: 'sql_exec' as never,
        required: false,
      });
      assert.equal(validateCataloguePayload(badType).ok, false);

      // Broken showWhenFieldId reference
      const badRef = JSON.parse(JSON.stringify(DEFAULT_CATALOGUE_V2)) as typeof DEFAULT_CATALOGUE_V2;
      badRef.services[0].fields.push({
        id: 'bad_ref_1',
        label: 'Ref',
        type: 'text',
        required: false,
        showWhenFieldId: 'does_not_exist',
      });
      assert.equal(validateCataloguePayload(badRef).ok, false);

      // Invalid step kind
      const badStep = JSON.parse(JSON.stringify(DEFAULT_CATALOGUE_V2)) as typeof DEFAULT_CATALOGUE_V2;
      (badStep.services[0] as { workflow?: { steps: { id: string; kind: string; title: string }[] } }).workflow = {
        steps: [{ id: 's1', kind: 'arbitrary_code', title: 'Bad Step' }],
      };
      assert.equal(validateCataloguePayload(badStep).ok, false);
    });

    await test('CTR-01: Admin assign accepts partnerUserId and persists assignedTeamType', async () => {
      const res = await apiFetch(baseUrl, `/api/admin/applications/${appId1}/assign`, {
        method: 'POST',
        token: admin.token,
        body: {
          assignedTo: 'Stage5 Partner A',
          assignedTeamType: 'Partner Network',
          partnerUserId: partnerA.userId,
        },
      });
      assert.equal(res.status, 200, res.text);
      const appRec = res.json.application as Record<string, unknown>;
      assert.equal(appRec.assignedPartnerUserId, partnerA.userId);
      assert.equal(appRec.assignedTeamType, 'Partner Network');
    });

    await test('CTR-02: Admin verify-payment rejects invalid decision, verifies idempotently, blocks reject after verify', async () => {
      const bad = await apiFetch(baseUrl, `/api/admin/applications/${appId1}/verify-payment`, {
        method: 'POST',
        token: admin.token,
        body: { decision: 'maybe' },
      });
      assert.equal(bad.status, 400);

      const ok = await apiFetch(baseUrl, `/api/admin/applications/${appId1}/verify-payment`, {
        method: 'POST',
        token: admin.token,
        body: {
          decision: 'verify',
          referenceNumber: 'UTR5001STAGE501',
          reason: 'Verified against test bank statement',
        },
      });
      assert.equal(ok.status, 200, ok.text);
      assert.equal((ok.json.application as { paymentStatus: string }).paymentStatus, 'verified');

      const dup = await apiFetch(baseUrl, `/api/admin/applications/${appId1}/verify-payment`, {
        method: 'POST',
        token: admin.token,
        body: { decision: 'verify' },
      });
      assert.equal(dup.status, 200);
      assert.equal(dup.json.duplicate, true);

      const rejAfter = await apiFetch(baseUrl, `/api/admin/applications/${appId1}/verify-payment`, {
        method: 'POST',
        token: admin.token,
        body: { decision: 'reject' },
      });
      assert.equal(rejAfter.status, 409);
    });

    await test('CTR-03: Team status update maps note/remark and persists officialRefNumber & appointmentDetails', async () => {
      const res = await apiFetch(baseUrl, `/api/partner/applications/${appId1}/status`, {
        method: 'POST',
        token: partnerA.token,
        body: {
          status: 'Processing',
          remark: 'Verification started by partner',
          officialRefNumber: 'REF-12345',
          appointmentDetails: 'Slot Mon 10AM',
        },
      });
      assert.equal(res.status, 200, res.text);
      const rec = res.json.application as Record<string, unknown>;
      assert.equal(rec.officialRefNumber, 'REF-12345');
      assert.equal(rec.appointmentDetails, 'Slot Mon 10AM');

      const adminDone = await apiFetch(baseUrl, `/api/admin/applications/${appId1}/status`, {
        method: 'POST',
        token: admin.token,
        body: { status: 'Completed', note: 'Finished cleanly' },
      });
      assert.equal(adminDone.status, 200, adminDone.text);
    });

    await test('CTR-04: Resubmit enforces terminal lock (409), vaultFileId exists (404), ownership (403), and links owned file', async () => {
      const up = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custA.token,
        body: {
          fileName: 'proof.pdf',
          mimeType: 'application/pdf',
          title: 'ID Proof',
          dataBase64: Buffer.from('%PDF-1.4 stage5 test').toString('base64'),
        },
      });
      assert.equal(up.status, 201, up.text);
      vaultFileA = String(up.json.fileId);

      // Completed appId1 must block resubmit (409)
      const terminalBlocked = await apiFetch(baseUrl, `/api/applications/${appId1}/resubmit`, {
        method: 'POST',
        token: custA.token,
        body: {
          docLabel: 'ID Proof',
          fileName: 'proof.pdf',
          fileSizeBytes: 24,
          mimeType: 'application/pdf',
          note: 'Resubmit on completed app',
        },
      });
      assert.equal(terminalBlocked.status, 409);

      // Put appId2 in 'Documents Required' so customer resubmit is permitted
      const reqDoc = await apiFetch(baseUrl, `/api/admin/applications/${appId2}/status`, {
        method: 'POST',
        token: admin.token,
        body: { status: 'Documents Required', actionRequiredDocLabel: 'ID Proof', note: 'Upload clearer scan' },
      });
      assert.equal(reqDoc.status, 200, reqDoc.text);

      // Use active appId2 for missing/foreign/valid vault link tests
      const missing = await apiFetch(baseUrl, `/api/applications/${appId2}/resubmit`, {
        method: 'POST',
        token: custA.token,
        body: {
          docLabel: 'ID Proof',
          fileName: 'proof.pdf',
          fileSizeBytes: 24,
          mimeType: 'application/pdf',
          note: 'Resubmitted',
          vaultFileId: 'VF-NONEXISTENT',
        },
      });
      assert.equal(missing.status, 404);

      // Customer B uploads a file; Customer A must not be allowed to link it
      const upB = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: custB.token,
        body: {
          fileName: 'b.pdf',
          mimeType: 'application/pdf',
          title: 'Other Proof',
          dataBase64: Buffer.from('%PDF-1.4 other').toString('base64'),
        },
      });
      assert.equal(upB.status, 201, upB.text);
      const foreignId = String(upB.json.fileId);

      const stolen = await apiFetch(baseUrl, `/api/applications/${appId2}/resubmit`, {
        method: 'POST',
        token: custA.token,
        body: {
          docLabel: 'ID Proof',
          fileName: 'b.pdf',
          fileSizeBytes: 14,
          mimeType: 'application/pdf',
          note: 'Try link',
          vaultFileId: foreignId,
        },
      });
      assert.equal(stolen.status, 403);

      const linked = await apiFetch(baseUrl, `/api/applications/${appId2}/resubmit`, {
        method: 'POST',
        token: custA.token,
        body: {
          docLabel: 'ID Proof',
          fileName: 'proof.pdf',
          fileSizeBytes: 20,
          mimeType: 'application/pdf',
          note: 'Valid resubmission',
          vaultFileId: vaultFileA,
        },
      });
      assert.equal(linked.status, 200, linked.text);
      const docs = (linked.json.application as { documents: Array<{ vaultFileId?: string; encrypted?: boolean }> }).documents;
      assert.ok(docs.some((d) => d.vaultFileId === vaultFileA && d.encrypted === true));
    });

    await test('CTR-08 + CTR-05: Payout settle validates transitions & eligibility; partner payouts returns canonical totals', async () => {
      // Unassigned appId2 -> 400
      const unassigned = await apiFetch(baseUrl, `/api/admin/payouts/${appId2}/settle`, {
        method: 'POST',
        token: admin.token,
        body: { payoutStatus: 'settled' },
      });
      assert.equal(unassigned.status, 400);

      // Assign appId2; still Submitted & unpaid -> settle must fail 409
      await apiFetch(baseUrl, `/api/admin/applications/${appId2}/assign`, {
        method: 'POST',
        token: admin.token,
        body: {
          assignedTo: 'Stage5 Partner A',
          assignedTeamType: 'Partner Network',
          partnerUserId: partnerA.userId,
        },
      });
      const early = await apiFetch(baseUrl, `/api/admin/payouts/${appId2}/settle`, {
        method: 'POST',
        token: admin.token,
        body: { payoutStatus: 'settled' },
      });
      assert.equal(early.status, 409);

      // Invalid status -> 400
      const invalid = await apiFetch(baseUrl, `/api/admin/payouts/${appId1}/settle`, {
        method: 'POST',
        token: admin.token,
        body: { payoutStatus: 'paid_in_cash' },
      });
      assert.equal(invalid.status, 400);

      // Hold then settle on completed & verified appId1
      const hold = await apiFetch(baseUrl, `/api/admin/payouts/${appId1}/settle`, {
        method: 'POST',
        token: admin.token,
        body: { payoutStatus: 'on_hold' },
      });
      assert.equal(hold.status, 200, hold.text);

      const settle = await apiFetch(baseUrl, `/api/admin/payouts/${appId1}/settle`, {
        method: 'POST',
        token: admin.token,
        body: { payoutStatus: 'settled' },
      });
      assert.equal(settle.status, 200, settle.text);

      // Duplicate settle -> 409
      const dupSettle = await apiFetch(baseUrl, `/api/admin/payouts/${appId1}/settle`, {
        method: 'POST',
        token: admin.token,
        body: { payoutStatus: 'settled' },
      });
      assert.equal(dupSettle.status, 409);

      const payouts = await apiFetch(baseUrl, '/api/partner/payouts', {
        token: partnerA.token,
      });
      assert.equal(payouts.status, 200, payouts.text);
      assert.equal(typeof payouts.json.totalEarned, 'number');
      assert.equal(typeof payouts.json.settledAmount, 'number');
      assert.equal(typeof payouts.json.pendingAmount, 'number');
      assert.equal(payouts.json.settledAmount, payouts.json.settledTotal);
      assert.equal(payouts.json.pendingAmount, payouts.json.pendingTotal);
    });

    await test('CTR-06: Admin tickets returns { tickets, counts: { open, inProgress, resolved, total } }', async () => {
      const created = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: custA.token,
        body: { subject: 'Stage5 Ticket', category: 'General', message: 'Testing counts' },
      });
      assert.equal(created.status, 201, created.text);
      const list = await apiFetch(baseUrl, '/api/admin/tickets', { token: admin.token });
      assert.equal(list.status, 200, list.text);
      const counts = list.json.counts as Record<string, number>;
      assert.equal(counts.total, (list.json.tickets as unknown[]).length);
      assert.ok(counts.open >= 1);
    });

    await test('CTR-07: Admin broadcast maps customer -> role:customer and isolates from partner', async () => {
      const bc = await apiFetch(baseUrl, '/api/admin/broadcast', {
        method: 'POST',
        token: admin.token,
        body: {
          title: 'Customer Notice',
          message: 'Maintenance complete',
          audience: 'customer',
          targetScreen: 'applications',
        },
      });
      assert.equal(bc.status, 201, bc.text);
      assert.ok(typeof bc.json.notificationId === 'string');
      assert.equal((bc.json.notification as { recipientScope: string }).recipientScope, 'role:customer');

      const custNotifs = await apiFetch(baseUrl, '/api/notifications', { token: custA.token });
      const partNotifs = await apiFetch(baseUrl, '/api/notifications', { token: partnerA.token });
      assert.ok((custNotifs.json.notifications as Array<{ title: string }>).some((n) => n.title === 'Customer Notice'));
      assert.ok(!(partNotifs.json.notifications as Array<{ title: string }>).some((n) => n.title === 'Customer Notice'));
    });

    await test('PAY-WH-01: Verify & webhook share consistent transitions, reject bad HMAC/mismatch, deduplicate replay', async () => {
      const submittedApps = Array.from(applicationsStore.values()).filter(
        (a) => a.status === 'Submitted' && a.id !== appId1 && a.id !== appId2
      );
      const verifyApp = submittedApps[0];
      const webhookApp = submittedApps[1];
      assert.ok(verifyApp && webhookApp, 'Expected two fresh Submitted applications');
      const orderIdVerify = 'order_stage5_verify';
      const orderIdWebhook = 'order_stage5_webhook';

      paymentTransactionsStore.set(orderIdVerify, {
        id: 'TX-STAGE5-VERIFY',
        orderId: orderIdVerify,
        ownerId: custA.userId,
        applicationId: verifyApp.id,
        serviceId: verifyApp.serviceId,
        serviceOptionId: verifyApp.serviceOption || 'default',
        serviceTitle: verifyApp.serviceTitle,
        expectedAmountPaise: Math.round(verifyApp.totalAmount * 100),
        currency: 'INR',
        mode: 'test',
        status: 'initiated',
        receipt: 'rcpt_stage5_verify',
        govtFee: verifyApp.govtFee,
        serviceFee: verifyApp.serviceFee,
        gstAmount: verifyApp.gstAmount,
        totalAmount: verifyApp.totalAmount,
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      });

      // Cross-customer verify -> 403
      const payId1 = 'pay_stage5_v1';
      const sig1 = crypto
        .createHmac('sha256', keySecret)
        .update(`${orderIdVerify}|${payId1}`)
        .digest('hex');
      const forbidden = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token: custB.token,
        body: {
          razorpay_order_id: orderIdVerify,
          razorpay_payment_id: payId1,
          razorpay_signature: sig1,
          applicationId: verifyApp.id,
        },
      });
      assert.equal(forbidden.status, 403);

      // Valid verify transitions app status from Submitted -> Admin Verified & appends timeline
      const verified = await apiFetch(baseUrl, '/api/payments/verify', {
        method: 'POST',
        token: custA.token,
        body: {
          razorpay_order_id: orderIdVerify,
          razorpay_payment_id: payId1,
          razorpay_signature: sig1,
          applicationId: verifyApp.id,
        },
      });
      assert.equal(verified.status, 200, verified.text);
      assert.equal(applicationsStore.get(verifyApp.id)!.paymentStatus, 'verified');
      assert.equal(applicationsStore.get(verifyApp.id)!.status, 'Admin Verified');

      // Webhook path on a fresh submitted app
      const app3 = webhookApp;
      paymentTransactionsStore.set(orderIdWebhook, {
        id: 'TX-STAGE5-WEBHOOK',
        orderId: orderIdWebhook,
        ownerId: custA.userId,
        applicationId: app3.id,
        serviceId: app3.serviceId,
        serviceOptionId: app3.serviceOption || 'default',
        serviceTitle: app3.serviceTitle,
        expectedAmountPaise: Math.round(app3.totalAmount * 100),
        currency: 'INR',
        mode: 'test',
        status: 'initiated',
        receipt: 'rcpt_stage5_webhook',
        govtFee: app3.govtFee,
        serviceFee: app3.serviceFee,
        gstAmount: app3.gstAmount,
        totalAmount: app3.totalAmount,
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      });

      const whPayload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_stage5_wh1',
              order_id: orderIdWebhook,
              amount: Math.round(app3.totalAmount * 100),
              currency: 'INR',
            },
          },
        },
      });
      // Bad HMAC -> 401
      const badHmac = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: whPayload,
        headers: { 'X-Razorpay-Signature': 'deadbeef' },
      });
      assert.equal(badHmac.status, 401);

      // Amount mismatch -> 400
      const wrongAmtPayload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_stage5_wh_badamt',
              order_id: orderIdWebhook,
              amount: 100,
              currency: 'INR',
            },
          },
        },
      });
      const wrongSig = crypto.createHmac('sha256', webhookSecret).update(wrongAmtPayload).digest('hex');
      const mismatch = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: wrongAmtPayload,
        headers: { 'X-Razorpay-Signature': wrongSig },
      });
      assert.equal(mismatch.status, 400);

      // Valid webhook -> 200 and same state transition as verify
      const goodSig = crypto.createHmac('sha256', webhookSecret).update(whPayload).digest('hex');
      const whOk = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: whPayload,
        headers: { 'X-Razorpay-Signature': goodSig },
      });
      assert.equal(whOk.status, 200, whOk.text);
      assert.equal(applicationsStore.get(app3.id)!.paymentStatus, 'verified');
      assert.equal(applicationsStore.get(app3.id)!.status, 'Admin Verified');

      // Replay -> duplicate: true
      const whDup = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: whPayload,
        headers: { 'X-Razorpay-Signature': goodSig },
      });
      assert.equal(whDup.status, 200);
      assert.equal(whDup.json.duplicate, true);
    });

    await test('RBAC: Customer and Partner blocked from admin endpoints (403)', async () => {
      const c1 = await apiFetch(baseUrl, '/api/admin/applications', { token: custA.token });
      assert.equal(c1.status, 403);
      const p1 = await apiFetch(baseUrl, '/api/admin/tickets', { token: partnerA.token });
      assert.equal(p1.status, 403);
      const crossVault = await apiFetch(baseUrl, `/api/vault/files/${vaultFileA}`, { token: custB.token });
      assert.equal(crossVault.status, 403);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 5 Summary: ${passed}/${results.length} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
