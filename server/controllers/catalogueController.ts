import type { Response } from 'express';
import {
  discardCatalogueDraftAsync,
  getActiveCatalogue,
  getCatalogueDraft,
  getCatalogueOverride,
  getCatalogueVersionById,
  listCatalogueVersions,
  publishCatalogueSnapshotAsync,
  resetCatalogueOverrideAsync,
  saveCatalogueDraftAsync,
} from '../repositories/catalogueRepo.js';
import { PersistenceUnavailableError } from '../repositories/persistence.js';
import { logAuditAsync } from '../repositories/store.js';
import type { CatalogueState } from '../../src/types/catalogue.js';
import type { AuthedRequest } from '../types/index.js';
import { logger } from '../utils/logger.js';
import { validateCataloguePayload } from '../validators/index.js';

function handleCataloguePersistenceError(
  res: Response,
  err: unknown,
  event: string,
  fallbackMessage: string
) {
  logger.warn(event, {
    error: err instanceof Error ? err.message : String(err),
  });
  if (err instanceof PersistenceUnavailableError) {
    return res.status(503).json({
      error: 'Durable data storage is temporarily unavailable. Your catalogue change was not saved.',
      code: 'PERSISTENCE_UNAVAILABLE',
    });
  }
  return res.status(500).json({ error: fallbackMessage });
}

export function handleGetCatalogue(_req: AuthedRequest, res: Response) {
  return res.json({ catalogue: getCatalogueOverride() });
}

export function handleGetActiveCatalogueSummary(_req: AuthedRequest, res: Response) {
  const active = getActiveCatalogue();
  return res.json({
    categoriesCount: active.categories.length,
    servicesCount: active.services.length,
    activeServicesCount: active.services.filter((s) => s.active).length,
    publishedVersion: active.publishedVersion ?? 1,
    hasDraft: Boolean(getCatalogueDraft()),
    usingOverride: Boolean(getCatalogueOverride()),
  });
}

export async function handleSaveAdminCatalogue(req: AuthedRequest, res: Response) {
  const validated = validateCataloguePayload(req.body?.catalogue);
  if (!validated.ok) {
    return res.status(validated.status).json({ error: validated.error });
  }
  const summary =
    typeof req.body?.summary === 'string' && req.body.summary.trim()
      ? req.body.summary.trim().slice(0, 240)
      : 'Updated and published catalogue';

  try {
    const { published, versionEntry } = await publishCatalogueSnapshotAsync({
      catalogue: validated.catalogue as unknown as CatalogueState,
      publishedBy: req.user?.email || 'admin',
      summary,
    });
    await logAuditAsync({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'catalogue_updated',
      targetSummary: `v${versionEntry.versionNumber}: ${published.categories.length} categories, ${published.services.length} services`,
      outcome: 'success',
    });
    return res.json({
      catalogue: published,
      versionEntry: {
        versionId: versionEntry.versionId,
        versionNumber: versionEntry.versionNumber,
        publishedAtIso: versionEntry.publishedAtIso,
        publishedBy: versionEntry.publishedBy,
        summary: versionEntry.summary,
        categoriesCount: versionEntry.categoriesCount,
        servicesCount: versionEntry.servicesCount,
      },
    });
  } catch (err) {
    return handleCataloguePersistenceError(
      res,
      err,
      'catalogue_persist_failed',
      'Unable to persist service catalogue on server.'
    );
  }
}

export function handleGetCatalogueDraft(_req: AuthedRequest, res: Response) {
  return res.json({
    draft: getCatalogueDraft(),
    publishedVersion: getActiveCatalogue().publishedVersion ?? 1,
  });
}

export async function handleSaveCatalogueDraft(req: AuthedRequest, res: Response) {
  const validated = validateCataloguePayload(req.body?.catalogue);
  if (!validated.ok) {
    return res.status(validated.status).json({ error: validated.error });
  }
  const saved: CatalogueState = {
    ...(validated.catalogue as unknown as CatalogueState),
    version: 2,
    updatedAtIso: new Date().toISOString(),
    updatedBy: req.user?.email || 'admin',
  };
  try {
    await saveCatalogueDraftAsync(saved);
    await logAuditAsync({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'catalogue_draft_saved',
      targetSummary: `Draft saved (${saved.categories.length} categories, ${saved.services.length} services)`,
      outcome: 'success',
    });
    return res.json({ draft: saved });
  } catch (err) {
    return handleCataloguePersistenceError(
      res,
      err,
      'catalogue_draft_persist_failed',
      'Unable to save Service Studio draft.'
    );
  }
}

export async function handleDiscardCatalogueDraft(req: AuthedRequest, res: Response) {
  try {
    await discardCatalogueDraftAsync();
    await logAuditAsync({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'catalogue_draft_discarded',
      targetSummary: 'Discarded unpublished Service Studio draft',
      outcome: 'warning',
    });
    return res.json({ ok: true });
  } catch (err) {
    return handleCataloguePersistenceError(
      res,
      err,
      'catalogue_draft_discard_failed',
      'Unable to discard Service Studio draft.'
    );
  }
}

