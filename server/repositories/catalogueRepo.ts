import fs from 'fs';
import path from 'path';
import {
  CATALOGUE_DATA_DIR,
  CATALOGUE_DRAFT_FILE_PATH,
  CATALOGUE_FILE_PATH,
  CATALOGUE_VERSIONS_FILE_PATH,
  getPersistenceBackendMode,
} from '../config/env.js';
import { DEFAULT_CATALOGUE_V2 } from '../../src/data/newCatalogue.js';
import {
  DELIVERY_MODE_META,
  getServiceExtraChargesTotal,
  type CatalogueCategory,
  type CatalogueService,
  type CatalogueState,
  type CatalogueVersionEntry,
} from '../../src/types/catalogue.js';
import type { ResolvedServiceFee } from '../types/index.js';
import { logger } from '../utils/logger.js';
import {
  PersistenceUnavailableError,
  deleteCatalogueDraftFromFirestore,
  loadCatalogueFromFirestore,
  resetCatalogueInFirestore,
  saveCatalogueDraftToFirestore,
  saveCataloguePublishedToFirestore,
  saveCatalogueVersionToFirestore,
} from './persistence.js';

const MAX_VERSION_HISTORY = 25;

let catalogueOverrideCache: CatalogueState | null = null;
let catalogueDraftCache: CatalogueState | null = null;
let catalogueVersionsCache: CatalogueVersionEntry[] = [];

function getCataloguePaths() {
  const customState = (process.env.AVELON_STATE_PATH || '').trim();
  if (customState) {
    const dir = path.dirname(customState);
    return {
      dir,
      published: path.join(dir, 'catalogue-v3.json'),
      draft: path.join(dir, 'catalogue-draft-v3.json'),
      versions: path.join(dir, 'catalogue-versions-v3.json'),
    };
  }
  return {
    dir: CATALOGUE_DATA_DIR,
    published: CATALOGUE_FILE_PATH,
    draft: CATALOGUE_DRAFT_FILE_PATH,
    versions: CATALOGUE_VERSIONS_FILE_PATH,
  };
}

