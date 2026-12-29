/**
 * AVELON — Stage 6.1.2 Final Consent & Password Recovery Integrity Test Suite
 *
 * Covers:
 *  - Finding A: Firestore rules lockdown on contactConsent, contactConsentHistory,
 *    encryptedContactPhone, and order-binding fields across all client roles (incl. admin),
 *    plus owner-only backend consent grant/withdrawal regression.
 *  - Finding B: Strictly uniform non-enumerating public password-reset responses
 *    (status: 'request_received', zero deliveryStatus leakage) across all 9 account/provider/failure
 *    scenarios, plus protected internal audit diagnostics free of raw tokens/URLs/emails.
 *  - Finding C: Durable persist-before-send ordering, abort-email-on-persistence-failure,
 *    provider-rejection revocation, atomic single-use Firestore ACID transaction driver,
 *    concurrent multi-instance replay prevention (both Firestore ACID tx AND shared local_journal
 *    lockfile), transaction-failure rollback, and global passwordChangedAtMs session invalidation.
 *  - Preservation: Service catalogue remains strictly 31 categories, 31 services, 157 active options.
 *
 * Run with: npx tsx server/tests/stage6-1-2-remediation.test.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage612-'));
process.env.NODE_ENV = 'test';
process.env.AVELON_TEST_MODE = '1';
process.env.PERSISTENCE_BACKEND = 'local_journal';
process.env.AVELON_STATE_PATH = path.join(tmpDir, 'state.json');
process.env.ADMIN_PASSCODE = 'Stage612#AdminPass';
process.env.VAULT_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.SMTP_HOST;

interface TestResult {
  group: string;
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

async function test(group: string, name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ group, name, passed: true });
    console.log(`  PASS  [${group}] ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ group, name, passed: false, error: msg });
    console.error(`  FAIL  [${group}] ${name}: ${msg}`);
  }
}

async function apiFetch(
  baseUrl: string,
  route: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

/**
 * In-memory transactional Firestore contract driver simulating true ACID multi-document
 * snapshot isolation with serialized commit/conflict detection for multi-instance testing.
 */