export async function handlePublishCatalogueDraft(req: AuthedRequest, res: Response) {
  const incoming = req.body?.catalogue;
  let sourceCatalogue: CatalogueState | null = null;
  if (incoming) {
    const validated = validateCataloguePayload(incoming);
    if (!validated.ok) {
      return res.status(validated.status).json({ error: validated.error });
    }
    sourceCatalogue = validated.catalogue as unknown as CatalogueState;
  } else {
    sourceCatalogue = getCatalogueDraft();
  }

  if (!sourceCatalogue) {
    return res.status(400).json({ error: 'No draft changes found to publish.' });
  }

  const summary =
    typeof req.body?.summary === 'string' && req.body.summary.trim()
      ? req.body.summary.trim().slice(0, 240)
      : 'Published Service Studio draft';

  try {
    const { published, versionEntry } = await publishCatalogueSnapshotAsync({
      catalogue: sourceCatalogue,
      publishedBy: req.user?.email || 'admin',
      summary,
    });
    await logAuditAsync({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'catalogue_published',
      targetSummary: `Published v${versionEntry.versionNumber}: ${versionEntry.summary}`,
      outcome: 'success',
    });
    return res.json({
      catalogue: published,
      versionEntry: {
        versionId: versionEntry.versionId,
        versionNumber: versionEntry.versionNumber,
        publishedAtIso: versionEntry.publishedAtIso,
        publishedBy: versionEntry.publishedBy,
        summary: versionEntry.summary,
        categoriesCount: versionEntry.categoriesCount,
        servicesCount: versionEntry.servicesCount,
      },
    });
  } catch (err) {
    return handleCataloguePersistenceError(
      res,
      err,
      'catalogue_publish_failed',
      'Unable to publish Service Studio updates.'
    );
  }
}

export function handleListCatalogueVersions(_req: AuthedRequest, res: Response) {
  return res.json({
    versions: listCatalogueVersions(false),
    publishedVersion: getActiveCatalogue().publishedVersion ?? 1,
  });
}

export async function handleRestoreCatalogueVersion(req: AuthedRequest, res: Response) {
  const versionId = String(req.params.versionId || '').trim();
  const entry = getCatalogueVersionById(versionId);
  if (!entry || !entry.snapshot) {
    return res.status(404).json({ error: 'Requested version snapshot was not found.' });
  }
  const mode = req.body?.mode === 'publish' ? 'publish' : 'draft';
  try {
    if (mode === 'publish') {
      const { published, versionEntry } = await publishCatalogueSnapshotAsync({
        catalogue: entry.snapshot,
        publishedBy: req.user?.email || 'admin',
        summary: `Restored from v${entry.versionNumber}`,
      });
      await logAuditAsync({
        actorId: req.user!.id,
        actorLabel: req.user!.fullName,
        actorRole: 'admin',
        action: 'catalogue_version_restored',
        targetSummary: `Restored & published v${entry.versionNumber} as v${versionEntry.versionNumber}`,
        outcome: 'warning',
      });
      return res.json({
        mode: 'publish',
        catalogue: published,
        versionEntry: {
          versionId: versionEntry.versionId,
          versionNumber: versionEntry.versionNumber,
          publishedAtIso: versionEntry.publishedAtIso,
          publishedBy: versionEntry.publishedBy,
          summary: versionEntry.summary,
          categoriesCount: versionEntry.categoriesCount,
          servicesCount: versionEntry.servicesCount,
        },
      });
    }
    const restoredDraft: CatalogueState = {
      ...entry.snapshot,
      updatedAtIso: new Date().toISOString(),
      updatedBy: req.user?.email || 'admin',
    };
    await saveCatalogueDraftAsync(restoredDraft);
    await logAuditAsync({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'catalogue_version_restored',
      targetSummary: `Restored v${entry.versionNumber} into draft for preview`,
      outcome: 'success',
    });
    return res.json({ mode: 'draft', draft: restoredDraft });
  } catch (err) {
    return handleCataloguePersistenceError(
      res,
      err,
      'catalogue_restore_failed',
      'Unable to restore catalogue version.'
    );
  }
}

export async function handleResetAdminCatalogue(req: AuthedRequest, res: Response) {
  try {
    await resetCatalogueOverrideAsync();
    await logAuditAsync({
      actorId: req.user!.id,
      actorLabel: req.user!.fullName,
      actorRole: 'admin',
      action: 'catalogue_reset',
      targetSummary: 'Service catalogue reset to approved baseline',
      outcome: 'warning',
    });
    return res.json({ ok: true });
  } catch (err) {
    return handleCataloguePersistenceError(
      res,
      err,
      'catalogue_reset_failed',
      'Unable to reset service catalogue.'
    );
  }
}
