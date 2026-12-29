/**
 * Stage 6.2.1.1.1 — Account-Switch Profile Leakage & Auth Identity Consistency Tests
 *
 * Covers scenarios A through H:
 * A. Direct Customer A -> Customer B sign-in clears Customer A's profile immediately.
 * B. Delayed GET response for Customer A arriving after Customer B becomes active is discarded.
 * C. Offline network failure for Customer B shows ONLY Customer B's own confirmed cache
 *    (never Customer A's cache, never Firebase displayName/email).
 * D. Logout during pending profile request prevents restoring Customer A's profile.
 * E. Separate avatars, names, locations, and preferences never cross between accounts.
 * F. Save started under Customer A cannot update Customer B UI or mismatched backend session
 *    (verifies both client shouldApplySaveResponse guard AND live server 409 sessionMismatch).
 * G. Normal login, session restore, Firebase-only login, and profile editing work cleanly.
 * H. Service catalogue integrity remains 31 categories / 31 services / 157 active options.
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage62111-'));
  const statePath = path.join(tmpDir, 'avelon-state-v1.json');

  process.env.NODE_ENV = 'test';
  process.env.AVELON_TEST_MODE = '1';
  process.env.AVELON_STATE_PATH = statePath;
  process.env.PERSISTENCE_BACKEND = 'local_journal';
  process.env.VAULT_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

  const {
    buildOfflineCachedProfile,
    buildProfileDisplayCache,
    getPrefsStorageKey,
    getProfileCacheStorageKey,
    hasIdentityMismatch,
    mergeAuthoritativeProfile,
    parsePreferencesCache,
    shouldApplyHydrationResponse,
    shouldApplySaveResponse,
  } = await import('../../src/utils/profileState.js');
  const { initializePersistence } = await import('../repositories/store.js');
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
    // A. Direct A -> B account switch clears A immediately
    await runTest('A. Direct A -> B switch invalidates A and clears visible profile immediately', () => {
      const appTsx = readRepoFile('src/App.tsx');
      const profileView = readRepoFile('src/components/ProfileView.tsx');

      // Verify handleAuthSuccess invalidates pending requests, clears previous account, sets identity before hydrate
      assert.ok(appTsx.includes('invalidatePendingAccountRequests()'));
      assert.ok(appTsx.includes('clearVisibleCustomerState()'));
      const switchIdx = appTsx.indexOf('const switchingAccounts = Boolean');
      const clearIdx = appTsx.indexOf('if (switchingAccounts) {\n      clearVisibleCustomerState();', switchIdx);
      const establishIdx = appTsx.indexOf('activeAccountIdRef.current = user.id;', clearIdx);
      const hydrateIdx = appTsx.indexOf('void hydrateAuthoritativeProfile({', establishIdx);
      assert.ok(switchIdx > -1 && clearIdx > switchIdx && establishIdx > clearIdx && hydrateIdx > establishIdx);

      // Verify hydrateAuthoritativeProfile clears visible profile when no confirmed seedUser exists
      assert.ok(appTsx.includes('} else {\n        setProfile(EMPTY_PROFILE);\n      }'));

      // Verify Firebase effect detects direct uid_A -> uid_B switch and email mismatch
      assert.ok(appTsx.includes('const fbUidChanged = Boolean(prevFbUid && prevFbUid !== nextFbUid);'));
      assert.ok(appTsx.includes('hasIdentityMismatch(firebaseUser.email, authUser.email)'));

      // Verify ProfileView resets editing/draft/error/notice/revealed state on account switch
      assert.ok(profileView.includes('if (prevAccountKeyRef.current !== viewAccountKey)'));
      assert.ok(profileView.includes('setEditing(false);'));
      assert.ok(profileView.includes('setRevealedIds({});'));
      assert.ok(profileView.includes('setSaveError(\'\');'));
    });

    // B. Delayed GET response for A arriving after B becomes active is discarded
    await runTest('B. Delayed GET response for Customer A after switch to B is discarded', () => {
      let latestSeq = 0;
      let currentGen = 0;
      let activeId = 'cust_A';
      let visibleName = 'Customer A';

      // Start GET for A
      const reqASeq = ++latestSeq;
      const reqAGen = currentGen;
      const reqAAccount = activeId;

      // Switch directly to B
      currentGen += 1;
      activeId = 'cust_B';
      visibleName = '';
      const reqBSeq = ++latestSeq;
      const reqBGen = currentGen;

      // B resolves first
      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: reqBSeq,
          latestSeq,
          requestGeneration: reqBGen,
          currentGeneration: currentGen,
          requestAccountId: 'cust_B',
          currentAccountId: activeId,
          returnedUserId: 'cust_B',
          returnedUserEmail: 'b@avelon.test',
          expectedEmail: 'b@avelon.test',
          requireExactUserId: true,
        }),
        true
      );
      visibleName = 'Customer B';

      // Delayed A response arrives later — MUST be discarded
      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: reqASeq,
          latestSeq,
          requestGeneration: reqAGen,
          currentGeneration: currentGen,
          requestAccountId: reqAAccount,
          currentAccountId: activeId,
          returnedUserId: 'cust_A',
          returnedUserEmail: 'a@avelon.test',
          expectedEmail: 'a@avelon.test',
          requireExactUserId: true,
        }),
        false
      );
      assert.equal(visibleName, 'Customer B');
    });

    // C. Customer B offline failure shows ONLY B's own confirmed cache — never A's or Firebase displayName/email
    await runTest('C. Offline failure uses only B confirmed cache; never A or Firebase displayName/email', () => {
      const cacheB = buildProfileDisplayCache({
        fullName: 'B Confirmed Name',
        email: 'b@avelon.test',
        phoneMasked: '9876500002',
        city: 'Pune',
        state: 'Maharashtra',
        language: 'hi',
      });
      const prefsB = { avatarUrl: 'https://lh3.googleusercontent.com/a/b-avatar', twoFactorPreview: true };

      // Own matching cache -> allowed
      const offlineB = buildOfflineCachedProfile(cacheB, prefsB, {
        expectedEmail: 'b@avelon.test',
      });
      assert.equal(offlineB.fromCache, true);
      assert.equal(offlineB.profile?.fullName, 'B Confirmed Name');
      assert.equal(offlineB.profile?.city, 'Pune');
      assert.equal(offlineB.profile?.phone, '+91 •••••• 0002');
      assert.equal(offlineB.language, 'hi');

      // Mismatched cache (Customer A's cache accidentally keyed or supplied) -> REJECTED
      const wrongCache = buildOfflineCachedProfile(cacheB, prefsB, {
        expectedEmail: 'c@avelon.test',
      });
      assert.equal(wrongCache.fromCache, false);
      assert.equal(wrongCache.profile, null);

      // No cache at all -> null (never synthesizes Firebase displayName or email)
      const noCache = buildOfflineCachedProfile(null, prefsB, {
        expectedEmail: 'newuser@avelon.test',
        googlePhotoUrl: 'https://lh3.googleusercontent.com/a/newuser',
      });
      assert.equal(noCache.fromCache, false);
      assert.equal(noCache.profile, null);

      // Verify App.tsx has no Firebase displayName/email fallback in offline paths
      const appTsx = readRepoFile('src/App.tsx');
      assert.ok(!appTsx.includes('firebaseUser.displayName'));
      assert.ok(!appTsx.includes('fallbackIdentity'));
    });

    // D. Customer A logs out while profile request is pending -> must not restore A
    await runTest('D. Logout while Customer A profile request is pending discards response', () => {
      let latestSeq = 0;
      let currentGen = 0;
      let activeId = 'cust_A';

      const reqASeq = ++latestSeq;
      const reqAGen = currentGen;

      // Logout occurs before response resolves
      latestSeq += 1;
      currentGen += 1;
      activeId = '';

      assert.equal(
        shouldApplyHydrationResponse({
          requestSeq: reqASeq,
          latestSeq,
          requestGeneration: reqAGen,
          currentGeneration: currentGen,
          requestAccountId: 'cust_A',
          currentAccountId: activeId,
          returnedUserId: 'cust_A',
          returnedUserEmail: 'a@avelon.test',
          expectedEmail: 'a@avelon.test',
          requireExactUserId: true,
        }),
        false
      );
    });

    // E. Separate avatars, names, locations, and cached preferences never cross accounts
    await runTest('E. Separate avatars, names, locations, and preferences stay strictly scoped', () => {
      assert.notEqual(getPrefsStorageKey('cust_A'), getPrefsStorageKey('cust_B'));
      assert.notEqual(getProfileCacheStorageKey('cust_A'), getProfileCacheStorageKey('cust_B'));

      const prefsA = parsePreferencesCache({
        avatarUrl: 'https://lh3.googleusercontent.com/a/avatar-a',
        twoFactorPreview: true,
      });
      const prefsB = parsePreferencesCache({
        avatarUrl: 'https://lh3.googleusercontent.com/a/avatar-b',
        twoFactorPreview: false,
      });
      const mergedA = mergeAuthoritativeProfile(
        {
          fullName: 'Alice A',
          email: 'alice@avelon.test',
          phoneMasked: '+91 •••••• 1111',
          city: 'Ahmedabad',
          state: 'Gujarat',
          language: 'en',
          consent: {
            acceptedAt: '2026-12-01T00:00:00.000Z',
            policyVersion: 'v1',
            purposes: ['service_delivery'],
          },
        },
        prefsA
      );
      const mergedB = mergeAuthoritativeProfile(
        {
          fullName: 'Bharat B',
          email: 'bharat@avelon.test',
          phoneMasked: '+91 •••••• 2222',
          city: 'Jaipur',
          state: 'Rajasthan',
          language: 'hi',
          consent: {
            acceptedAt: '2026-12-01T00:00:00.000Z',
            policyVersion: 'v1',
            purposes: ['service_delivery'],
          },
        },
        prefsB
      );

      assert.equal(mergedA.profile.fullName, 'Alice A');
      assert.equal(mergedA.profile.city, 'Ahmedabad');
      assert.equal(mergedA.profile.avatarUrl, 'https://lh3.googleusercontent.com/a/avatar-a');
      assert.equal(mergedA.profile.twoFactorPreview, true);
      assert.equal(mergedA.language, 'en');

      assert.equal(mergedB.profile.fullName, 'Bharat B');
      assert.equal(mergedB.profile.city, 'Jaipur');
      assert.equal(mergedB.profile.avatarUrl, 'https://lh3.googleusercontent.com/a/avatar-b');
      assert.equal(mergedB.profile.twoFactorPreview, false);
      assert.equal(mergedB.language, 'hi');

      assert.equal(hasIdentityMismatch('alice@avelon.test', 'bharat@avelon.test'), true);
      assert.equal(hasIdentityMismatch('Alice@avelon.test', 'alice@avelon.test'), false);
    });

    // Register real Customer A and Customer B for live backend tests F & G
    const regA = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        fullName: 'Alice Account A',
        email: 'alice.switch@avelon.test',
        phone: '9876541111',
        password: 'StrongPassword!11',
        consentAccepted: true,
      },
    });
    assert.equal(regA.status, 201);
    const tokenA = String(regA.json.token);
    const idA = String((regA.json.user as Record<string, unknown>).id);

    const regB = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        fullName: 'Bharat Account B',
        email: 'bharat.switch@avelon.test',
        phone: '9876542222',
        password: 'StrongPassword!22',
        consentAccepted: true,
      },
    });
    assert.equal(regB.status, 201);
    const tokenB = String(regB.json.token);
    const idB = String((regB.json.user as Record<string, unknown>).id);

    // F. Save started under Customer A cannot update Customer B UI or mismatched backend session
    await runTest('F. Save started under Customer A blocked from updating B (client guard + server 409)', async () => {
      // Client guard rejects stale generation, switched account, or mismatched returned userId/email
      assert.equal(
        shouldApplySaveResponse({
          requestGeneration: 1,
          currentGeneration: 2,
          requestAccountId: idA,
          currentAccountId: idB,
          returnedUserId: idA,
          returnedUserEmail: 'alice.switch@avelon.test',
          expectedEmail: 'alice.switch@avelon.test',
          requireExactUserId: true,
        }),
        false
      );
      assert.equal(
        shouldApplySaveResponse({
          requestGeneration: 2,
          currentGeneration: 2,
          requestAccountId: idA,
          currentAccountId: idA,
          returnedUserId: idB,
          returnedUserEmail: 'bharat.switch@avelon.test',
          expectedEmail: 'alice.switch@avelon.test',
          requireExactUserId: true,
        }),
        false
      );

      // Server-side guard: PATCH carrying X-Avelon-Expected-User: idA with Customer B's session MUST return 409
      const mismatchSave = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
        token: tokenB,
        headers: {
          'X-Avelon-Expected-User': idA,
          'X-Avelon-Scope': 'customer',
        },
        body: { fullName: 'Wrong Account Overwrite' },
      });
      assert.equal(mismatchSave.status, 409);
      assert.equal(mismatchSave.json.sessionMismatch, true);

      // Confirm Customer B was NOT modified
      const bAfter = await reqJson(baseUrl, 'GET', '/api/auth/profile', {
        token: tokenB,
        headers: { 'X-Avelon-Expected-User': idB },
      });
      assert.equal(bAfter.status, 200);
      assert.equal((bAfter.json.user as Record<string, unknown>).fullName, 'Bharat Account B');

      // Confirm authApi.ts skips stale backend identity headers on Firebase-token calls
      const authApiSrc = readRepoFile('src/utils/authApi.ts');
      assert.ok(authApiSrc.includes('skipBackendIdentityHeaders: isFirebase'));
      assert.ok(authApiSrc.includes("extraHeaders['X-Avelon-Expected-User'] = options.expectedAccountId;"));
    });

    // G. Normal login, session restore, Firebase-only login, and profile editing work cleanly
    await runTest('G. Normal login, session restore, Firebase-only login & profile edit work cleanly', async () => {
      const loginA = await reqJson(baseUrl, 'POST', '/api/auth/login', {
        body: { email: 'alice.switch@avelon.test', password: 'StrongPassword!11' },
      });
      assert.equal(loginA.status, 200);
      const freshTokenA = String(loginA.json.token);

      const meA = await reqJson(baseUrl, 'GET', '/api/auth/me', {
        token: freshTokenA,
        headers: { 'X-Avelon-Expected-User': idA },
      });
      assert.equal(meA.status, 200);
      assert.equal((meA.json.user as Record<string, unknown>).id, idA);

      const patchA = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
        token: freshTokenA,
        headers: { 'X-Avelon-Expected-User': idA },
        body: { fullName: 'Alice Updated', city: 'Surat', state: 'Gujarat', language: 'hi' },
      });
      assert.equal(patchA.status, 200);
      assert.equal((patchA.json.user as Record<string, unknown>).fullName, 'Alice Updated');
      assert.equal((patchA.json.user as Record<string, unknown>).city, 'Surat');
      assert.equal((patchA.json.user as Record<string, unknown>).language, 'hi');

      // Firebase-only login & profile edit
      setFirebaseTokenVerifierForTest(async (tok) => {
        if (tok === 'fb1.tok.sig') {
          return {
            uid: 'fb_switch_user_1',
            email: 'fb1.switch@avelon.test',
            name: 'FB User One',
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
            Authorization: 'Bearer fb1.tok.sig',
            'X-Avelon-Auth-Type': 'firebase',
          },
        });
        assert.equal(fbGet.status, 200);
        assert.equal((fbGet.json.user as Record<string, unknown>).email, 'fb1.switch@avelon.test');

        const fbPatch = await reqJson(baseUrl, 'PATCH', '/api/auth/profile', {
          headers: {
            Authorization: 'Bearer fb1.tok.sig',
            'X-Avelon-Auth-Type': 'firebase',
          },
          body: { fullName: 'FB User One Verified', city: 'Indore', state: 'MP' },
        });
        assert.equal(fbPatch.status, 200);
        assert.equal((fbPatch.json.user as Record<string, unknown>).city, 'Indore');
      } finally {
        setFirebaseTokenVerifierForTest(null);
      }

      // Silence unused variable lint
      assert.ok(tokenA);
    });

    // H. Service catalogue integrity (31 / 31 / 157)
    await runTest('H. Service catalogue integrity remains 31 / 31 / 157', () => {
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
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nStage 6.2.1.1.1 Summary: ${passed}/${results.length} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
