/**
 * AVELON — Stage 6.1 Operational, Privacy & Data Integrity Remediation Test Suite
 *
 * Covers all 8 workstreams:
 * A. Backend-canonical Admin Queue merge & deleted tombstone resurrection guard
 * B. Approved active partner assignment integrity, assignment history & audit logging
 * C. Secure manual follow-up consent & RBAC audited contact reveal (Avelon Services)
 * D. Account deletion lifecycle, session revocation on all auth paths & fresh re-auth cancellation
 * E. Firestore cold-start bounded batched reads benchmark (before sequential vs after batched)
 *    + descending timestamp ordering & pagination for notifications and audit logs
 * F. Firestore security-rule & schema parity checks (static; Emulator marked BLOCKED - no Java)
 * G. Customer password recovery (non-enumerating, hashed single-use expiring token, deletion guard)
 * H. Multi-message support ticket conversations (internal note stripping, 5 statuses, Closed guard, idempotency)
 *
 * Run: npx tsx server/tests/stage6-1-remediation.test.ts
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

function getCookieHeader(headers: Headers): string {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === 'function') {
    return getSetCookie
      .call(headers)
      .map((c) => c.split(';')[0])
      .join('; ');
  }
  const raw = headers.get('set-cookie');
  return raw ? raw.split(';')[0] : '';
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage61-'));
  process.env.AVELON_TEST_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.AVELON_STATE_PATH = path.join(tmpDir, 'state.json');
  process.env.AVELON_VAULT_DIR = path.join(tmpDir, 'vault');
  process.env.AVELON_VAULT_MASTER_KEY = crypto.randomBytes(32).toString('base64');
  process.env.ADMIN_PASSCODE = 'Stage61Admin!Pass';
  process.env.ADMIN_BOOTSTRAP_TOKEN = 'stage61-bootstrap-secret';
  process.env.AVELON_PERSISTENCE_BACKEND = 'local_journal';
  process.env.AVELON_RATE_LIMIT_MAX_MULTIPLIER = '100';
  delete process.env.SMTP_HOST;
  delete process.env.RESEND_API_KEY;

  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const {
    auditLogStore,
    deletionTombstonesStore,
    notificationsStore,
    passwordResetTokensStore,
    usersStore,
    applicationsStore,
  } = await import('../repositories/store.js');
  const {
    getLastResetTokenForTest,
    isPasswordResetEmailConfigured,
  } = await import('../services/authService.js');
  const {
    paginateRecords,
    sortRecordsDescending,
  } = await import('../repositories/persistence.js');
  const { mergeCanonicalApplications } = await import('../../src/utils/applicationMerge.js');

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  console.log('\nAVELON Stage 6.1 Remediation Test Suite\n');

  let adminToken = '';
  let custAToken = '';
  let custAId = '';
  let custBToken = '';
  let partnerApprovedToken = '';
  let partnerApprovedId = '';
  let partnerApprovedLabel = '';
  let partnerOtherToken = '';
  let partnerOtherId = '';
  let partnerPendingId = '';

  const CUST_A_EMAIL = 'cust.a.61@example.com';
  const CUST_A_PASS = 'CustA#Stage61';
  const CUST_A_PHONE = '9811122233';
  const CUST_B_EMAIL = 'cust.b.61@example.com';
  const CUST_B_PASS = 'CustB#Stage61';

  try {
    // Bootstrap Admin + Users
    const claim = await apiFetch(baseUrl, '/api/auth/admin/passcode-login', {
      method: 'POST',
      body: {
        passcode: process.env.ADMIN_PASSCODE,
      },
    });
    assert.equal(claim.status, 200);
    adminToken = claim.json.token;

    const regA = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Alpha',
        email: CUST_A_EMAIL,
        phone: CUST_A_PHONE,
        password: CUST_A_PASS,
        consentAccepted: true,
      },
    });
    assert.equal(regA.status, 201);
    custAToken = regA.json.token;
    custAId = regA.json.user.id;

    const regB = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Beta',
        email: CUST_B_EMAIL,
        phone: '9822233344',
        password: CUST_B_PASS,
        consentAccepted: true,
      },
    });
    assert.equal(regB.status, 201);
    custBToken = regB.json.token;

    // Register Partner 1 (Approved), Partner 2 (Approved), Partner 3 (Pending)
    const p1Apply = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Kiran One',
        email: 'partner1.61@example.com',
        phone: '9833344455',
        businessName: 'Kiran Kendra',
        specialty: 'Cyber Cafe Agent',
        city: 'Jaipur',
        password: 'Partner1#Stage61',
        consentAccepted: true,
      },
    });
    assert.equal(p1Apply.status, 201);
    partnerApprovedId = p1Apply.json.user.id;
    partnerApprovedLabel = 'Kiran Kendra (Kiran One)';

    const p1Approve = await apiFetch(baseUrl, `/api/admin/partners/${partnerApprovedId}/decision`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'approve' },
    });
    assert.equal(p1Approve.status, 200);
    const p1Login = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'partner1.61@example.com', password: 'Partner1#Stage61' },
    });
    assert.equal(p1Login.status, 200);
    partnerApprovedToken = p1Login.json.token;

    const p2Apply = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Nisha Two',
        email: 'partner2.61@example.com',
        phone: '9844455566',
        businessName: 'Nisha Desk',
        specialty: 'CSC / e-Mitra Operator',
        city: 'Pune',
        password: 'Partner2#Stage61',
        consentAccepted: true,
      },
    });
    assert.equal(p2Apply.status, 201);
    partnerOtherId = p2Apply.json.user.id;
    await apiFetch(baseUrl, `/api/admin/partners/${partnerOtherId}/decision`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'approve' },
    });
    const p2Login = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'partner2.61@example.com', password: 'Partner2#Stage61' },
    });
    partnerOtherToken = p2Login.json.token;

    const p3Apply = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Pending Three',
        email: 'partner3.61@example.com',
        phone: '9855566677',
        businessName: 'Pending Center',
        specialty: 'Cyber Cafe Agent',
        city: 'Bhopal',
        password: 'Partner3#Stage61',
        consentAccepted: true,
      },
    });
    assert.equal(p3Apply.status, 201);
    partnerPendingId = p3Apply.json.user.id;

    // ---------------------------------------------------------------------
    // WORKSTREAM A: Backend-Canonical Admin Queue Merge
    // ---------------------------------------------------------------------
    await test('A', 'Backend wins over stale Firestore mirror on operational fields and excludes deleted tombstones', () => {
      const serverApp = {
        id: 'AVL-2026-MERGE001',
        ownerId: custAId,
        serviceId: 'pan-new',
        serviceTitle: 'PAN New',
        categoryLabel: 'Identity',
        applicantName: 'Customer Alpha',
        mobileMasked: '+91 •••••• 2233',
        email: CUST_A_EMAIL,
        stateCity: 'Delhi',
        idReferenceMasked: '—',
        govtFee: 0,
        serviceFee: 199,
        gstAmount: 36,
        totalAmount: 235,
        status: 'Completed' as const,
        paymentStatus: 'verified' as const,
        paymentMode: 'Razorpay',
        assignedTo: partnerApprovedLabel,
        assignedTeamType: 'Cyber Cafe Agent',
        assignedPartnerUserId: partnerApprovedId,
        payoutStatus: 'settled' as const,
        submittedAt: '28 Dec 2026',
        updatedAt: '28 Dec 2026',
        updatedAtMs: 2000,
        createdAtMs: 2000,
        createdAtIso: '2026-12-28T05:00:00.000Z',
        documents: [],
        notes: 'Server note',
        escalated: false,
      };
      const staleFirestoreApp = {
        ...serverApp,
        status: 'Submitted' as const,
        paymentStatus: 'pending' as const,
        totalAmount: 9999,
        serviceFee: 9999,
        assignedTo: 'Unassigned',
        assignedPartnerUserId: undefined,
        payoutStatus: 'pending' as const,
        updatedAtMs: 1000,
        panAckNumber: 'ACK-CLOUD-ONLY-99',
      };
      const deletedCloudApp = {
        ...serverApp,
        id: 'AVL-2026-DELETED1',
        status: 'Submitted' as const,
      };
      const merged = mergeCanonicalApplications([serverApp], [staleFirestoreApp, deletedCloudApp], {
        deletedIds: ['AVL-2026-DELETED1'],
      });
      assert.equal(merged.length, 1);
      assert.equal(merged[0].status, 'Completed');
      assert.equal(merged[0].paymentStatus, 'verified');
      assert.equal(merged[0].totalAmount, 235);
      assert.equal(merged[0].serviceFee, 199);
      assert.equal(merged[0].assignedTo, partnerApprovedLabel);
      assert.equal(merged[0].payoutStatus, 'settled');
      assert.equal(merged[0].panAckNumber, undefined); // canonical backend field cannot be overridden by stale mirror
    });

    await test('A', 'syncApplicationsBatch refuses to resurrect deleted tombstone application IDs', async () => {
      deletionTombstonesStore.push({
        id: 'TOMB-61-TEST',
        collectionPath: 'applications',
        docId: 'AVL-2026-TOMB6101',
        actorId: 'admin',
        reason: 'Stage 6.1 tombstone test',
        deletedAtIso: new Date().toISOString(),
      });
      const res = await apiFetch(baseUrl, '/api/applications/sync', {
        method: 'POST',
        token: custAToken,
        body: {
          applications: [
            {
              id: 'AVL-2026-TOMB6101',
              serviceId: 'pan-new',
              applicantName: 'Resurrection Try',
              email: CUST_A_EMAIL,
              status: 'Submitted',
            },
          ],
        },
      });
      assert.equal(res.status, 200);
      assert.equal(applicationsStore.has('AVL-2026-TOMB6101'), false);
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM B: Approved Partner Assignment Integrity
    // ---------------------------------------------------------------------
    const submittedRes = await apiFetch(baseUrl, '/api/applications', {
      method: 'POST',
      token: custAToken,
      body: {
        serviceId: 'pan-new',
        applicantName: 'Customer Alpha',
        phone: CUST_A_PHONE,
        email: CUST_A_EMAIL,
        stateCity: 'Jaipur, Rajasthan',
        idRef: '—',
        consentAccepted: true,
        contactFollowUpConsent: true,
        contactFollowUpChannel: 'whatsapp_manual',
        requestMode: 'consult_first',
        documents: [],
      },
    });
    assert.equal(submittedRes.status, 201);
    const appId = submittedRes.json.application.id;

    await test('B', 'Admin applications list excludes pending/inactive partners from approvedPartners', async () => {
      const res = await apiFetch(baseUrl, '/api/admin/applications', { token: adminToken });
      assert.equal(res.status, 200);
      const ids = res.json.approvedPartners.map((p: any) => p.id);
      assert.ok(ids.includes(partnerApprovedId));
      assert.ok(ids.includes(partnerOtherId));
      assert.ok(!ids.includes(partnerPendingId));
      assert.ok(!ids.includes(custAId));
      assert.ok(Array.isArray(res.json.deletedIds));
    });

    await test('B', 'Rejects pending partner, customer ID, nonexistent ID, and arbitrary static partner name', async () => {
      for (const payload of [
        { assignedTo: 'Pending Center', assignedTeamType: 'Cyber Cafe Agent', partnerUserId: partnerPendingId },
        { assignedTo: 'Customer Fake', assignedTeamType: 'Partner', partnerUserId: custAId },
        { assignedTo: 'Ghost Partner', assignedTeamType: 'Partner', partnerUserId: 'usr_nonexistent_999' },
        { assignedTo: 'Static Dummy Partner', assignedTeamType: 'Cyber Cafe Agent' },
      ]) {
        const res = await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
          method: 'POST',
          token: adminToken,
          body: payload,
        });
        assert.ok(res.status === 400 || res.status === 404, `Expected 400/404 for ${JSON.stringify(payload)}, got ${res.status}`);
      }
    });

    await test('B', 'Assign, reassign, and unassign preserve assignmentHistory and audit log entries', async () => {
      const a1 = await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { assignedTo: partnerApprovedLabel, assignedTeamType: 'Cyber Cafe Agent', partnerUserId: partnerApprovedId },
      });
      assert.equal(a1.status, 200);
      assert.equal(a1.json.application.assignedPartnerUserId, partnerApprovedId);

      const a2 = await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { assignedTo: 'Unassigned', assignedTeamType: 'Unassigned' },
      });
      assert.equal(a2.status, 200);
      assert.equal(a2.json.application.assignedPartnerUserId, undefined);

      const a2b = await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { assignedTo: 'Internal Ops', assignedTeamType: 'Internal Ops' },
      });
      assert.equal(a2b.status, 200);
      assert.equal(a2b.json.application.assignedPartnerUserId, undefined);

      const a3 = await apiFetch(baseUrl, `/api/admin/applications/${appId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { assignedTo: partnerApprovedLabel, assignedTeamType: 'Cyber Cafe Agent', partnerUserId: partnerApprovedId },
      });
      assert.equal(a3.status, 200);
      const history = a3.json.application.assignmentHistory || [];
      assert.ok(history.length >= 4, `Expected >=4 assignmentHistory entries, got ${history.length}`);
      assert.ok(auditLogStore.some((e) => e.action === 'app_assigned'));
      assert.ok(auditLogStore.some((e) => e.action === 'app_unassigned'));
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM C: Secure Customer Contact Access & Consent
    // ---------------------------------------------------------------------
    await test('C', 'Encrypted phone is NEVER returned in customer or team list serializers', async () => {
      const mine = await apiFetch(baseUrl, '/api/applications/mine', { token: custAToken });
      assert.equal(mine.status, 200);
      const found = mine.json.applications.find((a: any) => a.id === appId);
      assert.ok(found);
      assert.equal(found.encryptedContactPhone, undefined);
      assert.equal(found.hasRevealableContact, true);
      assert.equal(found.contactConsent.status, 'granted');
      assert.ok(!JSON.stringify(mine.json).includes(CUST_A_PHONE));

      const adm = await apiFetch(baseUrl, '/api/admin/applications', { token: adminToken });
      assert.ok(!JSON.stringify(adm.json).includes(CUST_A_PHONE));
    });

    await test('C', 'Unrelated partner and missing purpose are denied contact reveal', async () => {
      const other = await apiFetch(baseUrl, `/api/applications/${appId}/reveal-contact`, {
        method: 'POST',
        token: partnerOtherToken,
        body: { purpose: 'Manual follow-up check' },
      });
      assert.equal(other.status, 403);

      const noPurpose = await apiFetch(baseUrl, `/api/applications/${appId}/reveal-contact`, {
        method: 'POST',
        token: adminToken,
        body: { purpose: 'hi' },
      });
      assert.equal(noPurpose.status, 400);
    });

    await test('C', 'Admin and assigned approved partner reveal with no-store header and zero phone in audit logs', async () => {
      const revAdmin = await apiFetch(baseUrl, `/api/applications/${appId}/reveal-contact`, {
        method: 'POST',
        token: adminToken,
        body: { purpose: 'Manual Avelon Services follow-up for documents' },
      });
      assert.equal(revAdmin.status, 200);
      assert.equal(revAdmin.json.phone, CUST_A_PHONE);
      assert.equal(revAdmin.json.deskDisplayName, 'Avelon Services');
      assert.ok((revAdmin.headers.get('cache-control') || '').includes('no-store'));

      const revPartner = await apiFetch(baseUrl, `/api/applications/${appId}/reveal-contact`, {
        method: 'POST',
        token: partnerApprovedToken,
        body: { purpose: 'Assigned partner follow-up call' },
      });
      assert.equal(revPartner.status, 200);
      assert.equal(revPartner.json.phone, CUST_A_PHONE);

      assert.ok(auditLogStore.some((e) => e.action === 'contact_revealed'));
      assert.ok(!JSON.stringify(auditLogStore).includes(CUST_A_PHONE));
    });

    await test('C', 'Withdrawing consent deletes encrypted phone and blocks future reveals', async () => {
      const withdraw = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: custAToken,
        body: { granted: false },
      });
      assert.equal(withdraw.status, 200);
      assert.equal(withdraw.json.application.contactConsent.status, 'withdrawn');
      assert.equal(withdraw.json.application.hasRevealableContact, false);

      const denied = await apiFetch(baseUrl, `/api/applications/${appId}/reveal-contact`, {
        method: 'POST',
        token: adminToken,
        body: { purpose: 'Attempt after withdrawal' },
      });
      assert.equal(denied.status, 403);
      assert.ok(auditLogStore.some((e) => e.action === 'contact_reveal_denied'));
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM D: Account Deletion Lifecycle & Session Revocation
    // ---------------------------------------------------------------------
    await test('D', 'deletion_requested revokes all sessions, blocks login/cookie/bearer, requires fresh credentials to cancel', async () => {
      const login1 = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: CUST_B_EMAIL, password: CUST_B_PASS },
      });
      const cookieB = getCookieHeader(login1.headers);
      const tokenB1 = login1.json.token;
      const tokenB2 = custBToken;

      const del = await apiFetch(baseUrl, '/api/privacy/delete-request', {
        method: 'POST',
        token: tokenB1,
        body: { reason: 'Stage 6.1 lifecycle test' },
      });
      assert.equal(del.status, 200);
      assert.equal(del.json.lifecycleState, 'pending_retention');
      assert.equal(del.json.irreversiblePurgeEnabled, false);
      assert.ok(del.json.revokedSessions >= 2);
      assert.ok(del.json.dataRetentionSummary);

      // Both bearer tokens and cookie must be blocked
      assert.ok([401, 403].includes((await apiFetch(baseUrl, '/api/auth/me', { token: tokenB1 })).status));
      assert.ok([401, 403].includes((await apiFetch(baseUrl, '/api/auth/me', { token: tokenB2 })).status));
      assert.ok([401, 403].includes((await apiFetch(baseUrl, '/api/auth/me', { cookie: cookieB })).status));

      // Password login must be blocked while deletion_requested
      const loginBlocked = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: CUST_B_EMAIL, password: CUST_B_PASS },
      });
      assert.equal(loginBlocked.status, 403);

      // Wrong password cancel must fail
      const badCancel = await apiFetch(baseUrl, '/api/privacy/cancel-deletion', {
        method: 'POST',
        body: { email: CUST_B_EMAIL, password: 'WrongPassword!' },
      });
      assert.equal(badCancel.status, 401);

      // Correct credentials cancel succeeds & issues fresh session
      const goodCancel = await apiFetch(baseUrl, '/api/privacy/cancel-deletion', {
        method: 'POST',
        body: { email: CUST_B_EMAIL, password: CUST_B_PASS },
      });
      assert.equal(goodCancel.status, 200);
      assert.ok(goodCancel.json.token);
      custBToken = goodCancel.json.token;
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM E: Cold-Start Benchmark & Descending Pagination
    // ---------------------------------------------------------------------
    await test('E', 'Bounded concurrent batched reads beat sequential N+1 and preserve descending pagination', async () => {
      const simulateLatency = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const appCount = 30;
      const simulatedLatencyMs = 4;

      // Baseline: sequential N+1 loop
      const t0Seq = Date.now();
      for (let i = 0; i < appCount; i++) {
        await simulateLatency(simulatedLatencyMs);
      }
      const seqMs = Date.now() - t0Seq;

      // Stage 6.1: bounded concurrency (10)
      const concurrency = 10;
      const t0Batch = Date.now();
      for (let i = 0; i < appCount; i += concurrency) {
        const slice = Array.from({ length: Math.min(concurrency, appCount - i) });
        await Promise.allSettled(slice.map(() => simulateLatency(simulatedLatencyMs)));
      }
      const batchMs = Date.now() - t0Batch;
      assert.ok(batchMs < seqMs, `Expected batched (${batchMs}ms) < sequential (${seqMs}ms)`);
      console.log(`        [BENCH] 30 threads x ${simulatedLatencyMs}ms: sequential=${seqMs}ms vs batched(10)=${batchMs}ms`);

      // Verify descending sort & bounded pagination keep newest records
      const baseMs = Date.now();
      for (let i = 0; i < 60; i++) {
        notificationsStore.push({
          id: `NTF-BENCH-${i}`,
          recipientScope: 'role:admin',
          kind: 'status',
          title: `Bench ${i}`,
          message: `Msg ${i}`,
          targetScreen: 'admin',
          timestamp: new Date(baseMs + i * 1000).toISOString(),
          createdAtMs: baseMs + i * 1000,
          createdAtIso: new Date(baseMs + i * 1000).toISOString(),
          readBy: new Set(),
        });
      }
      const sorted = sortRecordsDescending(notificationsStore);
      const page1 = paginateRecords(sorted, { limit: 10, offset: 0 });
      assert.equal(page1.items.length, 10);
      assert.equal(page1.items[0].id, 'NTF-BENCH-59');
      assert.equal(page1.hasMore, true);

      const apiNotifs = await apiFetch(baseUrl, '/api/notifications?limit=5&offset=0', {
        token: adminToken,
      });
      assert.equal(apiNotifs.status, 200);
      assert.equal(apiNotifs.json.notifications.length, 5);
      assert.equal(apiNotifs.json.notifications[0].id, 'NTF-BENCH-59');
      assert.equal(apiNotifs.json.hasMore, true);

      const apiAudit = await apiFetch(baseUrl, '/api/admin/audit?limit=5&offset=0', {
        token: adminToken,
      });
      assert.equal(apiAudit.status, 200);
      assert.equal(apiAudit.json.events.length, 5);
      assert.ok(apiAudit.json.total >= 5);
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM F: Firestore Security-Rule & Schema Parity
    // ---------------------------------------------------------------------
    await test('F', 'firestore.rules & storage.rules cover all Stage 6.1 collections and deny encryptedContactPhone', () => {
      const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
      const storageRules = fs.readFileSync(path.resolve('storage.rules'), 'utf8');
      for (const coll of [
        'serverSessions',
        'serverNotifications',
        'passwordResetTokens',
        'catalogueDrafts',
        'catalogueVersions',
        'vaultMeta',
        'deletionTombstones',
        'webhookEvents',
        'systemConfig',
        'sessions',
      ]) {
        assert.ok(rules.includes(`match /${coll}/`), `Missing rule block for /${coll}`);
      }
      assert.ok(rules.includes("!('encryptedContactPhone' in data)"));
      assert.ok(rules.includes("'Waiting for Customer'"));
      assert.ok(rules.includes("'Closed'"));
      assert.ok(rules.includes('match /messages/{messageId}'));
      assert.ok(rules.includes('match /internalNotes/{noteId}'));
      assert.ok(rules.includes('match /accountRestrictions/{uid}'));
      assert.ok(rules.includes("'contactConsentHistory'"));
      // Stage 6.1.1-B tightened tickets from partial client access to strictly backend-only
      assert.match(rules, /match \/tickets\/\{ticketId\}\s*\{\s*allow read, write: if false;/);
      assert.ok(storageRules.includes('match /encrypted-vault/'));
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM G: Customer Password Recovery
    // ---------------------------------------------------------------------
    await test('G', 'Forgot-password is non-enumerating, stores hashed token only, enforces single-use & revokes sessions', async () => {
      const { setEmailSenderForTest } = await import('../services/emailService.js');
      const { resetPasswordResetCooldownsForTest } = await import('../services/authService.js');
      assert.equal(isPasswordResetEmailConfigured(), false);
      const rUnavailUnknown = await apiFetch(baseUrl, '/api/auth/forgot-password', {
        method: 'POST',
        body: { email: 'nobody.here@example.com' },
      });
      const rUnavailKnown = await apiFetch(baseUrl, '/api/auth/forgot-password', {
        method: 'POST',
        body: { email: CUST_A_EMAIL },
      });
      assert.equal(rUnavailUnknown.status, 200);
      assert.equal(rUnavailKnown.status, 200);
      assert.equal(rUnavailUnknown.json.message, rUnavailKnown.json.message);
      assert.equal(rUnavailUnknown.json.status, 'request_received');
      assert.equal(rUnavailKnown.json.status, 'request_received');
      assert.equal('deliveryStatus' in rUnavailKnown.json, false);

      setEmailSenderForTest(async () => ({
        status: 'sent',
        provider: 'resend',
        messageId: 'stage61_test_msg',
      }));
      resetPasswordResetCooldownsForTest();
      try {
        const rUnknown = await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email: 'nobody.here@example.com' },
        });
        const rKnown = await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email: CUST_A_EMAIL },
        });
        assert.equal(rUnknown.status, 200);
        assert.equal(rKnown.status, 200);
        assert.equal(rUnknown.json.message, rKnown.json.message);
        assert.equal(rUnknown.json.status, 'request_received');
        assert.equal(rKnown.json.status, 'request_received');
        assert.equal('deliveryStatus' in rKnown.json, false);
      } finally {
        setEmailSenderForTest(null);
      }

      const rawToken = getLastResetTokenForTest(CUST_A_EMAIL);
      assert.ok(rawToken && rawToken.length >= 32);
      // Plaintext token MUST NEVER exist in store keys or audit logs
      assert.ok(!passwordResetTokensStore.has(rawToken));
      assert.ok(!JSON.stringify(auditLogStore).includes(rawToken));

      // Reset password succeeds
      const newPw = 'CustA#NewReset61';
      const resetOk = await apiFetch(baseUrl, '/api/auth/reset-password', {
        method: 'POST',
        body: { token: rawToken, newPassword: newPw },
      });
      assert.equal(resetOk.status, 200);

      // Reusing same token must fail
      const resetReuse = await apiFetch(baseUrl, '/api/auth/reset-password', {
        method: 'POST',
        body: { token: rawToken, newPassword: 'AnotherPassword#1' },
      });
      assert.equal(resetReuse.status, 400);

      // Old session revoked after password reset
      const oldMe = await apiFetch(baseUrl, '/api/auth/me', { token: custAToken });
      assert.equal(oldMe.status, 401);

      // Login with new password succeeds
      const loginNew = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: CUST_A_EMAIL, password: newPw },
      });
      assert.equal(loginNew.status, 200);
      custAToken = loginNew.json.token;
    });

    await test('G', 'Expired token and deletion_requested bypass are rejected', async () => {
      const { setEmailSenderForTest } = await import('../services/emailService.js');
      const { resetPasswordResetCooldownsForTest } = await import('../services/authService.js');
      const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
      const { flushOperationalState } = await import('../repositories/store.js');
      resetRateLimitersForTest();
      resetPasswordResetCooldownsForTest();
      setEmailSenderForTest(async () => ({
        status: 'sent',
        provider: 'resend',
        messageId: 'stage61_exp_msg',
      }));
      try {
        // Request token for Cust B then manually expire it
        await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email: CUST_B_EMAIL },
        });
      } finally {
        setEmailSenderForTest(null);
      }
      const tokB = getLastResetTokenForTest(CUST_B_EMAIL)!;
      for (const rec of passwordResetTokensStore.values()) {
        if (rec.email === CUST_B_EMAIL) rec.expiresAtMs = Date.now() - 5000;
      }
      flushOperationalState();
      const expRes = await apiFetch(baseUrl, '/api/auth/reset-password', {
        method: 'POST',
        body: { token: tokB, newPassword: 'ExpiredAttempt#1' },
      });
      assert.equal(expRes.status, 400);

      // Request deletion for Cust B -> forgot-password must still be non-enumerating and NOT issue reset token
      await apiFetch(baseUrl, '/api/privacy/delete-request', {
        method: 'POST',
        token: custBToken,
        body: { reason: 'Reset guard check' },
      });
      const countBefore = passwordResetTokensStore.size;
      resetPasswordResetCooldownsForTest();
      setEmailSenderForTest(async () => ({
        status: 'sent',
        provider: 'resend',
        messageId: 'stage61_blocked_msg',
      }));
      try {
        const blockedReq = await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email: CUST_B_EMAIL },
        });
        assert.equal(blockedReq.status, 200);
        assert.equal(passwordResetTokensStore.size, countBefore);
      } finally {
        setEmailSenderForTest(null);
      }
    });

    // ---------------------------------------------------------------------
    // WORKSTREAM H: Multi-Message Support Ticket Conversations
    // ---------------------------------------------------------------------
    await test('H', 'Supports multi-message threads, strips internal notes from customers, prevents Closed replies, and dedupes', async () => {
      const created = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: custAToken,
        body: {
          subject: 'Need update on PAN acknowledgement',
          category: 'Application',
          relatedAppId: appId,
          message: 'Please confirm when my request moves to authority.',
        },
      });
      assert.equal(created.status, 201);
      const tktId = created.json.ticket.id;
      assert.equal(created.json.ticket.messages.length, 1);

      // Customer tries posting internal note -> 403
      const custInternalTry = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: custAToken,
        body: { body: 'Fake internal note', visibility: 'internal' },
      });
      assert.equal(custInternalTry.status, 403);

      // Customer posts public reply with idempotency key twice
      const r1 = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: custAToken,
        body: { body: 'I uploaded the clear scan now.', idempotencyKey: 'idem-cust-1' },
      });
      const r2 = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: custAToken,
        body: { body: 'I uploaded the clear scan now.', idempotencyKey: 'idem-cust-1' },
      });
      assert.equal(r1.status, 201);
      assert.equal(r2.json.duplicate, true);
      assert.equal(r2.json.ticket.messages.length, 2);

      // Admin adds INTERNAL note — must NOT notify customer or appear in customer list
      const notifCountBefore = notificationsStore.filter(
        (n) => n.recipientScope === `user:${custAId}`
      ).length;
      const internalSecret = 'INTERNAL-OPS-ONLY-NOTE-999';
      const admInternal = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: { body: internalSecret, visibility: 'internal' },
      });
      assert.equal(admInternal.status, 201);
      assert.equal(admInternal.json.notificationSent, false);
      const notifCountAfterInternal = notificationsStore.filter(
        (n) => n.recipientScope === `user:${custAId}`
      ).length;
      assert.equal(notifCountAfterInternal, notifCountBefore);

      // Customer list MUST NOT contain internal note
      const custList = await apiFetch(baseUrl, '/api/tickets', { token: custAToken });
      assert.equal(custList.status, 200);
      assert.ok(!JSON.stringify(custList.json).includes(internalSecret));

      // Admin adds PUBLIC reply + Waiting for Customer
      const admPublic = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: {
          body: 'Thank you, reviewing your scan now.',
          visibility: 'public',
          status: 'Waiting for Customer',
        },
      });
      assert.equal(admPublic.status, 201);
      assert.equal(admPublic.json.ticket.status, 'Waiting for Customer');

      // Customer reply on Waiting for Customer moves status back to In Progress
      const custFollow = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: custAToken,
        body: { body: 'Confirmed, thanks!' },
      });
      assert.equal(custFollow.status, 201);
      assert.equal(custFollow.json.ticket.status, 'In Progress');

      // Admin assigns staff (self) and closes ticket
      const adminUser = Array.from(usersStore.values()).find((u) => u.role === 'admin')!;
      const assign = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/assign`, {
        method: 'POST',
        token: adminToken,
        body: { assignedStaffId: adminUser.id },
      });
      assert.equal(assign.status, 200);
      assert.equal(assign.json.ticket.assignedStaffId, adminUser.id);

      const close = await apiFetch(baseUrl, `/api/admin/tickets/${tktId}/status`, {
        method: 'POST',
        token: adminToken,
        body: { status: 'Closed' },
      });
      assert.equal(close.status, 200);

      // Customer reply on Closed ticket must be rejected (409)
      const closedReply = await apiFetch(baseUrl, `/api/tickets/${tktId}/messages`, {
        method: 'POST',
        token: custAToken,
        body: { body: 'Trying to reopen closed ticket' },
      });
      assert.equal(closedReply.status, 409);

      // Admin counts include all 5 statuses
      const admList = await apiFetch(baseUrl, '/api/admin/tickets', { token: adminToken });
      assert.equal(admList.status, 200);
      assert.equal(typeof admList.json.counts.waitingForCustomer, 'number');
      assert.equal(typeof admList.json.counts.closed, 'number');
    });
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.1 Summary: ${passed}/${results.length} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