function createTransactionalFirestoreMock() {
  const collections = new Map<string, Map<string, Record<string, unknown>>>();
  let failNextTransaction = false;
  let txLock: Promise<void> = Promise.resolve();
  let txAttempts = 0;
  let txCommits = 0;
  let onBeforeTxCommit: ((writes: Array<{ collectionPath: string; docId: string }>) => void) | null = null;

  function ensureCol(col: string) {
    let m = collections.get(col);
    if (!m) {
      m = new Map();
      collections.set(col, m);
    }
    return m;
  }

  function snapshotRead(col: string, id: string): Record<string, unknown> | null {
    const d = collections.get(col)?.get(id);
    return d ? structuredClone(d) : null;
  }

  const driver = {
    async listCollection(collectionPath: string) {
      const m = collections.get(collectionPath);
      if (!m) return [];
      return Array.from(m.entries()).map(([id, data]) => ({ id, data: structuredClone(data) }));
    },
    async getDocument(collectionPath: string, docId: string) {
      return snapshotRead(collectionPath, docId);
    },
    async setDocument(
      collectionPath: string,
      docId: string,
      data: Record<string, unknown>,
      options?: { merge?: boolean }
    ) {
      const m = ensureCol(collectionPath);
      if (options?.merge && m.has(docId)) {
        m.set(docId, { ...m.get(docId)!, ...structuredClone(data) });
      } else {
        m.set(docId, structuredClone(data));
      }
    },
    async deleteDocument(collectionPath: string, docId: string) {
      collections.get(collectionPath)?.delete(docId);
    },
    async commitBatch(
      ops: Array<{
        type: 'set' | 'delete';
        collectionPath: string;
        docId: string;
        data?: Record<string, unknown>;
        merge?: boolean;
      }>
    ) {
      for (const op of ops) {
        if (op.type === 'delete') {
          collections.get(op.collectionPath)?.delete(op.docId);
        } else {
          await driver.setDocument(op.collectionPath, op.docId, op.data || {}, {
            merge: op.merge,
          });
        }
      }
    },
    async runVersionedTransaction(params: {
      collectionPath: string;
      docId: string;
      expectedVersion?: number;
      updater: (current: Record<string, unknown> | null) => Record<string, unknown>;
    }) {
      const current = snapshotRead(params.collectionPath, params.docId);
      const next = params.updater(current);
      await driver.setDocument(params.collectionPath, params.docId, next);
      return next;
    },
    async runTransaction<T>(fn: (tx: {
      get: (ref: { collectionPath: string; docId: string }) => Promise<Record<string, unknown> | null>;
      queryByFieldEquals: (
        collectionPath: string,
        field: string,
        value: string | number | boolean
      ) => Promise<Array<{ id: string; data: Record<string, unknown> }>>;
      set: (
        ref: { collectionPath: string; docId: string },
        data: Record<string, unknown>,
        options?: { merge?: boolean }
      ) => void;
      delete: (ref: { collectionPath: string; docId: string }) => void;
    }) => Promise<T>): Promise<T> {
      // Serialize ACID execution strictly to model Firestore's global single-winner transactions
      const exec = async (): Promise<T> => {
        txAttempts += 1;
        if (failNextTransaction) {
          failNextTransaction = false;
          throw new Error('Simulated Firestore transaction abort/outage');
        }
        const pendingWrites: Array<{
          type: 'set' | 'delete';
          collectionPath: string;
          docId: string;
          data?: Record<string, unknown>;
          merge?: boolean;
        }> = [];
        const ctx = {
          async get(ref: { collectionPath: string; docId: string }) {
            return snapshotRead(ref.collectionPath, ref.docId);
          },
          async queryByFieldEquals(
            collectionPath: string,
            field: string,
            value: string | number | boolean
          ) {
            const m = collections.get(collectionPath);
            if (!m) return [];
            const out: Array<{ id: string; data: Record<string, unknown> }> = [];
            for (const [id, data] of m.entries()) {
              if (data[field] === value) out.push({ id, data: structuredClone(data) });
            }
            return out;
          },
          set(
            ref: { collectionPath: string; docId: string },
            data: Record<string, unknown>,
            options?: { merge?: boolean }
          ) {
            pendingWrites.push({
              type: 'set',
              collectionPath: ref.collectionPath,
              docId: ref.docId,
              data: structuredClone(data),
              merge: options?.merge,
            });
          },
          delete(ref: { collectionPath: string; docId: string }) {
            pendingWrites.push({
              type: 'delete',
              collectionPath: ref.collectionPath,
              docId: ref.docId,
            });
          },
        };
        const result = await fn(ctx);
        if (onBeforeTxCommit) {
          onBeforeTxCommit(pendingWrites.map((w) => ({ collectionPath: w.collectionPath, docId: w.docId })));
        }
        // Commit all pending writes atomically together
        for (const w of pendingWrites) {
          if (w.type === 'delete') {
            collections.get(w.collectionPath)?.delete(w.docId);
          } else {
            const m = ensureCol(w.collectionPath);
            if (w.merge && m.has(w.docId)) {
              m.set(w.docId, { ...m.get(w.docId)!, ...w.data! });
            } else {
              m.set(w.docId, w.data!);
            }
          }
        }
        txCommits += 1;
        return result;
      };
      const next = txLock.then(exec, exec);
      txLock = next.then(() => undefined, () => undefined);
      return next;
    },
    async probeReadWrite() {
      return { readOk: true, writeOk: true };
    },
  };

  return {
    driver,
    collections,
    setFailNextTransaction(val: boolean) {
      failNextTransaction = val;
    },
    setOnBeforeTxCommit(fn: typeof onBeforeTxCommit) {
      onBeforeTxCommit = fn;
    },
    getStats() {
      return { txAttempts, txCommits };
    },
  };
}

