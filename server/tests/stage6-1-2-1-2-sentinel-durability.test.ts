/**
 * AVELON — Stage 6.1.2.1.2 Verification Suite
 * Durable Sentinel Write Failure Remediation & Authentication Fail-Closed Integrity
 *
 * Scenarios:
 *  A. Mandatory sentinel persistence + real chmod 0o555 read-only dir check (when non-root)
 *     - Auth routes return controlled 503 with zero absolute path/secret leakage
 *     - Public /api/catalogue stays 200; /api/health & /api/ready return 503
 *  B. All 5 I/O fault-injection hooks (temp write, file fsync, rename, dir fsync, post-write verify)
 *  C. All 8 canonical lifecycle states + readiness + admin diagnostics recoveryHint
 *  D. Corrupt/empty/truncated/mismatched sentinel never overwritten; stale .tmp cleanup (>60s)
 *  E. Valid unchanged sentinel not rewritten unnecessarily (skipIfValidUnchanged)
 *  F. Real 2-subprocess concurrent sentinel initialization contention
 *  G. Backup/recovery: RECOVERY_IN_PROGRESS blocking, security-rollback prevention, restore failure
 *  H. Catalogue preservation (31/31/157) + test fault hooks blocked in production mode
 */

import assert from 'assert/strict';
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import { setFirebaseTokenVerifierForTest } from '../middleware/auth.js';
import { errorHandler } from '../middleware/errorHandler.js';
import {
  CURRENT_JOURNAL_SCHEMA_VERSION,
  PersistenceUnavailableError,
  cleanupStaleTempFilesSafe,
  getAdminPersistenceDiagnostics,
  getJournalLifecycleState,
  getJournalSentinelLockPath,
  getJournalSentinelPath,
  markJournalInitFailed,
  readPersistedStateSnapshotStrict,
  resetJournalLifecycleStateForTest,
  resetPersistenceMetricsForTest,
  runPersistenceReadinessCheck,
  savePersistedStateSync,
  setJournalOperationInProgress,
  setPersistenceIoFaultHooksForTest,
  writeJournalSentinelAtomic,
  type PersistedStateSnapshot,
} from '../repositories/persistence.js';
import {
  applySnapshot,
  assertLocalJournalReadyForAuth,
  clearPendingMutationsForTest,
  initializePersistence,
  resolveAuthoritativeSession,
  resolveAuthoritativeUserByEmail,
  resolveAuthoritativeUserRecord,
} from '../repositories/store.js';
import { apiRouter } from '../routes/index.js';
import { createBackupBundle, restoreBackupBundle } from '../scripts/backup-restore.js';
import { getActiveCatalogue } from '../repositories/catalogueRepo.js';

function emptySnapshot(): PersistedStateSnapshot {
  return {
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
      docVersion: 1,
    },
    deletionTombstones: [],
    accountRestrictions: [],
    passwordResetTokens: [],
  };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function resetInMemoryStores(): void {
  applySnapshot(emptySnapshot());
  clearPendingMutationsForTest();
  resetPersistenceMetricsForTest();
}

function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  app.use(errorHandler);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function httpReq(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; text: string; json: Record<string, unknown>; setCookie: string[] }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  const setCookie =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, text, json, setCookie };
}

function assertNoSensitiveLeak(text: string, absolutePath: string): void {
  assert.ok(!text.includes(absolutePath), `Response leaked absolute path: ${text}`);
  assert.ok(!text.includes(path.dirname(absolutePath)), `Response leaked dir path: ${text}`);
  assert.ok(!/Bearer\s+[A-Za-z0-9._-]{10,}/i.test(text), 'Response leaked bearer token');
  assert.ok(!/at\s+\S+\.(ts|js):\d+/i.test(text), 'Response leaked stack trace');
}

function createFakeFirebaseJwt(sub: string): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub, uid: sub, email: `${sub}@example.test` })).toString(
    'base64url'
  );
  return `${h}.${p}.sig`;
}

