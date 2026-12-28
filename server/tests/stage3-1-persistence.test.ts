import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type {
  FirestoreDriver,
  VaultObjectStorageDriver,
} from '../repositories/persistence.js';

// Isolate all temp data strictly outside project workspace
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'avelon-stage3-1-'));
const JOURNAL_DATA_DIR = path.join(TMP_ROOT, 'journal-data');
const BACKUP_DIR = path.join(TMP_ROOT, 'backup-bundle');
const RESTORE_DATA_DIR = path.join(TMP_ROOT, 'restore-data');
const MIGRATE_DIR = path.join(TMP_ROOT, 'migrate-data');
const CORRUPT_DIR = path.join(TMP_ROOT, 'corrupt-data');

fs.mkdirSync(JOURNAL_DATA_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(MIGRATE_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(CORRUPT_DIR, { recursive: true, mode: 0o700 });

const TEST_ADMIN_PASSCODE = 'TestAdmin#Stage31Secure99';
const TEST_VAULT_KEY = 'stage31-test-vault-secret-key-at-least-32-chars';
const TEST_RZP_WEBHOOK_SECRET = 'whsec_stage31_test_secret_123';

process.env.NODE_ENV = 'test';
process.env.PERSISTENCE_BACKEND = 'local_journal';
process.env.FIRESTORE_ADMIN_ENABLED = 'false';
process.env.AVELON_STATE_PATH = path.join(JOURNAL_DATA_DIR, 'avelon-state-v1.json');
process.env.ADMIN_PASSCODE = TEST_ADMIN_PASSCODE;
process.env.VAULT_ENCRYPTION_KEY = TEST_VAULT_KEY;
process.env.RAZORPAY_WEBHOOK_SECRET = TEST_RZP_WEBHOOK_SECRET;
process.env.FIREBASE_STORAGE_BUCKET = 'synthetic-test-bucket.appspot.com';

// Dynamic imports after env setup
const { apiRouter } = await import('../routes/index.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const {
  PersistenceConflictError,
  PersistenceUnavailableError,
  commitFirestoreMutations,
  loadPersistedStateSync,
  migrateLocalJournalFile,
  persistDocumentToFirestore,
  resetPersistenceMetricsForTest,
  runVersionedFirestoreUpdate,
  setPersistenceDriversForTest,
} = await import('../repositories/persistence.js');
const {
  applySnapshot,
  applicationsStore,
  auditLogStore,
  buildSnapshot,
  clearPendingMutationsForTest,
  deletionTombstonesStore,
  encryptedVaultFilesStore,
  flushOperationalState,
  flushOperationalStateAsync,
  initializePersistence,
  messagesStore,
  notificationsStore,
  paymentTransactionsStore,
  processedWebhookPayments,
  reconcileAndReloadFromPersistence,
  ticketsStore,
  usersByEmailStore,
  usersStore,
  vaultMetaStore,
} = await import('../repositories/store.js');
const {
  getActiveCatalogue,
  getCatalogueDraft,
  initializeCataloguePersistence,
  listCatalogueVersions,
  publishCatalogueSnapshotAsync,
  saveCatalogueDraftAsync,
} = await import('../repositories/catalogueRepo.js');
const {
  createBackupBundle,
  restoreBackupBundle,
  verifyBackupBundle,
} = await import('../scripts/backup-restore.js');

// ---- Realistic In-Process Firestore & Storage Contract Drivers ----
class InMemoryFirestoreDriver implements FirestoreDriver {
  collections = new Map<string, Map<string, Record<string, unknown>>>();
  commitDelayMs = 0;
  failNextBatchAt: number | null = null; // 1-indexed batch number to fail
  failAllWrites = false;
  failReads = false;
  batchCounter = 0;
  probeShouldFail = false;

  private col(name: string) {
    let m = this.collections.get(name);
    if (!m) {
      m = new Map();
      this.collections.set(name, m);
    }
    return m;
  }

  async listCollection(collectionPath: string) {
    if (this.failReads) throw new Error('Simulated Firestore read failure (Bearer secret-tok)');
    const m = this.collections.get(collectionPath);
    if (!m) return [];
    return Array.from(m.entries()).map(([id, data]) => ({
      id,
      data: structuredClone(data),
    }));
  }

  async getDocument(collectionPath: string, docId: string) {
    if (this.failReads) throw new Error('Simulated Firestore read failure');
    const doc = this.collections.get(collectionPath)?.get(docId);
    return doc ? structuredClone(doc) : null;
  }

  async setDocument(
    collectionPath: string,
    docId: string,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ) {
    if (this.failAllWrites) {
      throw new Error('Simulated Firestore write outage');
    }
    const bytes = Buffer.byteLength(JSON.stringify(data), 'utf8');
    if (bytes > 1_048_576) {
      throw new Error('Firestore 1 MiB document size exceeded');
    }
    const m = this.col(collectionPath);
    const existing = options?.merge ? m.get(docId) : undefined;
    m.set(docId, existing ? { ...existing, ...structuredClone(data) } : structuredClone(data));
  }

  async deleteDocument(collectionPath: string, docId: string) {
    if (this.failAllWrites) throw new Error('Simulated Firestore delete outage');
    this.col(collectionPath).delete(docId);
  }

  async commitBatch(
    ops: Array<{
      type: 'set' | 'delete';
      collectionPath: string;
      docId: string;
      data?: Record<string, unknown>;
      merge?: boolean;
    }>
  ) {
    if (ops.length > 500) {
      throw new Error(`Batch exceeds Firestore 500-op hard limit: ${ops.length}`);
    }
    this.batchCounter += 1;
    if (this.commitDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.commitDelayMs));
    }
    if (this.failAllWrites || (this.failNextBatchAt !== null && this.batchCounter === this.failNextBatchAt)) {
      throw new Error('Simulated Firestore batch commit failure');
    }
    for (const op of ops) {
      if (op.type === 'delete') {
        this.col(op.collectionPath).delete(op.docId);
      } else {
        const m = this.col(op.collectionPath);
        const existing = op.merge ? m.get(op.docId) : undefined;
        const payload = structuredClone(op.data || {});
        m.set(op.docId, existing ? { ...existing, ...payload } : payload);
      }
    }
  }

  async runVersionedTransaction(params: {
    collectionPath: string;
    docId: string;
    expectedVersion?: number;
    updater: (current: Record<string, unknown> | null) => Record<string, unknown>;
  }) {
    if (this.failAllWrites) throw new Error('Simulated transaction outage');
    const m = this.col(params.collectionPath);
    const current = m.get(params.docId) ? structuredClone(m.get(params.docId)!) : null;
    if (
      params.expectedVersion !== undefined &&
      current &&
      typeof current.docVersion === 'number' &&
      current.docVersion !== params.expectedVersion
    ) {
      throw new PersistenceConflictError(
        `Version conflict on ${params.collectionPath}/${params.docId}: expected ${params.expectedVersion}, found ${current.docVersion}.`
      );
    }
    const next = structuredClone(params.updater(current));
    m.set(params.docId, next);
    return next;
  }

  async probeReadWrite() {
    if (this.probeShouldFail) {
      throw new Error('Simulated readiness probe failure');
    }
    return { readOk: true, writeOk: true };
  }
}

