import fs from 'fs';
import {
  CATALOGUE_DATA_DIR,
  CATALOGUE_DRAFT_FILE_PATH,
  CATALOGUE_FILE_PATH,
  CATALOGUE_VERSIONS_FILE_PATH,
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

const MAX_VERSION_HISTORY = 25;

let catalogueOverrideCache: CatalogueState | null = null;
let catalogueDraftCache: CatalogueState | null = null;
let catalogueVersionsCache: CatalogueVersionEntry[] = [];

function ensureDataDir(): void {
  if (!fs.existsSync(CATALOGUE_DATA_DIR)) {
    fs.mkdirSync(CATALOGUE_DATA_DIR, { recursive: true });
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDataDir();
  const tmpFile = `${filePath}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, filePath);
}

function isValidCatalogueShape(parsed: unknown): parsed is CatalogueState {
  if (!parsed || typeof parsed !== 'object') return false;
  const obj = parsed as CatalogueState;
  return obj.version === 2 && Array.isArray(obj.categories) && Array.isArray(obj.services);
}

export function loadCatalogueFromDisk(): void {
  try {
    if (!fs.existsSync(CATALOGUE_FILE_PATH)) {
      catalogueOverrideCache = null;
    } else {
      const raw = fs.readFileSync(CATALOGUE_FILE_PATH, 'utf8');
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
    if (fs.existsSync(CATALOGUE_DRAFT_FILE_PATH)) {
      const raw = fs.readFileSync(CATALOGUE_DRAFT_FILE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      catalogueDraftCache = isValidCatalogueShape(parsed) ? parsed : null;
    } else {
      catalogueDraftCache = null;
    }
  } catch {
    catalogueDraftCache = null;
  }

  try {
    if (fs.existsSync(CATALOGUE_VERSIONS_FILE_PATH)) {
      const raw = fs.readFileSync(CATALOGUE_VERSIONS_FILE_PATH, 'utf8');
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
  writeJsonAtomic(CATALOGUE_DRAFT_FILE_PATH, data);
  catalogueDraftCache = data;
  return data;
}

export function discardCatalogueDraft(): void {
  if (fs.existsSync(CATALOGUE_DRAFT_FILE_PATH)) {
    fs.unlinkSync(CATALOGUE_DRAFT_FILE_PATH);
  }
  catalogueDraftCache = null;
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
  writeJsonAtomic(CATALOGUE_FILE_PATH, data);
  catalogueOverrideCache = data;
  return data;
}

export function publishCatalogueSnapshot(input: {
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

  // Persist published catalogue, append version entry, and clear draft atomically
  writeJsonAtomic(CATALOGUE_FILE_PATH, published);
  catalogueOverrideCache = published;

  catalogueVersionsCache = [versionEntry, ...catalogueVersionsCache].slice(0, MAX_VERSION_HISTORY);
  writeJsonAtomic(CATALOGUE_VERSIONS_FILE_PATH, catalogueVersionsCache);

  discardCatalogueDraft();

  return { published, versionEntry };
}

export function resetCatalogueOverride(): void {
  if (fs.existsSync(CATALOGUE_FILE_PATH)) {
    fs.unlinkSync(CATALOGUE_FILE_PATH);
  }
  catalogueOverrideCache = null;
  discardCatalogueDraft();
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

/**
 * Dynamically validates any service & option against the active published catalogue
 * (all categories, services, extra charges, and admin-edited pricing/options).
 */
export function resolveServiceFee(
  serviceIdRaw: string,
  optionIdRaw?: string
): ResolvedServiceFee | null {
  const cleanId = (serviceIdRaw || '').trim();
  if (!cleanId) return null;

  const catalogue = getActiveCatalogue();
  let service = catalogue.services.find(
    (s) => s.id === cleanId || s.slug === cleanId
  );

  if (!service && LEGACY_SERVICE_ALIASES[cleanId]) {
    const aliasTarget = LEGACY_SERVICE_ALIASES[cleanId];
    service = catalogue.services.find((s) => s.id === aliasTarget || s.slug === aliasTarget);
  }

  if (!service) return null;

  // Reject inactive or hidden/coming_soon services on new submissions
  if (!service.active || service.visibility === 'hidden' || service.visibility === 'coming_soon') {
    return null;
  }

  const activeOptions = (service.options || []).filter((o) => o.active !== false);
  const selectedOption = optionIdRaw
    ? activeOptions.find((o) => o.id === optionIdRaw)
    : activeOptions[0];

  if (optionIdRaw && activeOptions.length > 0 && !selectedOption) {
    return null;
  }

  const baseFee = Math.max(
    0,
    Math.round(selectedOption ? selectedOption.feeAmount : service.baseAssistanceFee || 0)
  );
  const extra = getServiceExtraChargesTotal(service);
  const serviceFee = baseFee + extra.taxable + extra.nonTaxable;
  const govtFee = 0; // Official govt/statutory fees are quoted transparently per option/authority
  const gstAmount = Math.round((baseFee + extra.taxable) * 0.18);
  const totalAmount = govtFee + serviceFee + gstAmount;

  return {
    serviceId: cleanId,
    optionId: selectedOption?.id || 'default',
    title: service.name,
    optionLabel: selectedOption?.label || service.name,
    categoryLabel: getCategoryName(catalogue.categories, service.categoryId),
    govtFee,
    serviceFee,
    gstAmount,
    totalAmount,
    recommendedAssignee: service.assignedTeam || 'Internal Ops',
    serviceRoute: mapDeliveryModeToRoute(service.deliveryMode),
  };
}

// Initialize override/draft/version caches on boot
loadCatalogueFromDisk();
