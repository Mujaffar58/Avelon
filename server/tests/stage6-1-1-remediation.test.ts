/**
 * AVELON — Stage 6.1.1 Critical Security, Privacy & Account-Lifecycle Remediation Test Suite
 *
 * Covers all 5 independent Stage 6.1 audit findings:
 * - 6.1.1-A: Firebase account deletion restriction bypass (durable accountRestrictions, multi-instance read, fail-closed 503, rollback)
 * - 6.1.1-B: Internal support note exposure via Firestore (parent doc stripping, internalNotes subcollection hydration, rules lockdown, deprecated client helpers)
 * - 6.1.1-C: Admin/staff/partner/unrelated customer blocked from modifying contact consent; boolean validation; immutable append-only history
 * - 6.1.1-D: Hardened password recovery (durable hashed single-use token across restart, revoked/expired/reused/mismatched rejection, honest delivery status, rate limit)
 * - 6.1.1-E: Backend-only Admin Queue static enforcement & catalogue integrity (31/31/157)
 *
 * Run: npx tsx server/tests/stage6-1-1-remediation.test.ts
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
  let json: Record<string, any> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, json, text };
}

function createFakeFirestoreDriver() {
  const collections = new Map<string, Map<string, Record<string, unknown>>>();
  let failGetDoc = false;
  let failCommitBatch = false;

  const ensureCol = (colPath: string) => {
    let m = collections.get(colPath);
    if (!m) {
      m = new Map();
      collections.set(colPath, m);
    }
    return m;
  };

  return {
    collections,
    setFailGetDoc(v: boolean) {
      failGetDoc = v;
    },
    setFailCommitBatch(v: boolean) {
      failCommitBatch = v;
    },
    driver: {
      async listCollection(collectionPath: string) {
        const col = collections.get(collectionPath);
        if (!col) return [];
        return Array.from(col.entries()).map(([id, data]) => ({
          id,
          data: structuredClone(data),
        }));
      },
      async getDocument(collectionPath: string, docId: string) {
        if (failGetDoc) throw new Error('Simulated Firestore read outage');
        const val = collections.get(collectionPath)?.get(docId);
        return val ? structuredClone(val) : null;
      },
      async setDocument(collectionPath: string, docId: string, data: Record<string, unknown>, options?: { merge?: boolean }) {
        const col = ensureCol(collectionPath);
        if (options?.merge && col.has(docId)) {
          col.set(docId, { ...col.get(docId)!, ...structuredClone(data) });
        } else {
          col.set(docId, structuredClone(data));
        }
      },
      async deleteDocument(collectionPath: string, docId: string) {
        collections.get(collectionPath)?.delete(docId);
      },
      async commitBatch(ops: Array<{ type: 'set' | 'delete'; collectionPath: string; docId: string; data?: Record<string, unknown>; merge?: boolean }>) {
        if (failCommitBatch) throw new Error('Simulated Firestore batch commit failure');
        for (const op of ops) {
          if (op.type === 'delete') {
            collections.get(op.collectionPath)?.delete(op.docId);
          } else {
            const col = ensureCol(op.collectionPath);
            if (op.merge && col.has(op.docId)) {
              col.set(op.docId, { ...col.get(op.docId)!, ...structuredClone(op.data || {}) });
            } else {
              col.set(op.docId, structuredClone(op.data || {}));
            }
          }
        }
      },
      async runVersionedTransaction(params: {
        collectionPath: string;
        docId: string;
        expectedVersion?: number;
        updater: (current: Record<string, unknown> | null) => Record<string, unknown>;
      }) {
        const col = ensureCol(params.collectionPath);
        const cur = col.get(params.docId) ?? null;
        const next = params.updater(cur ? structuredClone(cur) : null);
        col.set(params.docId, structuredClone(next));
        return next;
      },
      async probeReadWrite() {
        return { readOk: true, writeOk: true };
      },
    },
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage611-'));
  process.env.NODE_ENV = 'test';
  process.env.AVELON_TEST_MODE = '1';
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.AVELON_STATE_PATH = path.join(tmpDir, 'state.json');
  process.env.ADMIN_PASSCODE = 'Stage611Admin!Pass';
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  delete process.env.SMTP_HOST;

  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
  const {
    setPersistenceDriversForTest,
    loadPersistedStateFromFirestore,
    persistStateToFirestoreBatch,
  } = await import('../repositories/persistence.js');
  const {
    accountRestrictionsStore,
    applicationsStore,
    auditLogStore,
    buildSnapshot,
    clearPendingMutationsForTest,
    flushOperationalState,
    flushOperationalStateAsync,
    initializePersistence,
    markTicketDirty,
    passwordResetTokensStore,
    reloadOperationalStateFromPersistence,
    resolveAuthoritativeUserRecord,
    sessionsStore,
    ticketsStore,
    usersByEmailStore,
    usersStore,
  } = await import('../repositories/store.js');
  const {
    confirmPasswordReset,
    getLastResetTokenForTest,
    requestPasswordReset,
    resetPasswordResetCooldownsForTest,
  } = await import('../services/authService.js');
  const { setEmailSenderForTest } = await import('../services/emailService.js');
  const { getActiveCatalogue } = await import('../repositories/catalogueRepo.js');
  const {
    loadAllTicketsFromFirestore,
    loadMyFirestoreTickets,
    syncSupportTicketToFirestore,
    updateTicketInFirestore,
  } = await import('../../src/services/firestoreSync.js');
  const { sha256Hex } = await import('../utils/crypto.js');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', apiRouter);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    console.log('\n=== AVELON Stage 6.1.1 Remediation Suite ===\n');

    // Register test actors
    const adminLogin = await apiFetch(baseUrl, '/api/auth/admin/passcode-login', {
      method: 'POST',
      body: { passcode: process.env.ADMIN_PASSCODE },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.token as string;

    const custAReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Alpha',
        email: 'alpha@stage611.test',
        phone: '9876543210',
        password: 'AlphaPassword!1',
        consentAccepted: true,
      },
    });
    assert.equal(custAReg.status, 201);
    const custAToken = custAReg.json.token as string;
    const custAId = custAReg.json.user.id as string;

    const custBReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Customer Beta',
        email: 'beta@stage611.test',
        phone: '9876543211',
        password: 'BetaPassword!1',
        consentAccepted: true,
      },
    });
    assert.equal(custBReg.status, 201);
    const custBToken = custBReg.json.token as string;

    // Create a staff user directly in store to verify RBAC blocks staff on consent
    const staffId = 'STF-611-01';
    const { hashSecret } = await import('../utils/crypto.js');
    usersStore.set(staffId, {
      id: staffId,
      fullName: 'Support Staff',
      email: 'staff@stage611.test',
      phoneMasked: '+91 •••••• 1111',
      role: 'staff',
      status: 'active',
      passwordHash: hashSecret('StaffPassword!1'),
      mpinHash: null,
      failedPasswordAttempts: 0,
      failedMpinAttempts: 0,
      lockoutCount: 0,
      lockedUntil: 0,
      consent: { policyVersion: '2026.1', purposes: ['staff_ops'], acceptedAt: new Date().toISOString() },
      createdAt: 'Today',
    });
    usersByEmailStore.set('staff@stage611.test', staffId);
    flushOperationalState();
    const staffLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'staff@stage611.test', password: 'StaffPassword!1' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.json.token as string;

    // Apply & approve partner
    const partnerApply = await apiFetch(baseUrl, '/api/auth/partner-apply', {
      method: 'POST',
      body: {
        fullName: 'Approved Partner',
        email: 'partner@stage611.test',
        phone: '9876543222',
        password: 'PartnerPassword!1',
        businessName: 'Partner Desk 611',
        specialty: 'CA Partner',
        city: 'Ahmedabad',
        consentAccepted: true,
      },
    });
    assert.equal(partnerApply.status, 201);
    const partnerId = partnerApply.json.user.id as string;
    const partnerApprove = await apiFetch(baseUrl, `/api/admin/partners/${partnerId}/decision`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'approve' },
    });
    assert.equal(partnerApprove.status, 200);
    const partnerLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'partner@stage611.test', password: 'PartnerPassword!1' },
    });
    assert.equal(partnerLogin.status, 200);
    const partnerToken = partnerLogin.json.token as string;

    // ---- GROUP A: Firebase Account Deletion Restriction ----
    await test('6.1.1-A', 'Deletion request writes durable accountRestrictions & materializes user across restart', async () => {
      const delRes = await apiFetch(baseUrl, '/api/privacy/delete-request', {
        method: 'POST',
        token: custBToken,
        body: { reason: 'Stage 6.1.1 test deletion' },
      });
      assert.equal(delRes.status, 200);
      const custBId = custBReg.json.user.id as string;
      assert.equal(accountRestrictionsStore.get(custBId)?.status, 'deletion_requested');
      assert.equal(usersStore.get(custBId)?.status, 'deletion_requested');

      // Simulate restart from local journal
      usersStore.clear();
      accountRestrictionsStore.clear();
      reloadOperationalStateFromPersistence();
      assert.equal(accountRestrictionsStore.get(custBId)?.status, 'deletion_requested');
      assert.equal(usersStore.get(custBId)?.status, 'deletion_requested');

      // Subsequent login MUST be blocked
      const loginAfter = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'beta@stage611.test', password: 'BetaPassword!1' },
      });
      assert.equal(loginAfter.status, 403);

      // Re-authenticated session token MUST be blocked
      const meAfter = await apiFetch(baseUrl, '/api/auth/me', { token: custBToken });
      assert.equal(meAfter.status, 401);
    });

    await test('6.1.1-A', 'Firestore authoritative lookup blocks restricted UID on cold instance & fails closed on read outage', async () => {
      const fakeFs = createFakeFirestoreDriver();
      const prevMode = process.env.PERSISTENCE_BACKEND;
      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: fakeFs.driver });
      try {
        const fbUid = 'firebase-only-uid-611';
        await fakeFs.driver.setDocument('accountRestrictions', fbUid, {
          uid: fbUid,
          email: 'fb611@stage611.test',
          status: 'deletion_requested',
          requestedAtIso: new Date().toISOString(),
          lifecycleState: 'pending_retention',
          retentionDays: 30,
        });
        // Simulate fresh second instance with empty in-memory cache
        usersStore.delete(fbUid);
        accountRestrictionsStore.delete(fbUid);

        const resolved = await resolveAuthoritativeUserRecord(fbUid);
        assert.equal(resolved.ok, true);
        if (resolved.ok) {
          assert.equal(resolved.restriction?.status, 'deletion_requested');
          assert.equal(resolved.user, null);
        }

        // Simulate Firestore read failure -> MUST fail closed (ok: false)
        fakeFs.setFailGetDoc(true);
        const failed = await resolveAuthoritativeUserRecord(fbUid);
        assert.equal(failed.ok, false);
      } finally {
        process.env.PERSISTENCE_BACKEND = prevMode;
        setPersistenceDriversForTest({ firestore: null });
        clearPendingMutationsForTest();
      }
    });

    await test('6.1.1-A', 'Deletion request rolls back in-memory mutations when Firestore commit fails (HTTP 503)', async () => {
      const fakeFs = createFakeFirestoreDriver();
      const targetUid = custAId;
      const preUser = structuredClone(usersStore.get(targetUid)!);
      await fakeFs.driver.setDocument(
        'users',
        targetUid,
        preUser as unknown as Record<string, unknown>
      );
      for (const s of sessionsStore.values()) {
        if (s.userId === targetUid) {
          await fakeFs.driver.setDocument(
            'serverSessions',
            s.id,
            structuredClone(s) as unknown as Record<string, unknown>
          );
        }
      }
      fakeFs.setFailCommitBatch(true);
      const prevMode = process.env.PERSISTENCE_BACKEND;
      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: fakeFs.driver });
      try {
        const preStatus = usersStore.get(targetUid)?.status;
        const delRes = await apiFetch(baseUrl, '/api/privacy/delete-request', {
          method: 'POST',
          token: custAToken,
          body: { reason: 'Should rollback on 503' },
        });
        assert.equal(delRes.status, 503);
        assert.equal(usersStore.get(targetUid)?.status, preStatus);
        assert.equal(usersStore.get(targetUid)?.authSecurityVersion, preUser.authSecurityVersion);
        assert.equal(accountRestrictionsStore.has(targetUid), false);
      } finally {
        process.env.PERSISTENCE_BACKEND = prevMode;
        setPersistenceDriversForTest({ firestore: null });
        clearPendingMutationsForTest();
      }
    });

    await test('6.1.1-A', 'Cancel deletion clears accountRestrictions durably and restores login', async () => {
      const cancelRes = await apiFetch(baseUrl, '/api/privacy/cancel-deletion', {
        method: 'POST',
        body: { email: 'beta@stage611.test', password: 'BetaPassword!1' },
      });
      assert.equal(cancelRes.status, 200);
      const custBId = custBReg.json.user.id as string;
      assert.equal(accountRestrictionsStore.has(custBId), false);
      assert.equal(usersStore.get(custBId)?.status, 'active');

      const loginRestored = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'beta@stage611.test', password: 'BetaPassword!1' },
      });
      assert.equal(loginRestored.status, 200);
    });

    // ---- GROUP B: Internal Support Note Separation & Firestore Lockdown ----
    await test('6.1.1-B', 'Support ticket internal notes are stripped from parent Firestore doc and hydrated from internalNotes subcollection', async () => {
      const createRes = await apiFetch(baseUrl, '/api/tickets', {
        method: 'POST',
        token: custAToken,
        body: {
          subject: 'Internal note isolation check',
          category: 'Application',
          message: 'Public customer inquiry',
        },
      });
      assert.equal(createRes.status, 201);
      const ticketId = createRes.json.ticket.id as string;

      const secretNoteText = 'INTERNAL_SECRET_FRAUD_FLAG_611';
      const internalMsgRes = await apiFetch(baseUrl, `/api/admin/tickets/${ticketId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: {
          body: secretNoteText,
          visibility: 'internal',
          status: 'In Progress',
        },
      });
      assert.equal(internalMsgRes.status, 201);

      const publicMsgRes = await apiFetch(baseUrl, `/api/admin/tickets/${ticketId}/messages`, {
        method: 'POST',
        token: adminToken,
        body: {
          body: 'We are reviewing your file.',
          visibility: 'public',
          status: 'In Progress',
        },
      });
      assert.equal(publicMsgRes.status, 201);

      // Verify customer API strictly hides internal note
      const custList = await apiFetch(baseUrl, '/api/tickets', { token: custAToken });
      assert.equal(custList.status, 200);
      assert.ok(!custList.text.includes(secretNoteText), 'Customer API leaked internal note');

      // Verify Firestore persistence separates internal notes out of parent tickets/{ticketId}
      const fakeFs = createFakeFirestoreDriver();
      const prevMode = process.env.PERSISTENCE_BACKEND;
      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: fakeFs.driver });
      try {
        const t = ticketsStore.get(ticketId)!;
        clearPendingMutationsForTest();
        markTicketDirty(t);
        await flushOperationalStateAsync();

        const parentDoc = fakeFs.collections.get('tickets')?.get(ticketId);
        assert.ok(parentDoc, 'Expected parent ticket doc in Firestore');
        assert.ok(
          !JSON.stringify(parentDoc).includes(secretNoteText),
          'Parent Firestore ticket doc contained internal note!'
        );

        const internalSub = fakeFs.collections.get(`tickets/${ticketId}/internalNotes`);
        assert.ok(internalSub && internalSub.size === 1, 'Expected internal note in tickets/{id}/internalNotes');
        assert.ok(
          JSON.stringify(Array.from(internalSub.values())).includes(secretNoteText),
          'Missing internal note body in internalNotes subcollection'
        );

        // Also test full batch writer separation & hydration round-trip
        await persistStateToFirestoreBatch(buildSnapshot());
        const hydrated = await loadPersistedStateFromFirestore();
        const rehydratedTicket = hydrated.tickets.find((x) => x.id === ticketId);
        assert.ok(rehydratedTicket, 'Expected rehydrated ticket');
        assert.ok(
          (rehydratedTicket!.messages || []).some((m) => m.visibility === 'internal' && m.body === secretNoteText),
          'Internal note did not rehydrate for backend/admin use'
        );
      } finally {
        process.env.PERSISTENCE_BACKEND = prevMode;
        setPersistenceDriversForTest({ firestore: null });
        clearPendingMutationsForTest();
      }
    });

    await test('6.1.1-B', 'firestore.rules strictly denies client access to tickets, messages, internalNotes, and accountRestrictions', () => {
      const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
      assert.match(rules, /match \/accountRestrictions\/\{uid\}\s*\{\s*allow read, write: if false;\s*\}/);
      assert.match(rules, /match \/tickets\/\{ticketId\}\s*\{\s*allow read, write: if false;[\s\S]*?match \/messages\/\{messageId\}\s*\{\s*allow read, write: if false;[\s\S]*?match \/internalNotes\/\{noteId\}\s*\{\s*allow read, write: if false;/);
      assert.ok(rules.includes("'contactConsentHistory'"));
    });

    await test('6.1.1-B', 'Deprecated client-side direct Firestore ticket helpers fail closed', async () => {
      await assert.rejects(() => syncSupportTicketToFirestore({} as any));
      await assert.rejects(() => loadMyFirestoreTickets());
      await assert.rejects(() => loadAllTicketsFromFirestore());
      await assert.rejects(() => updateTicketInFirestore('TKT-1', 'Open'));
    });

    // ---- GROUP C: Strictly Customer-Only Contact Consent ----
    await test('6.1.1-C', 'Only owning customer can grant/withdraw consent; admin, staff, partner, and other customer get 403', async () => {
      const services = getActiveCatalogue().services;
      const firstSvc = services[0];
      const firstOpt = firstSvc.options[0];
      const submitRes = await apiFetch(baseUrl, '/api/applications', {
        method: 'POST',
        token: custAToken,
        body: {
          serviceId: firstSvc.id,
          serviceOption: firstOpt.id,
          applicantName: 'Customer Alpha',
          phone: '9876500001',
          email: 'alpha@stage611.test',
          stateCity: 'Ahmedabad',
          consentAccepted: true,
          contactFollowUpConsent: false,
        },
      });
      assert.equal(submitRes.status, 201);
      const appId = submitRes.json.application.id as string;
      assert.equal(submitRes.json.application.contactConsent.granted, false);
      assert.equal(submitRes.json.application.contactConsentHistory.length, 0);

      // Admin MUST get 403
      const adminAttempt = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: adminToken,
        body: { granted: true, channel: 'phone_manual', phone: '9876500001' },
      });
      assert.equal(adminAttempt.status, 403);

      // Staff MUST get 403
      const staffAttempt = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: staffToken,
        body: { granted: true, channel: 'phone_manual' },
      });
      assert.equal(staffAttempt.status, 403);

      // Partner MUST get 403
      const partnerAttempt = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: partnerToken,
        body: { granted: true, channel: 'phone_manual' },
      });
      assert.equal(partnerAttempt.status, 403);

      // Unrelated customer MUST get 403
      const otherLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'beta@stage611.test', password: 'BetaPassword!1' },
      });
      assert.equal(otherLogin.status, 200);
      const otherCustAttempt = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: otherLogin.json.token,
        body: { granted: true, channel: 'phone_manual' },
      });
      assert.equal(otherCustAttempt.status, 403);

      // Non-boolean granted MUST get 400
      const badType = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: custAToken,
        body: { granted: 'yes' },
      });
      assert.equal(badType.status, 400);

      // Owning customer grants consent -> creates immutable entry #1
      const grantRes = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: custAToken,
        body: { granted: true, channel: 'phone_manual', phone: '9876500001' },
      });
      assert.equal(grantRes.status, 200);
      assert.equal(grantRes.json.application.contactConsent.granted, true);
      assert.equal(grantRes.json.application.contactConsent.customerId, custAId);
      assert.ok(grantRes.json.application.contactConsent.consentVersion);
      assert.equal(grantRes.json.application.contactConsentHistory.length, 1);
      assert.equal(grantRes.json.application.contactConsentHistory[0].status, 'granted');
      assert.equal(grantRes.json.application.encryptedContactPhone, undefined);

      // Owning customer withdraws -> appends immutable entry #2, drops encrypted phone, blocks reveal
      const withdrawRes = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: custAToken,
        body: { granted: false, channel: 'phone_manual' },
      });
      assert.equal(withdrawRes.status, 200);
      assert.equal(withdrawRes.json.application.contactConsent.granted, false);
      assert.equal(withdrawRes.json.application.contactConsentHistory.length, 2);
      assert.equal(withdrawRes.json.application.contactConsentHistory[0].status, 'granted');
      assert.equal(withdrawRes.json.application.contactConsentHistory[1].status, 'withdrawn');
      assert.equal(applicationsStore.get(appId)?.encryptedContactPhone, undefined);

      const revealAfterWithdraw = await apiFetch(baseUrl, `/api/applications/${appId}/reveal-contact`, {
        method: 'POST',
        token: adminToken,
        body: { purpose: 'Attempting reveal after withdrawal' },
      });
      assert.equal(revealAfterWithdraw.status, 403);
    });

    // ---- GROUP D: Hardened Password Recovery ----
    await test('6.1.1-D', 'Non-enumerating request_received status even if SMTP_HOST is set without transport driver', async () => {
      resetPasswordResetCooldownsForTest();
      process.env.SMTP_HOST = 'smtp.example.invalid';
      try {
        const res = await requestPasswordReset('alpha@stage611.test');
        assert.equal(res.status, 'request_received');
        assert.equal('deliveryStatus' in res, false);
        assert.ok(
          auditLogStore.some(
            (e) =>
              e.action === 'password_reset_failed' &&
              e.targetSummary.includes('provider_unavailable')
          )
        );
      } finally {
        delete process.env.SMTP_HOST;
      }
    });

    await test('6.1.1-D', 'Email delivery failure revokes token instead of leaving active reset token', async () => {
      resetPasswordResetCooldownsForTest();
      setEmailSenderForTest(async () => ({
        status: 'delivery_failed',
        provider: 'resend',
        errorCode: 'RESEND_HTTP_500',
      }));
      try {
        const res = await requestPasswordReset('alpha@stage611.test');
        assert.equal(res.status, 'request_received');
        assert.equal('deliveryStatus' in res, false);
        const alphaTokens = Array.from(passwordResetTokensStore.values()).filter(
          (t) => t.email === 'alpha@stage611.test'
        );
        assert.ok(alphaTokens.length >= 1);
        assert.ok(
          alphaTokens.every(
            (t) =>
              t.status === 'revoked' &&
              Boolean(t.revokedAtMs) &&
              t.deliveryState === 'provider_rejected'
          )
        );
      } finally {
        setEmailSenderForTest(null);
      }
    });

    await test('6.1.1-D', 'Durable hashed single-use token survives restart, rejects reuse/revoked/expired/mismatched tokens', async () => {
      resetPasswordResetCooldownsForTest();
      let sentLink = '';
      setEmailSenderForTest(async (payload) => {
        sentLink = payload.resetLink;
        return { status: 'sent', provider: 'resend', messageId: 'msg_test_1' };
      });
      try {
        const firstReq = await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email: 'alpha@stage611.test' },
        });
        assert.equal(firstReq.status, 200);
        assert.equal(firstReq.json.status, 'request_received');
        assert.equal('deliveryStatus' in firstReq.json, false);
        const firstToken = getLastResetTokenForTest('alpha@stage611.test')!;
        assert.ok(firstToken && firstToken.length >= 32);
        assert.ok(sentLink.includes(encodeURIComponent(firstToken)));

        // Raw token MUST NEVER be stored in persisted state
        const rawJournal = fs.readFileSync(process.env.AVELON_STATE_PATH!, 'utf8');
        assert.ok(!rawJournal.includes(firstToken), 'Raw reset token found in journal!');
        assert.ok(rawJournal.includes(sha256Hex(firstToken)), 'Hashed reset token missing from journal!');

        // Backdate first token in durable store past 60s cooldown so issuing a second token tests revocation
        const firstRec = passwordResetTokensStore.get(sha256Hex(firstToken))!;
        firstRec.createdAtMs = Date.now() - 120_000;
        flushOperationalState();
        resetPasswordResetCooldownsForTest();
        const secondReq = await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email: 'alpha@stage611.test' },
        });
        assert.equal(secondReq.status, 200);
        const secondToken = getLastResetTokenForTest('alpha@stage611.test')!;
        assert.notEqual(firstToken, secondToken);

        // Simulate full server restart
        passwordResetTokensStore.clear();
        reloadOperationalStateFromPersistence();
        assert.equal(passwordResetTokensStore.get(sha256Hex(firstToken))?.status, 'revoked');
        assert.equal(passwordResetTokensStore.get(sha256Hex(secondToken))?.status, 'active');

        // Revoked first token MUST fail
        const useRevoked = await confirmPasswordReset(firstToken, 'NewAlphaPass!2');
        assert.equal(useRevoked.ok, false);

        // Mismatched email on token MUST fail
        const rec = passwordResetTokensStore.get(sha256Hex(secondToken))!;
        const origEmail = rec.email;
        rec.email = 'other@stage611.test';
        flushOperationalState();
        const mismatchRes = await confirmPasswordReset(secondToken, 'NewAlphaPass!2');
        assert.equal(mismatchRes.ok, false);
        // Re-fetch authoritative record after atomic revocation reloaded snapshot, then restore for positive single-use test
        const liveRec = passwordResetTokensStore.get(sha256Hex(secondToken))!;
        assert.equal(liveRec.status, 'revoked');
        liveRec.email = origEmail;
        liveRec.status = 'active';
        delete liveRec.revokedAtMs;
        flushOperationalState();

        // Valid second token succeeds once
        const okReset = await apiFetch(baseUrl, '/api/auth/reset-password', {
          method: 'POST',
          body: { token: secondToken, newPassword: 'NewAlphaPass!2' },
        });
        assert.equal(okReset.status, 200);

        // Reusing second token MUST fail
        const reuseRes = await confirmPasswordReset(secondToken, 'AnotherPass!3');
        assert.equal(reuseRes.ok, false);

        // Old password fails, new password works
        const oldLogin = await apiFetch(baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { email: 'alpha@stage611.test', password: 'AlphaPassword!1' },
        });
        assert.equal(oldLogin.status, 401);
        const newLogin = await apiFetch(baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { email: 'alpha@stage611.test', password: 'NewAlphaPass!2' },
        });
        assert.equal(newLogin.status, 200);

        // Rate limiter enforces 429 on forgot-password after 5 hits
        resetRateLimitersForTest();
        let saw429 = false;
        for (let i = 0; i < 7; i++) {
          const r = await apiFetch(baseUrl, '/api/auth/forgot-password', {
            method: 'POST',
            body: { email: `nobody${i}@stage611.test` },
          });
          if (r.status === 429) saw429 = true;
        }
        assert.equal(saw429, true, 'Expected 429 rate limit on /api/auth/forgot-password');
      } finally {
        setEmailSenderForTest(null);
      }
    });

    // ---- GROUP E: Backend-only Admin Queue Static Verification & Catalogue Invariant ----
    await test('6.1.1-E', 'Zero direct Firestore write fallbacks remain in Admin Queue / Support / Inspector / Analytics / HelpCenter', () => {
      const files = [
        'src/components/AdminQueueView.tsx',
        'src/components/CaseInspectorDrawer.tsx',
        'src/components/AdminSupportPanel.tsx',
        'src/components/AdminAnalyticsPanel.tsx',
        'src/components/HelpCenterView.tsx',
      ];
      const forbidden = [
        'updateApplicationInFirestore',
        'createNotificationInFirestore',
        'updateTicketInFirestore',
        'loadAllTicketsFromFirestore',
        'loadMyFirestoreTickets',
        'syncSupportTicketToFirestore',
      ];
      for (const rel of files) {
        const content = fs.readFileSync(path.resolve(rel), 'utf8');
        for (const sym of forbidden) {
          assert.ok(!content.includes(sym), `${rel} still references ${sym}`);
        }
      }
      const drawer = fs.readFileSync(path.resolve('src/components/CaseInspectorDrawer.tsx'), 'utf8');
      assert.match(drawer, /const canEdit = isServerAuthed;/);
    });

    await test('PRESERVE', 'Service catalogue preserves 31 categories, 31 services, and 157 active options', () => {
      const cat = getActiveCatalogue();
      const activeCats = cat.categories.filter((c) => c.active === true).length;
      const activeSvcs = cat.services.filter((s) => s.active === true).length;
      const activeOpts = cat.services
        .filter((s) => s.active === true)
        .reduce((acc, s) => acc + s.options.filter((o) => o.active === true).length, 0);
      assert.equal(activeCats, 31);
      assert.equal(activeSvcs, 31);
      assert.equal(activeOpts, 157);
    });
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
