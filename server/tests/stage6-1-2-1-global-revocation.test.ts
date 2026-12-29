/**
 * AVELON — Stage 6.1.2.1 Global Session Revocation & Cross-Instance Authentication Test Suite
 *
 * Tests:
 *  - Multi-instance Firestore ACID revocation with stale process-local caches on Server B
 *  - Monotonic authSecurityVersion binding & overflow/unrevoked defense-in-depth rejection
 *  - Cross-instance login with new password immediately after reset on Server A
 *  - Real two-process Express server test over shared local_journal (login, logout, admin force-logout, restart)
 *  - Concurrency: simultaneous auth requests during reset, tx conflict rollback, duplicate reset, duplicate logout
 *  - Firebase ID-token tests: valid, expired/invalid, wrong aud/iss, pre-revocation auth_time,
 *    post-revocation auth_time, deletion-restricted, disabled, clean first-time user, DB outage
 *  - Database outage fail-closed behavior (503, zero stale fallback, zero DB error leak, health stays alive)
 *  - Corrupt local_journal fail-closed behavior (non-destructive 503)
 *  - Measured Firestore read count & latency per authenticated request (3 session reads / 2 Firebase reads, 0 writes)
 *  - Audit-log secret hygiene & Firestore Rules static assertions
 *  - Service catalogue integrity (31 categories / 31 services / 157 active options)
 *
 * Run with: npx tsx server/tests/stage6-1-2-1-global-revocation.test.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6121-'));
const sharedJournalPath = path.join(tmpDir, 'shared-state.json');

process.env.NODE_ENV = 'test';
process.env.AVELON_TEST_MODE = '1';
process.env.PERSISTENCE_BACKEND = 'local_journal';
process.env.AVELON_STATE_PATH = sharedJournalPath;
process.env.ADMIN_PASSCODE = 'Stage6121#AdminPass';
process.env.VAULT_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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
  urlPath: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(options.headers || {}),
  };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

function createSharedFirestoreMock() {
  const cols = new Map<string, Map<string, Record<string, unknown>>>();
  let failReads = false;
  let failTx = false;
  let failReadErrorMessage = 'INTERNAL_SECRET_FIRESTORE_HOST_db123.internal:5432 unreachable';
  let readOps = 0;
  let writeOps = 0;
  let txQueue: Promise<unknown> = Promise.resolve();

  function getCol(name: string) {
    let m = cols.get(name);
    if (!m) {
      m = new Map();
      cols.set(name, m);
    }
    return m;
  }

  function snapshotCols() {
    const snap = new Map<string, Map<string, Record<string, unknown>>>();
    for (const [k, m] of cols.entries()) {
      const inner = new Map<string, Record<string, unknown>>();
      for (const [id, data] of m.entries()) inner.set(id, structuredClone(data));
      snap.set(k, inner);
    }
    return snap;
  }

  function restoreCols(snap: Map<string, Map<string, Record<string, unknown>>>) {
    cols.clear();
    for (const [k, m] of snap.entries()) {
      cols.set(k, m);
    }
  }

  const driver = {
    async listCollection(collectionPath: string) {
      if (failReads) throw new Error(failReadErrorMessage);
      const col = getCol(collectionPath);
      readOps += Math.max(1, col.size);
      return Array.from(col.entries()).map(([id, data]) => ({ id, data: structuredClone(data) }));
    },
    async getDocument(collectionPath: string, docId: string) {
      if (failReads) throw new Error(failReadErrorMessage);
      readOps += 1;
      const doc = getCol(collectionPath).get(docId);
      return doc ? structuredClone(doc) : null;
    },
    async queryByFieldEquals(collectionPath: string, field: string, value: string | number | boolean) {
      if (failReads) throw new Error(failReadErrorMessage);
      const out: Array<{ id: string; data: Record<string, unknown> }> = [];
      for (const [id, data] of getCol(collectionPath).entries()) {
        if (data[field] === value) {
          out.push({ id, data: structuredClone(data) });
        }
      }
      readOps += Math.max(1, out.length);
      return out;
    },
    async setDocument(
      collectionPath: string,
      docId: string,
      data: Record<string, unknown>,
      options?: { merge?: boolean }
    ) {
      writeOps += 1;
      const col = getCol(collectionPath);
      if (options?.merge && col.has(docId)) {
        col.set(docId, { ...col.get(docId)!, ...structuredClone(data) });
      } else {
        col.set(docId, structuredClone(data));
      }
    },
    async deleteDocument(collectionPath: string, docId: string) {
      writeOps += 1;
      getCol(collectionPath).delete(docId);
    },
    async commitBatch(ops: Array<any>) {
      for (const op of ops) {
        if (op.type === 'delete') {
          await driver.deleteDocument(op.collectionPath, op.docId);
        } else {
          await driver.setDocument(op.collectionPath, op.docId, op.data || {}, {
            merge: op.merge,
          });
        }
      }
    },
    async runVersionedTransaction(params: any) {
      const cur = await driver.getDocument(params.collectionPath, params.docId);
      const next = params.updater(cur);
      await driver.setDocument(params.collectionPath, params.docId, next, { merge: false });
      return next;
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        if (failTx) {
          throw new Error('ABORTED: simulated transaction conflict');
        }
        const backup = snapshotCols();
        const staged: Array<() => void> = [];
        const ctx = {
          async get(ref: { collectionPath: string; docId: string }) {
            if (failReads) throw new Error(failReadErrorMessage);
            readOps += 1;
            const doc = getCol(ref.collectionPath).get(ref.docId);
            return doc ? structuredClone(doc) : null;
          },
          async queryByFieldEquals(
            collectionPath: string,
            field: string,
            value: string | number | boolean
          ) {
            if (failReads) throw new Error(failReadErrorMessage);
            const out: Array<{ id: string; data: Record<string, unknown> }> = [];
            for (const [id, data] of getCol(collectionPath).entries()) {
              if (data[field] === value) {
                out.push({ id, data: structuredClone(data) });
              }
            }
            readOps += Math.max(1, out.length);
            return out;
          },
          set(
            ref: { collectionPath: string; docId: string },
            data: Record<string, unknown>,
            options?: { merge?: boolean }
          ) {
            const copy = structuredClone(data);
            staged.push(() => {
              writeOps += 1;
              const col = getCol(ref.collectionPath);
              if (options?.merge && col.has(ref.docId)) {
                col.set(ref.docId, { ...col.get(ref.docId)!, ...copy });
              } else {
                col.set(ref.docId, copy);
              }
            });
          },
          delete(ref: { collectionPath: string; docId: string }) {
            staged.push(() => {
              writeOps += 1;
              getCol(ref.collectionPath).delete(ref.docId);
            });
          },
        };
        try {
          const result = await fn(ctx);
          for (const op of staged) op();
          return result;
        } catch (err) {
          restoreCols(backup);
          throw err;
        }
      };
      const next = txQueue.then(run, run);
      txQueue = next.catch(() => undefined);
      return next;
    },
    async probeReadWrite() {
      return { readOk: !failReads, writeOk: !failTx };
    },
  };

  return {
    driver,
    setFailReads(v: boolean) {
      failReads = v;
    },
    setFailTx(v: boolean) {
      failTx = v;
    },
    resetCounters() {
      readOps = 0;
      writeOps = 0;
    },
    getCounters() {
      return { readOps, writeOps };
    },
    cols,
  };
}

function startSubprocessServer(journalPath: string): Promise<{ proc: ChildProcess; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const inlineCode = `
      import http from 'node:http';
      import express from 'express';
      const { apiRouter } = await import('./server/routes/index.ts');
      const { errorHandler } = await import('./server/middleware/errorHandler.ts');
      const app = express();
      app.use(express.json({ limit: '2mb' }));
      app.use('/api', apiRouter);
      app.use(errorHandler);
      const srv = http.createServer(app);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        console.log('READY:' + addr.port);
      });
    `;
    const proc = spawn('npx', ['tsx', '--input-type=module', '-e', inlineCode], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        AVELON_TEST_MODE: '1',
        PERSISTENCE_BACKEND: 'local_journal',
        AVELON_STATE_PATH: journalPath,
        ADMIN_PASSCODE: 'Stage6121#AdminPass',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) {
        proc.kill('SIGTERM');
        reject(new Error(`Subprocess server timeout. stderr: ${stderr}`));
      }
    }, 15_000);

    proc.stdout?.on('data', (chunk) => {
      const s = chunk.toString();
      const match = s.match(/READY:(\d+)/);
      if (match && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        resolve({ proc, baseUrl: `http://127.0.0.1:${match[1]}` });
      }
    });
    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('exit', (code) => {
      if (!resolved) {
        clearTimeout(timeout);
        reject(new Error(`Subprocess server exited early (${code}): ${stderr}`));
      }
    });
  });
}

async function stopSubprocessServer(proc: ChildProcess | null) {
  if (!proc || proc.killed) return;
  await new Promise<void>((resolve) => {
    proc.once('exit', () => resolve());
    proc.kill('SIGTERM');
    setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3_000);
  });
}

async function run() {
  console.log('\n=== AVELON Stage 6.1.2.1 Global Session Revocation Test Suite ===\n');

  const { apiRouter } = await import('../routes/index.js');
  const { errorHandler } = await import('../middleware/errorHandler.js');
  const {
    accountRestrictionsStore,
    auditLogStore,
    getAuthReadMetrics,
    passwordResetTokensStore,
    resetAuthReadMetricsForTest,
    sessionsStore,
    usersByEmailStore,
    usersStore,
  } = await import('../repositories/store.js');
  const {
    setPersistenceDriversForTest,
  } = await import('../repositories/persistence.js');
  const {
    setFirebaseTokenVerifierForTest,
  } = await import('../middleware/auth.js');
  const {
    confirmPasswordReset,
    getLastResetTokenForTest,
    clearLastResetTokenForTest,
    requestPasswordReset,
    resetPasswordResetCooldownsForTest,
  } = await import('../services/authService.js');
  const { setEmailSenderForTest } = await import('../services/emailService.js');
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

  // Configure deterministic test email sender
  setEmailSenderForTest(async () => ({
    status: 'sent',
    provider: 'resend',
    messageId: `msg_${Date.now()}`,
  }));
  process.env.RESEND_API_KEY = 're_test_dummy_key_for_6121';
  process.env.EMAIL_FROM = 'no-reply@avelon.test';

  const mockFs = createSharedFirestoreMock();

  try {
    // ------------------------------------------------------------------
    // GROUP 1: Multi-Instance Firestore ACID Revocation & Stale Cache
    // ------------------------------------------------------------------
    let userAId = '';
    let sessionAToken = '';
    let sessionAId = '';
    let newSessionToken = '';
    let firstResetRawToken = '';

    await test('6.1.2.1-FS', 'Session created on Server A binds securityVersion=0 and is accepted on Server B', async () => {
      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: mockFs.driver as any });

      const reg = await apiFetch(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: {
          fullName: 'Global Test Citizen',
          email: 'global6121@avelon.test',
          phone: '9876543210',
          password: 'InitialPassword#1',
          consentAccepted: true,
        },
      });
      assert.equal(reg.status, 201);
      userAId = reg.json.user.id;
      sessionAToken = reg.json.token;

      const sessDocs = await mockFs.driver.queryByFieldEquals(
        'serverSessions',
        'tokenHash',
        sha256Hex(sessionAToken)
      );
      assert.equal(sessDocs.length, 1);
      assert.equal(sessDocs[0].data.securityVersion, 0);
      assert.equal(sessDocs[0].data.revoked, false);
      sessionAId = String(sessDocs[0].data.id);

      // Simulate Server B: completely clear local caches then hit /api/auth/me
      usersStore.clear();
      usersByEmailStore.clear();
      sessionsStore.clear();
      accountRestrictionsStore.clear();

      mockFs.resetCounters();
      resetAuthReadMetricsForTest();
      const meB = await apiFetch(baseUrl, '/api/auth/me', { token: sessionAToken });
      assert.equal(meB.status, 200);
      assert.equal(meB.json.user.id, userAId);

      // Phase I read-cost assertion: EXACTLY 3 Firestore reads, 0 writes!
      const c = mockFs.getCounters();
      assert.equal(c.readOps, 3, `Expected 3 Firestore reads per session check, got ${c.readOps}`);
      assert.equal(c.writeOps, 0, `Expected 0 Firestore writes on healthy auth check, got ${c.writeOps}`);
      const m = getAuthReadMetrics();
      assert.equal(m.sessionChecks, 1);
      assert.equal(m.totalReads, 3);
      console.log(`    [METRIC] Opaque session auth check: ${c.readOps} reads, ${c.writeOps} writes, ${m.lastLatencyMs}ms`);
    });

    await test('6.1.2.1-FS', 'Reset on Server A increments authSecurityVersion; STALE Server B rejects old session immediately', async () => {
      // Snapshot stale user + session that Server B holds in memory BEFORE reset
      const staleUser = await mockFs.driver.getDocument('users', userAId);
      const staleSess = await mockFs.driver.getDocument('serverSessions', sessionAId);
      assert.ok(staleUser && staleSess);

      // Request + confirm reset on Server A
      resetPasswordResetCooldownsForTest();
      clearLastResetTokenForTest();
      const reqRes = await requestPasswordReset('global6121@avelon.test');
      assert.equal(reqRes.status, 'request_received');
      firstResetRawToken = getLastResetTokenForTest('global6121@avelon.test') || '';
      assert.ok(firstResetRawToken.length > 20);

      const confirmRes = await confirmPasswordReset(firstResetRawToken, 'RotatedPassword#2');
      assert.equal(confirmRes.ok, true);

      // Verify durable state has authSecurityVersion=1, passwordChangedAtMs, authRevokedBeforeMs, revoked session
      const updatedUser = (await mockFs.driver.getDocument('users', userAId))!;
      const updatedSess = (await mockFs.driver.getDocument('serverSessions', sessionAId))!;
      assert.equal(updatedUser.authSecurityVersion, 1);
      assert.ok(typeof updatedUser.passwordChangedAtMs === 'number' && updatedUser.passwordChangedAtMs > 0);
      assert.ok(typeof updatedUser.authRevokedBeforeMs === 'number' && updatedUser.authRevokedBeforeMs > 0);
      assert.equal(updatedSess.revoked, true);
      assert.equal(updatedSess.revokedReason, 'password_reset');

      // Inject STALE pre-reset user & unrevoked session into process-local cache (simulating Server B!)
      usersStore.clear();
      sessionsStore.clear();
      accountRestrictionsStore.clear();
      usersStore.set(userAId, staleUser as any);
      sessionsStore.set(sessionAId, staleSess as any);

      // Server B MUST reject old session despite stale local cache!
      const staleBCheck = await apiFetch(baseUrl, '/api/auth/me', { token: sessionAToken });
      assert.equal(staleBCheck.status, 401, 'Stale Server B MUST reject old session after reset on Server A');

      // Even if old session doc is artificially unrevoked (overflow >390 scenario), securityVersion mismatch rejects it!
      await mockFs.driver.setDocument('serverSessions', sessionAId, {
        ...staleSess,
        revoked: false,
        securityVersion: 0,
        createdAtMs: Date.now() + 60_000, // Even future timestamp cannot bypass securityVersion!
      });
      const overflowBypassCheck = await apiFetch(baseUrl, '/api/auth/me', { token: sessionAToken });
      assert.equal(
        overflowBypassCheck.status,
        401,
        'authSecurityVersion mismatch MUST reject session even if revoked=false and createdAtMs is newer!'
      );
      // Restore revoked flag
      await mockFs.driver.setDocument('serverSessions', sessionAId, updatedSess);

      // Server B with stale passwordHash in memory rejects old password and accepts NEW password immediately!
      const oldPwLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'global6121@avelon.test', password: 'InitialPassword#1' },
      });
      assert.equal(oldPwLogin.status, 401);

      const newPwLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'global6121@avelon.test', password: 'RotatedPassword#2' },
      });
      assert.equal(newPwLogin.status, 200);
      newSessionToken = newPwLogin.json.token;

      // Verify new session is bound to securityVersion=1
      const newSessDocs = await mockFs.driver.queryByFieldEquals(
        'serverSessions',
        'tokenHash',
        sha256Hex(newSessionToken)
      );
      assert.equal(newSessDocs[0].data.securityVersion, 1);

      // Simulate restart (clear all local caches) — old rejected, new accepted
      usersStore.clear();
      sessionsStore.clear();
      usersByEmailStore.clear();
      accountRestrictionsStore.clear();

      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: sessionAToken })).status, 401);
      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: newSessionToken })).status, 200);
    });

    await test('6.1.2.1-CONC', 'Transaction abort rolls back atomically; duplicate reset replay yields exactly 1 success and version=2', async () => {
      // Backdate prior durable token doc so the multi-instance 60s cooldown window has elapsed
      const tokCol = mockFs.cols.get('passwordResetTokens');
      if (tokCol) {
        for (const [id, data] of tokCol.entries()) {
          tokCol.set(id, { ...data, createdAtMs: Date.now() - 120_000 });
        }
      }
      resetPasswordResetCooldownsForTest();
      clearLastResetTokenForTest();
      await requestPasswordReset('global6121@avelon.test');
      const rawTok = getLastResetTokenForTest('global6121@avelon.test') || '';
      assert.ok(rawTok.length > 20);

      // Force tx failure — confirm must return 503 and leave securityVersion=1 and newSessionToken VALID
      mockFs.setFailTx(true);
      const aborted = await confirmPasswordReset(rawTok, 'ShouldRollback#3');
      assert.equal(aborted.ok, false);
      assert.equal(aborted.status, 503);
      mockFs.setFailTx(false);

      const userAfterAbort = (await mockFs.driver.getDocument('users', userAId))!;
      assert.equal(userAfterAbort.authSecurityVersion, 1);
      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: newSessionToken })).status, 200);

      // Concurrent duplicate replay on the same token: exactly 1 succeeds, 1 fails
      const [c1, c2, c3] = await Promise.all([
        confirmPasswordReset(rawTok, 'ConcurrentWin#3'),
        confirmPasswordReset(rawTok, 'ConcurrentLoseA#3'),
        confirmPasswordReset(rawTok, 'ConcurrentLoseB#3'),
      ]);
      const okCount = [c1, c2, c3].filter((r) => r.ok).length;
      const failCount = [c1, c2, c3].filter((r) => !r.ok).length;
      assert.equal(okCount, 1);
      assert.equal(failCount, 2);

      const userAfterRace = (await mockFs.driver.getDocument('users', userAId))!;
      assert.equal(userAfterRace.authSecurityVersion, 2);
      // Session from version=1 is now globally rejected
      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: newSessionToken })).status, 401);

      // Simultaneous requests during duplicate logout are strictly idempotent
      const winnerPw = c1.ok ? 'ConcurrentWin#3' : c2.ok ? 'ConcurrentLoseA#3' : 'ConcurrentLoseB#3';
      const freshLogin = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'global6121@avelon.test', password: winnerPw },
      });
      assert.equal(freshLogin.status, 200);
      const tokToLogout = freshLogin.json.token;

      const [l1, l2] = await Promise.all([
        apiFetch(baseUrl, '/api/auth/logout', { method: 'POST', token: tokToLogout }),
        apiFetch(baseUrl, '/api/auth/logout', { method: 'POST', token: tokToLogout }),
      ]);
      assert.equal(l1.status, 200);
      assert.equal(l2.status, 200);
      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: tokToLogout })).status, 401);
      newSessionToken = '';

      // Re-login so next outage test has an active session sitting in BOTH DB and stale local cache
      const activeAgain = await apiFetch(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'global6121@avelon.test', password: winnerPw },
      });
      assert.equal(activeAgain.status, 200);
      newSessionToken = activeAgain.json.token;
    });

    await test('6.1.2.1-OUTAGE', 'DB outage fails closed (503) with ZERO stale fallback and ZERO DB internals leaked; /api/health stays alive', async () => {
      // Confirm session is genuinely valid & cached in local memory right now
      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: newSessionToken })).status, 200);
      assert.ok(sessionsStore.size > 0);
      assert.ok(usersStore.size > 0);

      // Simulate total Firestore outage
      mockFs.setFailReads(true);
      try {
        const outageRes = await apiFetch(baseUrl, '/api/auth/me', { token: newSessionToken });
        assert.equal(outageRes.status, 503, 'Protected route MUST fail closed with 503 on DB outage');
        const bodyStr = JSON.stringify(outageRes.json || {});
        assert.ok(!bodyStr.includes('db123.internal'), 'Must NEVER leak internal DB host/error');
        assert.ok(!bodyStr.includes('5432'), 'Must NEVER leak internal DB port/error');

        // Logout also fails closed with 503 instead of pretending success
        const logoutOutage = await apiFetch(baseUrl, '/api/auth/logout', {
          method: 'POST',
          token: newSessionToken,
        });
        assert.equal(logoutOutage.status, 503);

        // Public health endpoint does not require auth and responds cleanly
        const health = await apiFetch(baseUrl, '/api/health');
        assert.ok(health.status === 200 || health.status === 503);
        assert.equal(health.json.alive, true);
      } finally {
        mockFs.setFailReads(false);
      }

      // Once DB recovers, valid session works again immediately
      assert.equal((await apiFetch(baseUrl, '/api/auth/me', { token: newSessionToken })).status, 200);
    });

    // ------------------------------------------------------------------
    // GROUP 2: Firebase ID-Token Verification & Revocation Boundary
    // ------------------------------------------------------------------
    await test('6.1.2.1-FB', 'Firebase ID token enforces validity, auth_time boundary, restriction, disabled status, and fail-closed outage', async () => {
      const dummyJwt = 'aaa.bbb.ccc';
      const nowMs = Date.now();
      const boundaryMs = nowMs - 10_000;

      // Seed Firebase user with revocation boundary
      const fbUid = 'FB-USER-6121';
      await mockFs.driver.setDocument('users', fbUid, {
        id: fbUid,
        fullName: 'Firebase Citizen',
        email: 'fb6121@avelon.test',
        phoneMasked: '+91 •••••• 1234',
        role: 'customer',
        status: 'active',
        passwordHash: '',
        mpinHash: null,
        failedPasswordAttempts: 0,
        failedMpinAttempts: 0,
        lockoutCount: 0,
        lockedUntil: 0,
        consent: { policyVersion: '2026.1', purposes: ['service_processing'], acceptedAt: new Date().toISOString() },
        passwordChangedAtMs: boundaryMs,
        authSecurityVersion: 3,
        authRevokedBeforeMs: boundaryMs,
        createdAt: 'just now',
      });

      // 1. Valid post-revocation token -> 200 (2 Firestore reads, 0 writes)
      setFirebaseTokenVerifierForTest(async () => ({
        uid: fbUid,
        email: 'fb6121@avelon.test',
        name: 'Firebase Citizen',
        emailVerified: true,
        authTimeMs: nowMs,
      }));
      mockFs.resetCounters();
      const fbOk = await apiFetch(baseUrl, '/api/auth/me', {
        token: dummyJwt,
        headers: { 'x-avelon-auth-type': 'firebase' },
      });
      assert.equal(fbOk.status, 200);
      assert.equal(mockFs.getCounters().readOps, 2, 'Firebase auth check should execute 2 point reads');
      assert.equal(mockFs.getCounters().writeOps, 0);

      // 2. Expired / invalid signature / wrong audience / wrong issuer (verifier returns null) -> 401
      setFirebaseTokenVerifierForTest(async () => null);
      const fbInvalid = await apiFetch(baseUrl, '/api/auth/me', {
        token: dummyJwt,
        headers: { 'x-avelon-auth-type': 'firebase' },
      });
      assert.equal(fbInvalid.status, 401);

      // 3. Pre-revocation auth_time -> 401!
      setFirebaseTokenVerifierForTest(async () => ({
        uid: fbUid,
        email: 'fb6121@avelon.test',
        name: 'Firebase Citizen',
        emailVerified: true,
        authTimeMs: boundaryMs - 60_000,
      }));
      const fbStaleAuth = await apiFetch(baseUrl, '/api/auth/me', {
        token: dummyJwt,
        headers: { 'x-avelon-auth-type': 'firebase' },
      });
      assert.equal(fbStaleAuth.status, 401, 'Pre-revocation Firebase auth_time MUST be rejected!');

      // 4. First-time legitimate Firebase user (no user doc, no restriction) -> 200 least privilege customer
      setFirebaseTokenVerifierForTest(async () => ({
        uid: 'FB-NEW-USER-6121',
        email: 'newfb@avelon.test',
        name: 'New Google User',
        emailVerified: true,
        authTimeMs: nowMs,
      }));
      const fbNew = await apiFetch(baseUrl, '/api/auth/me', {
        token: dummyJwt,
        headers: { 'x-avelon-auth-type': 'firebase' },
      });
      assert.equal(fbNew.status, 200);
      assert.equal(fbNew.json.user.role, 'customer');

      // 5. Deletion-requested account -> 403
      await mockFs.driver.setDocument('accountRestrictions', fbUid, {
        uid: fbUid,
        status: 'deletion_requested',
        requestedAtIso: new Date().toISOString(),
        lifecycleState: 'pending_retention',
        retentionDays: 30,
      });
      setFirebaseTokenVerifierForTest(async () => ({
        uid: fbUid,
        email: 'fb6121@avelon.test',
        name: 'Firebase Citizen',
        emailVerified: true,
        authTimeMs: nowMs,
      }));
      const fbDel = await apiFetch(baseUrl, '/api/auth/me', {
        token: dummyJwt,
        headers: { 'x-avelon-auth-type': 'firebase' },
      });
      assert.equal(fbDel.status, 403);

      // 6. Disabled account -> 403
      await mockFs.driver.deleteDocument('accountRestrictions', fbUid);
      const fbUserDoc = (await mockFs.driver.getDocument('users', fbUid))!;
      await mockFs.driver.setDocument('users', fbUid, { ...fbUserDoc, status: 'disabled' });
      const fbDisabled = await apiFetch(baseUrl, '/api/auth/me', {
        token: dummyJwt,
        headers: { 'x-avelon-auth-type': 'firebase' },
      });
      assert.equal(fbDisabled.status, 403);

      // 7. DB outage during Firebase account lookup -> 503 (never stale cache!)
      await mockFs.driver.setDocument('users', fbUid, { ...fbUserDoc, status: 'active' });
      mockFs.setFailReads(true);
      try {
        const fbOutage = await apiFetch(baseUrl, '/api/auth/me', {
          token: dummyJwt,
          headers: { 'x-avelon-auth-type': 'firebase' },
        });
        assert.equal(fbOutage.status, 503);
      } finally {
        mockFs.setFailReads(false);
        setFirebaseTokenVerifierForTest(null);
      }
    });

    // ------------------------------------------------------------------
    // GROUP 3: Real Two-Process Express Servers Sharing local_journal
    // ------------------------------------------------------------------
    await test('6.1.2.1-PROC', 'Two independent Node Express processes share revocation state across login, logout, admin force-logout, and restart', async () => {
      process.env.PERSISTENCE_BACKEND = 'local_journal';
      setPersistenceDriversForTest({ firestore: null });

      let procA: ChildProcess | null = null;
      let procB: ChildProcess | null = null;
      try {
        const sA = await startSubprocessServer(sharedJournalPath);
        procA = sA.proc;
        const sB = await startSubprocessServer(sharedJournalPath);
        procB = sB.proc;

        // Register on Process A -> accepted on Process B immediately
        const reg = await apiFetch(sA.baseUrl, '/api/auth/register', {
          method: 'POST',
          body: {
            fullName: 'Two Proc Customer',
            email: 'twoproc@avelon.test',
            phone: '9123456780',
            password: 'TwoProcPassword#1',
            consentAccepted: true,
          },
        });
        assert.equal(reg.status, 201);
        const tok1 = reg.json.token;
        const uid = reg.json.user.id;
        assert.equal((await apiFetch(sB.baseUrl, '/api/auth/me', { token: tok1 })).status, 200);

        // Logout on Process B -> rejected on Process A AND Process B immediately!
        const logoutB = await apiFetch(sB.baseUrl, '/api/auth/logout', { method: 'POST', token: tok1 });
        assert.equal(logoutB.status, 200);
        assert.equal((await apiFetch(sA.baseUrl, '/api/auth/me', { token: tok1 })).status, 401);
        assert.equal((await apiFetch(sB.baseUrl, '/api/auth/me', { token: tok1 })).status, 401);

        // Login again on Process A -> accepted on Process B
        const login2 = await apiFetch(sA.baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { email: 'twoproc@avelon.test', password: 'TwoProcPassword#1' },
        });
        assert.equal(login2.status, 200);
        const tok2 = login2.json.token;
        assert.equal((await apiFetch(sB.baseUrl, '/api/auth/me', { token: tok2 })).status, 200);

        // Admin login on Process B -> force-logout user -> rejected immediately on Process A!
        const adminLogin = await apiFetch(sB.baseUrl, '/api/auth/admin/passcode-login', {
          method: 'POST',
          body: { passcode: 'Stage6121#AdminPass' },
        });
        assert.equal(adminLogin.status, 200);
        const adminTok = adminLogin.json.token;

        const forceOut = await apiFetch(sB.baseUrl, `/api/admin/users/${uid}/force-logout`, {
          method: 'POST',
          token: adminTok,
        });
        assert.equal(forceOut.status, 200);
        assert.equal(forceOut.json.securityVersionAdvanced, true);
        assert.equal((await apiFetch(sA.baseUrl, '/api/auth/me', { token: tok2 })).status, 401);
        assert.equal((await apiFetch(sB.baseUrl, '/api/auth/me', { token: tok2 })).status, 401);

        // Non-admin CANNOT invoke force-logout
        const login3 = await apiFetch(sA.baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { email: 'twoproc@avelon.test', password: 'TwoProcPassword#1' },
        });
        assert.equal(login3.status, 200);
        const tok3 = login3.json.token;
        const custForceTry = await apiFetch(sB.baseUrl, `/api/admin/users/${uid}/force-logout`, {
          method: 'POST',
          token: tok3,
        });
        assert.equal(custForceTry.status, 403);

        // Admin disables user -> existing session rejected (403) & new login rejected (403) on Process A
        const disableRes = await apiFetch(sB.baseUrl, `/api/admin/users/${uid}/force-logout`, {
          method: 'POST',
          token: adminTok,
          body: { disable: true },
        });
        assert.equal(disableRes.status, 200);
        assert.equal(disableRes.json.accountDisabled, true);
        assert.equal((await apiFetch(sA.baseUrl, '/api/auth/me', { token: tok3 })).status, 401);
        assert.equal(
          (await apiFetch(sA.baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { email: 'twoproc@avelon.test', password: 'TwoProcPassword#1' },
          })).status,
          403
        );

        // Restart Process A -> revocation & disabled status survive full restart!
        await stopSubprocessServer(procA);
        procA = null;
        const sA2 = await startSubprocessServer(sharedJournalPath);
        procA = sA2.proc;
        assert.equal((await apiFetch(sA2.baseUrl, '/api/auth/me', { token: tok2 })).status, 401);
        assert.equal((await apiFetch(sA2.baseUrl, '/api/auth/me', { token: tok3 })).status, 401);
      } finally {
        await stopSubprocessServer(procA);
        await stopSubprocessServer(procB);
      }
    });

    await test('6.1.2.1-CORRUPT', 'Corrupt local_journal fails closed (503) non-destructively without trusting stale cache', async () => {
      const corruptPath = path.join(tmpDir, 'corrupt-state.json');
      const prevPath = process.env.AVELON_STATE_PATH;
      process.env.PERSISTENCE_BACKEND = 'local_journal';
      process.env.AVELON_STATE_PATH = corruptPath;
      fs.writeFileSync(corruptPath, '{not valid json', 'utf8');
      try {
        const res = await apiFetch(baseUrl, '/api/auth/me', { token: 'opaque_dummy_token_123456' });
        assert.equal(res.status, 503);
        assert.ok(fs.existsSync(corruptPath), 'Non-destructive strict reader must NOT delete/rename corrupt journal');
      } finally {
        process.env.AVELON_STATE_PATH = prevPath;
      }
    });

    // ------------------------------------------------------------------
    // GROUP 4: Secret Hygiene, Firestore Rules & Catalogue Integrity
    // ------------------------------------------------------------------
    await test('6.1.2.1-AUDIT', 'Audit logs contain ZERO raw session tokens, reset tokens, passwords, or Firebase JWTs', () => {
      const serialized = JSON.stringify(auditLogStore);
      const secrets = [
        sessionAToken,
        newSessionToken,
        firstResetRawToken,
        'InitialPassword#1',
        'RotatedPassword#2',
        'ConcurrentWin#3',
        'aaa.bbb.ccc',
      ].filter(Boolean);
      for (const secret of secrets) {
        assert.ok(!serialized.includes(secret), `Secret leaked in audit logs (len=${secret.length})`);
      }
      assert.ok(passwordResetTokensStore.size >= 0);
    });

    await test('6.1.2.1-RULES', 'Firestore Rules block client writes to auth security version, revocation metadata, and server sessions', () => {
      const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
      for (const lockedCollection of [
        'match /serverSessions/{sessionId}',
        'match /sessions/{sessionId}',
        'match /accountRestrictions/{uid}',
        'match /passwordResetTokens/{tokenId}',
      ]) {
        const idx = rules.indexOf(lockedCollection);
        assert.ok(idx !== -1, `Missing rules block: ${lockedCollection}`);
        const snippet = rules.slice(idx, idx + 120);
        assert.ok(snippet.includes('allow read, write: if false;'), `${lockedCollection} must be fully locked`);
      }
      for (const field of [
        "'authSecurityVersion'",
        "'passwordChangedAtMs'",
        "'authRevokedBeforeMs'",
        "'passwordHash'",
        "'mpinHash'",
        "'revokedAtMs'",
      ]) {
        assert.ok(rules.includes(field), `Missing Firestore Rules guard for ${field}`);
      }
    });

    await test('6.1.2.1-CAT', 'Service catalogue preserved intact: 31 active categories, 31 active services, 157 active options', () => {
      const state = getActiveCatalogue();
      const activeCats = state.categories.filter((c) => c.active);
      const activeSvcs = state.services.filter((s) => s.active);
      const activeOpts = activeSvcs.reduce(
        (sum, s) => sum + (s.options || []).filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeCats.length, 31, `Expected 31 active categories, got ${activeCats.length}`);
      assert.equal(activeSvcs.length, 31, `Expected 31 active services, got ${activeSvcs.length}`);
      assert.equal(activeOpts, 157, `Expected 157 active options, got ${activeOpts}`);
    });
  } finally {
    setFirebaseTokenVerifierForTest(null);
    setEmailSenderForTest(null);
    setPersistenceDriversForTest({ firestore: null });
    if (typeof (server as any).closeAllConnections === 'function') {
      (server as any).closeAllConnections();
    }
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
