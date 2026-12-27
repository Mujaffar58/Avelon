import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_CATALOGUE_V2 } from '../data/newCatalogue';
import {
  CatalogueCategory,
  CatalogueService,
  CatalogueState,
  CatalogueVersionEntry,
} from '../types/catalogue';
import {
  discardAdminCatalogueDraft,
  fetchAdminCatalogueDraft,
  fetchAdminCatalogueVersions,
  fetchCatalogue,
  publishAdminCatalogueDraft,
  resetAdminCatalogue,
  restoreAdminCatalogueVersion,
  saveAdminCatalogue,
  saveAdminCatalogueDraft,
} from '../utils/catalogueApi';
import {
  loadCatalogueFromFirestore,
  resetCatalogueInFirestore,
  saveCatalogueToFirestore,
} from '../services/firestoreSync';
import { useFirebase } from './FirebaseProvider';

const CACHE_KEY = 'avelon_catalogue_v3_cache';

function readCachedCatalogue(): CatalogueState | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CatalogueState;
    if (
      parsed &&
      parsed.version === 2 &&
      Array.isArray(parsed.categories) &&
      Array.isArray(parsed.services)
    ) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeCachedCatalogue(state: CatalogueState): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
}

function sortCategories(cats: CatalogueCategory[]): CatalogueCategory[] {
  return [...cats].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

function sortServices(svcs: CatalogueService[]): CatalogueService[] {
  return [...svcs].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

interface CatalogueContextValue {
  catalogue: CatalogueState;
  categories: CatalogueCategory[];
  activeCategories: CatalogueCategory[];
  services: CatalogueService[];
  activeServices: CatalogueService[];
  draftCatalogue: CatalogueState | null;
  hasDraft: boolean;
  publishedVersion: number;
  versions: CatalogueVersionEntry[];
  loading: boolean;
  saving: boolean;
  refreshCatalogue: () => Promise<void>;
  saveCatalogue: (next: CatalogueState, summary?: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  loadStudioDraft: () => Promise<CatalogueState | null>;
  saveStudioDraft: (next: CatalogueState) => Promise<{ ok: true; draft: CatalogueState } | { ok: false; error: string }>;
  discardStudioDraft: () => Promise<{ ok: true } | { ok: false; error: string }>;
  publishStudioDraft: (next?: CatalogueState, summary?: string) => Promise<{ ok: true; versionEntry: CatalogueVersionEntry } | { ok: false; error: string }>;
  loadStudioVersions: () => Promise<CatalogueVersionEntry[]>;
  restoreStudioVersion: (versionId: string, mode?: 'draft' | 'publish') => Promise<{ ok: true } | { ok: false; error: string }>;
  resetCatalogue: () => Promise<{ ok: true } | { ok: false; error: string }>;
  getCategoryById: (id: string) => CatalogueCategory | undefined;
  getServiceById: (id: string) => CatalogueService | undefined;
  getServiceBySlug: (slug: string) => CatalogueService | undefined;
  getServicesByCategory: (categoryId: string, activeOnly?: boolean) => CatalogueService[];
}

const CatalogueContext = createContext<CatalogueContextValue | null>(null);

export const CatalogueProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isFirebaseAdmin } = useFirebase();
  const [catalogue, setCatalogue] = useState<CatalogueState>(() => {
    const cached = readCachedCatalogue();
    return cached ?? DEFAULT_CATALOGUE_V2;
  });
  const [draftCatalogue, setDraftCatalogue] = useState<CatalogueState | null>(null);
  const [versions, setVersions] = useState<CatalogueVersionEntry[]>([]);
  const [publishedVersion, setPublishedVersion] = useState<number>(1);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const refreshCatalogue = useCallback(async () => {
    setLoading(true);
    try {
      // 1. Prefer backend published catalogue (always reflects Service Studio Publish immediately)
      const res = await fetchCatalogue();
      if (res.ok && res.data && Array.isArray(res.data.categories) && Array.isArray(res.data.services)) {
        setCatalogue(res.data);
        setPublishedVersion(res.data.publishedVersion ?? 1);
        writeCachedCatalogue(res.data);
        return;
      }
      // 2. Fallback to permanent Firestore catalogue
      const cloudCat = (await loadCatalogueFromFirestore()) as CatalogueState | null;
      if (cloudCat && Array.isArray(cloudCat.categories) && Array.isArray(cloudCat.services)) {
        setCatalogue(cloudCat);
        setPublishedVersion(cloudCat.publishedVersion ?? 1);
        writeCachedCatalogue(cloudCat);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCatalogue();
  }, [refreshCatalogue]);

  const saveCatalogue = useCallback(
    async (next: CatalogueState, summary?: string): Promise<{ ok: true } | { ok: false; error: string }> => {
      setSaving(true);
      try {
        let savedData: CatalogueState = next;
        let savedAnywhere = false;

        if (isFirebaseAdmin) {
          try {
            await saveCatalogueToFirestore(next as unknown as Record<string, unknown>);
            savedAnywhere = true;
          } catch (err) {
            return {
              ok: false,
              error: err instanceof Error ? err.message : 'Unable to save catalogue to Firestore.',
            };
          }
        }

        const res = await saveAdminCatalogue(next, summary);
        if (res.ok) {
          savedData = res.data;
          savedAnywhere = true;
        } else if (!savedAnywhere) {
          return res;
        }

        setCatalogue(savedData);
        setPublishedVersion(savedData.publishedVersion ?? publishedVersion);
        setDraftCatalogue(null);
        writeCachedCatalogue(savedData);
        return { ok: true };
      } finally {
        setSaving(false);
      }
    },
    [isFirebaseAdmin, publishedVersion]
  );

  const loadStudioDraft = useCallback(async () => {
    const res = await fetchAdminCatalogueDraft();
    if (res.ok) {
      setDraftCatalogue(res.data.draft);
      setPublishedVersion(res.data.publishedVersion);
      return res.data.draft;
    }
    return null;
  }, []);

  const saveStudioDraft = useCallback(
    async (next: CatalogueState): Promise<{ ok: true; draft: CatalogueState } | { ok: false; error: string }> => {
      setSaving(true);
      try {
        const res = await saveAdminCatalogueDraft(next);
        if (res.ok) {
          setDraftCatalogue(res.data);
          return { ok: true, draft: res.data };
        }
        return res;
      } finally {
        setSaving(false);
      }
    },
    []
  );

  const discardStudioDraft = useCallback(async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    setSaving(true);
    try {
      const res = await discardAdminCatalogueDraft();
      if (res.ok) {
        setDraftCatalogue(null);
      }
      return res;
    } finally {
      setSaving(false);
    }
  }, []);

  const publishStudioDraft = useCallback(
    async (
      next?: CatalogueState,
      summary?: string
    ): Promise<{ ok: true; versionEntry: CatalogueVersionEntry } | { ok: false; error: string }> => {
      setSaving(true);
      try {
        const res = await publishAdminCatalogueDraft(next, summary);
        if (!res.ok) return res;

        if (isFirebaseAdmin) {
          try {
            await saveCatalogueToFirestore(res.data.catalogue as unknown as Record<string, unknown>);
          } catch {
            // non-blocking mirror if Firestore admin session unavailable
          }
        }

        setCatalogue(res.data.catalogue);
        setPublishedVersion(res.data.versionEntry.versionNumber);
        setDraftCatalogue(null);
        setVersions((prev) => [res.data.versionEntry, ...prev.filter((v) => v.versionId !== res.data.versionEntry.versionId)]);
        writeCachedCatalogue(res.data.catalogue);
        return { ok: true, versionEntry: res.data.versionEntry };
      } finally {
        setSaving(false);
      }
    },
    [isFirebaseAdmin]
  );

  const loadStudioVersions = useCallback(async () => {
    const res = await fetchAdminCatalogueVersions();
    if (res.ok) {
      setVersions(res.data.versions);
      setPublishedVersion(res.data.publishedVersion);
      return res.data.versions;
    }
    return [];
  }, []);

  const restoreStudioVersion = useCallback(
    async (versionId: string, mode: 'draft' | 'publish' = 'draft'): Promise<{ ok: true } | { ok: false; error: string }> => {
      setSaving(true);
      try {
        const res = await restoreAdminCatalogueVersion(versionId, mode);
        if (!res.ok) return res;
        if (res.data.mode === 'publish' && res.data.catalogue) {
          setCatalogue(res.data.catalogue);
          setPublishedVersion(res.data.catalogue.publishedVersion ?? publishedVersion);
          setDraftCatalogue(null);
          writeCachedCatalogue(res.data.catalogue);
          if (res.data.versionEntry) {
            const entry = res.data.versionEntry;
            setVersions((prev) => [entry, ...prev.filter((v) => v.versionId !== entry.versionId)]);
          }
        } else if (res.data.draft) {
          setDraftCatalogue(res.data.draft);
        }
        return { ok: true };
      } finally {
        setSaving(false);
      }
    },
    [publishedVersion]
  );

  const resetCatalogue = useCallback(async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    setSaving(true);
    try {
      let resetAnywhere = false;
      if (isFirebaseAdmin) {
        try {
          await resetCatalogueInFirestore();
          resetAnywhere = true;
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Unable to reset catalogue in Firestore.',
          };
        }
      }
      const res = await resetAdminCatalogue();
      if (res.ok) resetAnywhere = true;
      else if (!resetAnywhere) return res;

      setCatalogue(DEFAULT_CATALOGUE_V2);
      setDraftCatalogue(null);
      setPublishedVersion(1);
      writeCachedCatalogue(DEFAULT_CATALOGUE_V2);
      return { ok: true };
    } finally {
      setSaving(false);
    }
  }, [isFirebaseAdmin]);

  const categories = useMemo(() => sortCategories(catalogue.categories), [catalogue.categories]);
  const activeCategories = useMemo(
    () => categories.filter((c) => c.active),
    [categories]
  );
  const services = useMemo(() => sortServices(catalogue.services), [catalogue.services]);
  const activeServices = useMemo(() => {
    const activeCatIds = new Set(activeCategories.map((c) => c.id));
    return services.filter(
      (s) => s.active && s.visibility !== 'hidden' && activeCatIds.has(s.categoryId)
    );
  }, [services, activeCategories]);

  const categoryMap = useMemo(() => {
    const map = new Map<string, CatalogueCategory>();
    for (const c of categories) map.set(c.id, c);
    return map;
  }, [categories]);

  const serviceMap = useMemo(() => {
    const map = new Map<string, CatalogueService>();
    for (const s of services) map.set(s.id, s);
    return map;
  }, [services]);

  const serviceSlugMap = useMemo(() => {
    const map = new Map<string, CatalogueService>();
    for (const s of services) map.set(s.slug, s);
    return map;
  }, [services]);

  const getCategoryById = useCallback((id: string) => categoryMap.get(id), [categoryMap]);
  const getServiceById = useCallback((id: string) => serviceMap.get(id), [serviceMap]);
  const getServiceBySlug = useCallback((slug: string) => serviceSlugMap.get(slug), [serviceSlugMap]);
  const getServicesByCategory = useCallback(
    (categoryId: string, activeOnly = true) =>
      (activeOnly ? activeServices : services).filter((s) => s.categoryId === categoryId),
    [activeServices, services]
  );

  const value = useMemo<CatalogueContextValue>(
    () => ({
      catalogue,
      categories,
      activeCategories,
      services,
      activeServices,
      draftCatalogue,
      hasDraft: Boolean(draftCatalogue),
      publishedVersion,
      versions,
      loading,
      saving,
      refreshCatalogue,
      saveCatalogue,
      loadStudioDraft,
      saveStudioDraft,
      discardStudioDraft,
      publishStudioDraft,
      loadStudioVersions,
      restoreStudioVersion,
      resetCatalogue,
      getCategoryById,
      getServiceById,
      getServiceBySlug,
      getServicesByCategory,
    }),
    [
      catalogue,
      categories,
      activeCategories,
      services,
      activeServices,
      draftCatalogue,
      publishedVersion,
      versions,
      loading,
      saving,
      refreshCatalogue,
      saveCatalogue,
      loadStudioDraft,
      saveStudioDraft,
      discardStudioDraft,
      publishStudioDraft,
      loadStudioVersions,
      restoreStudioVersion,
      resetCatalogue,
      getCategoryById,
      getServiceById,
      getServiceBySlug,
      getServicesByCategory,
    ]
  );

  return <CatalogueContext.Provider value={value}>{children}</CatalogueContext.Provider>;
};

export function useCatalogue(): CatalogueContextValue {
  const ctx = useContext(CatalogueContext);
  if (!ctx) {
    throw new Error('useCatalogue must be used inside CatalogueProvider');
  }
  return ctx;
}
