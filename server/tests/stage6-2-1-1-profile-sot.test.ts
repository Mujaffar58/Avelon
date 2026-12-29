/**
 * Stage 6.2.1.1 — Profile Source-of-Truth, Account Isolation & Regression Validation
 *
 * Verifies:
 * 1. Backend GET/PATCH /api/auth/profile is the single authoritative source of truth.
 * 2. Conflicting direct client-side Firestore profile writes are retired while unrelated
 *    Firestore sync functions remain intact.
 * 3. Presentation/preferences (avatarUrl, twoFactorPreview) are separated from backend fields.
 * 4. Avatar URL validation blocks unsafe schemes/SVG/oversized payloads.
 * 5. localStorage display cache never stores raw phone numbers and recovers from corruption.
 * 6. Async hydration sequence/account-ID guards prevent stale responses & cross-account leaks.
 * 7. Multi-instance journal freshness, Firebase-only profile updates, protected-field rejection,
 *    503 rollback on write failure, global revocation, and clean audit logs.
 * 8. Catalogue integrity (31 categories / 31 services / 157 options).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, error: msg });
    console.error(`  FAIL  ${name}: ${msg}`);
  }
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  options: {
    body?: unknown;
    token?: string;
    headers?: Record<string, string>;
  } = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage6211-'));
  const statePath = path.join(tmpDir, 'avelon-state-v1.json');

  process.env.NODE_ENV = 'test';
  process.env.AVELON_TEST_MODE = '1';
  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

  const {
    buildOfflineCachedProfile,
    buildProfileDisplayCache,
    clearAccountProfileStorage,
    getPrefsStorageKey,
    getProfileCacheStorageKey,
    LEGACY_PROFILE_STORAGE_KEY,
    mergeAuthoritativeProfile,
    parsePreferencesCache,
    parseProfileDisplayCache,
    sanitizeMaskedPhone,
    shouldApplyHydrationResponse,
    validateAvatarUrl,
  } = await import('../../src/utils/profileState.js');
  const {
    auditLogStore,
    flushOperationalStateAsync,
    initializePersistence,
    reloadOperationalStateFromPersistence,
    usersStore,
  } = await import('../repositories/store.js');
  const { getActiveCatalogue } = await import('../repositories/catalogueRepo.js');
  const { setFirebaseTokenVerifierForTest } = await import('../middleware/auth.js');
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
    // 1. Pure helper contract: authoritative merge & avatar/preferences separation
    await runTest('1. Authoritative merge overrides stale cache including empty strings', () => {
      const serverUser = {
        fullName: 'Server Verified Name',
        email: 'verified@avelon.test',
        phoneMasked: '',
        city: '',
        state: '',
        language: 'hi' as const,
        consent: {
          acceptedAt: '2026-12-01T00:00:00.000Z',
          policyVersion: 'v1',
          purposes: ['service_delivery'],
        },
      };
      const prefs = {
        avatarUrl: 'https://lh3.googleusercontent.com/a/avatar123',
        twoFactorPreview: true,
      };
      const merged = mergeAuthoritativeProfile(
        serverUser,
        prefs,
        'https://example.org/fallback.jpg'
      );
      assert.equal(merged.profile.fullName, 'Server Verified Name');
      assert.equal(merged.profile.email, 'verified@avelon.test');
      assert.equal(merged.profile.phone, '');
      assert.equal(merged.profile.city, '');
      assert.equal(merged.profile.state, '');
      assert.equal(merged.language, 'hi');
      assert.equal(merged.profile.avatarUrl, 'https://lh3.googleusercontent.com/a/avatar123');
      assert.equal(merged.profile.twoFactorPreview, true);
    });

    // 2. Avatar URL validation & security checks
    await runTest('2. Avatar URL validator blocks unsafe schemes, SVG, malformed, oversized', () => {
      assert.equal(validateAvatarUrl(''), '');
      assert.equal(validateAvatarUrl('javascript:alert(1)'), '');
      assert.equal(validateAvatarUrl('vbscript:msgbox(1)'), '');
      assert.equal(validateAvatarUrl('http://insecure.example/pic.jpg'), '');
      assert.equal(validateAvatarUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), '');
      assert.equal(validateAvatarUrl('data:text/html;base64,PGgxPkhpPC9oMT4='), '');
      assert.equal(validateAvatarUrl('https://ok.example/a b.png'), '');
      assert.equal(validateAvatarUrl(`https://ok.example/${'a'.repeat(1030)}`), '');
      assert.equal(
        validateAvatarUrl(`data:image/jpeg;base64,${'A'.repeat(200_050)}`),
        ''
      );

      const goodHttps = 'https://lh3.googleusercontent.com/a/safe-photo=s96-c';
      const goodDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
      assert.equal(validateAvatarUrl(goodHttps), goodHttps);
      assert.equal(validateAvatarUrl(goodDataUrl), goodDataUrl);
      assert.equal(
        validateAvatarUrl('data:image/png;base64,iVBORw0KGgo='),
        'data:image/png;base64,iVBORw0KGgo='
      );
      assert.equal(
        validateAvatarUrl('data:image/webp;base64,UklGRh4AAABXRUJQ'),
        'data:image/webp;base64,UklGRh4AAABXRUJQ'
      );
    });

    // 3. localStorage cache safety, phone masking, corrupt JSON recovery, cleanup
    await runTest('3. Display cache masks phones, recovers from corrupt JSON, clears cleanly', () => {
      assert.equal(sanitizeMaskedPhone('9876543210'), '+91 •••••• 3210');
      assert.equal(sanitizeMaskedPhone('+91 •••••• 3210'), '+91 •••••• 3210');
      assert.equal(sanitizeMaskedPhone(''), '');

      const built = buildProfileDisplayCache({
        fullName: 'Asha Patel',
        email: 'asha@avelon.test',
        phoneMasked: '9876543210',
        city: 'Surat',
        state: 'Gujarat',
        language: 'en',
      });
      assert.equal(built.phoneMasked, '+91 •••••• 3210');
      assert.ok(!JSON.stringify(built).includes('9876543210'));

      assert.deepEqual(parsePreferencesCache('{corrupt json'), {
        avatarUrl: '',
        twoFactorPreview: false,
      });
      assert.deepEqual(parsePreferencesCache('{"avatarUrl":"javascript:x","twoFactorPreview":1}'), {
        avatarUrl: '',
        twoFactorPreview: true,
      });
      assert.equal(parseProfileDisplayCache('{not valid'), null);
      assert.equal(parseProfileDisplayCache('[]'), null);
      const parsedFromRawPhone = parseProfileDisplayCache(
        JSON.stringify({
          fullName: 'Test User',
          email: 't@avelon.test',
          phoneMasked: '9988776655',
          city: 'Pune',
          state: 'MH',
          language: 'hi',
          cachedAtIso: '2026-12-29T00:00:00.000Z',
        })
      );
      assert.equal(parsedFromRawPhone?.phoneMasked, '+91 •••••• 6655');

      const offlineWithCache = buildOfflineCachedProfile(
        parsedFromRawPhone,
        { avatarUrl: '', twoFactorPreview: false },
        { fullName: 'Fallback', email: 'f@avelon.test' }
      );
      assert.equal(offlineWithCache.fromCache, true);
      assert.equal(offlineWithCache.profile.fullName, 'Test User');
      assert.equal(offlineWithCache.profile.phone, '+91 •••••• 6655');

      const offlineNoCache = buildOfflineCachedProfile(
        null,
        { avatarUrl: '', twoFactorPreview: false },
        { fullName: 'Google User', email: 'g@avelon.test' }
      );
      assert.equal(offlineNoCache.fromCache, false);
      assert.equal(offlineNoCache.profile.phone, '');

      const removed: string[] = [];
      clearAccountProfileStorage({ removeItem: (k) => removed.push(k) }, 'acct_123');
      assert.ok(removed.includes(LEGACY_PROFILE_STORAGE_KEY));
      assert.ok(removed.includes(`${LEGACY_PROFILE_STORAGE_KEY}_acct_123`));
      assert.ok(removed.includes(getProfileCacheStorageKey('acct_123')));
      assert.ok(removed.includes(getPrefsStorageKey('acct_123')));
    });

    // 4. Async race-condition & account-switch isolation guard
    await runTest('4. Hydration sequence guard blocks stale responses & cross-account leaks', () => {
      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: 3,
          latestSeq: 3,
          requestAccountId: 'cust_B',
          currentAccountId: 'cust_B',
        }),
        true
      );
      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: 1,
          latestSeq: 2,
          requestAccountId: 'cust_A',
          currentAccountId: 'cust_A',
        }),
        false
      );
      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: 2,
          latestSeq: 2,
          requestAccountId: 'cust_A',
          currentAccountId: 'cust_B',
        }),
        false
      );
      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: 2,
          latestSeq: 2,
          requestAccountId: 'cust_A',
          currentAccountId: '',
        }),
        false
      );
    });

    // 5. Static source audit: conflicting Firestore profile writes retired, unrelated sync preserved
    await runTest('5. Conflicting client Firestore profile writes retired; unrelated sync intact', () => {
      const firestoreSync = readRepoFile('src/services/firestoreSync.ts');
      const appTsx = readRepoFile('src/App.tsx');
      const googleCard = readRepoFile('src/components/GoogleCloudSyncCard.tsx');
      const profileView = readRepoFile('src/components/ProfileView.tsx');

      assert.ok(!appTsx.includes('syncUserProfileToFirestore'));
      assert.ok(!appTsx.includes('ensureAndLoadUserProfile'));
      assert.ok(!googleCard.includes('syncUserProfileToFirestore'));
      assert.ok(!profileView.includes('syncUserProfileToFirestore'));
      assert.ok(!profileView.includes('updateCustomerProfile'));
      assert.ok(appTsx.includes('hydrateAuthoritativeProfile'));
      assert.ok(appTsx.includes('handleSaveAuthoritativeProfile'));
      assert.ok(appTsx.includes('handleUpdatePreferences'));
      assert.ok(!appTsx.includes('STORAGE_KEYS.profile'));

      const syncFnStart = firestoreSync.indexOf('export async function syncUserProfileToFirestore');
      const syncFnEnd = firestoreSync.indexOf('export async function syncVaultDocToFirestore');
      assert.ok(syncFnStart > -1 && syncFnEnd > syncFnStart);
      const syncFnBody = firestoreSync.slice(syncFnStart, syncFnEnd);
      assert.ok(!syncFnBody.includes('setDoc('));
      assert.ok(!syncFnBody.includes('updateDoc('));

      const ensureStart = firestoreSync.indexOf('export async function ensureAndLoadUserProfile');
      const ensureBody = firestoreSync.slice(ensureStart, syncFnStart);
      assert.ok(!ensureBody.includes('setDoc('));
      assert.ok(!ensureBody.includes('updateDoc('));
      assert.ok(!ensureBody.includes('fullName:'));
      assert.ok(!ensureBody.includes('phoneMasked:'));
      assert.ok(!ensureBody.includes('city:'));

      assert.ok(firestoreSync.includes('export async function syncVaultDocToFirestore'));
      assert.ok(firestoreSync.includes('export async function loadVaultDocsFromFirestore'));
      assert.ok(firestoreSync.includes('export async function syncApplicationToFirestore'));
      assert.ok(firestoreSync.includes('export async function loadCloudSecurityState'));
    });

    // Register Customer A and Customer B
    const regA = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        fullName: 'Riya Sharma',
        email: 'riya.sot@avelon.test',
        phone: '9876543210',
        password: 'StrongPassword!99',
        consentAccepted: true,
      },
    });
    assert.equal(regA.status, 201);
    const tokenA = String(regA.json.token);
    const userAId = String((regA.json.user as Record<string, unknown>).id);

    const regB = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        fullName: 'Karan Mehta',
        email: 'karan.sot@avelon.test',
        phone: '9123456789',
        password: 'StrongPassword!88',
        consentAccepted: true,
      },
    });
    assert.equal(regB.status, 201);
    const tokenB = String(regB.json.token);
    const userBId = String((regB.json.user as Record<string, unknown>).id);

    await runTest('6. Login, /auth/me, and /auth/profile match and hide secrets/raw phone', async () => {
      const me = await reqJson(baseUrl, 'GET', '/api/auth/me', { token: tokenA });
      const prof = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenA });
      assert.equal(me.status, 200);
      assert.equal(prof.status, 200);
      assert.deepEqual(prof.json.user, me.json.user);
      const u = prof.json.user as Record<string, unknown>;
      assert.equal(u.phoneMasked, '+91 •••••• 3210');
      assert.equal(u.passwordHash, undefined);
      assert.equal(u.mpinHash, undefined);
      assert.ok(!JSON.stringify(prof.json).includes('9876543210'));
    });

    await runTest('7. Profile update persists & rejects protected/presentation/unknown fields', async () => {
      const patch = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
        token: tokenA,
        body: {
          fullName: 'Riya N. Sharma',
          phone: '9000012345',
          city: 'Ahmedabad',
          state: 'Gujarat',
          language: 'hi',
        },
      });
      assert.equal(patch.status, 200);
      const updated = patch.json.user as Record<string, unknown>;
      assert.equal(updated.fullName, 'Riya N. Sharma');
      assert.equal(updated.phoneMasked, '+91 •••••• 2345');
      assert.equal(updated.city, 'Ahmedabad');
      assert.equal(updated.state, 'Gujarat');
      assert.equal(updated.language, 'hi');

      const forbiddenPayloads: Record<string, unknown>[] = [
        { email: 'hacked@avelon.test' },
        { role: 'admin' },
        { isAdmin: true },
        { status: 'active' },
        { id: userBId },
        { userId: userBId },
        { authSecurityVersion: 99 },
        { passwordHash: 'fake' },
        { consent: { acceptedAt: '2020-01-01T00:00:00.000Z' } },
        { partnerDetails: { verified: true } },
        { avatarUrl: 'https://evil.example/a.png' },
        { twoFactorPreview: true },
        { unknownField: 'nope' },
        { fullName: 'X' },
        { phone: '123' },
        { language: 'fr' },
      ];
      for (const payload of forbiddenPayloads) {
        const bad = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
          token: tokenA,
          body: payload,
        });
        assert.equal(bad.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}`);
      }

      const profileAudits = auditLogStore.filter(
        (e) => e.action === 'profile_updated' && e.actorId === userAId
      );
      assert.ok(profileAudits.length >= 1);
      for (const ev of profileAudits) {
        assert.ok(!JSON.stringify(ev).includes('9000012345'));
        assert.ok(!JSON.stringify(ev).includes('9876543210'));
      }
    });

    await runTest('8. GET/PATCH /api/auth/profile never serves stale in-memory cache across instances', async () => {
      await flushOperationalStateAsync();
      const { getJournalSentinelPath } = await import('../repositories/persistence.js');
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
        schemaVersion?: number;
        integritySha256?: string;
        users?: Record<string, Record<string, unknown>> | Array<Record<string, unknown>>;
        state?: {
          users?: Record<string, Record<string, unknown>> | Array<Record<string, unknown>>;
        };
      };
      const container = raw.state?.users ?? raw.users;
      let target: Record<string, unknown> | undefined;
      if (Array.isArray(container)) {
        target = container.find((u) => u.id === userAId);
      } else if (container && typeof container === 'object') {
        target = container[userAId];
      }
      assert.ok(target, 'Expected userA record in durable local journal');
      target.fullName = 'Riya Cross-Instance Updated';
      target.city = 'Vadodara';
      if (raw.state && raw.integritySha256) {
        const nextHash = crypto
          .createHash('sha256')
          .update(JSON.stringify(raw.state))
          .digest('hex');
        raw.integritySha256 = nextHash;
        const sentinelPath = getJournalSentinelPath(statePath);
        if (fs.existsSync(sentinelPath)) {
          const sent = JSON.parse(fs.readFileSync(sentinelPath, 'utf8')) as Record<string, unknown>;
          sent.integritySha256 = nextHash;
          fs.writeFileSync(sentinelPath, JSON.stringify(sent));
        }
      }
      fs.writeFileSync(statePath, JSON.stringify(raw));

      // Poison local in-memory cache with stale city/name
      const cached = usersStore.get(userAId);
      assert.ok(cached);
      cached.fullName = 'Riya STALE CACHE';
      cached.city = 'OldCity';

      const prof = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenA });
      assert.equal(prof.status, 200);
      assert.equal((prof.json.user as Record<string, unknown>).fullName, 'Riya Cross-Instance Updated');
      assert.equal((prof.json.user as Record<string, unknown>).city, 'Vadodara');

      const patch = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
        token: tokenA,
        body: { state: 'Gujarat' },
      });
      assert.equal(patch.status, 200);
      assert.equal((patch.json.user as Record<string, unknown>).fullName, 'Riya Cross-Instance Updated');
      assert.equal((patch.json.user as Record<string, unknown>).city, 'Vadodara');
    });

    await runTest('9. Cross-customer isolation & Firebase-only user materialization', async () => {
      const profB = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenB });
      assert.equal(profB.status, 200);
      assert.equal((profB.json.user as Record<string, unknown>).id, userBId);
      assert.equal((profB.json.user as Record<string, unknown>).fullName, 'Karan Mehta');
      assert.ok(!JSON.stringify(profB.json).includes('Riya'));

      setFirebaseTokenVerifierForTest(async (tok) => {
        if (tok === 'aaa.bbb.ccc') {
          return {
            uid: 'fb_only_sot_user',
            email: 'fb.sot@avelon.test',
            name: 'Firebase Citizen',
            emailVerified: true,
            authTimeMs: Date.now(),
            iatMs: Date.now(),
          };
        }
        return null;
      });
      try {
        const fbGet = await reqJson(baseUrl, 'GET', '/api/auth/profile', {
          headers: {
            Authorization: 'Bearer aaa.bbb.ccc',
            'X-Avelon-Auth-Type': 'firebase',
          },
        });
        assert.equal(fbGet.status, 200);
        assert.equal((fbGet.json.user as Record<string, unknown>).fullName, 'Firebase Citizen');

        const fbPatch = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
          headers: {
            Authorization: 'Bearer aaa.bbb.ccc',
            'X-Avelon-Auth-Type': 'firebase',
          },
          body: { fullName: 'Firebase Updated Name', city: 'Jaipur', state: 'Rajasthan' },
        });
        assert.equal(fbPatch.status, 200);
        assert.equal((fbPatch.json.user as Record<string, unknown>).fullName, 'Firebase Updated Name');
        assert.equal((fbPatch.json.user as Record<string, unknown>).city, 'Jaipur');

        const fbGetAfter = await reqJson(baseUrl, 'GET', '/api/auth/profile', {
          headers: {
            Authorization: 'Bearer aaa.bbb.ccc',
            'X-Avelon-Auth-Type': 'firebase',
          },
        });
        assert.equal(fbGetAfter.status, 200);
        assert.equal(
          (fbGetAfter.json.user as Record<string, unknown>).fullName,
          'Firebase Updated Name'
        );
      } finally {
        setFirebaseTokenVerifierForTest(null);
      }
    });

    await runTest('10. Persistence write failure returns 503 and rolls back cleanly', async () => {
      await flushOperationalStateAsync();
      const before = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenB });
      assert.equal(before.status, 200);
      const prevName = (before.json.user as Record<string, unknown>).fullName;

      fs.chmodSync(tmpDir, 0o555);
      let failedStatus = 0;
      try {
        const failRes = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
          token: tokenB,
          body: { fullName: 'Should Rollback Name' },
        });
        failedStatus = failRes.status;
      } finally {
        fs.chmodSync(tmpDir, 0o755);
      }
      assert.equal(failedStatus, 503);

      const after = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenB });
      assert.equal(after.status, 200);
      assert.equal((after.json.user as Record<string, unknown>).fullName, prevName);
    });

    await runTest('11. Journal restart durability & deletion global revocation', async () => {
      await flushOperationalStateAsync();
      await reloadOperationalStateFromPersistence();

      const reloaded = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenA });
      assert.equal(reloaded.status, 200);
      assert.equal((reloaded.json.user as Record<string, unknown>).fullName, 'Riya Cross-Instance Updated');
      assert.equal((reloaded.json.user as Record<string, unknown>).city, 'Vadodara');
      assert.equal((reloaded.json.user as Record<string, unknown>).language, 'hi');

      const del = await reqJson(baseUrl, 'POST', '/api/privacy/delete-request', {
        token: tokenA,
        body: { reason: 'Stage 6.2.1.1 revocation test' },
      });
      assert.equal(del.status, 200);

      const afterDelGet = await reqJson(baseUrl, 'GET', '/api/auth/profile', { token: tokenA });
      const afterDelPatch = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
        token: tokenA,
        body: { fullName: 'Blocked After Deletion' },
      });
      assert.equal(afterDelGet.status, 401);
      assert.equal(afterDelPatch.status, 401);
    });

    await runTest('12. Service catalogue integrity preserved (31 / 31 / 157)', () => {
      const cat = getActiveCatalogue();
      const activeCats = cat.categories.filter((c) => c.active !== false);
      const activeServices = cat.services.filter((s) => s.active !== false);
      const activeOptions = activeServices.reduce(
        (sum, s) => sum + (s.options || []).filter((o) => o.active !== false).length,
        0
      );
      assert.equal(activeCats.length, 31);
      assert.equal(activeServices.length, 31);
      assert.equal(activeOptions, 157);
    });
  } finally {
    server.close();
    try {
      fs.chmodSync(tmpDir, 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.2.1.1 Summary: ${passed}/${results.length} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
