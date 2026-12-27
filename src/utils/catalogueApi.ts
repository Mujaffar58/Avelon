import { CatalogueState, CatalogueVersionEntry } from '../types/catalogue';
import { getIdentityHeaders, notifySessionMismatch } from './authApi';

export type CatalogueApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

function handleMismatchIfNeeded(res: Response, data: { sessionMismatch?: boolean }) {
  if (res.status === 409 && data.sessionMismatch === true) {
    notifySessionMismatch();
  }
}

export async function fetchCatalogue(): Promise<CatalogueApiResult<CatalogueState | null>> {
  try {
    const res = await fetch('/api/catalogue', { credentials: 'include' });
    const data = (await res.json().catch(() => ({}))) as {
      catalogue?: CatalogueState | null;
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, error: data.error || 'Unable to load service catalogue.' };
    }
    return { ok: true, data: data.catalogue ?? null };
  } catch {
    return { ok: false, error: 'Network error while loading service catalogue.' };
  }
}

export async function saveAdminCatalogue(
  catalogue: CatalogueState,
  summary?: string
): Promise<CatalogueApiResult<CatalogueState>> {
  try {
    const res = await fetch('/api/admin/catalogue', {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getIdentityHeaders('admin'),
      },
      body: JSON.stringify({ catalogue, summary }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      catalogue?: CatalogueState;
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok || !data.catalogue) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to save service catalogue.' };
    }
    return { ok: true, data: data.catalogue };
  } catch {
    return { ok: false, error: 'Network error while saving service catalogue.' };
  }
}

export async function fetchAdminCatalogueDraft(): Promise<
  CatalogueApiResult<{ draft: CatalogueState | null; publishedVersion: number }>
> {
  try {
    const res = await fetch('/api/admin/catalogue/draft', {
      credentials: 'include',
      headers: { ...getIdentityHeaders('admin') },
    });
    const data = (await res.json().catch(() => ({}))) as {
      draft?: CatalogueState | null;
      publishedVersion?: number;
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to load draft.' };
    }
    return {
      ok: true,
      data: {
        draft: data.draft ?? null,
        publishedVersion: Number(data.publishedVersion) || 1,
      },
    };
  } catch {
    return { ok: false, error: 'Network error while loading Service Studio draft.' };
  }
}

export async function saveAdminCatalogueDraft(
  catalogue: CatalogueState
): Promise<CatalogueApiResult<CatalogueState>> {
  try {
    const res = await fetch('/api/admin/catalogue/draft', {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getIdentityHeaders('admin'),
      },
      body: JSON.stringify({ catalogue }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      draft?: CatalogueState;
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok || !data.draft) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to save draft.' };
    }
    return { ok: true, data: data.draft };
  } catch {
    return { ok: false, error: 'Network error while saving Service Studio draft.' };
  }
}

export async function discardAdminCatalogueDraft(): Promise<CatalogueApiResult<{ ok: true }>> {
  try {
    const res = await fetch('/api/admin/catalogue/draft', {
      method: 'DELETE',
      credentials: 'include',
      headers: { ...getIdentityHeaders('admin') },
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to discard draft.' };
    }
    return { ok: true, data: { ok: true } };
  } catch {
    return { ok: false, error: 'Network error while discarding draft.' };
  }
}

export async function publishAdminCatalogueDraft(
  catalogue?: CatalogueState,
  summary?: string
): Promise<CatalogueApiResult<{ catalogue: CatalogueState; versionEntry: CatalogueVersionEntry }>> {
  try {
    const res = await fetch('/api/admin/catalogue/publish', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getIdentityHeaders('admin'),
      },
      body: JSON.stringify({ catalogue, summary }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      catalogue?: CatalogueState;
      versionEntry?: CatalogueVersionEntry;
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok || !data.catalogue || !data.versionEntry) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to publish draft.' };
    }
    return { ok: true, data: { catalogue: data.catalogue, versionEntry: data.versionEntry } };
  } catch {
    return { ok: false, error: 'Network error while publishing Service Studio changes.' };
  }
}

export async function fetchAdminCatalogueVersions(): Promise<
  CatalogueApiResult<{ versions: CatalogueVersionEntry[]; publishedVersion: number }>
> {
  try {
    const res = await fetch('/api/admin/catalogue/versions', {
      credentials: 'include',
      headers: { ...getIdentityHeaders('admin') },
    });
    const data = (await res.json().catch(() => ({}))) as {
      versions?: CatalogueVersionEntry[];
      publishedVersion?: number;
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to load version history.' };
    }
    return {
      ok: true,
      data: {
        versions: Array.isArray(data.versions) ? data.versions : [],
        publishedVersion: Number(data.publishedVersion) || 1,
      },
    };
  } catch {
    return { ok: false, error: 'Network error while loading version history.' };
  }
}

export async function restoreAdminCatalogueVersion(
  versionId: string,
  mode: 'draft' | 'publish' = 'draft'
): Promise<CatalogueApiResult<{ mode: 'draft' | 'publish'; catalogue?: CatalogueState; draft?: CatalogueState; versionEntry?: CatalogueVersionEntry }>> {
  try {
    const res = await fetch(`/api/admin/catalogue/versions/${encodeURIComponent(versionId)}/restore`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getIdentityHeaders('admin'),
      },
      body: JSON.stringify({ mode }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      mode?: 'draft' | 'publish';
      catalogue?: CatalogueState;
      draft?: CatalogueState;
      versionEntry?: CatalogueVersionEntry;
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok || !data.mode) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to restore version.' };
    }
    return {
      ok: true,
      data: {
        mode: data.mode,
        catalogue: data.catalogue,
        draft: data.draft,
        versionEntry: data.versionEntry,
      },
    };
  } catch {
    return { ok: false, error: 'Network error while restoring version.' };
  }
}

export async function resetAdminCatalogue(): Promise<CatalogueApiResult<{ ok: true }>> {
  try {
    const res = await fetch('/api/admin/catalogue/reset', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getIdentityHeaders('admin'),
      },
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      sessionMismatch?: boolean;
    };
    if (!res.ok) {
      handleMismatchIfNeeded(res, data);
      return { ok: false, error: data.error || 'Unable to reset service catalogue.' };
    }
    return { ok: true, data: { ok: true } };
  } catch {
    return { ok: false, error: 'Network error while resetting service catalogue.' };
  }
}