function runSubprocessSentinelWrite(stateFile: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const codeSnippet = `
    import { writeJournalSentinelAtomic, readPersistedStateSnapshotStrict } from './server/repositories/persistence.js';
    const file = process.env.AVELON_STATE_PATH;
    const snap = readPersistedStateSnapshotStrict();
    if (!snap.exists) {
      throw new Error('Expected journal to exist');
    }
    const sentinel = writeJournalSentinelAtomic(file, { skipIfValidUnchanged: true });
    console.log('SUB_OK=' + JSON.stringify({ journalFileName: sentinel.journalFileName, schemaVersion: sentinel.schemaVersion }));
  `;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '-e', codeSnippet], {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PERSISTENCE_BACKEND: 'local_journal',
        AVELON_STATE_PATH: stateFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function run(): Promise<void> {
  process.env.NODE_ENV = 'test';
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.AVELON_ALLOW_TEST_FAULTS = '1';

  const originalStatePath = process.env.AVELON_STATE_PATH;
  const { server, baseUrl } = await startTestServer();
  let passed = 0;
  let failed = 0;

  async function testCase(name: string, fn: () => Promise<void> | void): Promise<void> {
    setPersistenceIoFaultHooksForTest(null);
    setFirebaseTokenVerifierForTest(null);
    resetJournalLifecycleStateForTest();
    resetInMemoryStores();
    try {
      await fn();
      passed += 1;
      console.log(`PASS: ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL: ${name}`);
      console.error(err);
    } finally {
      setPersistenceIoFaultHooksForTest(null);
      setFirebaseTokenVerifierForTest(null);
    }
  }

  try {
    // --- Scenario A: Mandatory sentinel persistence + real chmod 0o555 ---
    await testCase('A. Mandatory sentinel persistence fails closed (auth 503, catalogue 200, real chmod 0o555 when non-root)', async () => {
      const dir = makeTempDir('avelon-s61212-a-');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      const sentinelFile = getJournalSentinelPath(stateFile);
      process.env.AVELON_STATE_PATH = stateFile;

      await initializePersistence();
      const reg = await httpReq(baseUrl, 'POST', '/api/auth/register', {
        fullName: 'Sentinel User',
        email: 'sentinel-a@example.test',
        phone: '9876501111',
        password: 'StrongPassword#2026',
        consentAccepted: true,
      });
      assert.equal(reg.status, 201, `Register failed: ${reg.text}`);
      const token = String(reg.json.token || '');
      const cookieHeader = reg.setCookie.map((c) => c.split(';')[0]).join('; ');
      assert.ok(token.length > 10);
      assert.ok(fs.existsSync(stateFile));
      assert.ok(fs.existsSync(sentinelFile));

      // Remove sentinel to simulate a valid journal missing its durable sentinel
      fs.unlinkSync(sentinelFile);
      resetJournalLifecycleStateForTest(stateFile);
      assert.equal(getJournalLifecycleState(stateFile).state, 'INITIALIZATION_IN_PROGRESS');

      const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
      let restoredPerms = false;
      try {
        if (!isRoot) {
          fs.chmodSync(dir, 0o555);
          console.log('NOTE: Real chmod 0o555 read-only directory test EXECUTED (non-root uid).');
        } else {
          console.log('NOTE: Running as root — using fault hook for read-only sentinel simulation.');
          setPersistenceIoFaultHooksForTest({
            onBeforeTempWrite: (target) => {
              if (target.endsWith('.initialized')) {
                throw new Error(`EACCES: permission denied, open '${target}'`);
              }
            },
          });
        }

        // Strict read MUST throw and transition to SENTINEL_WRITE_FAILED
        assert.throws(() => readPersistedStateSnapshotStrict(), PersistenceUnavailableError);
        assert.equal(getJournalLifecycleState(stateFile).state, 'SENTINEL_WRITE_FAILED');
        assert.equal(fs.existsSync(sentinelFile), false);

        // Auth guard must fail closed
        assert.equal(assertLocalJournalReadyForAuth().ok, false);
        assert.equal((await resolveAuthoritativeUserRecord('any')).ok, false);
        assert.equal((await resolveAuthoritativeUserByEmail('sentinel-a@example.test')).ok, false);
        assert.equal(
          (await resolveAuthoritativeSession(crypto.createHash('sha256').update(token).digest('hex'))).ok,
          false
        );

        // Configure Firebase token verifier to prove Firebase path also fails closed
        setFirebaseTokenVerifierForTest(async () => ({
          uid: 'fb-user-sentinel',
          name: 'FB Sentinel User',
          email: 'fb-sentinel@example.test',
          emailVerified: true,
          authTimeSec: Math.floor(Date.now() / 1000),
        }));

        const checks = [
          await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Authorization: `Bearer ${token}` }),
          await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, { Cookie: cookieHeader }),
          await httpReq(baseUrl, 'GET', '/api/auth/me', undefined, {
            Authorization: `Bearer ${createFakeFirebaseJwt('fb-user-sentinel')}`,
          }),
          await httpReq(baseUrl, 'POST', '/api/auth/login', {
            email: 'sentinel-a@example.test',
            password: 'StrongPassword#2026',
          }),
          await httpReq(baseUrl, 'POST', '/api/auth/register', {
            fullName: 'Blocked User',
            email: 'blocked-a@example.test',
            phone: '9876502222',
            password: 'StrongPassword#2026',
            consentAccepted: true,
          }),
          await httpReq(baseUrl, 'POST', '/api/auth/forgot-password', {
            email: 'sentinel-a@example.test',
          }),
          await httpReq(baseUrl, 'POST', '/api/auth/reset-password', {
            token: 'dummy-reset-token-123456',
            newPassword: 'StrongPassword#2027',
          }),
        ];
        for (const r of checks) {
          assert.equal(r.status, 503, `Expected 503, got ${r.status}: ${r.text}`);
          assertNoSensitiveLeak(r.text, stateFile);
        }

        // Public catalogue remains unaffected
        const catRes = await httpReq(baseUrl, 'GET', '/api/catalogue');
        assert.equal(catRes.status, 200);

        // Health (liveness alive:true, status 503) & Readiness (ready:false, sentinelVerified:false, 503)
        const health = await httpReq(baseUrl, 'GET', '/api/health');
        assert.equal(health.status, 503);
        assert.equal(health.json.alive, true);
        assert.equal(health.json.ok, false);

        const ready = await httpReq(baseUrl, 'GET', '/api/ready');
        assert.equal(ready.status, 503);
        assert.equal(ready.json.ready, false);
        const rChecks = ready.json.checks as Record<string, unknown>;
        assert.equal(rChecks.journalState, 'SENTINEL_WRITE_FAILED');
        assert.equal(rChecks.sentinelVerified, false);
        assertNoSensitiveLeak(ready.text, stateFile);

        // Admin diagnostics include safe recoveryHint with zero absolute path leakage
        const diag = await getAdminPersistenceDiagnostics();
        assert.equal(diag.journalState, 'SENTINEL_WRITE_FAILED');
        assert.equal(diag.sentinelVerified, false);
        assert.ok(typeof diag.recoveryHint === 'string' && diag.recoveryHint.length > 10);
        assertNoSensitiveLeak(JSON.stringify(diag), stateFile);
      } finally {
        if (!isRoot) {
          fs.chmodSync(dir, 0o700);
          restoredPerms = true;
        }
        setPersistenceIoFaultHooksForTest(null);
      }

      // Restore permissions -> retry succeeds & writes verified sentinel
      if (restoredPerms || isRoot) {
        resetJournalLifecycleStateForTest(stateFile);
        const recovered = readPersistedStateSnapshotStrict();
        assert.equal(recovered.exists, true);
        assert.equal(recovered.state, 'INITIALIZED');
        assert.ok(fs.existsSync(sentinelFile));
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // --- Scenario B: All 5 fault-injection hook failure modes ---
    await testCase('B. All 5 sentinel I/O fault hooks fail closed, leave no temp files, and redact errors', async () => {
      const hookNames = [
        'onBeforeTempWrite',
        'onBeforeFileFsync',
        'onBeforeRename',
        'onBeforeDirFsync',
        'onAfterSentinelRenameBeforeVerify',
      ] as const;

      for (const hookName of hookNames) {
        const dir = makeTempDir(`avelon-s61212-b-${hookName}-`);
        const stateFile = path.join(dir, 'avelon-state-v1.json');
        const sentinelFile = getJournalSentinelPath(stateFile);
        process.env.AVELON_STATE_PATH = stateFile;
        resetJournalLifecycleStateForTest();
        resetInMemoryStores();

        savePersistedStateSync(emptySnapshot());
        fs.unlinkSync(sentinelFile);
        resetJournalLifecycleStateForTest(stateFile);

        const injectedErr = () => {
          throw new Error(`Simulated ${hookName} EIO at ${sentinelFile} Bearer secretToken12345`);
        };
        setPersistenceIoFaultHooksForTest({ [hookName]: injectedErr });

        assert.throws(() => readPersistedStateSnapshotStrict(), PersistenceUnavailableError);
        const life = getJournalLifecycleState(stateFile);
        assert.equal(life.state, 'SENTINEL_WRITE_FAILED', `Expected SENTINEL_WRITE_FAILED for ${hookName}`);
        assert.ok(!String(life.reason || '').includes(dir), `Error leaked dir path for ${hookName}`);
        assert.ok(!String(life.reason || '').includes('secretToken12345'), `Error leaked token for ${hookName}`);

        const leftoverTemps = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
        assert.equal(leftoverTemps.length, 0, `Temp file leaked for ${hookName}: ${leftoverTemps.join(',')}`);
        setPersistenceIoFaultHooksForTest(null);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    // --- Scenario C: Explicit 8-state lifecycle machine coverage ---
    await testCase('C. All 8 canonical JournalLifecycleState values are reachable and correctly classified', async () => {
      const dir = makeTempDir('avelon-s61212-c-');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      const sentinelFile = getJournalSentinelPath(stateFile);
      process.env.AVELON_STATE_PATH = stateFile;

      // 1. NEVER_INITIALIZED
      assert.equal(getJournalLifecycleState(stateFile).state, 'NEVER_INITIALIZED');

      // 2. INITIALIZATION_IN_PROGRESS
      setJournalOperationInProgress(stateFile, 'INITIALIZATION_IN_PROGRESS');
      assert.equal(getJournalLifecycleState(stateFile).state, 'INITIALIZATION_IN_PROGRESS');
      setJournalOperationInProgress(stateFile, null);

      // 3. INITIALIZED
      savePersistedStateSync(emptySnapshot());
      assert.equal(getJournalLifecycleState(stateFile).state, 'INITIALIZED');

      // 4. RECOVERY_IN_PROGRESS
      setJournalOperationInProgress(stateFile, 'RECOVERY_IN_PROGRESS');
      assert.equal(getJournalLifecycleState(stateFile).state, 'RECOVERY_IN_PROGRESS');
      assert.throws(() => readPersistedStateSnapshotStrict(), PersistenceUnavailableError);
      setJournalOperationInProgress(stateFile, null);

      // 5. SENTINEL_WRITE_FAILED
      fs.unlinkSync(sentinelFile);
      resetJournalLifecycleStateForTest(stateFile);
      setPersistenceIoFaultHooksForTest({
        onBeforeTempWrite: () => {
          throw new Error('ENOSPC');
        },
      });
      assert.throws(() => readPersistedStateSnapshotStrict(), PersistenceUnavailableError);
      assert.equal(getJournalLifecycleState(stateFile).state, 'SENTINEL_WRITE_FAILED');
      setPersistenceIoFaultHooksForTest(null);

      // 6. JOURNAL_MISSING_AFTER_INITIALIZATION
      resetJournalLifecycleStateForTest(stateFile);
      writeJournalSentinelAtomic(stateFile);
      fs.unlinkSync(stateFile);
      assert.equal(getJournalLifecycleState(stateFile).state, 'JOURNAL_MISSING_AFTER_INITIALIZATION');

      // 7. INITIALIZATION_FAILED
      fs.unlinkSync(sentinelFile);
      resetJournalLifecycleStateForTest(stateFile);
      markJournalInitFailed('boot failure', stateFile);
      assert.equal(getJournalLifecycleState(stateFile).state, 'INITIALIZATION_FAILED');

      // 8. JOURNAL_CORRUPT
      resetJournalLifecycleStateForTest(stateFile);
      fs.writeFileSync(stateFile, '{not-json', { mode: 0o600 });
      assert.equal(getJournalLifecycleState(stateFile).state, 'JOURNAL_CORRUPT');

      fs.rmSync(dir, { recursive: true, force: true });
    });

    // --- Scenario D: Invalid sentinel preservation + stale temp cleanup ---
    await testCase('D. Corrupt/empty/truncated/mismatched sentinel never overwritten; stale .tmp cleaned', async () => {
      const dir = makeTempDir('avelon-s61212-d-');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      const sentinelFile = getJournalSentinelPath(stateFile);
      process.env.AVELON_STATE_PATH = stateFile;

      savePersistedStateSync(emptySnapshot());
      const invalidSentinels = [
        '',
        '{truncated',
        JSON.stringify({ schemaVersion: 99, journalSchemaVersion: 2, initializedAtIso: new Date().toISOString(), lastJournalSavedAtIso: new Date().toISOString(), journalFileName: path.basename(stateFile) }),
        JSON.stringify({ schemaVersion: 1, journalSchemaVersion: 2, initializedAtIso: new Date().toISOString(), lastJournalSavedAtIso: new Date().toISOString(), journalFileName: 'wrong-file.json' }),
        JSON.stringify({ schemaVersion: 1, journalSchemaVersion: 2, initializedAtIso: new Date().toISOString(), lastJournalSavedAtIso: new Date().toISOString(), journalFileName: path.basename(stateFile), integritySha256: '0'.repeat(64) }),
      ];

      for (const payload of invalidSentinels) {
        fs.writeFileSync(sentinelFile, payload, { mode: 0o600 });
        resetJournalLifecycleStateForTest(stateFile);
        assert.throws(() => readPersistedStateSnapshotStrict(), PersistenceUnavailableError);
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), payload, 'Invalid sentinel must not be overwritten');
        assert.throws(() => writeJournalSentinelAtomic(stateFile), PersistenceUnavailableError);
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), payload, 'Invalid sentinel must remain preserved');
      }

      // Stale .tmp cleanup (>60s old removed, fresh preserved)
      const staleTmp = `${sentinelFile}.9999.1000.deadbeef.tmp`;
      const freshTmp = `${sentinelFile}.9999.${Date.now()}.cafebabe.tmp`;
      fs.writeFileSync(staleTmp, 'stale', { mode: 0o600 });
      fs.writeFileSync(freshTmp, 'fresh', { mode: 0o600 });
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(staleTmp, oldTime, oldTime);

      const removed = cleanupStaleTempFilesSafe(sentinelFile);
      assert.equal(removed, 1);
      assert.equal(fs.existsSync(staleTmp), false);
      assert.equal(fs.existsSync(freshTmp), true);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // --- Scenario E: Valid unchanged sentinel not rewritten unnecessarily ---
    await testCase('E. Valid unchanged sentinel is not rewritten when skipIfValidUnchanged=true', async () => {
      const dir = makeTempDir('avelon-s61212-e-');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      const sentinelFile = getJournalSentinelPath(stateFile);
      process.env.AVELON_STATE_PATH = stateFile;

      savePersistedStateSync(emptySnapshot());
      const beforeContent = fs.readFileSync(sentinelFile, 'utf8');
      const beforeParsed = JSON.parse(beforeContent) as { integritySha256: string; lastJournalSavedAtIso: string };
      const beforeStat = fs.statSync(sentinelFile);

      await new Promise((r) => setTimeout(r, 25));
      const res = writeJournalSentinelAtomic(stateFile, {
        journalSchemaVersion: CURRENT_JOURNAL_SCHEMA_VERSION,
        integritySha256: beforeParsed.integritySha256,
        skipIfValidUnchanged: true,
      });
      const afterStat = fs.statSync(sentinelFile);
      assert.equal(res.lastJournalSavedAtIso, beforeParsed.lastJournalSavedAtIso);
      assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // --- Scenario F: Real 2-subprocess concurrent sentinel writes ---
    await testCase('F. Two concurrent subprocesses safely synchronize sentinel writes with exclusive lock', async () => {
      const dir = makeTempDir('avelon-s61212-f-');
      const stateFile = path.join(dir, 'avelon-state-v1.json');
      const sentinelFile = getJournalSentinelPath(stateFile);
      const lockFile = getJournalSentinelLockPath(stateFile);
      process.env.AVELON_STATE_PATH = stateFile;

      savePersistedStateSync(emptySnapshot());
      fs.unlinkSync(sentinelFile);

      const [r1, r2] = await Promise.all([
        runSubprocessSentinelWrite(stateFile),
        runSubprocessSentinelWrite(stateFile),
      ]);
      assert.equal(r1.code, 0, `Subprocess 1 failed: ${r1.stderr}`);
      assert.equal(r2.code, 0, `Subprocess 2 failed: ${r2.stderr}`);
      assert.ok(r1.stdout.includes('SUB_OK='));
      assert.ok(r2.stdout.includes('SUB_OK='));
      assert.ok(fs.existsSync(sentinelFile));
      assert.equal(fs.existsSync(lockFile), false, 'Sentinel lockfile must be released');
      assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // --- Scenario G: Backup/recovery security rollback guard & sentinel enforcement ---
    await testCase('G. Backup restore blocks security rollbacks by default and fails if sentinel write fails', async () => {
      const srcDir = makeTempDir('avelon-s61212-g-src-');
      const bakDir = makeTempDir('avelon-s61212-g-bak-');
      const stateFile = path.join(srcDir, 'avelon-state-v1.json');
      process.env.AVELON_STATE_PATH = stateFile;

      // Older backup snapshot: version 1, active session, active user
      const oldSnap = emptySnapshot();
      const nowIso = new Date().toISOString();
      oldSnap.users.push({
        id: 'USR-RB1',
        fullName: 'Rollback Test',
        email: 'rb@example.test',
        phoneMasked: '+91••••••9999',
        role: 'customer',
        status: 'active',
        passwordHash: 'hash',
        mpinHash: null,
        failedPasswordAttempts: 0,
        failedMpinAttempts: 0,
        lockoutCount: 0,
        lockedUntil: 0,
        consent: {
          policyVersion: 'v1',
          purposes: ['service_delivery'],
          acceptedAt: nowIso,
          deletionState: 'none',
        },
        createdAt: nowIso,
        authSecurityVersion: 1,
      });
      oldSnap.sessions.push({
        id: 'SES-RB1',
        tokenHash: 'tokhash-rb1',
        userId: 'USR-RB1',
        deviceLabel: 'Test Device',
        regionLabel: 'IN',
        createdAt: nowIso,
        lastActiveAt: nowIso,
        createdAtMs: Date.now(),
        revoked: false,
        securityVersion: 1,
      });
      savePersistedStateSync(oldSnap);
      createBackupBundle(srcDir, bakDir);

      // Advance live state: bump authSecurityVersion -> 3, revoke session, mark deletion_requested
      const newerSnap = structuredClone(oldSnap);
      newerSnap.users[0].authSecurityVersion = 3;
      newerSnap.users[0].status = 'deletion_requested';
      newerSnap.sessions[0].revoked = true;
      newerSnap.accountRestrictions = [
        {
          uid: 'USR-RB1',
          status: 'deletion_requested',
          requestedAtIso: nowIso,
          lifecycleState: 'deletion_requested',
          retentionDays: 30,
          reason: 'user_request',
        },
      ];
      savePersistedStateSync(newerSnap);

      // Default restore MUST refuse silent security rollback
      assert.throws(() => restoreBackupBundle(bakDir, srcDir), /Security rollback blocked/);

      // Fault-injected sentinel write failure during explicitly allowed restore MUST fail closed
      setPersistenceIoFaultHooksForTest({
        onBeforeRename: (target) => {
          if (target.endsWith('.initialized')) throw new Error('Simulated rename failure');
        },
      });
      assert.throws(
        () => restoreBackupBundle(bakDir, srcDir, { allowSecurityRollback: true }),
        PersistenceUnavailableError
      );
      setPersistenceIoFaultHooksForTest(null);

      // Explicit override with healthy storage succeeds and writes verified sentinel
      restoreBackupBundle(bakDir, srcDir, { allowSecurityRollback: true });
      const sentinel = JSON.parse(fs.readFileSync(getJournalSentinelPath(stateFile), 'utf8'));
      assert.ok(sentinel.restoredFromBackupAtIso);
      assert.equal(getJournalLifecycleState(stateFile).state, 'INITIALIZED');

      fs.rmSync(srcDir, { recursive: true, force: true });
      fs.rmSync(bakDir, { recursive: true, force: true });
    });

    // --- Scenario H: Catalogue preservation (31/31/157) & fault hooks disabled in prod ---
    await testCase('H. Catalogue preserves 31/31/157 and fault hooks throw when NODE_ENV=production', async () => {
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

      const prevEnv = process.env.NODE_ENV;
      const prevAllow = process.env.AVELON_ALLOW_TEST_FAULTS;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.AVELON_ALLOW_TEST_FAULTS;
        assert.throws(
          () => setPersistenceIoFaultHooksForTest({ onBeforeTempWrite: () => undefined }),
          /disabled outside test environments/
        );
      } finally {
        process.env.NODE_ENV = prevEnv;
        process.env.AVELON_ALLOW_TEST_FAULTS = prevAllow;
      }
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (originalStatePath === undefined) {
      delete process.env.AVELON_STATE_PATH;
    } else {
      process.env.AVELON_STATE_PATH = originalStatePath;
    }
    resetJournalLifecycleStateForTest();
  }

  console.log(`\nStage 6.1.2.1.2 Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
