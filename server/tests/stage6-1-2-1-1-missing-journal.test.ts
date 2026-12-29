/**
 * AVELON — Stage 6.1.2.1.1 Security Test Suite
 * Strict Missing-Journal Authentication Handling & Persistence Integrity
 *
 * Scenarios covered:
 *  A. Legitimate first-run bootstrap (never_initialized -> journal + sentinel created, auth works)
 *  B. Journal disappearance after initialization (Firebase, opaque bearer, cookie, password login,
 *     register, admin status/claim/passcode, forgot/reset password, cancel deletion, health & ready -> 503)
 *  C. Stale-memory attack simulation (populated in-memory Maps rejected with 503; empty recreation blocked)
 *  D. Real subprocess restart with missing journal (journal NOT recreated; auth stays 503)
 *  E. Corrupt journal handling (original corrupt bytes preserved untouched; 503; no stale fallback)
 *  F. Verified backup restore & restart recovery (auth restored; revoked sessions stay revoked;
 *     deletion restrictions remain effective)
 *  G. Firestore-mode regression (authoritative reads, cross-instance revocation, fail-closed 503)
 *  H. Catalogue preservation (31 active categories, 31 active services, 157 active options)
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.NODE_ENV = 'test';
process.env.PERSISTENCE_BACKEND = 'local_journal';
process.env.AVELON_ADMIN_PASSCODE = 'TestStage61211AdminPass#2026';
process.env.VAULT_ENCRYPTION_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

const ROOT_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage61211-'));
const STATE_PATH = path.join(ROOT_TMP, 'primary', 'avelon-state-v1.json');
process.env.AVELON_STATE_PATH = STATE_PATH;

import { apiRouter } from '../routes/index.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { setFirebaseTokenVerifierForTest } from '../middleware/auth.js';
import {
  PersistenceUnavailableError,
  getJournalLifecycleState,
  getJournalSentinelPath,
  resetJournalLifecycleStateForTest,
  savePersistedStateSync,
  setPersistenceDriversForTest,
  type FirestoreDriver,
} from '../repositories/persistence.js';
import {
  accountRestrictionsStore,
  applySnapshot,
  clearPendingMutationsForTest,
  deletionTombstonesStore,
  flushOperationalState,
  initializePersistence,
  listActiveSessionsForUserAuthoritative,
  resolveAuthoritativeSession,
  resolveAuthoritativeUserByEmail,
  resolveAuthoritativeUserRecord,
  sessionsStore,
  usersByEmailStore,
  usersStore,
} from '../repositories/store.js';
import { getActiveCatalogue } from '../repositories/catalogueRepo.js';
import {
  createBackupBundle,
  restoreBackupBundle,
  verifyBackupBundle,
} from '../scripts/backup-restore.js';
import { sha256Hex } from '../utils/crypto.js';
import type { ServerSession, ServerUser } from '../types/index.js';

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  error?: string;
}

function clearAllInMemoryStores() {
  applySnapshot({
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
    deletionTombstones: [],
    accountRestrictions: [],
    passwordResetTokens: [],
  });
  clearPendingMutationsForTest();
}

const results: TestResult[] = [];

async function test(id: string, name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ id, name, passed: true });
    console.log(`PASS [${id}] ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ id, name, passed: false, error: msg });
    console.error(`FAIL [${id}] ${name}: ${msg}`);
  }
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', apiRouter);
  app.use(errorHandler);
  return app;
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

async function httpReq(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      Origin: baseUrl,
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  const setCookie = res.headers.getSetCookie?.() || [];
  return { status: res.status, json, text, setCookie };
}

function extractCookieHeader(setCookies: string[]): string {
  return setCookies
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

function createMockFirestoreDriver() {
  const cols = new Map<string, Map<string, Record<string, unknown>>>();
  let failAllReads = false;

  const ensureCol = (c: string) => {
    let m = cols.get(c);
    if (!m) {
      m = new Map();
      cols.set(c, m);
    }
    return m;
  };

  const driver: FirestoreDriver = {
    async listCollection(c) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      return Array.from(ensureCol(c).entries()).map(([id, data]) => ({
        id,
        data: structuredClone(data),
      }));
    },
    async getDocument(c, id) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      const d = ensureCol(c).get(id);
      return d ? structuredClone(d) : null;
    },
    async queryByFieldEquals(c, field, value) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      return Array.from(ensureCol(c).entries())
        .filter(([, data]) => data[field] === value)
        .map(([id, data]) => ({ id, data: structuredClone(data) }));
    },
    async setDocument(c, id, data, options) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      const prev = ensureCol(c).get(id) || {};
      ensureCol(c).set(
        id,
        options?.merge ? { ...structuredClone(prev), ...structuredClone(data) } : structuredClone(data)
      );
    },
    async deleteDocument(c, id) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      ensureCol(c).delete(id);
    },
    async commitBatch(ops) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      for (const op of ops) {
        if (op.type === 'delete') ensureCol(op.collectionPath).delete(op.docId);
        else {
          const prev = ensureCol(op.collectionPath).get(op.docId) || {};
          const payload = op.data || {};
          ensureCol(op.collectionPath).set(
            op.docId,
            op.merge ? { ...structuredClone(prev), ...structuredClone(payload) } : structuredClone(payload)
          );
        }
      }
    },
    async runVersionedTransaction({ collectionPath, docId, updater }) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      const cur = ensureCol(collectionPath).get(docId) ?? null;
      const next = updater(cur ? structuredClone(cur) : null);
      ensureCol(collectionPath).set(docId, structuredClone(next));
      return structuredClone(next);
    },
    async runTransaction(fn) {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      const pending: Array<() => void> = [];
      const res = await fn({
        async get(ref) {
          const d = ensureCol(ref.collectionPath).get(ref.docId);
          return d ? structuredClone(d) : null;
        },
        async queryByFieldEquals(c, field, value) {
          return Array.from(ensureCol(c).entries())
            .filter(([, data]) => data[field] === value)
            .map(([id, data]) => ({ id, data: structuredClone(data) }));
        },
        set(ref, data, options) {
          pending.push(() => {
            const prev = ensureCol(ref.collectionPath).get(ref.docId) || {};
            ensureCol(ref.collectionPath).set(
              ref.docId,
              options?.merge
                ? { ...structuredClone(prev), ...structuredClone(data) }
                : structuredClone(data)
            );
          });
        },
        delete(ref) {
          pending.push(() => ensureCol(ref.collectionPath).delete(ref.docId));
        },
      });
      for (const op of pending) op();
      return res;
    },
    async probeReadWrite() {
      if (failAllReads) throw new Error('Simulated Firestore outage');
      return { readOk: true, writeOk: true };
    },
  };

  return {
    driver,
    setOutage: (down: boolean) => {
      failAllReads = down;
    },
    seed: (c: string, id: string, data: Record<string, unknown>) => {
      ensureCol(c).set(id, structuredClone(data));
    },
    getDoc: (c: string, id: string) => {
      const d = ensureCol(c).get(id);
      return d ? structuredClone(d) : null;
    },
  };
}

async function run() {
  const { server, baseUrl } = await startServer();

  // Captured console.error/warn output to ensure zero secrets/PII leak in diagnostics
  const origErr = console.error;
  const origLog = console.log;
  const capturedLogs: string[] = [];
  const captureConsole = (fn: typeof console.log) => (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    fn(...args);
  };
  console.error = captureConsole(origErr);
  console.log = captureConsole(origLog);

  try {
    // ── Scenario A: Legitimate first-run bootstrap ────────────────────────────
    await test('6.1.2.1.1-A', 'Legitimate first-run bootstrap creates journal + sentinel and auth works', async () => {
      const firstDir = path.join(ROOT_TMP, 'scenario-a');
      const firstPath = path.join(firstDir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = firstPath;
      delete process.env.AVELON_ADMIN_PASSCODE;
      clearAllInMemoryStores();
      resetJournalLifecycleStateForTest();
      await initializePersistence();

      assert.equal(getJournalLifecycleState(firstPath).state, 'NEVER_INITIALIZED');
      const h0 = await httpReq(baseUrl, 'GET', '/api/health');
      assert.equal(h0.status, 200);
      const r0 = await httpReq(baseUrl, 'GET', '/api/ready');
      assert.equal(r0.status, 200);

      // Register first customer on clean uninitialized instance
      const reg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Bootstrap User',
        email: 'bootstrap@example.test',
        phone: '9876500001',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(reg.status, 201);
      const token = String(reg.json.token);
      assert.ok(token.length > 20);
      assert.ok(fs.existsSync(firstPath), 'Journal file should be created on first legitimate write');
      assert.ok(fs.existsSync(getJournalSentinelPath(firstPath)), 'Durable .initialized sentinel must be written');
      assert.equal(getJournalLifecycleState(firstPath).state, 'INITIALIZED');

      const sentinel = JSON.parse(fs.readFileSync(getJournalSentinelPath(firstPath), 'utf8'));
      assert.equal(sentinel.schemaVersion, 1);
      assert.equal(sentinel.journalFileName, 'avelon-state-v1.json');
      // Sentinel must NEVER contain secrets or PII
      const sentinelRaw = JSON.stringify(sentinel);
      assert.ok(!sentinelRaw.includes('bootstrap@example.test'));
      assert.ok(!sentinelRaw.includes(token));

      const me = await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, {
        Authorization: `Bearer ${token}`,
      });
      assert.equal(me.status, 200);
      process.env.AVELON_ADMIN_PASSCODE = 'TestStage61211AdminPass#2026';
    });

    // ── Scenario B & C: Disappearance after init + stale-memory attack ────────
    await test('6.1.2.1.1-B', 'Missing journal after init fails closed (503) across ALL auth paths and health/ready', async () => {
      const dir = path.join(ROOT_TMP, 'scenario-b');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = stateFile;
      clearAllInMemoryStores();
      resetJournalLifecycleStateForTest();
      await initializePersistence();

      const reg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Journal User',
        email: 'journal-user@example.test',
        phone: '9876500002',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(reg.status, 201);
      const rawToken = String(reg.json.token);
      const cookieHeader = extractCookieHeader(reg.setCookie);
      const userId = String((reg.json.user as Record<string, unknown>).id);
      assert.ok(cookieHeader.length > 0, 'Cookie header must be issued on register');

      const mockFirebaseJwt = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzdGFnZTYxMjExIn0.c2lnbmF0dXJl';
      setFirebaseTokenVerifierForTest(async (tok) => {
        if (tok === mockFirebaseJwt) {
          return {
            uid: userId,
            email: 'journal-user@example.test',
            name: 'Journal User',
            emailVerified: true,
            authTimeMs: Date.now(),
            iatMs: Date.now(),
            audience: 'profound-robot-h5zxv',
            issuer: 'https://securetoken.google.com/profound-robot-h5zxv',
          };
        }
        return null;
      });

      // Verify all work before deletion
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${rawToken}` })).status, 200);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Cookie: cookieHeader })).status, 200);
      assert.equal(
        (await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, {
          Authorization: `Bearer ${mockFirebaseJwt}`,
          'x-avelon-auth-type': 'firebase',
        })).status,
        200
      );

      // Delete the authoritative journal file (sentinel stays on disk!)
      fs.unlinkSync(stateFile);
      assert.equal(getJournalLifecycleState(stateFile).state, 'JOURNAL_MISSING_AFTER_INITIALIZATION');

      // Opaque bearer token -> 503
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${rawToken}` })).status, 503);
      // HttpOnly cookie -> 503
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Cookie: cookieHeader })).status, 503);
      // Firebase ID token -> 503
      assert.equal(
        (await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, {
          Authorization: `Bearer ${mockFirebaseJwt}`,
          'x-avelon-auth-type': 'firebase',
        })).status,
        503
      );
      // Password login -> 503
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/login', {
          email: 'journal-user@example.test',
          password: 'StrongPassword#2026',
        })).status,
        503
      );
      // Registration / Admin status / Admin claim / Admin passcode / Forgot / Reset / Cancel deletion -> 503
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/register', {
          fullName: 'Should Fail',
          email: 'blocked@example.test',
          phone: '9876500003',
          password: 'StrongPassword#2026',
          consentAccepted: true,
        })).status,
        503
      );
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/admin/status')).status, 503);
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/admin/passcode-login', {
          passcode: 'TestStage61211AdminPass#2026',
        })).status,
        503
      );
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/forgot-password', {
          email: 'journal-user@example.test',
        })).status,
        503
      );
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/reset-password', {
          token: 'dummy-reset-token-123456',
          newPassword: 'NewStrongPassword#2026',
        })).status,
        503
      );
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/privacy/cancel-deletion', {
          email: 'journal-user@example.test',
          password: 'StrongPassword#2026',
        })).status,
        503
      );
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/privacy/cancel-deletion', undefined, {
          Authorization: `Bearer ${mockFirebaseJwt}`,
          'x-avelon-auth-type': 'firebase',
        })).status,
        503
      );
      // Health & Ready -> 503
      assert.equal((await httpReq(baseUrl, 'GET', '/api/health')).status, 503);
      const readyRes = await httpReq(baseUrl, 'GET', '/api/ready');
      assert.equal(readyRes.status, 503);
      assert.equal(readyRes.json.ready, false);
      assert.equal(
        (readyRes.json.checks as Record<string, unknown>).journalState,
        'JOURNAL_MISSING_AFTER_INITIALIZATION'
      );

      // Journal MUST NOT have been silently recreated!
      assert.equal(fs.existsSync(stateFile), false, 'Missing journal must NEVER be auto-recreated');
      setFirebaseTokenVerifierForTest(null);
    });

    await test('6.1.2.1.1-C', 'Stale in-memory auth Maps cannot authenticate and empty recreation writes are blocked', async () => {
      const dir = path.join(ROOT_TMP, 'scenario-c');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = stateFile;
      clearAllInMemoryStores();
      resetJournalLifecycleStateForTest();
      await initializePersistence();

      // Seed valid journal with one user & session
      const reg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Stale Memory Victim',
        email: 'stale@example.test',
        phone: '9876500004',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(reg.status, 201);
      const rawToken = String(reg.json.token);
      const userId = String((reg.json.user as Record<string, unknown>).id);
      const tokenHash = sha256Hex(rawToken);

      // Sanity: in-memory Maps are populated
      assert.ok(usersStore.has(userId));
      assert.ok(usersByEmailStore.has('stale@example.test'));
      assert.ok(sessionsStore.size > 0);
      accountRestrictionsStore.set(userId, {
        uid: userId,
        status: 'deletion_requested',
        requestedAtIso: new Date().toISOString(),
        reason: 'simulated stale restriction',
        lifecycleState: 'pending_retention',
        retentionDays: 30,
      });
      deletionTombstonesStore.push({
        id: 'tb-stale',
        collectionPath: 'users',
        docId: userId,
        deletedAtIso: new Date().toISOString(),
        actorId: 'system',
        reason: 'test',
      });

      // Now remove the journal file while ALL in-memory Maps remain populated!
      fs.unlinkSync(stateFile);

      // Every authoritative helper MUST fail closed (`ok: false`) — NEVER trust stale memory!
      assert.equal((await resolveAuthoritativeUserRecord(userId)).ok, false);
      assert.equal((await resolveAuthoritativeUserByEmail('stale@example.test')).ok, false);
      assert.equal((await resolveAuthoritativeSession(tokenHash)).ok, false);
      assert.equal((await listActiveSessionsForUserAuthoritative(userId)).ok, false);

      // Attempted empty-journal recreation via savePersistedStateSync / flushOperationalState MUST throw!
      assert.throws(() => flushOperationalState(), PersistenceUnavailableError);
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
            deletionTombstones: [],
            accountRestrictions: [],
            passwordResetTokens: [],
          }),
        PersistenceUnavailableError
      );
      assert.equal(fs.existsSync(stateFile), false, 'Refused write must not recreate missing journal');
    });

    // ── Scenario D: Real subprocess restart with missing journal ──────────────
    await test('6.1.2.1.1-D', 'Subprocess restart with missing journal preserves sentinel, does NOT recreate file, returns 503', async () => {
      const dir = path.join(ROOT_TMP, 'scenario-d');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = stateFile;
      clearAllInMemoryStores();
      resetJournalLifecycleStateForTest();
      await initializePersistence();

      const reg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Restart User',
        email: 'restart@example.test',
        phone: '9876500005',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(reg.status, 201);
      assert.ok(fs.existsSync(stateFile));
      assert.ok(fs.existsSync(getJournalSentinelPath(stateFile)));

      // Delete journal file before restarting subprocess (sentinel remains!)
      fs.unlinkSync(stateFile);

      const childScript = `
        import http from 'node:http';
        import fs from 'node:fs';
        import express from 'express';
        import { apiRouter } from './server/routes/index.js';
        import { errorHandler } from './server/middleware/errorHandler.js';
        import { initializePersistence } from './server/repositories/store.js';
        import { getJournalLifecycleState } from './server/repositories/persistence.js';
        await initializePersistence();
        const app = express();
        app.use(express.json());
        app.use('/api', apiRouter);
        app.use(errorHandler);
        const srv = http.createServer(app);
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        const port = srv.address().port;
        const base = 'http://127.0.0.1:' + port;
        const health = await fetch(base + '/api/health');
        const ready = await fetch(base + '/api/ready');
        const login = await fetch(base + '/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'restart@example.test', password: 'StrongPassword#2026' })
        });
        const reg2 = await fetch(base + '/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fullName: 'Empty', email: 'new@example.test', phone: '9876500009', password: 'StrongPassword#2026', consentAccepted: true })
        });
        const adminStatus = await fetch(base + '/api/auth/admin/status');
        console.log('CHILD_RESULT=' + JSON.stringify({
          lifecycle: getJournalLifecycleState().state,
          journalRecreated: fs.existsSync(process.env.AVELON_STATE_PATH),
          healthStatus: health.status,
          readyStatus: ready.status,
          loginStatus: login.status,
          registerStatus: reg2.status,
          adminStatus: adminStatus.status,
        }));
        srv.closeAllConnections?.();
        srv.close();
        process.exit(0);
      `;

      const out = execFileSync(
        process.execPath,
        ['--import', 'tsx', '-e', childScript],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PERSISTENCE_BACKEND: 'local_journal',
            AVELON_STATE_PATH: stateFile,
            NODE_ENV: 'test',
          },
          encoding: 'utf8',
          timeout: 20_000,
        }
      );
      const line = out.split('\n').find((l) => l.startsWith('CHILD_RESULT='));
      assert.ok(line, `Expected CHILD_RESULT in subprocess output, got: ${out}`);
      const parsed = JSON.parse(line.replace('CHILD_RESULT=', ''));
      assert.equal(parsed.lifecycle, 'JOURNAL_MISSING_AFTER_INITIALIZATION');
      assert.equal(parsed.journalRecreated, false, 'Restart MUST NOT recreate an empty journal');
      assert.equal(parsed.healthStatus, 503);
      assert.equal(parsed.readyStatus, 503);
      assert.equal(parsed.loginStatus, 503);
      assert.equal(parsed.registerStatus, 503);
      assert.equal(parsed.adminStatus, 503);
      assert.equal(fs.existsSync(stateFile), false);
      assert.equal(fs.existsSync(getJournalSentinelPath(stateFile)), true);
    });

    // ── Scenario E: Corrupt journal preserved untouched + fails closed 503 ───
    await test('6.1.2.1.1-E', 'Corrupt journal is preserved untouched, never overwritten, auth & health return 503', async () => {
      const dir = path.join(ROOT_TMP, 'scenario-e');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = stateFile;
      clearAllInMemoryStores();
      resetJournalLifecycleStateForTest();
      await initializePersistence();

      const reg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Corrupt User',
        email: 'corrupt@example.test',
        phone: '9876500006',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(reg.status, 201);
      const token = String(reg.json.token);

      const corruptPayload = '{corrupt-authoritative-journal-bytes';
      fs.writeFileSync(stateFile, corruptPayload, { mode: 0o600 });

      await initializePersistence();
      assert.equal(getJournalLifecycleState(stateFile).state, 'JOURNAL_CORRUPT');
      assert.equal(fs.readFileSync(stateFile, 'utf8'), corruptPayload, 'Original corrupt file must remain untouched');

      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${token}` })).status, 503);
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/login', {
          email: 'corrupt@example.test',
          password: 'StrongPassword#2026',
        })).status,
        503
      );
      assert.equal((await httpReq(baseUrl, 'GET', '/api/health')).status, 503);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/ready')).status, 503);

      // Must refuse to overwrite corrupt file
      assert.throws(() => flushOperationalState(), PersistenceUnavailableError);
      assert.equal(fs.readFileSync(stateFile, 'utf8'), corruptPayload, 'Corrupt file must NEVER be overwritten');
    });

    // ── Scenario F: Recovery from verified backup preserves revocations & restrictions
    await test('6.1.2.1.1-F', 'Verified backup restore + reinit restores auth while keeping revoked sessions & deletion restrictions enforced', async () => {
      const dataDir = path.join(ROOT_TMP, 'scenario-f-data');
      const backupDir = path.join(ROOT_TMP, 'scenario-f-backup');
      const stateFile = path.join(dataDir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = stateFile;
      clearAllInMemoryStores();
      resetJournalLifecycleStateForTest();
      await initializePersistence();

      // Create active user with two sessions; revoke one session
      const activeReg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Recover Active',
        email: 'recover-active@example.test',
        phone: '9876500007',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(activeReg.status, 201);
      const revokedToken = String(activeReg.json.token);

      const activeLogin2 = await httpReq(baseUrl, 'POST', '/api/auth/login', {
        email: 'recover-active@example.test',
        password: 'StrongPassword#2026',
      });
      assert.equal(activeLogin2.status, 200);
      const survivingToken = String(activeLogin2.json.token);

      const logoutRes = await httpReq(baseUrl, 'POST', '/api/auth/logout', undefined, {
        Authorization: `Bearer ${revokedToken}`,
      });
      assert.equal(logoutRes.status, 200);

      // Create second user and place under DPDP deletion restriction
      const delReg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Recover Deleted',
        email: 'recover-deleted@example.test',
        phone: '9876500008',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(delReg.status, 201);
      const delToken = String(delReg.json.token);
      const delReq = await httpReq(baseUrl, 'POST', '/api/privacy/delete-request', {
        reason: 'Stage 6.1.2.1.1 recovery restriction test',
      }, { Authorization: `Bearer ${delToken}` });
      assert.equal(delReq.status, 200);

      // Create verified backup bundle before simulated journal loss
      const manifest = createBackupBundle(dataDir, backupDir);
      assert.ok(manifest.recordCounts.users >= 2);
      const verified = verifyBackupBundle(backupDir);
      assert.equal(verified.ok, true, `Backup verify failed: ${verified.errors.join('; ')}`);

      // Simulate journal loss -> verify 503
      fs.unlinkSync(stateFile);
      clearAllInMemoryStores();
      assert.equal((await httpReq(baseUrl, 'GET', '/api/health')).status, 503);
      assert.equal(
        (await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${survivingToken}` })).status,
        503
      );

      // Operator recovery from verified backup
      restoreBackupBundle(backupDir, dataDir);
      const sentinel = JSON.parse(fs.readFileSync(getJournalSentinelPath(stateFile), 'utf8'));
      assert.ok(sentinel.restoredFromBackupAtIso, 'Restore must stamp sentinel with restoredFromBackupAtIso');

      await initializePersistence();
      assert.equal(getJournalLifecycleState(stateFile).state, 'INITIALIZED');
      assert.equal((await httpReq(baseUrl, 'GET', '/api/health')).status, 200);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/ready')).status, 200);

      // Active surviving session works again
      assert.equal(
        (await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${survivingToken}` })).status,
        200
      );
      // Previously revoked session MUST stay revoked (401)
      assert.equal(
        (await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${revokedToken}` })).status,
        401
      );
      // Deletion-restricted account MUST stay blocked (403)
      assert.equal(
        (await httpReq(baseUrl, 'POST', '/api/auth/login', {
          email: 'recover-deleted@example.test',
          password: 'StrongPassword#2026',
        })).status,
        403
      );
    });

    // ── Scenario G: Firestore-mode regression & fail-closed outage ───────────
    await test('6.1.2.1.1-G', 'Firestore-mode authoritative auth & fail-closed 503 outage regression', async () => {
      const mock = createMockFirestoreDriver();
      const prevBackend = process.env.PERSISTENCE_BACKEND;
      process.env.PERSISTENCE_BACKEND = 'firestore';
      setPersistenceDriversForTest({ firestore: mock.driver });
      clearAllInMemoryStores();

      const nowIso = new Date().toISOString();
      const user: ServerUser = {
        id: 'USR-FS-61211',
        fullName: 'Firestore Regression User',
        email: 'fs-reg@example.test',
        phoneMasked: '******0011',
        role: 'customer',
        status: 'active',
        passwordHash: '',
        mpinHash: '',
        authSecurityVersion: 2,
        failedPasswordAttempts: 0,
        failedMpinAttempts: 0,
        lockedUntil: 0,
        lockoutCount: 0,
        consent: {
          policyVersion: '2026-01',
          purposes: ['service_delivery'],
          acceptedAt: nowIso,
          deletionState: 'none',
        },
        createdAt: nowIso,
      };
      const rawTok = 'opaque-fs-61211-token';
      const sess: ServerSession = {
        id: 'SES-FS-61211',
        userId: user.id,
        tokenHash: sha256Hex(rawTok),
        deviceLabel: 'Test',
        regionLabel: 'IN',
        createdAt: nowIso,
        createdAtMs: Date.now(),
        lastActiveAt: nowIso,
        revoked: false,
        securityVersion: 2,
      };
      mock.seed('users', user.id, user as unknown as Record<string, unknown>);
      mock.seed('serverSessions', sess.id, sess as unknown as Record<string, unknown>);
      await initializePersistence();

      // Valid authoritative Firestore session check -> 200
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${rawTok}` })).status, 200);

      // Simulate security-version bump in Firestore (Server A revoked sessions)
      mock.seed('users', user.id, { ...user, authSecurityVersion: 3 } as unknown as Record<string, unknown>);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${rawTok}` })).status, 401);

      // Simulate Firestore outage -> fails closed 503 even with stale local cache populated
      usersStore.set(user.id, user);
      sessionsStore.set(sess.id, sess);
      mock.setOutage(true);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${rawTok}` })).status, 503);
      assert.equal((await httpReq(baseUrl, 'POST', '/api/auth/login', { email: user.email, password: 'x' })).status, 503);

      mock.setOutage(false);
      setPersistenceDriversForTest({ firestore: null });
      process.env.PERSISTENCE_BACKEND = prevBackend;
    });

    // ── Scenario H: Catalogue preservation & zero secret/PII leakage in logs ─
    await test('6.1.2.1.1-H', 'Catalogue preserved (31/31/157) and diagnostics contain zero secrets/PII', () => {
      const cat = getActiveCatalogue();
      const activeCats = cat.categories.filter((c) => c.active);
      const activeSvcs = cat.services.filter((s) => s.active);
      const activeOpts = activeSvcs.reduce(
        (sum, s) => sum + (s.options || []).filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeCats.length, 31, `Expected 31 active categories, got ${activeCats.length}`);
      assert.equal(activeSvcs.length, 31, `Expected 31 active services, got ${activeSvcs.length}`);
      assert.equal(activeOpts, 157, `Expected 157 active options, got ${activeOpts}`);

      const joinedLogs = capturedLogs.join('\n');
      assert.ok(!joinedLogs.includes('StrongPassword#2026'), 'Password leaked to logs');
      assert.ok(!joinedLogs.includes('eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzdGFnZTYxMjExIn0.c2lnbmF0dXJl'), 'Firebase ID token leaked to logs');
      assert.ok(!joinedLogs.includes('dummy-reset-token-123456'), 'Reset token leaked to logs');
      assert.ok(!joinedLogs.includes('opaque-fs-61211-token'), 'Bearer token leaked to logs');
      assert.ok(!joinedLogs.includes('journal-user@example.test'), 'Customer email leaked to missing-journal logs');
      assert.ok(!joinedLogs.includes('corrupt@example.test'), 'Customer email leaked to corrupt-journal logs');
    });
  } finally {
    console.error = origErr;
    console.log = origLog;
    setFirebaseTokenVerifierForTest(null);
    setPersistenceDriversForTest({ firestore: null });
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(ROOT_TMP, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log(`\nSUMMARY: ${passedCount}/${results.length} passed, ${failedCount} failed`);
  process.exit(failedCount === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
