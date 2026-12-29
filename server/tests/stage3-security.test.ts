import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

/**
 * AVELON Stage 3 Automated Security, RBAC & Restart-Persistence Verification Suite.
 * Uses an isolated temp directory via AVELON_STATE_PATH so live preview data is untouched.
 *
 * Run: npx tsx server/tests/stage3-security.test.ts
 */

const RUN_RESTART_VERIFY_CHILD = process.env.AVELON_TEST_PHASE === 'verify-after-restart';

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

async function createAppServer() {
  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const app = express();
  app.set('trust proxy', 1);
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
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, baseUrl };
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
    rawBody?: string;
  } = {}
) {
  const headers: Record<string, string> = {
    ...(opts.headers || {}),
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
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

async function runPhaseVerifyAfterRestart() {
  const expected = JSON.parse(process.env.AVELON_TEST_EXPECTED || '{}') as {
    adminToken: string;
    customerAToken: string;
    customerBToken: string;
    partnerAToken: string;
    appAId: string;
    orderId: string;
    expectedAmountPaise: number;
    webhookPaymentId: string;
    webhookSecret: string;
    notifId: string;
    vaultFileId: string;
    adminClaimToken: string;
  };
  const { server, baseUrl } = await createAppServer();
  try {
    await test('Restart: admin session & claim lock persist across process restart', async () => {
      const statusRes = await apiFetch(baseUrl, '/api/auth/admin/status');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.json.claimed, true);
      assert.equal(statusRes.json.provisioningLocked, true);
      assert.equal(statusRes.json.needsFirstRunClaim, false);

      // Re-claiming must stay blocked after restart
      const reclaim = await apiFetch(baseUrl, '/api/auth/admin/claim', {
        method: 'POST',
        body: {
          passcode: 'AnotherStrongPass123!',
          bootstrapToken: expected.adminClaimToken,
        },
      });
      assert.equal(reclaim.status, 403);

      // Previous admin session still works after restart
      const me = await apiFetch(baseUrl, '/api/auth/me', { token: expected.adminToken });
      assert.equal(me.status, 200);
      assert.equal((me.json.user as Record<string, unknown>).role, 'admin');
    });

    await test('Restart: customer, application, status, payment & notification persist', async () => {
      const apps = await apiFetch(baseUrl, '/api/applications/mine', { token: expected.customerAToken });
      assert.equal(apps.status, 200);
      const list = apps.json.applications as Array<Record<string, unknown>>;
      const found = list.find((a) => a.id === expected.appAId);
      assert.ok(found, 'Customer A application missing after restart');
      assert.equal(found.status, 'Documents Required');
      assert.equal(found.paymentStatus, 'verified');

      // Customer B still cannot see Customer A's application after restart
      const appsB = await apiFetch(baseUrl, '/api/applications/mine', { token: expected.customerBToken });
      assert.equal(appsB.status, 200);
      assert.equal((appsB.json.applications as Array<Record<string, unknown>>).length, 0);

      // Partner A still approved and still assigned to both apps (appAId + completed doneId) after restart
      const partnerApps = await apiFetch(baseUrl, '/api/partner/applications', {
        token: expected.partnerAToken,
      });
      assert.equal(partnerApps.status, 200);
      const partnerList = partnerApps.json.applications as Array<Record<string, unknown>>;
      assert.equal(partnerList.length, 2);
      assert.ok(partnerList.some((a) => a.id === expected.appAId), 'Partner A missing appAId after restart');

      // Audit events persisted across restart
      const audit = await apiFetch(baseUrl, '/api/admin/audit', { token: expected.adminToken });
      assert.equal(audit.status, 200);
      assert.ok((audit.json.events as Array<unknown>).length >= 5, 'Expected persisted audit logs');

      // Notification persisted across restart
      const notifs = await apiFetch(baseUrl, '/api/notifications', { token: expected.customerAToken });
      assert.equal(notifs.status, 200);
      assert.ok((notifs.json.notifications as Array<unknown>).length >= 1, 'Expected persisted notifications');
    });

    await test('Restart: webhook idempotency persists across process restart', async () => {
      const payload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: expected.webhookPaymentId,
              order_id: expected.orderId,
              amount: expected.expectedAmountPaise,
              currency: 'INR',
            },
          },
        },
      });
      const sig = crypto
        .createHmac('sha256', expected.webhookSecret)
        .update(payload)
        .digest('hex');
      const dup = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: payload,
        headers: { 'X-Razorpay-Signature': sig },
      });
      assert.equal(dup.status, 200);
      assert.equal(dup.json.duplicate, true);
    });

    await test('Restart: encrypted vault blob persists and decrypts with VAULT_ENCRYPTION_KEY', async () => {
      const dl = await apiFetch(baseUrl, `/api/vault/files/${expected.vaultFileId}`, {
        token: expected.customerAToken,
      });
      assert.equal(dl.status, 200);
      assert.ok(dl.text.startsWith('%PDF-1.4'));

      // Customer B cannot access Customer A vault file after restart
      const blocked = await apiFetch(baseUrl, `/api/vault/files/${expected.vaultFileId}`, {
        token: expected.customerBToken,
      });
      assert.equal(blocked.status, 403);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function runMain() {
  if (RUN_RESTART_VERIFY_CHILD) {
    await runPhaseVerifyAfterRestart();
    const failed = results.filter((r) => !r.passed);
    if (failed.length > 0) process.exit(1);
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage3-'));
  const statePath = path.join(tmpDir, 'state.json');
  const adminClaimToken = 'bt_test_one_time_token_987654';
  const webhookSecret = 'whsec_test_secret_12345';
  const vaultKey = crypto.randomBytes(32).toString('hex');

  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.ADMIN_BOOTSTRAP_TOKEN = adminClaimToken;
  process.env.RAZORPAY_KEY_ID = 'rzp_test_mockkey123';
  process.env.RAZORPAY_KEY_SECRET = 'rzp_test_mocksecret456';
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
  const { PersistenceUnavailableError, savePersistedStateSync } =
    await import('../repositories/persistence.js');

  await initializePersistence();
  const { server, baseUrl } = await createAppServer();

  try {
    console.log('\n=== AVELON Stage 3 Security & Persistence Test Suite ===\n');

    // 1. Health & unauthenticated protection
    await test('Health endpoint reports durable persistence ready without secrets', async () => {
      const res = await apiFetch(baseUrl, '/api/health');
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      const p = res.json.persistence as Record<string, unknown>;
      assert.equal(p.mode, 'local_journal');
      assert.equal(p.ready, true);
    });

    await test('Unauthenticated access blocked (401) on protected routes', async () => {
      const checks = [
        '/api/auth/me',
        '/api/applications/mine',
        '/api/notifications',
        '/api/admin/applications',
        '/api/admin/audit',
        '/api/partner/applications',
        '/api/vault/status',
        '/api/tickets',
      ];
      for (const route of checks) {
        const res = await apiFetch(baseUrl, route);
        assert.equal(res.status, 401, `Expected 401 on ${route}, got ${res.status}`);
      }
      const postApp = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        body: { serviceId: 'pan-card', consentAccepted: true, applicantName: 'Anon' },
      });
      assert.equal(postApp.status, 401);
    });

    // 2. Admin bootstrap security (no public self-claim)
    let adminToken = '';
    await test('Admin claim rejected without token and with wrong token, accepted with valid one-time token', async () => {
      const noToken = await apiFetch(baseUrl, '/api/auth/admin/claim', {
        method: 'POST',
        body: { passcode: 'StrongAdminPass99!' },
      });
      assert.equal(noToken.status, 403);

      const wrongToken = await apiFetch(baseUrl, '/api/auth/admin/claim', {
        method: 'POST',
        body: { passcode: 'StrongAdminPass99!', bootstrapToken: 'wrong-token' },
      });
      assert.equal(wrongToken.status, 403);

      const valid = await apiFetch(baseUrl, '/api/auth/admin/claim', {
        method: 'POST',
        body: { fullName: 'QA Admin', passcode: 'StrongAdminPass99!', bootstrapToken: adminClaimToken },
      });
      assert.equal(valid.status, 201);
      adminToken = String(valid.json.token);

      // Duplicate claim rejected immediately
      const dup = await apiFetch(baseUrl, '/api/auth/admin/claim', {
        method: 'POST',
        body: { passcode: 'SecondAdminPass99!', bootstrapToken: adminClaimToken },
      });
      assert.equal(dup.status, 403);
    });

    // 3. Invalid Bearer token fails closed (never falls back to valid cookie)
    const regA = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer A',
        email: 'customera@example.test',
        phone: '9876543210',
        password: 'CustomerPass123!',
        consentAccepted: true,
      },
    });
    assert.equal(regA.status, 201);
    const customerAToken = String(regA.json.token);
    const customerACookie = `avelon_session_customer=${customerAToken}`;

    await test('Invalid/malformed Bearer token fails closed (401) even with valid session cookie', async () => {
      const invalidJwt = await apiFetch(baseUrl, '/api/auth/me', {
        token: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.fakesig',
        cookie: customerACookie,
      });
      assert.equal(invalidJwt.status, 401);

      const badBearer = await apiFetch(baseUrl, '/api/auth/me', {
        token: 'not-a-valid-session-token',
        cookie: customerACookie,
      });
      assert.equal(badBearer.status, 401);

      const mismatch = await apiFetch(baseUrl, '/api/auth/me', {
        token: customerAToken,
        headers: { 'X-Avelon-Expected-Role': 'admin' },
      });
      assert.equal(mismatch.status, 409);
    });

    // 4. MPIN reset bypass fixed
    await test('MPIN reset requires currentPassword or currentMpin when MPIN already exists', async () => {
      const setFirst = await apiFetch(baseUrl, '/api/auth/mpin/setup', {
        method: 'POST',
        token: customerAToken,
        body: { mpin: '1357' },
      });
      assert.equal(setFirst.status, 200);

      const bypassAttempt = await apiFetch(baseUrl, '/api/auth/mpin/setup', {
        method: 'POST',
        token: customerAToken,
        body: { mpin: '2468' },
      });
      assert.equal(bypassAttempt.status, 401);

      const validChange = await apiFetch(baseUrl, '/api/auth/mpin/setup', {
        method: 'POST',
        token: customerAToken,
        body: { mpin: '2468', currentMpin: '1357' },
      });
      assert.equal(validChange.status, 200);
    });

    // 5. Register Customer B, Partner A, Partner B
    const regB = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer B',
        email: 'customerb@example.test',
        phone: '9123456780',
        password: 'CustomerPass456!',
        consentAccepted: true,
      },
    });
    assert.equal(regB.status, 201);
    const customerBToken = String(regB.json.token);

    const pApplyA = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Partner A',
        email: 'partnera@example.test',
        businessName: 'Alpha Seva Kendra',
        specialty: 'Cyber Cafe Agent',
        city: 'Ahmedabad',
        password: 'PartnerPass123!',
        consentAccepted: true,
      },
    });
    assert.equal(pApplyA.status, 201);
    const partnerAUser = pApplyA.json.user as Record<string, unknown>;
    const partnerAId = String(partnerAUser.id);
    const partnerAToken = String(pApplyA.json.token);

    const pApplyB = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Partner B',
        email: 'partnerb@example.test',
        businessName: 'Beta Seva Kendra',
        specialty: 'Cyber Cafe Agent',
        city: 'Surat',
        password: 'PartnerPass456!',
        consentAccepted: true,
      },
    });
    assert.equal(pApplyB.status, 201);
    const partnerBId = String((pApplyB.json.user as Record<string, unknown>).id);
    const partnerBToken = String(pApplyB.json.token);

    await test('Pending partner cannot access partner or admin routes (403)', async () => {
      const pRes = await apiFetch(baseUrl, '/api/partner/applications', { token: partnerAToken });
      assert.equal(pRes.status, 403);
      const aRes = await apiFetch(baseUrl, '/api/admin/applications', { token: partnerAToken });
      assert.equal(aRes.status, 403);
    });

    // Admin approves both partners
    assert.equal(
      (await apiFetch(baseUrl, `/api/admin/partners/${partnerAId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'approve' },
      })).status,
      200
    );
    assert.equal(
      (await apiFetch(baseUrl, `/api/admin/partners/${partnerBId}/decision`, {
        method: 'POST',
        token: adminToken,
        body: { decision: 'approve' },
      })).status,
      200
    );

    // 6. Submit Application A (Customer A) & verify server ignores spoofed title/fees/status
    const submitA = await apiFetch(baseUrl, '/api/applications', {
      method: 'POST',
      token: customerAToken,
      body: {
        serviceId: 'pan-card',
        serviceTitle: 'SPOOFED FREE SERVICE',
        govtFee: 0,
        serviceFee: 0,
        totalAmount: 0,
        consentAccepted: true,
        applicantName: 'Customer A',
        phone: '9876543210',
      },
    });
    assert.equal(submitA.status, 201);
    const appARec = submitA.json.application as Record<string, unknown>;
    const appAId = String(appARec.id);

    await test('Application creation enforces server catalogue title and fees (no spoofing)', async () => {
      assert.notEqual(appARec.serviceTitle, 'SPOOFED FREE SERVICE');
      assert.ok(Number(appARec.totalAmount) > 0);
      assert.equal(appARec.status, 'Submitted');
      assert.equal(appARec.paymentStatus, 'pending');
    });

    await test('Customer sync cannot inject Completed or Admin Verified status', async () => {
      const syncRes = await apiFetch(baseUrl, '/api/applications/sync', {
        method: 'POST',
        token: customerAToken,
        body: {
          applications: [
            {
              id: 'AVL-SYNC-TEST1',
              serviceId: 'pan-card',
              status: 'Completed',
              paymentStatus: 'verified',
              serviceTitle: 'FAKE TITLE',
            },
          ],
        },
      });
      assert.equal(syncRes.status, 200);
      const synced = applicationsStore.get('AVL-SYNC-TEST1');
      assert.ok(synced);
      assert.equal(synced.status, 'Submitted');
      assert.equal(synced.paymentStatus, 'pending');
      assert.notEqual(synced.serviceTitle, 'FAKE TITLE');
    });

    // 7. Customer isolation & Partner isolation
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF');
    const uploadRes = await apiFetch(baseUrl, '/api/vault/files', {
      method: 'POST',
      token: customerAToken,
      body: {
        fileName: 'id-proof.pdf',
        mimeType: 'application/pdf',
        dataBase64: pdfBytes.toString('base64'),
        linkedAppId: appAId,
      },
    });
    assert.equal(uploadRes.status, 201);
    const vaultFileId = String(uploadRes.json.fileId);

    await test('Customer A/B strict isolation on apps, messages, resubmit, escalate & vault', async () => {
      assert.equal(
        (await apiFetch(baseUrl, `/api/applications/${appAId}/messages`, { token: customerBToken })).status,
        403
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/applications/${appAId}/resubmit`, {
          method: 'POST',
          token: customerBToken,
          body: { label: 'Tamper' },
        })).status,
        403
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/applications/${appAId}/escalate`, {
          method: 'POST',
          token: customerBToken,
          body: { reason: 'Tamper' },
        })).status,
        403
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/vault/files/${vaultFileId}`, { token: customerBToken })).status,
        403
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/vault/files/${vaultFileId}`, {
          method: 'DELETE',
          token: customerBToken,
        })).status,
        403
      );
    });

    // Assign App A to Partner A
    assert.equal(
      (await apiFetch(baseUrl, `/api/admin/applications/${appAId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { partnerUserId: partnerAId },
      })).status,
      200
    );

    await test('Partner A/B isolation and restricted partner status transitions', async () => {
      // Partner B cannot read or mutate Partner A's app
      const pBList = await apiFetch(baseUrl, '/api/partner/applications', { token: partnerBToken });
      assert.equal((pBList.json.applications as Array<unknown>).length, 0);
      assert.equal(
        (await apiFetch(baseUrl, `/api/partner/applications/${appAId}/status`, {
          method: 'POST',
          token: partnerBToken,
          body: { status: 'Under Review' },
        })).status,
        403
      );

      // Partner A cannot assign forbidden statuses (Refunded / Admin Verified / Cancelled)
      for (const badStatus of ['Refunded', 'Admin Verified', 'Cancelled']) {
        const res = await apiFetch(baseUrl, `/api/partner/applications/${appAId}/status`, {
          method: 'POST',
          token: partnerAToken,
          body: { status: badStatus },
        });
        assert.equal(res.status, 403, `Expected 403 when partner sets ${badStatus}`);
      }

      // Partner A can assign allowed status 'Documents Required'
      const okRes = await apiFetch(baseUrl, `/api/partner/applications/${appAId}/status`, {
        method: 'POST',
        token: partnerAToken,
        body: { status: 'Documents Required', note: 'Need clearer scan' },
      });
      assert.equal(okRes.status, 200);

      // Partner cannot access admin-only routes
      assert.equal(
        (await apiFetch(baseUrl, '/api/admin/commission-rate', {
          method: 'POST',
          token: partnerAToken,
          body: { commissionRatePercent: 90 },
        })).status,
        403
      );
      assert.equal(
        (await apiFetch(baseUrl, '/api/admin/catalogue', {
          method: 'PUT',
          token: partnerAToken,
          body: {},
        })).status,
        403
      );
    });

    // 8. Staff least-privilege test
    await test('Staff role has read/ticket support access but is blocked from admin mutations', async () => {
      const staffUser = usersStore.get(String((regB.json.user as Record<string, unknown>).id))!;
      const prevRole = staffUser.role;
      staffUser.role = 'staff';
      flushOperationalState();
      try {
        assert.equal((await apiFetch(baseUrl, '/api/admin/applications', { token: customerBToken })).status, 200);
        assert.equal((await apiFetch(baseUrl, '/api/admin/tickets', { token: customerBToken })).status, 200);
        assert.equal(
          (await apiFetch(baseUrl, `/api/admin/partners/${partnerAId}/decision`, {
            method: 'POST',
            token: customerBToken,
            body: { decision: 'reject' },
          })).status,
          403
        );
        assert.equal(
          (await apiFetch(baseUrl, '/api/admin/commission-rate', {
            method: 'POST',
            token: customerBToken,
            body: { commissionRatePercent: 80 },
          })).status,
          403
        );
      } finally {
        staffUser.role = prevRole;
        flushOperationalState();
      }
    });

    // 9. Payment webhook HMAC, amount validation & idempotency
    const orderId = 'order_TEST_STAGE3_001';
    const webhookPaymentId = 'pay_TEST_STAGE3_001';
    const appA = applicationsStore.get(appAId)!;
    const expectedAmountPaise = Math.round(appA.totalAmount * 100);
    paymentTransactionsStore.set(orderId, {
      id: 'TXN-TEST1',
      orderId,
      applicationId: appAId,
      ownerId: appA.ownerId,
      serviceId: appA.serviceId,
      serviceOptionId: appA.serviceOption || 'default',
      serviceTitle: appA.serviceTitle,
      expectedAmountPaise,
      currency: 'INR',
      mode: 'test',
      status: 'initiated',
      receipt: 'rcpt_test_1',
      govtFee: appA.govtFee,
      serviceFee: appA.serviceFee,
      gstAmount: appA.gstAmount,
      totalAmount: appA.totalAmount,
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
    });

    await test('Webhook rejects invalid signature, rejects amount mismatch, verifies valid webhook, deduplicates replay', async () => {
      const badBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: webhookPaymentId, order_id: orderId, amount: expectedAmountPaise, currency: 'INR' } } },
      });
      const invalidSig = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: badBody,
        headers: { 'X-Razorpay-Signature': 'deadbeef' },
      });
      assert.equal(invalidSig.status, 401);

      const mismatchBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: webhookPaymentId, order_id: orderId, amount: 100, currency: 'INR' } } },
      });
      const mismatchSig = crypto.createHmac('sha256', webhookSecret).update(mismatchBody).digest('hex');
      const mismatchRes = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: mismatchBody,
        headers: { 'X-Razorpay-Signature': mismatchSig },
      });
      assert.equal(mismatchRes.status, 400);

      const validSig = crypto.createHmac('sha256', webhookSecret).update(badBody).digest('hex');
      const okRes = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: badBody,
        headers: { 'X-Razorpay-Signature': validSig },
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.json.duplicate, false);
      assert.equal(applicationsStore.get(appAId)?.paymentStatus, 'verified');

      const replay = await apiFetch(baseUrl, '/api/payments/webhook', {
        method: 'POST',
        rawBody: badBody,
        headers: { 'X-Razorpay-Signature': validSig },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.duplicate, true);
    });

    // 10. Terminal state locking
    await test('Terminal-state lock blocks customer resubmit/escalate and partner updates on Completed apps', async () => {
      const doneApp = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: customerAToken,
        body: {
          serviceId: 'pan-card',
          consentAccepted: true,
          applicantName: 'Customer A',
          phone: '9876543210',
        },
      });
      const doneId = String((doneApp.json.application as Record<string, unknown>).id);
      assert.equal(
        (await apiFetch(baseUrl, `/api/admin/applications/${doneId}/assign`, {
          method: 'POST',
          token: adminToken,
          body: { partnerUserId: partnerAId },
        })).status,
        200
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/admin/applications/${doneId}/status`, {
          method: 'POST',
          token: adminToken,
          body: { status: 'Completed' },
        })).status,
        200
      );

      assert.equal(
        (await apiFetch(baseUrl, `/api/applications/${doneId}/resubmit`, {
          method: 'POST',
          token: customerAToken,
          body: { label: 'Late doc' },
        })).status,
        409
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/applications/${doneId}/escalate`, {
          method: 'POST',
          token: customerAToken,
          body: { reason: 'Late' },
        })).status,
        409
      );
      assert.equal(
        (await apiFetch(baseUrl, `/api/partner/applications/${doneId}/status`, {
          method: 'POST',
          token: partnerAToken,
          body: { status: 'Processing' },
        })).status,
        409
      );
    });

    // 11. Client audit event allowlist
    await test('Admin audit endpoint rejects unknown actions', async () => {
      const bad = await apiFetch(baseUrl, '/api/admin/audit/event', {
        method: 'POST',
        token: adminToken,
        body: { action: 'arbitrary_injected_action', targetSummary: 'test' },
      });
      assert.equal(bad.status, 400);
    });

    // 12. Rate limiting cannot be bypassed via spoofed X-Forwarded-For[0]
    await test('Rate limiter resists spoofed rotating X-Forwarded-For headers', async () => {
      resetRateLimitersForTest();
      let got429 = false;
      for (let i = 0; i < 12; i++) {
        const res = await apiFetch(baseUrl, '/api/auth/admin/passcode-login', {
          method: 'POST',
          headers: { 'X-Forwarded-For': `203.0.113.${i + 1}, 127.0.0.1` },
          body: { passcode: 'wrong' },
        });
        if (res.status === 429) {
          got429 = true;
          break;
        }
      }
      assert.ok(got429, 'Expected 429 even when client rotates X-Forwarded-For[0]');
    });

    // 13. Persistence failure fails loudly (never silent drop)
    await test('Persistence write failure throws PersistenceUnavailableError loudly', () => {
      const origPath = process.env.AVELON_STATE_PATH;
      // Point state path to a directory path so rename/write fails deterministically
      process.env.AVELON_STATE_PATH = tmpDir;
      try {
        assert.throws(
          () =>
            savePersistedStateSync({
              users: [],
              sessions: [],
              applications: [],
              messages: {},
              tickets: [],
              notifications: [],
              vaultMeta: [],
              payments: [],
              processedWebhooks: [],
              auditLogs: [],
              runtimeState: {
                claimedAdminPasskeyHash: null,
                claimedAdminAt: null,
                claimedAdminByLabel: 'Primary Admin',
                claimedAdminId: null,
                provisioningLocked: false,
                commissionRatePercent: 60,
                adminFailedAttempts: 0,
                adminLockedUntil: 0,
              },
            }),
          PersistenceUnavailableError
        );
      } finally {
        process.env.AVELON_STATE_PATH = origPath;
      }
    });

    // 14. TRUE process-restart persistence check in a brand-new Node/tsx subprocess
    const child = spawnSync(
      'npx',
      ['tsx', 'server/tests/stage3-security.test.ts'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          AVELON_TEST_PHASE: 'verify-after-restart',
          AVELON_STATE_PATH: statePath,
          PERSISTENCE_BACKEND: 'local_journal',
          ADMIN_BOOTSTRAP_TOKEN: adminClaimToken,
          RAZORPAY_KEY_ID: 'rzp_test_mockkey123',
          RAZORPAY_KEY_SECRET: 'rzp_test_mocksecret456',
          RAZORPAY_WEBHOOK_SECRET: webhookSecret,
          VAULT_ENCRYPTION_KEY: vaultKey,
          AVELON_TEST_EXPECTED: JSON.stringify({
            adminToken,
            customerAToken,
            customerBToken,
            partnerAToken,
            appAId,
            orderId,
            expectedAmountPaise,
            webhookPaymentId,
            webhookSecret,
            notifId: '',
            vaultFileId,
            adminClaimToken,
          }),
        },
      }
    );
    if (child.stdout) process.stdout.write(child.stdout);
    if (child.stderr) process.stderr.write(child.stderr);
    assert.equal(child.status, 0, 'Restart verification subprocess failed');

    const failed = results.filter((r) => !r.passed);
    console.log(`\nSummary: ${results.length - failed.length}/${results.length} primary assertions passed (plus subprocess restart checks).\n`);
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void runMain();