class InMemoryObjectStorageDriver implements VaultObjectStorageDriver {
  objects = new Map<string, Buffer>();
  failWrites = false;
  probeOk = true;

  async putObject(objectPath: string, data: Buffer, _contentType: string) {
    if (this.failWrites) throw new Error('Simulated Storage write failure');
    this.objects.set(objectPath, Buffer.from(data));
  }

  async getObject(objectPath: string) {
    const found = this.objects.get(objectPath);
    return found ? Buffer.from(found) : null;
  }

  async deleteObject(objectPath: string) {
    this.objects.delete(objectPath);
  }

  async probe() {
    return this.probeOk;
  }
}

// Helper to send JSON requests to an Express test server
async function startTestApp() {
  const app = express();
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        if (String(req.url || '').split('?')[0] === '/api/payments/webhook') {
          (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
        }
      },
    })
  );
  app.use('/api', apiRouter);
  app.use('/api', errorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

async function reqJson(
  baseUrl: string,
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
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
  return { status: res.status, headers: res.headers, json, raw: text };
}

function clearAllInMemoryStores() {
  usersStore.clear();
  usersByEmailStore.clear();
  applicationsStore.clear();
  messagesStore.clear();
  ticketsStore.clear();
  notificationsStore.length = 0;
  encryptedVaultFilesStore.clear();
  vaultMetaStore.clear();
  paymentTransactionsStore.clear();
  processedWebhookPayments.clear();
  auditLogStore.length = 0;
  deletionTombstonesStore.length = 0;
  clearPendingMutationsForTest();
}

const VALID_PDF_BASE64 = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');
const results: Array<{ name: string; scope: string }> = [];
function passed(name: string, scope: 'local_journal' | 'contract_driver') {
  results.push({ name, scope });
  console.log(`PASS [${scope}] ${name}`);
}

const { server, baseUrl } = await startTestApp();

try {
  // =========================================================================
  // PART A — LOCAL JOURNAL: Migration v1->v2, Corruption Quarantine & 17-Step DR
  // =========================================================================

  // A1. Schema v1 -> v2 migration with automatic backup
  {
    const migPath = path.join(MIGRATE_DIR, 'avelon-state-v1.json');
    const v1State = buildSnapshot();
    const v1Envelope = {
      schemaVersion: 1,
      savedAtIso: new Date().toISOString(),
      state: v1State,
    };
    fs.writeFileSync(migPath, JSON.stringify(v1Envelope, null, 2), { mode: 0o600 });

    const migResult = migrateLocalJournalFile(migPath);
    assert.strictEqual(migResult.migrated, true);
    assert.strictEqual(migResult.fromVersion, 1);
    assert.strictEqual(migResult.toVersion, 2);
    assert.ok(migResult.backupPath && fs.existsSync(migResult.backupPath));

    const upgraded = JSON.parse(fs.readFileSync(migPath, 'utf8'));
    assert.strictEqual(upgraded.schemaVersion, 2);
    assert.ok(typeof upgraded.integritySha256 === 'string' && upgraded.integritySha256.length === 64);
    passed('Schema v1 -> v2 migration creates backup and checksum', 'local_journal');
  }

  // A2. Corrupt journal quarantine (never crashes server boot)
  {
    const prevPath = process.env.AVELON_STATE_PATH;
    const badPath = path.join(CORRUPT_DIR, 'avelon-state-v1.json');
    fs.writeFileSync(badPath, '{not-valid-json', { mode: 0o600 });
    process.env.AVELON_STATE_PATH = badPath;
    const loaded = loadPersistedStateSync();
    assert.strictEqual(loaded, null);
    const files = fs.readdirSync(CORRUPT_DIR);
    assert.ok(files.some((f) => f.includes('.corrupt.')));
    process.env.AVELON_STATE_PATH = prevPath;
    passed('Corrupt local_journal is quarantined safely without crash', 'local_journal');
  }

  // A3. Full 17-step synthetic backup -> wipe -> restore -> verify
  {
    clearAllInMemoryStores();
    await initializePersistence();
    await initializeCataloguePersistence();

    // Step 1: Register customer
    const custReg = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      fullName: 'DR Citizen One',
      email: 'dr-citizen@example.test',
      phone: '9876543210',
      password: 'DrPassword#2026',
      consentAccepted: true,
    });
    assert.strictEqual(custReg.status, 201);
    const custToken = String(custReg.json.token);
    const custHeader = { Authorization: `Bearer ${custToken}` };

    // Step 2: Admin passcode login
    const adminLogin = await reqJson(baseUrl, 'POST', '/api/auth/admin/passcode-login', {
      passcode: TEST_ADMIN_PASSCODE,
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminToken = String(adminLogin.json.token);
    const adminHeader = { Authorization: `Bearer ${adminToken}` };

    // Step 3: Publish custom catalogue v1 and save draft
    const activeCat = structuredClone(getActiveCatalogue());
    const panSvc = activeCat.services.find((s) => s.id === 'pan-card');
    assert.ok(panSvc);
    panSvc!.name = 'PAN Card (DR v1 Title)';
    const pub1 = await reqJson(baseUrl, 'PUT', '/api/admin/catalogue', {
      catalogue: activeCat,
      summary: 'DR baseline v1',
    }, adminHeader);
    assert.strictEqual(pub1.status, 200);

    const draftCat = structuredClone(getActiveCatalogue());
    draftCat.services[0].name = 'Draft Unreleased Name';
    const draftSave = await reqJson(baseUrl, 'PUT', '/api/admin/catalogue/draft', {
      catalogue: draftCat,
    }, adminHeader);
    assert.strictEqual(draftSave.status, 200);

    // Step 4: Submit application (captures immutable catalogueVersion + serviceConfigSnapshot)
    const appRes = await reqJson(baseUrl, 'POST', '/api/applications', {
      serviceId: 'pan-card',
      applicantName: 'DR Citizen One',
      phone: '9876543210',
      email: 'dr-citizen@example.test',
      consentAccepted: true,
    }, custHeader);
    assert.strictEqual(appRes.status, 201);
    const appId = String((appRes.json.application as Record<string, unknown>).id);
    const origVersion = (appRes.json.application as Record<string, unknown>).catalogueVersion;
    const origSnap = (appRes.json.application as Record<string, unknown>).serviceConfigSnapshot as Record<string, unknown>;
    assert.ok(origSnap && origSnap.title === 'PAN Card (DR v1 Title)');

    // Step 5: Upload encrypted vault file & link to app
    const vaultRes = await reqJson(baseUrl, 'POST', '/api/vault/files', {
      fileName: 'dr-id-proof.pdf',
      mimeType: 'application/pdf',
      dataBase64: VALID_PDF_BASE64,
      linkedAppId: appId,
    }, custHeader);
    assert.strictEqual(vaultRes.status, 201);
    const fileId = String(vaultRes.json.fileId);

    // Step 6: Record status update & notification
    const stRes = await reqJson(baseUrl, 'POST', `/api/admin/applications/${appId}/status`, {
      status: 'Under Review',
      note: 'DR verification in progress',
    }, adminHeader);
    assert.strictEqual(stRes.status, 200);

    // Step 7: Create support ticket
    const tktRes = await reqJson(baseUrl, 'POST', '/api/tickets', {
      subject: 'DR Ticket Check',
      message: 'Confirming ticket survives backup restore',
      category: 'Other',
    }, custHeader);
    assert.strictEqual(tktRes.status, 201);

    // Step 8: Register bound payment transaction & process a signed payment webhook event
    const drApp = applicationsStore.get(appId)!;
    const drAmountPaise = Math.round(drApp.totalAmount * 100);
    paymentTransactionsStore.set('order_dr_001', {
      id: 'TXN-DR-001',
      orderId: 'order_dr_001',
      applicationId: drApp.id,
      ownerId: drApp.ownerId,
      serviceId: drApp.serviceId,
      serviceOptionId: drApp.serviceOption || 'default',
      serviceTitle: drApp.serviceTitle,
      requestMode: drApp.requestMode,
      expectedAmountPaise: drAmountPaise,
      currency: 'INR',
      mode: 'test',
      status: 'initiated',
      receipt: 'rcpt_dr_001',
      govtFee: drApp.govtFee,
      serviceFee: drApp.serviceFee,
      gstAmount: drApp.gstAmount,
      totalAmount: drApp.totalAmount,
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
    });
    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_dr_001', order_id: 'order_dr_001', amount: drAmountPaise, currency: 'INR' } } },
    });
    const whSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(webhookBody).digest('hex');
    const whRes = await reqJson(baseUrl, 'POST', '/api/payments/webhook', JSON.parse(webhookBody), {
      'x-razorpay-signature': whSig,
    });
    assert.strictEqual(whRes.status, 200);

    // Step 9: Publish catalogue v2 (rename PAN service) to verify historical snapshot preservation
    const v2Cat = structuredClone(getActiveCatalogue());
    v2Cat.services.find((s) => s.id === 'pan-card')!.name = 'PAN Card (DR v2 Renamed)';
    const pub2 = await reqJson(baseUrl, 'PUT', '/api/admin/catalogue', {
      catalogue: v2Cat,
      summary: 'DR update v2',
    }, adminHeader);
    assert.strictEqual(pub2.status, 200);
    // Keep a draft again for backup verification
    await saveCatalogueDraftAsync(draftCat);

    // Step 10: Create backup bundle
    const manifest = createBackupBundle(JOURNAL_DATA_DIR, BACKUP_DIR);
    assert.ok(manifest.recordCounts.users >= 2);
    assert.ok(manifest.recordCounts.applications === 1);
    assert.ok(manifest.recordCounts.vaultBlobFiles === 1);
    assert.ok(manifest.recordCounts.catalogueVersions >= 2);
    assert.strictEqual(manifest.recordCounts.hasDraftCatalogue, true);

    // Step 11: Verify backup checksums & AES-256-GCM decryption
    const verify = verifyBackupBundle(BACKUP_DIR);
    assert.strictEqual(verify.ok, true, `Backup verify failed: ${verify.errors.join(', ')}`);
    assert.strictEqual(verify.vaultBlobsDecryptVerified, 1);

    // Step 12: Wipe & restore into completely isolated restore dir
    restoreBackupBundle(BACKUP_DIR, RESTORE_DATA_DIR);
    clearAllInMemoryStores();
    process.env.AVELON_STATE_PATH = path.join(RESTORE_DATA_DIR, 'avelon-state-v1.json');
    await initializePersistence();
    await initializeCataloguePersistence();

    // Steps 13-17: Verify every record type, ownership, vault decryption, draft & historical snapshot
    assert.ok(applicationsStore.has(appId));
    const restoredApp = applicationsStore.get(appId)!;
    assert.strictEqual(restoredApp.status, 'Under Review');
    assert.strictEqual(restoredApp.catalogueVersion, origVersion);
    assert.strictEqual(restoredApp.serviceConfigSnapshot?.title, 'PAN Card (DR v1 Title)');
    assert.ok(notificationsStore.length > 0);
    assert.ok(ticketsStore.size === 1);
    assert.ok(auditLogStore.length > 0);
    assert.ok(processedWebhookPayments.has('payment.captured:pay_dr_001'));
    assert.ok(listCatalogueVersions().length >= 2);
    assert.ok(getCatalogueDraft() !== null);

    // Re-login after restore & decrypt restored vault file
    const reLogin = await reqJson(baseUrl, 'POST', '/api/auth/login', {
      email: 'dr-citizen@example.test',
      password: 'DrPassword#2026',
    });
    assert.strictEqual(reLogin.status, 200);
    const reVault = await reqJson(baseUrl, 'GET', `/api/vault/files/${fileId}`, undefined, {
      Authorization: `Bearer ${String(reLogin.json.token)}`,
    });
    assert.strictEqual(reVault.status, 200);
    assert.ok(reVault.raw.startsWith('%PDF-1.4'));

    // Cross-user access denied after restore
    const otherReg = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      fullName: 'Other User',
      email: 'other-dr@example.test',
      phone: '9999900000',
      password: 'OtherPassword#1',
      consentAccepted: true,
    });
    const forbiddenVault = await reqJson(baseUrl, 'GET', `/api/vault/files/${fileId}`, undefined, {
      Authorization: `Bearer ${String(otherReg.json.token)}`,
    });
    assert.strictEqual(forbiddenVault.status, 403);

    passed('17-step synthetic backup -> wipe -> restore -> decrypt & snapshot verification', 'local_journal');
  }

  // =========================================================================
  // PART B — FIRESTORE + OBJECT STORAGE CONTRACT DRIVER TESTS
  // =========================================================================
  process.env.PERSISTENCE_BACKEND = 'firestore';
  const mockDb = new InMemoryFirestoreDriver();
  const mockStorage = new InMemoryObjectStorageDriver();
  setPersistenceDriversForTest({ firestore: mockDb, storage: mockStorage });
  resetPersistenceMetricsForTest();
  clearAllInMemoryStores();

  // B1. Failed hydration never silently falls back to local_journal
  {
    mockDb.failReads = true;
    await assert.rejects(
      () => initializePersistence(),
      PersistenceUnavailableError
    );
    const readyRes = await reqJson(baseUrl, 'GET', '/api/ready');
    assert.strictEqual(readyRes.status, 503);
    assert.strictEqual(readyRes.json.ready, false);
    mockDb.failReads = false;
    passed('Failed Firestore hydration marks /api/ready 503 without silent fallback', 'contract_driver');
  }

  // Hydrate cleanly now
  await initializePersistence();
  await initializeCataloguePersistence();

  // B2. Sync flush functions throw loudly in firestore mode (zero silent no-ops)
  {
    assert.throws(() => flushOperationalState(), PersistenceUnavailableError);
    passed('Sync flushOperationalState() throws loudly in firestore mode', 'contract_driver');
  }

  // Register customer & admin in firestore mode
  const fsCustReg = await reqJson(baseUrl, 'POST', '/api/auth/register', {
    fullName: 'Firestore Citizen',
    email: 'fs-citizen@example.test',
    phone: '9123456789',
    password: 'FsPassword#2026',
    consentAccepted: true,
  });
  assert.strictEqual(fsCustReg.status, 201);
  const fsCustHeader = { Authorization: `Bearer ${String(fsCustReg.json.token)}` };

  const fsAdminLogin = await reqJson(baseUrl, 'POST', '/api/auth/admin/passcode-login', {
    passcode: TEST_ADMIN_PASSCODE,
  });
  assert.strictEqual(fsAdminLogin.status, 200);
  const fsAdminHeader = { Authorization: `Bearer ${String(fsAdminLogin.json.token)}` };

  // B3. Awaited write timing (API waits for slow Firestore commit before responding 201)
  {
    mockDb.commitDelayMs = 120;
    const t0 = Date.now();
    const res = await reqJson(baseUrl, 'POST', '/api/applications', {
      serviceId: 'pan-card',
      applicantName: 'Firestore Citizen',
      phone: '9123456789',
      email: 'fs-citizen@example.test',
      consentAccepted: true,
    }, fsCustHeader);
    const elapsed = Date.now() - t0;
    mockDb.commitDelayMs = 0;
    assert.strictEqual(res.status, 201);
    assert.ok(elapsed >= 100, `Expected awaited delay >=100ms, got ${elapsed}ms`);
    const appId = String((res.json.application as Record<string, unknown>).id);
    assert.ok(await mockDb.getDocument('applications', appId));
    passed('HTTP 201 waits for awaited Firestore commit before responding', 'contract_driver');
  }

  // B4. Failed Firestore write returns HTTP 503 with redacted error (zero false success)
  {
    mockDb.failAllWrites = true;
    const failRes = await reqJson(baseUrl, 'POST', '/api/applications', {
      serviceId: 'pan-card',
      applicantName: 'Should Fail',
      phone: '9123456789',
      email: 'fs-citizen@example.test',
      consentAccepted: true,
    }, fsCustHeader);
    mockDb.failAllWrites = false;
    assert.strictEqual(failRes.status, 503);
    assert.strictEqual(failRes.json.code, 'PERSISTENCE_UNAVAILABLE');
    passed('Failed Firestore write returns HTTP 503 without false success', 'contract_driver');
  }

  // B5. Bounded batch splitting & partial-batch failure reporting (>400 ops)
  {
    mockDb.batchCounter = 0;
    mockDb.failNextBatchAt = 2; // 1st batch of 400 succeeds, 2nd batch fails
    const ops = Array.from({ length: 450 }, (_, i) => ({
      type: 'set' as const,
      collectionPath: 'auditLogs',
      docId: `BULK-${i}`,
      data: { id: `BULK-${i}`, idx: i },
    }));
    let caught: InstanceType<typeof PersistenceUnavailableError> | null = null;
    try {
      await commitFirestoreMutations(ops);
    } catch (err) {
      caught = err as InstanceType<typeof PersistenceUnavailableError>;
    }
    mockDb.failNextBatchAt = null;
    assert.ok(caught instanceof PersistenceUnavailableError);
    assert.strictEqual(caught!.partialCommit?.committedBatches, 1);
    assert.strictEqual(caught!.partialCommit?.totalBatches, 2);
    assert.strictEqual(caught!.partialCommit?.failedAtBatch, 2);
    passed('Multi-batch >400 ops splits safely and reports partialCommit on failure', 'contract_driver');
  }

  // B6. Document size guard (>900 KiB rejected)
  {
    const huge = 'x'.repeat(950_000);
    await assert.rejects(
      () => persistDocumentToFirestore('applications', 'HUGE-DOC', { big: huge }),
      PersistenceUnavailableError
    );
    passed('Document size guard rejects >900 KiB payloads', 'contract_driver');
  }

  // B7. Vault object storage upload, orphan rollback on metadata failure, download & delete tombstone
  {
    // Upload succeeds -> blob in object storage + metadata in Firestore vaultMeta
    const up = await reqJson(baseUrl, 'POST', '/api/vault/files', {
      fileName: 'fs-secret.pdf',
      mimeType: 'application/pdf',
      dataBase64: VALID_PDF_BASE64,
    }, fsCustHeader);
    assert.strictEqual(up.status, 201);
    assert.strictEqual(up.json.storageBackend, 'firebase_storage');
    const fileId = String(up.json.fileId);
    const metaDoc = await mockDb.getDocument('vaultMeta', fileId);
    assert.ok(metaDoc && typeof metaDoc.storageObjectPath === 'string');
    assert.ok(mockStorage.objects.has(String(metaDoc.storageObjectPath)));

    // Simulate metadata failure -> orphan blob must be rolled back automatically!
    const beforeCount = mockStorage.objects.size;
    mockDb.failAllWrites = true;
    const failUp = await reqJson(baseUrl, 'POST', '/api/vault/files', {
      fileName: 'orphan-check.pdf',
      mimeType: 'application/pdf',
      dataBase64: VALID_PDF_BASE64,
    }, fsCustHeader);
    mockDb.failAllWrites = false;
    assert.strictEqual(failUp.status, 503);
    assert.strictEqual(mockStorage.objects.size, beforeCount, 'Orphan vault blob was not cleaned up!');

    // Cold-restart rehydration -> download still decrypts from object storage!
    encryptedVaultFilesStore.clear();
    vaultMetaStore.clear();
    await reconcileAndReloadFromPersistence();
    const dl = await reqJson(baseUrl, 'GET', `/api/vault/files/${fileId}`, undefined, fsCustHeader);
    assert.strictEqual(dl.status, 200);
    assert.ok(dl.raw.startsWith('%PDF-1.4'));

    // Explicit deletion propagates to Storage, Firestore vaultMeta, AND deletionTombstones
    const del = await reqJson(baseUrl, 'DELETE', `/api/vault/files/${fileId}`, undefined, fsCustHeader);
    assert.strictEqual(del.status, 200);
    assert.strictEqual(await mockDb.getDocument('vaultMeta', fileId), null);
    assert.strictEqual(mockStorage.objects.has(String(metaDoc.storageObjectPath)), false);
    const tombstones = await mockDb.listCollection('deletionTombstones');
    assert.ok(tombstones.some((t) => t.data.collectionPath === 'vaultMeta' && t.data.docId === fileId));
    passed('Vault object storage upload, orphan rollback, cold decrypt, delete & tombstone', 'contract_driver');
  }

  // B8. Firestore catalogue draft, publish, immutable snapshot & cold reload
  {
    const baseCat = structuredClone(getActiveCatalogue());
    baseCat.services.find((s) => s.id === 'pan-card')!.name = 'PAN FS Published v1';
    const pubRes = await publishCatalogueSnapshotAsync({
      catalogue: baseCat,
      publishedBy: 'admin@avelon.local',
      summary: 'FS v1 publish',
    });
    assert.ok(pubRes.published.publishedVersion && pubRes.published.publishedVersion >= 1);
    assert.ok(await mockDb.getDocument('catalogue', 'current'));
    assert.ok(await mockDb.getDocument('catalogueVersions', pubRes.versionEntry.versionId));

    // Reload from Firestore
    await initializeCataloguePersistence();
    assert.strictEqual(
      getActiveCatalogue().services.find((s) => s.id === 'pan-card')?.name,
      'PAN FS Published v1'
    );
    passed('Firestore catalogue draft/publish/version cold reload', 'contract_driver');
  }

  // B9. Optimistic concurrency conflict detection (shared Firestore driver)
  {
    await persistDocumentToFirestore('applications', 'CONC-1', { id: 'CONC-1', docVersion: 1, status: 'Submitted' });
    await runVersionedFirestoreUpdate({
      collectionPath: 'applications',
      docId: 'CONC-1',
      expectedVersion: 1,
      updater: (cur) => ({ ...cur, docVersion: 2, status: 'Under Review' }),
    });
    await assert.rejects(
      () =>
        runVersionedFirestoreUpdate({
          collectionPath: 'applications',
          docId: 'CONC-1',
          expectedVersion: 1, // stale version!
          updater: (cur) => ({ ...cur, docVersion: 2, status: 'Cancelled' }),
        }),
      PersistenceConflictError
    );
    passed('Optimistic concurrency detects stale docVersion conflict (409)', 'contract_driver');
  }

  // B10. Liveness, readiness probe failure & admin-only diagnostics separation
  {
    // Flush cleanly and confirm ready
    await flushOperationalStateAsync();
    const healthOk = await reqJson(baseUrl, 'GET', '/api/health');
    assert.strictEqual(healthOk.status, 200);
    assert.strictEqual(healthOk.json.alive, true);

    const readyOk = await reqJson(baseUrl, 'GET', '/api/ready');
    assert.strictEqual(readyOk.status, 200);
    assert.strictEqual(readyOk.json.ready, true);

    // Non-admin blocked from admin diagnostics
    const diagForbidden = await reqJson(baseUrl, 'GET', '/api/admin/diagnostics/persistence', undefined, fsCustHeader);
    assert.strictEqual(diagForbidden.status, 403);

    // Admin sees safe diagnostic report with zero secrets
    const diagAdmin = await reqJson(baseUrl, 'GET', '/api/admin/diagnostics/persistence', undefined, fsAdminHeader);
    assert.strictEqual(diagAdmin.status, 200);
    assert.ok(diagAdmin.json.recordCounts);
    assert.ok(!diagAdmin.raw.includes(TEST_VAULT_KEY));
    assert.ok(!diagAdmin.raw.includes(TEST_ADMIN_PASSCODE));

    // Probe failure turns /api/ready -> 503 while /api/health liveness remains alive: true
    mockDb.probeShouldFail = true;
    const readyFail = await reqJson(baseUrl, 'GET', '/api/ready');
    mockDb.probeShouldFail = false;
    assert.strictEqual(readyFail.status, 503);
    assert.strictEqual(readyFail.json.ready, false);
    passed('Liveness / readiness separation and admin-only persistence diagnostics', 'contract_driver');
  }

  console.log(`\nALL STAGE 3.1 TESTS PASSED: ${results.length}/${results.length}`);
  console.log(
    JSON.stringify(
      {
        localJournalPassed: results.filter((r) => r.scope === 'local_journal').length,
        contractDriverPassed: results.filter((r) => r.scope === 'contract_driver').length,
        liveCloudFirestoreVerified: false,
        liveCloudStorageVerified: false,
        emulatorVerified: false,
      },
      null,
      2
    )
  );
} finally {
  setPersistenceDriversForTest({ firestore: null, storage: null });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