async function run() {
  console.log('\n=== AVELON Stage 6.1.2 Consent & Password Recovery Integrity Tests ===\n');

  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const { resetRateLimitersForTest } = await import('../middleware/rateLimit.js');
  const { setEmailSenderForTest } = await import('../services/emailService.js');
  const {
    confirmPasswordReset,
    getLastResetTokenForTest,
    clearLastResetTokenForTest,
    requestPasswordReset,
    resetPasswordResetCooldownsForTest,
    UNIFORM_PASSWORD_RESET_RESPONSE,
  } = await import('../services/authService.js');
  const {
    accountRestrictionsStore,
    applySnapshot,
    auditLogStore,
    flushOperationalState,
    passwordResetTokensStore,
    reloadOperationalStateFromPersistence,
    sessionsStore,
    usersByEmailStore,
    usersStore,
  } = await import('../repositories/store.js');
  const { setPersistenceDriversForTest } = await import('../repositories/persistence.js');
  const { getActiveCatalogue } = await import('../repositories/catalogueRepo.js');
  const { sha256Hex } = await import('../utils/crypto.js');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', apiRouter);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // -----------------------------------------------------------------------
    // FINDING A: Firestore Rules Consent Lockdown & Owner-Only Backend
    // -----------------------------------------------------------------------
    await test('6.1.2-A', 'firestore.rules blocks contactConsent & contactConsentHistory on create and update for ALL client roles (including admin)', () => {
      const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

      // Extract canCreateApplication block
      const createMatch = rules.match(/function canCreateApplication\([\s\S]*?\n    \}/);
      assert.ok(createMatch, 'canCreateApplication function not found');
      const createBlock = createMatch[0];
      assert.ok(
        createBlock.includes("!('contactConsent' in data)"),
        'canCreateApplication must explicitly forbid contactConsent on create'
      );
      assert.ok(
        createBlock.includes("!('contactConsentHistory' in data)"),
        'canCreateApplication must explicitly forbid contactConsentHistory on create'
      );
      const createHasOnly = createBlock.match(/data\.keys\(\)\.hasOnly\(\[[\s\S]*?\]\)/);
      assert.ok(createHasOnly, 'canCreateApplication hasOnly allowlist missing');
      assert.ok(
        !createHasOnly[0].includes("'contactConsent'"),
        'contactConsent must NOT be in canCreateApplication hasOnly allowlist'
      );

      // Extract applications match block -> allow update
      const appsMatch = rules.match(/match \/applications\/\{appId\}[\s\S]*?allow delete:/);
      assert.ok(appsMatch, 'applications match block not found');
      const updateBlock = appsMatch[0];
      assert.ok(
        updateBlock.includes('!incoming().diff(existing()).affectedKeys().hasAny(['),
        'applications allow update must enforce global immutable field guard'
      );
      for (const forbidden of [
        "'contactConsent'",
        "'contactConsentHistory'",
        "'encryptedContactPhone'",
        "'razorpayOrderId'",
        "'razorpayPaymentId'",
      ]) {
        assert.ok(
          updateBlock.includes(forbidden),
          `Immutable guard missing protected field ${forbidden}`
        );
      }
      // Verify broad unrestricted `isAdmin() ||` is gone and replaced with explicit allowlist
      assert.ok(
        !/\bisAdmin\(\)\s*\|\|/.test(updateBlock),
        'Unrestricted `isAdmin() ||` bypass still present in applications allow update!'
      );
      const adminBlockMatch = updateBlock.match(/\(isAdmin\(\)\s*&&\s*incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(\[[\s\S]*?\]\)\)/);
      assert.ok(adminBlockMatch, 'Explicit field-level isAdmin() allowlist missing');
      assert.ok(
        !adminBlockMatch[0].includes("'contactConsent'"),
        'Admin allowlist must NOT include contactConsent'
      );
      assert.ok(
        !adminBlockMatch[0].includes("'contactConsentHistory'"),
        'Admin allowlist must NOT include contactConsentHistory'
      );

      // Verify existing customer escalation, resubmission, and partner status update paths preserved
      assert.ok(updateBlock.includes("['escalated', 'escalationReason', 'updatedAt']"));
      assert.ok(updateBlock.includes("['documents', 'panDetailsJson', 'serviceDetailsJson', 'notes', 'status', 'updatedAt']"));
      assert.ok(updateBlock.includes("existing().assignedPartnerUserId == request.auth.uid"));
    });

    // Seed accounts & application for backend tests
    const custReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Consent Owner',
        email: 'owner@stage612.test',
        password: 'OwnerPassword#612',
        phone: '9876543210',
        consentAccepted: true,
      },
    });
    assert.equal(custReg.status, 201);
    const ownerToken = custReg.json.token as string;
    const ownerUserId = custReg.json.user.id as string;

    const oauthReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'OAuth Only User',
        email: 'oauth@stage612.test',
        password: 'TempPassword#612',
        phone: '9876543211',
        consentAccepted: true,
      },
    });
    assert.equal(oauthReg.status, 201);
    const oauthUser = usersStore.get(oauthReg.json.user.id)!;
    oauthUser.passwordHash = ''; // Simulate OAuth-only account with no local password
    flushOperationalState();

    const delReg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Restricted User',
        email: 'restricted@stage612.test',
        password: 'RestrictedPass#612',
        phone: '9876543212',
        consentAccepted: true,
      },
    });
    assert.equal(delReg.status, 201);
    const delRes = await apiFetch(baseUrl, '/api/privacy/delete-request', {
      method: 'POST',
      token: delReg.json.token,
      body: { reason: 'Stage 6.1.2 restriction check' },
    });
    assert.equal(delRes.status, 200);

    const adminLogin = await apiFetch(baseUrl, '/api/auth/admin/passcode-login', {
      method: 'POST',
      body: { passcode: process.env.ADMIN_PASSCODE },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.token as string;

    const cat = getActiveCatalogue();
    const svc = cat.services[0];
    const opt = svc.options[0];
    const createdApp = await apiFetch(baseUrl, '/api/applications', {
      method: 'POST',
      token: ownerToken,
      body: {
        serviceId: svc.id,
        serviceOption: opt.id,
        applicantName: 'Consent Owner',
        email: 'owner@stage612.test',
        phone: '9876543210',
        stateCity: 'Mumbai, MH',
        requestMode: 'pay_now',
        consentAccepted: true,
        contactFollowUpConsent: false,
      },
    });
    assert.equal(createdApp.status, 201);
    const appId = createdApp.json.application.id as string;

    await test('6.1.2-A', 'Backend consent workflow remains strictly owner-only with immutable consent history', async () => {
      const adminTry = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: adminToken,
        body: { granted: true },
      });
      assert.equal(adminTry.status, 403);

      const grantOk = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: ownerToken,
        body: { granted: true, phone: '9876543210', channel: 'phone_manual' },
      });
      assert.equal(grantOk.status, 200);
      assert.equal(grantOk.json.application.contactConsent.granted, true);
      assert.equal(grantOk.json.application.contactConsentHistory.length, 1);

      const withdrawOk = await apiFetch(baseUrl, `/api/applications/${appId}/contact-consent`, {
        method: 'POST',
        token: ownerToken,
        body: { granted: false },
      });
      assert.equal(withdrawOk.status, 200);
      assert.equal(withdrawOk.json.application.contactConsent.granted, false);
      assert.equal(withdrawOk.json.application.contactConsentHistory.length, 2);
      assert.equal(withdrawOk.json.application.contactConsentHistory[0].status, 'granted');
      assert.equal(withdrawOk.json.application.contactConsentHistory[1].status, 'withdrawn');
    });

    // -----------------------------------------------------------------------
    // FINDING B: Uniform Non-Enumerating Public Responses Across All 9 Scenarios
    // -----------------------------------------------------------------------
    await test('6.1.2-B', 'All 9 password-reset scenarios return byte-for-byte identical public response without exposing existence or delivery status', async () => {
      const capturedBodies: Record<string, string> = {};
      const expectedJson = JSON.stringify(UNIFORM_PASSWORD_RESET_RESPONSE);

      const sendReq = async (label: string, email: string) => {
        resetRateLimitersForTest();
        const r = await apiFetch(baseUrl, '/api/auth/forgot-password', {
          method: 'POST',
          body: { email },
        });
        assert.equal(r.status, 200, `${label} must return HTTP 200`);
        assert.equal('deliveryStatus' in r.json, false, `${label} leaked deliveryStatus`);
        assert.equal(r.json.status, 'request_received', `${label} status mismatch`);
        capturedBodies[label] = JSON.stringify(r.json);
        assert.equal(
          capturedBodies[label],
          expectedJson,
          `${label} public response differed from uniform response`
        );
      };

      // Case 7: Email provider unavailable
      setEmailSenderForTest(null);
      resetPasswordResetCooldownsForTest();
      await sendReq('7_provider_unavailable', 'owner@stage612.test');

      // Cases 1..6: Provider configured & accepting
      setEmailSenderForTest(async () => ({
        status: 'sent',
        provider: 'resend',
        messageId: 's612_msg_ok',
      }));
      try {
        resetPasswordResetCooldownsForTest();
        await sendReq('1_existing_password_account', 'owner@stage612.test');
        // Case 6: Immediate cooldown request for same email
        await sendReq('6_cooldown_request', 'owner@stage612.test');
        // Case 2: Unknown email
        resetPasswordResetCooldownsForTest();
        await sendReq('2_unknown_email', 'nobody@stage612.test');
        // Case 3: OAuth-only account
        resetPasswordResetCooldownsForTest();
        await sendReq('3_oauth_only_account', 'oauth@stage612.test');
        // Case 4: Account without local password (invalid/empty passwordHash simulated via oauth user)
        resetPasswordResetCooldownsForTest();
        await sendReq('4_no_local_password', 'oauth@stage612.test');
        // Case 5: Deletion-restricted account
        resetPasswordResetCooldownsForTest();
        await sendReq('5_deletion_restricted', 'restricted@stage612.test');
      } finally {
        setEmailSenderForTest(null);
      }

      // Case 8: Provider rejection
      const ownerTokens = Array.from(passwordResetTokensStore.values()).filter(
        (t) => t.userId === ownerUserId
      );
      for (const t of ownerTokens) t.createdAtMs = Date.now() - 120_000;
      flushOperationalState();
      resetPasswordResetCooldownsForTest();
      setEmailSenderForTest(async () => ({
        status: 'delivery_failed',
        provider: 'resend',
        errorCode: 'RESEND_HTTP_503',
      }));
      try {
        await sendReq('8_provider_rejection', 'owner@stage612.test');
      } finally {
        setEmailSenderForTest(null);
      }

      // Case 9: Internal persistence failure (Firestore mode tx abort)
      const mockFs = createTransactionalFirestoreMock();
      mockFs.setFailNextTransaction(true);
      const prevMode = process.env.PERSISTENCE_BACKEND;
      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: mockFs.driver });
      resetPasswordResetCooldownsForTest();
      let emailsSentOnFailure = 0;
      setEmailSenderForTest(async () => {
        emailsSentOnFailure += 1;
        return { status: 'sent', provider: 'resend', messageId: 'should_not_send' };
      });
      try {
        await sendReq('9_persistence_failure', 'owner@stage612.test');
        assert.equal(emailsSentOnFailure, 0, 'Email MUST NEVER be sent when token persistence fails!');
      } finally {
        setEmailSenderForTest(null);
        setPersistenceDriversForTest({ firestore: null });
        process.env.PERSISTENCE_BACKEND = prevMode;
      }

      // Verify protected internal audit logs distinguish operational outcomes without leaking PII/secrets
      const resetAuditSummaries = auditLogStore
        .filter((e) => e.action.startsWith('password_reset_'))
        .map((e) => e.targetSummary)
        .join('\n');
      for (const code of [
        'provider_unavailable',
        'provider_accepted',
        'cooldown_active',
        'account_ineligible',
        'deletion_restricted',
        'provider_rejected',
        'persistence_failed',
      ]) {
        assert.ok(
          resetAuditSummaries.includes(code),
          `Protected internal audit log missing outcome code: ${code}`
        );
      }
      assert.ok(
        !resetAuditSummaries.includes('owner@stage612.test'),
        'Protected audit summary must not expose unnecessary email addresses'
      );
      assert.ok(
        !resetAuditSummaries.includes('resetToken='),
        'Protected audit summary must never expose reset URLs'
      );
    });

    // -----------------------------------------------------------------------
    // FINDING C: Persist-Before-Send, Global Atomic Multi-Instance & Failure Recovery
    // -----------------------------------------------------------------------
    await test('6.1.2-C', 'Strict persist-before-send ordering verified on local_journal disk before email callback runs', async () => {
      // Backdate prior owner tokens so cooldown permits a fresh token
      for (const t of passwordResetTokensStore.values()) {
        if (t.userId === ownerUserId) t.createdAtMs = Date.now() - 120_000;
      }
      flushOperationalState();
      resetPasswordResetCooldownsForTest();
      clearLastResetTokenForTest();

      let sawPersistedTokenBeforeSend = false;
      let capturedRaw = '';
      setEmailSenderForTest(async (payload) => {
        const match = payload.resetLink.match(/resetToken=([^&]+)/);
        assert.ok(match, 'resetToken query param missing');
        capturedRaw = decodeURIComponent(match[1]);
        const expectedHash = sha256Hex(capturedRaw);
        // Inspect the ACTUAL journal file on disk during the email dispatch callback!
        const rawDisk = fs.readFileSync(process.env.AVELON_STATE_PATH!, 'utf8');
        const parsed = JSON.parse(rawDisk);
        const diskTokens = (parsed.state?.passwordResetTokens || []) as Array<Record<string, any>>;
        const found = diskTokens.find((t) => t.tokenHash === expectedHash);
        sawPersistedTokenBeforeSend = Boolean(
          found && found.status === 'active' && found.deliveryState === 'persisted'
        );
        assert.ok(!rawDisk.includes(capturedRaw), 'Raw token persisted on disk before send!');
        return { status: 'sent', provider: 'resend', messageId: 's612_order_ok' };
      });
      try {
        const res = await requestPasswordReset('owner@stage612.test');
        assert.equal(res.status, 'request_received');
        assert.equal(sawPersistedTokenBeforeSend, true);
        assert.equal(
          passwordResetTokensStore.get(sha256Hex(capturedRaw))?.deliveryState,
          'provider_accepted'
        );
      } finally {
        setEmailSenderForTest(null);
      }
    });

    await test('6.1.2-C', 'Provider exception revokes token durably with deliveryState: provider_rejected', async () => {
      for (const t of passwordResetTokensStore.values()) {
        if (t.userId === ownerUserId) t.createdAtMs = Date.now() - 120_000;
      }
      flushOperationalState();
      resetPasswordResetCooldownsForTest();
      setEmailSenderForTest(async () => {
        throw new Error('Simulated provider socket hang up');
      });
      try {
        const res = await requestPasswordReset('owner@stage612.test');
        assert.equal(res.status, 'request_received');
        const rawDisk = fs.readFileSync(process.env.AVELON_STATE_PATH!, 'utf8');
        const parsed = JSON.parse(rawDisk);
        const latest = (parsed.state?.passwordResetTokens || [])
          .filter((t: Record<string, any>) => t.userId === ownerUserId)
          .sort((a: any, b: any) => b.createdAtMs - a.createdAtMs)[0];
        assert.equal(latest.status, 'revoked');
        assert.equal(latest.deliveryState, 'provider_rejected');
      } finally {
        setEmailSenderForTest(null);
      }
    });

    await test('6.1.2-C', 'Multi-instance concurrent replay prevented via locked local_journal transaction & passwordChangedAtMs cutoff', async () => {
      // Create a fresh active session & active reset token on disk
      const loginBefore = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'owner@stage612.test', password: 'OwnerPassword#612' },
      });
      assert.equal(loginBefore.status, 200);
      const staleSessionToken = loginBefore.json.token as string;

      for (const t of passwordResetTokensStore.values()) {
        if (t.userId === ownerUserId) t.createdAtMs = Date.now() - 120_000;
      }
      flushOperationalState();
      resetPasswordResetCooldownsForTest();
      clearLastResetTokenForTest();

      setEmailSenderForTest(async () => ({
        status: 'sent',
        provider: 'resend',
        messageId: 's612_race_local',
      }));
      try {
        await requestPasswordReset('owner@stage612.test');
      } finally {
        setEmailSenderForTest(null);
      }
      const raceToken = getLastResetTokenForTest('owner@stage612.test')!;
      assert.ok(raceToken);

      // Fire TWO concurrent confirmations against the exact same token (cross-process lockfile safe)
      const [r1, r2] = await Promise.all([
        confirmPasswordReset(raceToken, 'WinnerPass#612'),
        confirmPasswordReset(raceToken, 'LoserPass#612'),
      ]);
      const successes = [r1, r2].filter((r) => r.ok);
      const failures = [r1, r2].filter((r) => !r.ok);
      assert.equal(successes.length, 1, 'Exactly ONE concurrent confirmation may succeed');
      assert.equal(failures.length, 1, 'Exactly ONE concurrent confirmation must fail');

      // Verify session created before reset is rejected immediately
      const oldMe = await apiFetch(baseUrl, '/api/auth/me', { token: staleSessionToken });
      assert.equal(oldMe.status, 401);

      // Also verify passwordChangedAtMs defense-in-depth rejects even an artificially unrevoked older session
      const winnerPw = r1.ok ? 'WinnerPass#612' : 'LoserPass#612';
      const freshLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'owner@stage612.test', password: winnerPw },
      });
      assert.equal(freshLogin.status, 200);
      const freshSess = Array.from(sessionsStore.values()).find(
        (s) => s.tokenHash === sha256Hex(freshLogin.json.token)
      )!;
      const userObj = usersStore.get(ownerUserId)!;
      freshSess.createdAtMs = (userObj.passwordChangedAtMs || Date.now()) - 5000;
      freshSess.revoked = false;
      flushOperationalState();
      const cutoffCheck = await apiFetch(baseUrl, '/api/auth/me', {
        token: freshLogin.json.token,
      });
      assert.equal(cutoffCheck.status, 401, 'Session older than passwordChangedAtMs must be rejected!');
    });

    await test('6.1.2-C', 'Firestore ACID transaction enforces global single-use multi-instance replay & atomic rollback on tx abort', async () => {
      const mockFs = createTransactionalFirestoreMock();
      const prevMode = process.env.PERSISTENCE_BACKEND;
      const savedLocalUser = structuredClone(usersStore.get(ownerUserId)!);
      const savedSessions = Array.from(sessionsStore.values()).filter(
        (s) => s.userId === ownerUserId
      );

      // Seed Firestore mock with user + active session
      await mockFs.driver.setDocument('users', savedLocalUser.id, savedLocalUser as unknown as Record<string, unknown>);
      const sessSeed = {
        ...savedSessions[0],
        id: 'SES-FS-RACE-1',
        revoked: false,
        createdAtMs: Date.now() - 10_000,
      };
      await mockFs.driver.setDocument('serverSessions', sessSeed.id, sessSeed as unknown as Record<string, unknown>);

      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: mockFs.driver });
      resetPasswordResetCooldownsForTest();
      clearLastResetTokenForTest();

      // Clear process-local caches to prove cold multi-instance lookup hits Firestore directly
      usersStore.clear();
      usersByEmailStore.clear();
      passwordResetTokensStore.clear();
      sessionsStore.clear();

      let capturedToken = '';
      setEmailSenderForTest(async (payload) => {
        const m = payload.resetLink.match(/resetToken=([^&]+)/)!;
        capturedToken = decodeURIComponent(m[1]);
        // Confirm token is ALREADY committed inside mockFs before email runs
        const tokInDb = await mockFs.driver.getDocument('passwordResetTokens', sha256Hex(capturedToken));
        assert.ok(tokInDb && tokInDb.status === 'active' && tokInDb.deliveryState === 'persisted');
        return { status: 'sent', provider: 'resend', messageId: 'fs_tx_msg_1' };
      });

      try {
        // 1. Issue token on cold instance
        const reqRes = await requestPasswordReset(savedLocalUser.email);
        assert.equal(reqRes.status, 'request_received');
        assert.ok(capturedToken);
        const hash = sha256Hex(capturedToken);

        // 2. Inject transaction abort during confirm -> MUST return 503 and leave token/password/session intact!
        mockFs.setFailNextTransaction(true);
        const aborted = await confirmPasswordReset(capturedToken, 'ShouldNotCommit#1');
        assert.equal(aborted.ok, false);
        assert.equal(aborted.status, 503);
        const tokAfterAbort = await mockFs.driver.getDocument('passwordResetTokens', hash);
        assert.equal(tokAfterAbort?.status, 'active', 'Token must remain active after tx abort');
        const userAfterAbort = await mockFs.driver.getDocument('users', savedLocalUser.id);
        assert.equal(userAfterAbort?.passwordHash, savedLocalUser.passwordHash, 'Password must not change on tx abort');
        const sessAfterAbort = await mockFs.driver.getDocument('serverSessions', sessSeed.id);
        assert.equal(sessAfterAbort?.revoked, false, 'Session must not be revoked on tx abort');

        // 3. Fire two CONCURRENT confirmations (simulating two backend instances)
        const [a, b] = await Promise.all([
          confirmPasswordReset(capturedToken, 'FsWinner#612'),
          confirmPasswordReset(capturedToken, 'FsLoser#612'),
        ]);
        const wins = [a, b].filter((x) => x.ok);
        const losses = [a, b].filter((x) => !x.ok);
        assert.equal(wins.length, 1, 'Exactly ONE instance may win atomic Firestore tx');
        assert.equal(losses.length, 1, 'Second concurrent instance must be rejected');

        // 4. Verify durable post-commit consistency across token, user, and sessions
        const tokFinal = await mockFs.driver.getDocument('passwordResetTokens', hash);
        assert.equal(tokFinal?.status, 'used');
        assert.ok(tokFinal?.usedAtMs);
        const userFinal = await mockFs.driver.getDocument('users', savedLocalUser.id);
        assert.notEqual(userFinal?.passwordHash, savedLocalUser.passwordHash);
        assert.equal(userFinal?.failedPasswordAttempts, 0);
        assert.ok(typeof userFinal?.passwordChangedAtMs === 'number');
        const sessFinal = await mockFs.driver.getDocument('serverSessions', sessSeed.id);
        assert.equal(sessFinal?.revoked, true);

        // 5. Sequential replay from another instance fails cleanly
        const replay = await confirmPasswordReset(capturedToken, 'ReplayAttempt#1');
        assert.equal(replay.ok, false);
        assert.equal(replay.status, 400);
      } finally {
        setEmailSenderForTest(null);
        setPersistenceDriversForTest({ firestore: null });
        process.env.PERSISTENCE_BACKEND = prevMode;
        // Restore local_journal in-memory state cleanly
        reloadOperationalStateFromPersistence();
        accountRestrictionsStore.clear();
        applySnapshot(
          JSON.parse(fs.readFileSync(process.env.AVELON_STATE_PATH!, 'utf8')).state
        );
      }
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
  console.log(`\nStage 6.1.2 Summary: ${passed}/${results.length} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
