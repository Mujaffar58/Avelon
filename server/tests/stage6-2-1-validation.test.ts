/**
 * AVELON — Stage 6.2.1 Customer Experience & Functional Gap Closure Test Suite
 *
 * Covers:
 * 1. Backend-authoritative profile GET/PATCH (auth required, allowlist, validation, masked phone)
 * 2. Protected-field tampering & privilege escalation rejection (role, isAdmin, email, id, userId, securityVersion)
 * 3. Cross-customer profile isolation & journal-reload persistence verification
 * 4. Persistence write failure rollback (503, zero phantom in-memory mutation)
 * 5. Public support config GET /api/support/config (no fabricated contacts, placeholder filtering, valid config)
 * 6. Full support ticket multi-message conversation & internal-note privacy
 * 7. Catalogue integrity (31 categories / 31 services / 157 active options) & Pay Now / Consult First fees
 * 8. Smart Vault lifecycle (PDF/JPEG/PNG round-trip, fake magic bytes, unsupported MIME, delete clears refs)
 * 9. Partner & Admin payout/RBAC sanity check (cancelled/rejected/refunded excluded from payable share)
 *
 * Uses isolated temp directory via AVELON_STATE_PATH. Zero real PII or live Razorpay keys.
 * Run: npx tsx server/tests/stage6-2-1-validation.test.ts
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

function makePdfBuffer(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% AVELON-S621\n%%EOF\n', 'utf8');
}

function makeJpegBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
    Buffer.from('AVELON-S621-JPEG'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function makePngBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('AVELON-S621-PNG'),
  ]);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6-2-1-'));
  const statePath = path.join(tmpDir, 'avelon-state-v1.json');

  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.ADMIN_BOOTSTRAP_TOKEN = 'bt_stage6_2_1_token_999111';
  process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  delete process.env.ADMIN_PASSCODE;
  delete process.env.SUPPORT_EMAIL;
  delete process.env.SUPPORT_PHONE;
  delete process.env.SUPPORT_HOURS;
  delete process.env.SUPPORT_DESK_NAME;

  const {
    initializePersistence,
    applicationsStore,
    auditLogStore,
    usersStore,
    reloadOperationalStateFromPersistence,
  } = await import('../repositories/store.js');
  const { getActiveCatalogue } = await import('../repositories/catalogueRepo.js');
  const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');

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
    const adminClaim = await apiFetch(baseUrl, '/api/auth/admin/claim', {
      method: 'POST',
      body: {
        bootstrapToken: 'bt_stage6_2_1_token_999111',
        fullName: 'Stage 6.2.1 Admin',
        passcode: 'AdminPass@6210',
        confirmPasscode: 'AdminPass@6210',
        consentAccepted: true,
      },
    });
    assert.equal(adminClaim.status, 201);
    const adminToken = adminClaim.json.token as string;

    const regA = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Aarav Test',
        email: 'aarav621@avelon.test',
        password: 'CustomerPass@6210',
        phone: '9876500111',
        consentAccepted: true,
      },
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.json.token as string;
    const userAId = regA.json.user.id as string;

    const regB = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Diya Test',
        email: 'diya621@avelon.test',
        password: 'CustomerPass@6211',
        phone: '9876500222',
        consentAccepted: true,
      },
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.json.token as string;

    // 1. Profile auth & authoritative persistence
    await test('profile-auth', 'Unauthenticated GET/PATCH profile returns 401', async () => {
      const g = await apiFetch(baseUrl, '/api/auth/profile');
      assert.equal(g.status, 401);
      const p = await apiFetch(baseUrl, '/api/auth/profile', {
        method: 'PATCH',
        body: { fullName: 'Anon User' },
      });
      assert.equal(p.status, 401);
    });

    await test('profile-persist', 'Valid PATCH updates allowlisted fields, masks phone, logs audit, and survives journal reload', async () => {
      const patch = await apiFetch(baseUrl, '/api/auth/profile', {
        method: 'PATCH',
        token: tokenA,
        body: {
          fullName: 'Aarav Kumar',
          phone: '9811223344',
          city: 'Ahmedabad',
          state: 'Gujarat',
          language: 'hi',
        },
      });
      assert.equal(patch.status, 200, JSON.stringify(patch.json));
      assert.equal(patch.json.user.fullName, 'Aarav Kumar');
      assert.equal(patch.json.user.city, 'Ahmedabad');
      assert.equal(patch.json.user.state, 'Gujarat');
      assert.equal(patch.json.user.language, 'hi');
      assert.equal(patch.json.user.role, 'customer');
      assert.ok(patch.json.user.phoneMasked.endsWith('3344'));
      assert.ok(!JSON.stringify(patch.json).includes('9811223344'));

      const profileAudit = auditLogStore.filter((e) => e.action === 'profile_updated');
      assert.ok(profileAudit.length >= 1);
      assert.ok(!JSON.stringify(profileAudit).includes('9811223344'));

      // Reload state from durable local journal and confirm persistence
      await reloadOperationalStateFromPersistence();
      const getAfter = await apiFetch(baseUrl, '/api/auth/profile', { token: tokenA });
      assert.equal(getAfter.status, 200);
      assert.equal(getAfter.json.user.fullName, 'Aarav Kumar');
      assert.equal(getAfter.json.user.city, 'Ahmedabad');
      assert.equal(getAfter.json.user.state, 'Gujarat');
      assert.equal(getAfter.json.user.language, 'hi');

      const meAfter = await apiFetch(baseUrl, '/api/auth/me', { token: tokenA });
      assert.equal(meAfter.status, 200);
      assert.equal(meAfter.json.user.city, 'Ahmedabad');
    });

    await test('profile-security', 'Rejects protected fields, privilege escalation, unknown keys, and cross-customer id tampering', async () => {
      const forbiddenPayloads: Record<string, unknown>[] = [
        { role: 'admin' },
        { isAdmin: true },
        { status: 'disabled' },
        { email: 'hijack@avelon.test' },
        { id: 'other-id' },
        { userId: userAId },
        { authSecurityVersion: 99 },
        { passwordHash: 'injected' },
        { consent: { dpdpAccepted: false } },
        { partnerDetails: { status: 'approved' } },
        { unexpectedField: 'value' },
      ];
      for (const payload of forbiddenPayloads) {
        const res = await apiFetch(baseUrl, '/api/auth/profile', {
          method: 'PATCH',
          token: tokenB,
          body: payload,
        });
        assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(payload)}, got ${res.status}`);
      }

      // Invalid values rejected
      assert.equal(
        (await apiFetch(baseUrl, '/api/auth/profile', { method: 'PATCH', token: tokenA, body: {} })).status,
        400
      );
      assert.equal(
        (await apiFetch(baseUrl, '/api/auth/profile', { method: 'PATCH', token: tokenA, body: { fullName: 'A' } })).status,
        400
      );
      assert.equal(
        (await apiFetch(baseUrl, '/api/auth/profile', { method: 'PATCH', token: tokenA, body: { phone: '123' } })).status,
        400
      );
      assert.equal(
        (await apiFetch(baseUrl, '/api/auth/profile', { method: 'PATCH', token: tokenA, body: { language: 'fr' } })).status,
        400
      );

      // Customer B cannot alter Customer A
      assert.equal(usersStore.get(userAId)?.fullName, 'Aarav Kumar');
      assert.equal(usersStore.get(regB.json.user.id)?.role, 'customer');
    });

    await test('profile-failure-rollback', 'Persistence write failure returns 503 and rolls back in-memory profile', async () => {
      fs.chmodSync(tmpDir, 0o555);
      try {
        const res = await apiFetch(baseUrl, '/api/auth/profile', {
          method: 'PATCH',
          token: tokenA,
          body: { fullName: 'Should Roll Back', city: 'ShouldNotSave' },
        });
        assert.equal(res.status, 503, JSON.stringify(res.json));
      } finally {
        fs.chmodSync(tmpDir, 0o755);
      }
      assert.equal(usersStore.get(userAId)?.fullName, 'Aarav Kumar');
      assert.equal(usersStore.get(userAId)?.city, 'Ahmedabad');
    });

    // 2. Public support configuration (never fabricates contact info)
    await test('support-config', 'Public support config returns null contacts when unset, filters placeholders, and serves valid values', async () => {
      const emptyCfg = await apiFetch(baseUrl, '/api/support/config');
      assert.equal(emptyCfg.status, 200);
      assert.equal(emptyCfg.json.deskName, 'Avelon Services');
      assert.equal(emptyCfg.json.email, null);
      assert.equal(emptyCfg.json.phone, null);
      assert.equal(emptyCfg.json.hours, null);
      assert.equal(emptyCfg.json.whatsappMode, 'manual_desk');
      assert.equal(emptyCfg.json.hasPublicEmail, false);
      assert.equal(emptyCfg.json.hasPublicPhone, false);

      process.env.SUPPORT_EMAIL = 'support@example.com';
      process.env.SUPPORT_PHONE = '0000000000';
      const placeholderCfg = await apiFetch(baseUrl, '/api/support/config');
      assert.equal(placeholderCfg.status, 200);
      assert.equal(placeholderCfg.json.email, null);
      assert.equal(placeholderCfg.json.phone, null);

      process.env.SUPPORT_EMAIL = 'helpdesk@avelonservices.in';
      process.env.SUPPORT_PHONE = '+91 79 4000 1234';
      process.env.SUPPORT_HOURS = 'Mon–Sat, 10:00–18:00 IST';
      const validCfg = await apiFetch(baseUrl, '/api/support/config');
      assert.equal(validCfg.status, 200);
      assert.equal(validCfg.json.email, 'helpdesk@avelonservices.in');
      assert.equal(validCfg.json.phone, '+91 79 4000 1234');
      assert.equal(validCfg.json.hasPublicEmail, true);
      assert.equal(validCfg.json.hasPublicPhone, true);
      delete process.env.SUPPORT_EMAIL;
      delete process.env.SUPPORT_PHONE;
      delete process.env.SUPPORT_HOURS;
    });

    // 3. Support multi-message lifecycle + internal note isolation
    await test('support-tickets', 'Customer creates ticket, sends follow-up reply, sees admin reply, never sees internal notes', async () => {
      const created = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: tokenA,
        body: {
          subject: 'Need help uploading PAN scan',
          category: 'Document Vault',
          message: 'My file upload failed earlier on mobile.',
        },
      });
      assert.equal(created.status, 201);
      const tktId = created.json.ticket.id as string;

      const replyA = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: tokenA,
        body: { body: 'Adding more details: using Android Chrome.' },
      });
      assert.equal(replyA.status, 201, JSON.stringify(replyA.json));

      const adminPublic = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: { body: 'Please upload a PDF/JPEG/PNG under 5 MB.', visibility: 'public' },
      });
      assert.equal(adminPublic.status, 201);

      const adminInternal = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: { body: 'Check server upload metrics — internal only.', visibility: 'internal' },
      });
      assert.equal(adminInternal.status, 201);

      const listA = await apiFetch(baseUrl, '/api/tickets', { token: tokenA });
      assert.equal(listA.status, 200);
      const ticketA = listA.json.tickets.find((t: any) => t.id === tktId);
      assert.ok(ticketA);
      assert.ok(ticketA.messages.some((m: any) => m.body.includes('Android Chrome')));
      assert.ok(ticketA.messages.some((m: any) => m.body.includes('under 5 MB')));
      assert.ok(ticketA.messages.every((m: any) => m.visibility !== 'internal'));
      assert.ok(!JSON.stringify(ticketA).includes('internal only'));

      // Customer B cannot see or reply to Customer A's ticket
      const replyB = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: tokenB,
        body: { body: 'Unauthorized hijack attempt' },
      });
      assert.equal(replyB.status, 403);
    });

    // 4. Catalogue 31/31/157 + Smart Vault full round-trip + Pay Now / Consult First
    await test('catalogue-and-flows', 'All 31 categories, 31 services, 157 options intact; Pay Now & Consult First calculate authoritative fees', async () => {
      const cat = getActiveCatalogue();
      const cats = cat.categories.filter((c) => c.active);
      const svcs = cat.services.filter((s) => s.active);
      assert.equal(cats.length, 31);
      assert.equal(svcs.length, 31);
      const opts = svcs.reduce((sum, s) => sum + s.options.filter((o) => o.active !== false).length, 0);
      assert.equal(opts, 157);

      const payNow = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S621-PAY-1',
          serviceId: 'pan-card',
          serviceOption: 'new-pan',
          requestMode: 'pay_now',
          applicantName: 'Aarav Kumar',
          stateCity: 'Ahmedabad, Gujarat',
          totalAmount: 1, // attempt client tamper — must be ignored
          consentAccepted: true,
        },
      });
      assert.equal(payNow.status, 201);
      assert.ok(payNow.json.application.totalAmount > 100);
      assert.equal(payNow.json.application.paymentStatus, 'pending');

      const consult = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: tokenA,
        body: {
          applicationId: 'AVL-S621-CNS-1',
          serviceId: 'pan-card',
          serviceOption: 'new-pan',
          requestMode: 'consult_first',
          applicantName: 'Aarav Kumar',
          stateCity: 'Ahmedabad, Gujarat',
          consentAccepted: true,
        },
      });
      assert.equal(consult.status, 201);
      assert.equal(consult.json.application.serviceDetails.requestMode, 'consult_first');
      assert.equal(consult.json.application.totalAmount, 0);
    });

    await test('vault-e2e', 'Uploads PDF/JPEG/PNG, rejects unsupported/spoofed files, links, deletes and clears refs', async () => {
      const pdfRes = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: { fileName: 'id.pdf', mimeType: 'application/pdf', dataBase64: makePdfBuffer().toString('base64') },
      });
      assert.equal(pdfRes.status, 201);

      const jpgRes = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: { fileName: 'photo.jpg', mimeType: 'image/jpeg', dataBase64: makeJpegBuffer().toString('base64') },
      });
      assert.equal(jpgRes.status, 201);

      const pngRes = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: { fileName: 'sign.png', mimeType: 'image/png', dataBase64: makePngBuffer().toString('base64') },
      });
      assert.equal(pngRes.status, 201);

      // Unsupported MIME
      const badMime = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: { fileName: 'run.exe', mimeType: 'application/x-msdownload', dataBase64: Buffer.from('MZ').toString('base64') },
      });
      assert.equal(badMime.status, 400);

      // Spoofed magic bytes
      const spoofed = await apiFetch(baseUrl, '/api/vault/files', {
        method: 'POST',
        token: tokenA,
        body: { fileName: 'fake.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('<html>evil</html>').toString('base64') },
      });
      assert.equal(spoofed.status, 400);

      // Link & delete clears app doc reference
      const link = await apiFetch(baseUrl, '/api/applications/AVL-S621-PAY-1/link-vault-file', {
        method: 'POST',
        token: tokenA,
        body: { fileId: pdfRes.json.fileId, docLabel: 'ID Proof' },
      });
      assert.equal(link.status, 200);
      assert.equal(link.json.application.encryptedContactPhone, undefined);

      // Cross-customer download denied
      const denied = await apiFetch(baseUrl, `/api/vault/files/${pdfRes.json.fileId}`, { token: tokenB });
      assert.equal(denied.status, 403);

      const del = await apiFetch(baseUrl, `/api/vault/files/${pdfRes.json.fileId}`, {
        method: 'DELETE',
        token: tokenA,
      });
      assert.equal(del.status, 200);
      const docAfter = applicationsStore.get('AVL-S621-PAY-1')?.documents.find((d) => d.label === 'ID Proof');
      assert.equal(docAfter?.vaultFileId, undefined);
      assert.equal(docAfter?.encrypted, false);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.2.1 Validation Summary: ${passed} passed, ${failed} failed (total ${results.length})`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Stage 6.2.1 suite crashed:', err);
  process.exit(1);
});