function ensureDataDir(): void {
  const { dir } = getCataloguePaths();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDataDir();
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpFile, 'w', 0o600);
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpFile, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup failure
    }
    throw new PersistenceUnavailableError(
      `Catalogue write failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function isValidCatalogueShape(parsed: unknown): parsed is CatalogueState {
  if (!parsed || typeof parsed !== 'object') return false;
  const obj = parsed as CatalogueState;
  return obj.version === 2 && Array.isArray(obj.categories) && Array.isArray(obj.services);
}

export function loadCatalogueFromDisk(): void {
  const paths = getCataloguePaths();
  try {
    if (!fs.existsSync(paths.published)) {
      catalogueOverrideCache = null;
    } else {
      const raw = fs.readFileSync(paths.published, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (isValidCatalogueShape(parsed)) {
        catalogueOverrideCache = parsed;
        logger.info('catalogue_loaded_from_disk', {
          categories: parsed.categories.length,
          services: parsed.services.length,
          publishedVersion: parsed.publishedVersion ?? 1,
        });
      } else {
        catalogueOverrideCache = null;
      }
    }
  } catch (err) {
    logger.warn('catalogue_disk_load_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    catalogueOverrideCache = null;
  }

  try {
    if (fs.existsSync(paths.draft)) {
      const raw = fs.readFileSync(paths.draft, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      catalogueDraftCache = isValidCatalogueShape(parsed) ? parsed : null;
    } else {
      catalogueDraftCache = null;
    }
  } catch {
    catalogueDraftCache = null;
  }

  try {
    if (fs.existsSync(paths.versions)) {
      const raw = fs.readFileSync(paths.versions, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      catalogueVersionsCache = Array.isArray(parsed)
        ? (parsed as CatalogueVersionEntry[]).slice(0, MAX_VERSION_HISTORY)
        : [];
    } else {
      catalogueVersionsCache = [];
    }
  } catch {
    catalogueVersionsCache = [];
  }
}

export async function initializeCataloguePersistence(): Promise<void> {
  if (getPersistenceBackendMode() === 'firestore') {
    const bundle = await loadCatalogueFromFirestore();
    catalogueOverrideCache = bundle.published && isValidCatalogueShape(bundle.published)
      ? bundle.published
      : null;
    catalogueDraftCache = bundle.draft && isValidCatalogueShape(bundle.draft)
      ? bundle.draft
      : null;
    catalogueVersionsCache = bundle.versions.slice(0, MAX_VERSION_HISTORY);
    logger.info('catalogue_loaded_from_firestore', {
      hasOverride: Boolean(catalogueOverrideCache),
      hasDraft: Boolean(catalogueDraftCache),
      versions: catalogueVersionsCache.length,
    });
    return;
  }
  loadCatalogueFromDisk();
}

export function getCatalogueOverride(): CatalogueState | null {
  return catalogueOverrideCache;
}

export function getActiveCatalogue(): CatalogueState {
  return catalogueOverrideCache ?? DEFAULT_CATALOGUE_V2;
}

export function getCatalogueDraft(): CatalogueState | null {
  return catalogueDraftCache;
}

export function saveCatalogueDraft(data: CatalogueState): CatalogueState {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'saveCatalogueDraft() cannot run synchronously in firestore mode. Use saveCatalogueDraftAsync().'
    );
  }
  writeJsonAtomic(getCataloguePaths().draft, data);
  catalogueDraftCache = data;
  return data;
}

export async function saveCatalogueDraftAsync(data: CatalogueState): Promise<CatalogueState> {
  if (getPersistenceBackendMode() === 'firestore') {
    await saveCatalogueDraftToFirestore(data);
    catalogueDraftCache = data;
    return data;
  }
  return saveCatalogueDraft(data);
}

export function discardCatalogueDraft(): void {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'discardCatalogueDraft() cannot run synchronously in firestore mode. Use discardCatalogueDraftAsync().'
    );
  }
  const { draft } = getCataloguePaths();
  if (fs.existsSync(draft)) {
    fs.unlinkSync(draft);
  }
  catalogueDraftCache = null;
}

export async function discardCatalogueDraftAsync(): Promise<void> {
  if (getPersistenceBackendMode() === 'firestore') {
    await deleteCatalogueDraftFromFirestore();
    catalogueDraftCache = null;
    return;
  }
  discardCatalogueDraft();
}

export function listCatalogueVersions(includeSnapshots = false): CatalogueVersionEntry[] {
  return catalogueVersionsCache.map((v) =>
    includeSnapshots
      ? v
      : {
          versionId: v.versionId,
          versionNumber: v.versionNumber,
          publishedAtIso: v.publishedAtIso,
          publishedBy: v.publishedBy,
          summary: v.summary,
          categoriesCount: v.categoriesCount,
          servicesCount: v.servicesCount,
        }
  );
}

export function getCatalogueVersionById(versionId: string): CatalogueVersionEntry | null {
  return catalogueVersionsCache.find((v) => v.versionId === versionId) ?? null;
}

export function saveCatalogueOverride(data: CatalogueState): CatalogueState {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'saveCatalogueOverride() cannot run synchronously in firestore mode. Use publishCatalogueSnapshotAsync().'
    );
  }
  writeJsonAtomic(getCataloguePaths().published, data);
  catalogueOverrideCache = data;
  return data;
}

function buildPublishedPair(input: {
  catalogue: CatalogueState;
  publishedBy: string;
  summary: string;
}): { published: CatalogueState; versionEntry: CatalogueVersionEntry } {
  const previousMax = catalogueVersionsCache.reduce(
    (max, v) => Math.max(max, Number(v.versionNumber) || 0),
    Number(catalogueOverrideCache?.publishedVersion) || 0
  );
  const nextVersionNumber = previousMax + 1;
  const nowIso = new Date().toISOString();

  const published: CatalogueState = {
    ...input.catalogue,
    version: 2,
    publishedVersion: nextVersionNumber,
    updatedAtIso: nowIso,
    updatedBy: input.publishedBy,
    services: input.catalogue.services.map((s) => ({
      ...s,
      publishedVersion: nextVersionNumber,
    })),
  };

  const versionEntry: CatalogueVersionEntry = {
    versionId: `ver-${nextVersionNumber}-${Date.now().toString(36)}`,
    versionNumber: nextVersionNumber,
    publishedAtIso: nowIso,
    publishedBy: input.publishedBy,
    summary: (input.summary || 'Published Service Studio updates').slice(0, 240),
    categoriesCount: published.categories.length,
    servicesCount: published.services.length,
    snapshot: published,
  };

  return { published, versionEntry };
}

export function publishCatalogueSnapshot(input: {
  catalogue: CatalogueState;
  publishedBy: string;
  summary: string;
}): { published: CatalogueState; versionEntry: CatalogueVersionEntry } {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'publishCatalogueSnapshot() cannot run synchronously in firestore mode. Use publishCatalogueSnapshotAsync().'
    );
  }
  const paths = getCataloguePaths();
  const { published, versionEntry } = buildPublishedPair(input);
  writeJsonAtomic(paths.published, published);
  catalogueOverrideCache = published;

  catalogueVersionsCache = [versionEntry, ...catalogueVersionsCache].slice(0, MAX_VERSION_HISTORY);
  writeJsonAtomic(paths.versions, catalogueVersionsCache);

  discardCatalogueDraft();

  return { published, versionEntry };
}

export async function publishCatalogueSnapshotAsync(input: {
  catalogue: CatalogueState;
  publishedBy: string;
  summary: string;
}): Promise<{ published: CatalogueState; versionEntry: CatalogueVersionEntry }> {
  if (getPersistenceBackendMode() === 'firestore') {
    const { published, versionEntry } = buildPublishedPair(input);
    // Write version snapshot first, then active published catalogue, then remove draft
    await saveCatalogueVersionToFirestore(versionEntry);
    await saveCataloguePublishedToFirestore(published);
    await deleteCatalogueDraftFromFirestore();
    catalogueOverrideCache = published;
    catalogueVersionsCache = [versionEntry, ...catalogueVersionsCache].slice(0, MAX_VERSION_HISTORY);
    catalogueDraftCache = null;
    return { published, versionEntry };
  }
  return publishCatalogueSnapshot(input);
}

export function resetCatalogueOverride(): void {
  if (getPersistenceBackendMode() === 'firestore') {
    throw new PersistenceUnavailableError(
      'resetCatalogueOverride() cannot run synchronously in firestore mode. Use resetCatalogueOverrideAsync().'
    );
  }
  const { published } = getCataloguePaths();
  if (fs.existsSync(published)) {
    fs.unlinkSync(published);
  }
  catalogueOverrideCache = null;
  discardCatalogueDraft();
}

export async function resetCatalogueOverrideAsync(): Promise<void> {
  if (getPersistenceBackendMode() === 'firestore') {
    await resetCatalogueInFirestore();
    catalogueOverrideCache = null;
    catalogueDraftCache = null;
    return;
  }
  resetCatalogueOverride();
}

export function exportCatalogueBundleForBackup(): {
  published: CatalogueState | null;
  draft: CatalogueState | null;
  versions: CatalogueVersionEntry[];
} {
  return {
    published: catalogueOverrideCache ? structuredClone(catalogueOverrideCache) : null,
    draft: catalogueDraftCache ? structuredClone(catalogueDraftCache) : null,
    versions: structuredClone(catalogueVersionsCache),
  };
}

export async function restoreCatalogueBundleFromBackup(bundle: {
  published: CatalogueState | null;
  draft: CatalogueState | null;
  versions: CatalogueVersionEntry[];
}): Promise<void> {
  if (getPersistenceBackendMode() === 'firestore') {
    for (const v of bundle.versions || []) {
      await saveCatalogueVersionToFirestore(v);
    }
    if (bundle.published) {
      await saveCataloguePublishedToFirestore(bundle.published);
    }
    if (bundle.draft) {
      await saveCatalogueDraftToFirestore(bundle.draft);
    } else {
      await deleteCatalogueDraftFromFirestore();
    }
    catalogueOverrideCache = bundle.published;
    catalogueDraftCache = bundle.draft;
    catalogueVersionsCache = (bundle.versions || []).slice(0, MAX_VERSION_HISTORY);
    return;
  }
  const paths = getCataloguePaths();
  if (bundle.published) {
    writeJsonAtomic(paths.published, bundle.published);
    catalogueOverrideCache = bundle.published;
  }
  if (bundle.draft) {
    writeJsonAtomic(paths.draft, bundle.draft);
    catalogueDraftCache = bundle.draft;
  } else {
    discardCatalogueDraft();
  }
  catalogueVersionsCache = (bundle.versions || []).slice(0, MAX_VERSION_HISTORY);
  writeJsonAtomic(paths.versions, catalogueVersionsCache);
}

function mapDeliveryModeToRoute(
  mode: CatalogueService['deliveryMode']
): 'self_service' | 'assisted' | 'centre_visit' | 'partner' {
  return DELIVERY_MODE_META[mode]?.routeId || 'assisted';
}

function getCategoryName(categories: CatalogueCategory[], categoryId: string): string {
  const cat = categories.find((c) => c.id === categoryId);
  return cat?.shortLabel || cat?.name || 'Digital Services';
}

// Legacy alias map so historical IDs from older PAN/RTO/Identity forms continue resolving accurately
const LEGACY_SERVICE_ALIASES: Record<string, string> = {
  'pan-new': 'pan-card',
  'pan-correction': 'pan-card',
  'aadhaar-update': 'aadhaar-services',
  'passport-fresh': 'passport-services',
  'voter-id': 'voter-id-services',
  'driving-licence': 'driving-licence-services',
  'vehicle-rc': 'vehicle-rc-services',
  'gst-reg': 'gst-services',
  'itr-filing': 'income-tax-services',
  'udyam-reg': 'udyam-msme-registration',
};

export const FEE_CALCULATION_VERSION = '5.1.0';

/**
 * Strictly validates requestMode. Accepts canonical 'pay_now' / 'consult_first'
 * (case-insensitive) and defaults to 'pay_now' ONLY when omitted for legacy callers.
 */
export function normalizeRequestMode(
  raw: unknown
): { ok: true; mode: 'pay_now' | 'consult_first'; explicit: boolean } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, mode: 'pay_now', explicit: false };
  }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: 'Invalid requestMode. Allowed values: "pay_now" or "consult_first".',
    };
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'pay_now' || normalized === 'consult_first') {
    return { ok: true, mode: normalized, explicit: true };
  }
  return {
    ok: false,
    error: `Invalid requestMode "${raw.slice(0, 40)}". Allowed values: "pay_now" or "consult_first".`,
  };
}

/**
 * Dynamically validates service, option, and requestMode against the active published catalogue
 * and computes authoritative server-side fees (never falling back to Pay Now for Consult First).
 */
export function resolveServiceFeeDetailed(
  serviceIdRaw: string,
  optionIdRaw?: string,
  requestModeRaw?: unknown
): { ok: true; fee: ResolvedServiceFee } | { ok: false; status: number; error: string } {
  const cleanId = (serviceIdRaw || '').trim();
  if (!cleanId) {
    return { ok: false, status: 400, error: 'Service ID is required.' };
  }

  const modeParsed = normalizeRequestMode(requestModeRaw);
  if (!modeParsed.ok) {
    return { ok: false, status: 400, error: modeParsed.error };
  }
  const requestMode = modeParsed.mode;

  const catalogue = getActiveCatalogue();
  let service = catalogue.services.find(
    (s) => s.id === cleanId || s.slug === cleanId
  );

  if (!service && LEGACY_SERVICE_ALIASES[cleanId]) {
    const aliasTarget = LEGACY_SERVICE_ALIASES[cleanId];
    service = catalogue.services.find((s) => s.id === aliasTarget || s.slug === aliasTarget);
  }

  if (!service) {
    return {
      ok: false,
      status: 400,
      error: 'Selected service or option is unavailable or not found in the active catalogue.',
    };
  }

  if (!service.active || service.visibility === 'hidden' || service.visibility === 'coming_soon') {
    return {
      ok: false,
      status: 400,
      error: 'Selected service is currently unavailable.',
    };
  }

  const activeOptions = (service.options || []).filter((o) => o.active !== false);
  const selectedOption = optionIdRaw
    ? activeOptions.find((o) => o.id === optionIdRaw)
    : activeOptions[0];

  if (optionIdRaw && activeOptions.length > 0 && !selectedOption) {
    return {
      ok: false,
      status: 400,
      error: 'Selected service option is unavailable or not found in the active catalogue.',
    };
  }

  const standardBaseFee = Math.max(
    0,
    Math.round(selectedOption ? selectedOption.feeAmount : service.baseAssistanceFee || 0)
  );
  const calculatedAtIso = new Date().toISOString();

  let selectedBaseFee = 0;
  let serviceFee = 0;
  let govtFee = 0;
  let gstAmount = 0;
  let totalAmount = 0;

  if (requestMode === 'consult_first') {
    if (service.consultFirstEnabled !== true) {
      return {
        ok: false,
        status: 400,
        error: 'Consult First mode is not enabled for this service.',
      };
    }
    const rawConsultFee = service.consultationFee;
    if (rawConsultFee !== undefined && rawConsultFee !== null) {
      if (typeof rawConsultFee !== 'number' || !Number.isFinite(rawConsultFee) || rawConsultFee < 0) {
        return {
          ok: false,
          status: 400,
          error: 'Consultation fee configuration for this service is invalid.',
        };
      }
      selectedBaseFee = Math.round(rawConsultFee);
    } else {
      // Explicit policy: omitted consultationFee on a consultFirstEnabled service means free consultation (₹0)
      selectedBaseFee = 0;
    }
    // Never add standard option fee or extra charges to Consult First quote
    serviceFee = selectedBaseFee;
    govtFee = 0;
    gstAmount = Math.round(selectedBaseFee * 0.18);
    totalAmount = govtFee + serviceFee + gstAmount;
  } else {
    if (service.payNowEnabled === false) {
      return {
        ok: false,
        status: 400,
        error: 'Pay Now mode is not enabled for this service.',
      };
    }
    selectedBaseFee = standardBaseFee;
    const extra = getServiceExtraChargesTotal(service);
    serviceFee = selectedBaseFee + extra.taxable + extra.nonTaxable;
    govtFee = 0;
    gstAmount = Math.round((selectedBaseFee + extra.taxable) * 0.18);
    totalAmount = govtFee + serviceFee + gstAmount;
  }

  return {
    ok: true,
    fee: {
      serviceId: cleanId,
      optionId: selectedOption?.id || 'default',
      title: service.name,
      optionLabel: selectedOption?.label || service.name,
      categoryLabel: getCategoryName(catalogue.categories, service.categoryId),
      requestMode,
      standardBaseFee,
      selectedBaseFee,
      govtFee,
      serviceFee,
      gstAmount,
      totalAmount,
      currency: 'INR',
      feeCalculationVersion: FEE_CALCULATION_VERSION,
      calculatedAtIso,
      recommendedAssignee: service.assignedTeam || 'Internal Ops',
      serviceRoute: mapDeliveryModeToRoute(service.deliveryMode),
      catalogueVersion: catalogue.publishedVersion ?? 1,
    },
  };
}

export function resolveServiceFee(
  serviceIdRaw: string,
  optionIdRaw?: string,
  requestModeRaw?: unknown
): ResolvedServiceFee | null {
  const result = resolveServiceFeeDetailed(serviceIdRaw, optionIdRaw, requestModeRaw);
  return result.ok ? result.fee : null;
}

// Initialize local disk caches on module load strictly in local_journal mode
if (getPersistenceBackendMode() === 'local_journal') {
  loadCatalogueFromDisk();
}
