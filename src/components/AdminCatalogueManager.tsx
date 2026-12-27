import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  FolderPlus,
  History,
  Layers,
  Loader2,
  MousePointerClick,
  Plus,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  Workflow,
  X,
} from 'lucide-react';
import { useCatalogue } from '../context/CatalogueContext';
import { CardStyle } from '../types/avelon';
import {
  AssignedTeamOption,
  CatalogueCategory,
  CatalogueService,
  CatalogueState,
  DEFAULT_CUSTOMER_STATUSES,
  DEFAULT_PROCESSING_STAGES,
  DELIVERY_MODE_META,
  DeliveryMode,
  getServiceExtraChargesTotal,
  getServiceFeeRange,
  ServiceExtraCharge,
  ServiceOptionConfig,
  ServiceVisibility,
  SimpleDocConfig,
  slugifyCatalogueId,
} from '../types/catalogue';
import { AVAILABLE_CATEGORY_ICONS, getCatalogueIcon } from './ServiceIcon';
import { FieldBuilderPanel } from './service-studio/FieldBuilderPanel';
import { ButtonsWorkflowPanel } from './service-studio/ButtonsWorkflowPanel';
import { LivePreviewPanel } from './service-studio/LivePreviewPanel';
import { VersionsModal } from './service-studio/VersionsModal';

const ASSIGNED_TEAMS: AssignedTeamOption[] = [
  'Internal Ops',
  'CA Partner',
  'RTO Specialist',
  'Cyber Cafe Agent',
  'Insurance & Loan Partner',
];

const DELIVERY_MODES: DeliveryMode[] = [
  'online',
  'assisted_online',
  'verification_or_visit',
  'partner_required',
];

const VISIBILITY_OPTIONS: { value: ServiceVisibility; label: string; hint: string }[] = [
  { value: 'public', label: 'Public', hint: 'Visible & open for requests' },
  { value: 'coming_soon', label: 'Coming Soon', hint: 'Visible with coming soon screen' },
  { value: 'hidden', label: 'Hidden', hint: 'Hidden from customer catalogue' },
];

type StudioTab = 'overview' | 'form' | 'validation' | 'buttons' | 'workflow' | 'preview';

interface AdminCatalogueManagerProps {
  cardStyle: CardStyle | string;
}

function cloneState<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function makeUniqueId(base: string, existingIds: Set<string>, fallback: string): string {
  const clean = slugifyCatalogueId(base, fallback);
  if (!existingIds.has(clean)) return clean;
  let i = 2;
  while (existingIds.has(`${clean}-${i}`)) i += 1;
  return `${clean}-${i}`;
}

export const AdminCatalogueManager: React.FC<AdminCatalogueManagerProps> = ({ cardStyle }) => {
  const {
    catalogue,
    draftCatalogue,
    hasDraft,
    publishedVersion,
    versions,
    saving,
    loadStudioDraft,
    saveStudioDraft,
    discardStudioDraft,
    publishStudioDraft,
    loadStudioVersions,
    restoreStudioVersion,
    resetCatalogue,
  } = useCatalogue();

  // Local working draft copy inside Service Studio
  const [workingState, setWorkingState] = useState<CatalogueState>(() =>
    cloneState(draftCatalogue ?? catalogue)
  );
  const [isDirty, setIsDirty] = useState(false);

  const [section, setSection] = useState<'services' | 'categories'>('services');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'hidden' | 'coming_soon'>('all');

  const [editingService, setEditingService] = useState<CatalogueService | null>(null);
  const [isNewService, setIsNewService] = useState(false);
  const [studioTab, setStudioTab] = useState<StudioTab>('overview');
  const [newHighlightText, setNewHighlightText] = useState('');

  const [editingCategory, setEditingCategory] = useState<CatalogueCategory | null>(null);
  const [isNewCategory, setIsNewCategory] = useState(false);

  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSummary, setPublishSummary] = useState('');
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4200);
  };

  // Load persisted server draft & versions on mount
  useEffect(() => {
    let active = true;
    (async () => {
      const serverDraft = await loadStudioDraft();
      if (!active) return;
      if (serverDraft) {
        setWorkingState(cloneState(serverDraft));
        setIsDirty(false);
      }
      await loadStudioVersions();
    })();
    return () => {
      active = false;
    };
  }, [loadStudioDraft, loadStudioVersions]);

  // Keep working copy aligned if catalogue loads fresh and user has no unsaved edits / draft
  useEffect(() => {
    if (!isDirty && !hasDraft && !editingService && !editingCategory) {
      setWorkingState(cloneState(catalogue));
    }
  }, [catalogue, isDirty, hasDraft, editingService, editingCategory]);

  const categories = useMemo(
    () =>
      [...workingState.categories].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
      ),
    [workingState.categories]
  );

  const services = useMemo(
    () =>
      [...workingState.services].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
      ),
    [workingState.services]
  );

  const categoryMap = useMemo(() => {
    const map = new Map<string, CatalogueCategory>();
    for (const c of categories) map.set(c.id, c);
    return map;
  }, [categories]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return services.filter((s) => {
      if (categoryFilter !== 'all' && s.categoryId !== categoryFilter) return false;
      if (statusFilter === 'active' && !s.active) return false;
      if (statusFilter === 'inactive' && s.active) return false;
      if (statusFilter === 'hidden' && s.visibility !== 'hidden') return false;
      if (statusFilter === 'coming_soon' && s.visibility !== 'coming_soon') return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.shortName.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.tagline.toLowerCase().includes(q) ||
        s.authorityName.toLowerCase().includes(q)
      );
    });
  }, [services, search, categoryFilter, statusFilter]);

  const applyWorkingMutation = (updater: (prev: CatalogueState) => CatalogueState) => {
    setWorkingState((prev) => updater(prev));
    setIsDirty(true);
  };

  // Helper: sync current editing service into workingState
  const mergeServiceIntoState = (state: CatalogueState, svc: CatalogueService, isNew: boolean): CatalogueState => {
    const existingIdx = state.services.findIndex((s) => s.id === svc.id);
    if (isNew && existingIdx === -1) {
      return { ...state, services: [...state.services, svc] };
    }
    if (existingIdx >= 0) {
      const next = [...state.services];
      next[existingIdx] = svc;
      return { ...state, services: next };
    }
    return { ...state, services: [...state.services, svc] };
  };

  const handleSaveDraft = async (overrideState?: CatalogueState) => {
    let payload = overrideState ?? workingState;
    if (!overrideState && editingService) {
      payload = mergeServiceIntoState(payload, editingService, isNewService);
      setWorkingState(payload);
      setIsNewService(false);
    }
    const res = await saveStudioDraft(payload);
    if (res.ok) {
      setIsDirty(false);
      showToast('ok', 'Draft saved safely. Customers will not see changes until you publish.');
    } else {
      showToast('err', res.error);
    }
  };

  const handlePublishLive = async () => {
    let payload = workingState;
    if (editingService) {
      payload = mergeServiceIntoState(payload, editingService, isNewService);
      setWorkingState(payload);
      setIsNewService(false);
    }
    const summary = publishSummary.trim() || `Service Studio update (${payload.services.length} services)`;
    const res = await publishStudioDraft(payload, summary);
    if (res.ok) {
      setIsDirty(false);
      setPublishOpen(false);
      setPublishSummary('');
      showToast('ok', `Published v${res.versionEntry.versionNumber} live to all customers.`);
    } else {
      showToast('err', res.error);
    }
  };

  const handleDiscardDraft = async () => {
    const res = await discardStudioDraft();
    if (res.ok) {
      setWorkingState(cloneState(catalogue));
      setIsDirty(false);
      setEditingService(null);
      setConfirmDiscard(false);
      showToast('ok', 'Draft discarded. Restored to currently published live version.');
    } else {
      showToast('err', res.error);
    }
  };

  const handleOpenVersions = async () => {
    setVersionsOpen(true);
    setLoadingVersions(true);
    await loadStudioVersions();
    setLoadingVersions(false);
  };

  const handleRestoreVersion = async (versionId: string, mode: 'draft' | 'publish') => {
    const res = await restoreStudioVersion(versionId, mode);
    if (res.ok) {
      const freshDraft = mode === 'draft' ? await loadStudioDraft() : null;
      if (mode === 'draft' && freshDraft) {
        setWorkingState(cloneState(freshDraft));
        setIsDirty(false);
        showToast('ok', 'Snapshot restored into your Draft. Review and publish when ready.');
      } else {
        setIsDirty(false);
        showToast('ok', 'Snapshot restored and published live.');
      }
      setEditingService(null);
      setVersionsOpen(false);
    } else {
      showToast('err', res.error);
    }
  };

  const handleResetDefault = async () => {
    const res = await resetCatalogue();
    if (res.ok) {
      setIsDirty(false);
      setEditingService(null);
      setConfirmReset(false);
      showToast('ok', 'Catalogue reset to default seed.');
    } else {
      showToast('err', res.error);
    }
  };

  // --- Category CRUD ---
  const openNewCategory = () => {
    setEditingCategory({
      id: '',
      name: '',
      shortLabel: '',
      slug: '',
      description: '',
      icon: 'FileText',
      sortOrder: categories.length + 1,
      active: true,
    });
    setIsNewCategory(true);
  };

  const handleSaveCategory = () => {
    if (!editingCategory || !editingCategory.name.trim()) {
      showToast('err', 'Category name is required.');
      return;
    }
    const existingIds = new Set(categories.map((c) => c.id));
    const finalId = isNewCategory
      ? makeUniqueId(editingCategory.name, existingIds, 'category')
      : editingCategory.id;
    const saved: CatalogueCategory = {
      ...editingCategory,
      id: finalId,
      slug: editingCategory.slug.trim() || slugifyCatalogueId(editingCategory.name, finalId),
      name: editingCategory.name.trim(),
      shortLabel: editingCategory.shortLabel.trim() || editingCategory.name.trim().slice(0, 14),
    };
    applyWorkingMutation((prev) => ({
      ...prev,
      categories: isNewCategory
        ? [...prev.categories, saved]
        : prev.categories.map((c) => (c.id === saved.id ? saved : c)),
    }));
    setEditingCategory(null);
    showToast('ok', `Category "${saved.name}" updated in working draft.`);
  };

  const handleDuplicateCategory = (cat: CatalogueCategory) => {
    const ids = new Set(categories.map((c) => c.id));
    const newId = makeUniqueId(`${cat.id}-copy`, ids, 'category');
    const copy: CatalogueCategory = {
      ...cloneState(cat),
      id: newId,
      slug: newId,
      name: `${cat.name} (Copy)`,
      sortOrder: categories.length + 1,
    };
    applyWorkingMutation((prev) => ({ ...prev, categories: [...prev.categories, copy] }));
    showToast('ok', `Duplicated "${cat.name}".`);
  };

  const handleDeleteCategory = (cat: CatalogueCategory) => {
    const linkedCount = services.filter((s) => s.categoryId === cat.id).length;
    if (linkedCount > 0) {
      showToast('err', `Move or delete the ${linkedCount} service(s) inside "${cat.name}" first.`);
      return;
    }
    applyWorkingMutation((prev) => ({
      ...prev,
      categories: prev.categories.filter((c) => c.id !== cat.id),
    }));
    showToast('ok', `Deleted category "${cat.name}".`);
  };

  const moveCategory = (catId: string, delta: -1 | 1) => {
    const idx = categories.findIndex((c) => c.id === catId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= categories.length) return;
    const next = [...categories];
    const [m] = next.splice(idx, 1);
    next.splice(target, 0, m);
    const reordered = next.map((c, i) => ({ ...c, sortOrder: i + 1 }));
    applyWorkingMutation((prev) => ({ ...prev, categories: reordered }));
  };

  const toggleCategoryActive = (catId: string) => {
    applyWorkingMutation((prev) => ({
      ...prev,
      categories: prev.categories.map((c) => (c.id === catId ? { ...c, active: !c.active } : c)),
    }));
  };

  // --- Service CRUD ---
  const openNewService = () => {
    const defaultCatId = categories[0]?.id || 'identity';
    const nextId = makeUniqueId(
      `service-${services.length + 1}`,
      new Set(services.map((s) => s.id)),
      'service'
    );
    setEditingService({
      id: nextId,
      slug: nextId,
      categoryId: defaultCatId,
      name: '',
      shortName: '',
      tagline: '',
      description: '',
      authorityName: 'Authorized Department / Partner',
      deliveryMode: 'assisted_online',
      active: true,
      popular: false,
      sortOrder: services.length + 1,
      assignedTeam: 'Internal Ops',
      visibility: 'public',
      options: [
        {
          id: 'standard',
          label: 'Standard Filing',
          description: 'End-to-end assisted processing.',
          feeAmount: 299,
          turnaround: '3–7 working days',
          active: true,
        },
      ],
      fields: [],
      documents: [],
      payNowEnabled: true,
      consultFirstEnabled: true,
      baseAssistanceFee: 299,
      consultationFee: 0,
      extraCharges: [],
      overviewHighlights: [],
      customerInstructions: '',
      processingStages: [...DEFAULT_PROCESSING_STAGES],
      customerStatuses: [...DEFAULT_CUSTOMER_STATUSES],
    });
    setIsNewService(true);
    setStudioTab('overview');
  };

  const openEditService = (svc: CatalogueService) => {
    setEditingService(cloneState(svc));
    setIsNewService(false);
    setStudioTab('overview');
  };

  const handleApplyServiceToDraft = () => {
    if (!editingService) return;
    if (!editingService.name.trim()) {
      showToast('err', 'Service name is required.');
      return;
    }
    const existingIds = new Set(services.map((s) => s.id));
    const finalId = isNewService
      ? makeUniqueId(editingService.name, existingIds, 'service')
      : editingService.id;
    const saved: CatalogueService = {
      ...editingService,
      id: finalId,
      slug: editingService.slug.trim() || slugifyCatalogueId(editingService.name, finalId),
      name: editingService.name.trim(),
      shortName: editingService.shortName.trim() || editingService.name.trim().slice(0, 22),
    };
    applyWorkingMutation((prev) => mergeServiceIntoState(prev, saved, isNewService));
    setEditingService(saved);
    setIsNewService(false);
    showToast('ok', `"${saved.name}" updated in working draft.`);
  };

  const handleDuplicateService = (svc: CatalogueService) => {
    const ids = new Set(services.map((s) => s.id));
    const newId = makeUniqueId(`${svc.id}-copy`, ids, 'service');
    const copy: CatalogueService = {
      ...cloneState(svc),
      id: newId,
      slug: newId,
      name: `${svc.name} (Copy)`,
      sortOrder: services.length + 1,
      active: false,
      visibility: 'hidden',
    };
    applyWorkingMutation((prev) => ({ ...prev, services: [...prev.services, copy] }));
    showToast('ok', `Duplicated "${svc.name}" as hidden draft copy.`);
  };

  const handleDeleteService = (svc: CatalogueService) => {
    applyWorkingMutation((prev) => ({
      ...prev,
      services: prev.services.filter((s) => s.id !== svc.id),
    }));
    showToast('ok', `Removed "${svc.name}" from working draft.`);
  };

  const moveService = (svcId: string, delta: -1 | 1) => {
    const idx = services.findIndex((s) => s.id === svcId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= services.length) return;
    const next = [...services];
    const [m] = next.splice(idx, 1);
    next.splice(target, 0, m);
    const reordered = next.map((s, i) => ({ ...s, sortOrder: i + 1 }));
    applyWorkingMutation((prev) => ({ ...prev, services: reordered }));
  };

  const toggleServiceActive = (svcId: string) => {
    applyWorkingMutation((prev) => ({
      ...prev,
      services: prev.services.map((s) => (s.id === svcId ? { ...s, active: !s.active } : s)),
    }));
  };

  const setServiceVisibility = (svcId: string, visibility: ServiceVisibility) => {
    applyWorkingMutation((prev) => ({
      ...prev,
      services: prev.services.map((s) => (s.id === svcId ? { ...s, visibility } : s)),
    }));
  };

  const patchEditingService = (patch: Partial<CatalogueService>) => {
    setEditingService((prev) => (prev ? { ...prev, ...patch } : prev));
    setIsDirty(true);
  };

  // --- Sub-service Option helpers ---
  const addSubOption = () => {
    if (!editingService) return;
    const n = editingService.options.length + 1;
    const nextOpt: ServiceOptionConfig = {
      id: `opt_${Date.now().toString().slice(-4)}_${n}`,
      label: `Option ${n}`,
      description: '',
      feeAmount: editingService.baseAssistanceFee || 0,
      turnaround: '3–7 working days',
      active: true,
    };
    patchEditingService({ options: [...editingService.options, nextOpt] });
  };

  const updateSubOption = (idx: number, patch: Partial<ServiceOptionConfig>) => {
    if (!editingService) return;
    patchEditingService({
      options: editingService.options.map((o, i) => (i === idx ? { ...o, ...patch } : o)),
    });
  };

  const moveSubOption = (idx: number, delta: -1 | 1) => {
    if (!editingService) return;
    const target = idx + delta;
    if (target < 0 || target >= editingService.options.length) return;
    const next = [...editingService.options];
    const [m] = next.splice(idx, 1);
    next.splice(target, 0, m);
    patchEditingService({ options: next });
  };

  const duplicateSubOption = (idx: number) => {
    if (!editingService) return;
    const src = editingService.options[idx];
    if (!src) return;
    const copy: ServiceOptionConfig = {
      ...cloneState(src),
      id: `${src.id}_copy_${Date.now().toString().slice(-3)}`,
      label: `${src.label} (Copy)`,
    };
    patchEditingService({
      options: [
        ...editingService.options.slice(0, idx + 1),
        copy,
        ...editingService.options.slice(idx + 1),
      ],
    });
  };

  // --- Extra Charges helpers ---
  const addExtraCharge = () => {
    if (!editingService) return;
    const next: ServiceExtraCharge = {
      id: `chg_${Date.now().toString().slice(-5)}`,
      label: 'Priority Handling Fee',
      amount: 99,
      taxable: true,
      active: true,
    };
    patchEditingService({ extraCharges: [...(editingService.extraCharges || []), next] });
  };

  const updateExtraCharge = (idx: number, patch: Partial<ServiceExtraCharge>) => {
    if (!editingService) return;
    patchEditingService({
      extraCharges: (editingService.extraCharges || []).map((c, i) =>
        i === idx ? { ...c, ...patch } : c
      ),
    });
  };

  // --- Document Checklist helpers ---
  const addDocItem = () => {
    if (!editingService) return;
    const n = editingService.documents.length + 1;
    const next: SimpleDocConfig = {
      id: `doc_${Date.now().toString().slice(-4)}_${n}`,
      label: `Document ${n}`,
      description: 'Clear PDF, JPG, or PNG scan.',
      required: false,
      acceptedFileTypes: ['pdf', 'jpg', 'jpeg', 'png'],
      maxFileSizeMb: 5,
    };
    patchEditingService({ documents: [...editingService.documents, next] });
  };

  const updateDocItem = (idx: number, patch: Partial<SimpleDocConfig>) => {
    if (!editingService) return;
    patchEditingService({
      documents: editingService.documents.map((d, i) => (i === idx ? { ...d, ...patch } : d)),
    });
  };

  const moveDocItem = (idx: number, delta: -1 | 1) => {
    if (!editingService) return;
    const target = idx + delta;
    if (target < 0 || target >= editingService.documents.length) return;
    const next = [...editingService.documents];
    const [m] = next.splice(idx, 1);
    next.splice(target, 0, m);
    patchEditingService({ documents: next });
  };

  const studioStatusBadge = isDirty ? (
    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 px-2 py-0.5 text-[11px] font-bold">
      Unsaved Changes
    </span>
  ) : hasDraft ? (
    <span className="inline-flex items-center gap-1 rounded-lg bg-blue-100 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 px-2 py-0.5 text-[11px] font-bold">
      Draft Saved · Live v{publishedVersion}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-bold">
      Live v{publishedVersion}
    </span>
  );

  return (
    <div className="w-full max-w-full min-w-0 overflow-x-clip space-y-4 pb-8">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-24 left-3 right-3 sm:left-auto sm:right-4 sm:max-w-sm z-50 flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold shadow-lg ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200'
          }`}
        >
          {toast.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span className="flex-1 min-w-0 break-words">{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="ml-1 shrink-0 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Top Studio Header */}
      <div className="w-full min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <ShieldCheck className="w-5 h-5 text-accent shrink-0" />
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
              Admin Service Studio
            </h2>
            {studioStatusBadge}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            No-code builder for categories, services, sub-services, forms, validation rules, buttons, workflows, drafts & versions.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto lg:justify-end shrink-0">
          <button
            type="button"
            onClick={handleOpenVersions}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer whitespace-nowrap"
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>Versions</span>
          </button>
          {(hasDraft || isDirty) && (
            <button
              type="button"
              disabled={saving}
              onClick={() => setConfirmDiscard(true)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:border-rose-400 hover:text-rose-600 cursor-pointer whitespace-nowrap"
            >
              <span>Discard Draft</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveDraft()}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-accent/40 bg-accent-soft text-accent px-3.5 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Save className="w-3.5 h-3.5 shrink-0" />}
            <span>Save Draft</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => setPublishOpen(true)}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <UploadCloud className="w-3.5 h-3.5 shrink-0" />
            <span>Publish Live</span>
          </button>
        </div>
      </div>

      {/* Inline Publish Modal */}
      {publishOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Publish Service Studio Live
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Publishing updates the live catalogue for all customers and saves a restorable snapshot (v{publishedVersion + 1}).
              </p>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Release Summary (shown in Version History)
              </label>
              <input
                value={publishSummary}
                onChange={(e) => setPublishSummary(e.target.value)}
                placeholder="e.g. Updated PAN overview & added GSTIN validation"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPublishOpen(false)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handlePublishLive()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                Confirm & Publish
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Discard Draft Confirm */}
      {confirmDiscard && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Discard unpublished draft?
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              All unsaved edits and saved draft changes will be replaced with the live published version (v{publishedVersion}).
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer"
              >
                Keep Editing
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDiscardDraft()}
                className="rounded-xl bg-rose-600 text-white px-3.5 py-1.5 text-xs font-bold cursor-pointer"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Default Confirm */}
      {confirmReset && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Reset entire catalogue to default?
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              This restores the built-in categories and services. Earlier published snapshots remain available in Version History.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleResetDefault()}
                className="rounded-xl bg-rose-600 text-white px-3.5 py-1.5 text-xs font-bold cursor-pointer"
              >
                Reset Catalogue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Versions History Modal */}
      <VersionsModal
        open={versionsOpen}
        versions={versions}
        publishedVersion={publishedVersion}
        loading={loadingVersions}
        saving={saving}
        onClose={() => setVersionsOpen(false)}
        onRestore={(id, mode) => void handleRestoreVersion(id, mode)}
      />

      {/* VIEW B: PER-SERVICE FULL STUDIO EDITOR */}
      {editingService ? (
        <div className="w-full min-w-0 space-y-4">
          <div className="w-full min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    if (editingService.name.trim()) {
                      handleApplyServiceToDraft();
                    }
                    setEditingService(null);
                  }}
                  className="shrink-0 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  All Services
                </button>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white break-words">
                    {editingService.name || 'New Service'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {categoryMap.get(editingService.categoryId)?.name || 'Category'} ·{' '}
                    {editingService.options.length} option(s) · {editingService.fields.length} field(s) ·{' '}
                    {editingService.documents.length} doc(s)
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setStudioTab('preview')}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 text-accent" /> Preview
                </button>
                <button
                  type="button"
                  onClick={handleApplyServiceToDraft}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3.5 py-1.5 text-xs font-bold hover:opacity-90 cursor-pointer whitespace-nowrap"
                >
                  Apply to Draft
                </button>
              </div>
            </div>

            {/* Studio Tabs */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:flex lg:flex-wrap items-stretch gap-1.5">
              {(
                [
                  { id: 'overview', label: 'Overview & Pricing', icon: FileText },
                  { id: 'form', label: 'Form Builder', icon: SlidersHorizontal },
                  { id: 'validation', label: 'Validation Rules', icon: ShieldCheck },
                  { id: 'buttons', label: 'Buttons & Actions', icon: MousePointerClick },
                  { id: 'workflow', label: 'Workflow Builder', icon: Workflow },
                  { id: 'preview', label: 'Live Preview', icon: Sparkles },
                ] as { id: StudioTab; label: string; icon: React.ComponentType<{ className?: string }> }[]
              ).map((tab) => {
                const Icon = tab.icon;
                const active = studioTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStudioTab(tab.id)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 sm:px-3 py-2 text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
                      active
                        ? 'bg-accent text-white shadow-xs'
                        : 'border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-slate-700 dark:text-slate-300 hover:border-accent'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tab Contents */}
          <div className="w-full min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-3.5 sm:p-5 overflow-x-clip">
            {studioTab === 'overview' && (
              <div className="space-y-6">
                {/* Core Identity */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Service Name *
                    </label>
                    <input
                      value={editingService.name}
                      onChange={(e) => patchEditingService({ name: e.target.value })}
                      placeholder="e.g. PAN Card Services"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Short Name (Cards)
                    </label>
                    <input
                      value={editingService.shortName}
                      onChange={(e) => patchEditingService({ shortName: e.target.value })}
                      placeholder="e.g. PAN Card"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Category
                    </label>
                    <select
                      value={editingService.categoryId}
                      onChange={(e) => patchEditingService({ categoryId: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Authority / Issuing Body
                    </label>
                    <input
                      value={editingService.authorityName}
                      onChange={(e) => patchEditingService({ authorityName: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Delivery Mode
                    </label>
                    <select
                      value={editingService.deliveryMode}
                      onChange={(e) =>
                        patchEditingService({ deliveryMode: e.target.value as DeliveryMode })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    >
                      {DELIVERY_MODES.map((dm) => (
                        <option key={dm} value={dm}>
                          {DELIVERY_MODE_META[dm].label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Assigned Team
                    </label>
                    <select
                      value={editingService.assignedTeam}
                      onChange={(e) =>
                        patchEditingService({ assignedTeam: e.target.value as AssignedTeamOption })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    >
                      {ASSIGNED_TEAMS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Visibility & Toggles */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Availability & Visibility
                    </label>
                    <select
                      value={editingService.visibility || 'public'}
                      onChange={(e) =>
                        patchEditingService({ visibility: e.target.value as ServiceVisibility })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    >
                      {VISIBILITY_OPTIONS.map((v) => (
                        <option key={v.value} value={v.value}>
                          {v.label} — {v.hint}
                        </option>
                      ))}
                    </select>
                    <input
                      value={editingService.availabilityNote || ''}
                      onChange={(e) => patchEditingService({ availabilityNote: e.target.value })}
                      placeholder="Optional availability note (e.g. Launching soon in Maharashtra)"
                      className="mt-2 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs outline-none focus:border-accent"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2 content-center text-xs text-slate-700 dark:text-slate-200">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingService.active}
                        onChange={(e) => patchEditingService({ active: e.target.checked })}
                        className="accent-accent w-4 h-4"
                      />
                      Active in Catalogue
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingService.popular}
                        onChange={(e) => patchEditingService({ popular: e.target.checked })}
                        className="accent-accent w-4 h-4"
                      />
                      Popular / Featured
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingService.payNowEnabled}
                        onChange={(e) => patchEditingService({ payNowEnabled: e.target.checked })}
                        className="accent-accent w-4 h-4"
                      />
                      Pay Now Enabled
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingService.consultFirstEnabled}
                        onChange={(e) =>
                          patchEditingService({ consultFirstEnabled: e.target.checked })
                        }
                        className="accent-accent w-4 h-4"
                      />
                      Consult First Enabled
                    </label>
                  </div>
                </div>

                {/* Descriptions */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Tagline (Short Overview Subtitle)
                    </label>
                    <input
                      value={editingService.tagline}
                      onChange={(e) => patchEditingService({ tagline: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      URL Slug
                    </label>
                    <input
                      value={editingService.slug}
                      onChange={(e) =>
                        patchEditingService({ slug: slugifyCatalogueId(e.target.value, editingService.id) })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-accent"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Overview Description
                    </label>
                    <textarea
                      rows={2}
                      value={editingService.description}
                      onChange={(e) => patchEditingService({ description: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                    />
                  </div>
                </div>

                {/* Pricing & Extra Charges */}
                <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                      Pricing & Additional Charges
                    </h4>
                    <span className="text-[11px] text-slate-500">
                      Option range: ₹{getServiceFeeRange(editingService).min}–₹
                      {getServiceFeeRange(editingService).max} · Extra charges: ₹
                      {getServiceExtraChargesTotal(editingService).total}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Base Assistance Fee (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={editingService.baseAssistanceFee}
                        onChange={(e) =>
                          patchEditingService({ baseAssistanceFee: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Consultation Fee (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={editingService.consultationFee}
                        onChange={(e) =>
                          patchEditingService({ consultationFee: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                      />
                    </div>
                  </div>

                  {/* Extra charges list */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Additional Line-Item Charges ({editingService.extraCharges?.length || 0})
                      </span>
                      <button
                        type="button"
                        onClick={addExtraCharge}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:border-accent cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Add Charge
                      </button>
                    </div>
                    {(editingService.extraCharges || []).map((chg, idx) => (
                      <div
                        key={chg.id}
                        className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-2.5"
                      >
                        <input
                          value={chg.label}
                          onChange={(e) => updateExtraCharge(idx, { label: e.target.value })}
                          placeholder="Charge label"
                          className="w-full sm:flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none"
                        />
                        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto justify-between sm:justify-end">
                          <input
                            type="number"
                            min={0}
                            value={chg.amount}
                            onChange={(e) =>
                              updateExtraCharge(idx, { amount: Math.max(0, Number(e.target.value) || 0) })
                            }
                            className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none"
                          />
                          <div className="flex items-center gap-2.5">
                            <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={chg.taxable !== false}
                                onChange={(e) => updateExtraCharge(idx, { taxable: e.target.checked })}
                                className="accent-accent"
                              />
                              GST
                            </label>
                            <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={chg.active !== false}
                                onChange={(e) => updateExtraCharge(idx, { active: e.target.checked })}
                                className="accent-accent"
                              />
                              Active
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                patchEditingService({
                                  extraCharges: (editingService.extraCharges || []).filter(
                                    (_, i) => i !== idx
                                  ),
                                })
                              }
                              className="p-1.5 text-rose-500 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Sub-Service Options */}
                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                      Sub-Service Options & Variants ({editingService.options.length})
                    </h4>
                    <button
                      type="button"
                      onClick={addSubOption}
                      className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Option
                    </button>
                  </div>
                  <div className="space-y-2">
                    {editingService.options.map((opt, idx) => (
                      <div
                        key={`${opt.id}_${idx}`}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-3 space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_110px_140px_auto] gap-2 items-center">
                          <input
                            value={opt.label}
                            onChange={(e) => updateSubOption(idx, { label: e.target.value })}
                            placeholder="Option label"
                            className="w-full min-w-0 sm:col-span-2 lg:col-span-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-accent"
                          />
                          <input
                            type="number"
                            min={0}
                            value={opt.feeAmount}
                            onChange={(e) =>
                              updateSubOption(idx, { feeAmount: Math.max(0, Number(e.target.value) || 0) })
                            }
                            placeholder="Fee ₹"
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-accent"
                          />
                          <input
                            value={opt.turnaround || ''}
                            onChange={(e) => updateSubOption(idx, { turnaround: e.target.value })}
                            placeholder="e.g. 3–5 days"
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-accent"
                          />
                          <div className="flex items-center justify-end gap-0.5 sm:col-span-2 lg:col-span-1 shrink-0">
                            <label className="inline-flex items-center gap-1 text-[11px] mr-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={opt.active}
                                onChange={(e) => updateSubOption(idx, { active: e.target.checked })}
                                className="accent-accent"
                              />
                              On
                            </label>
                            <button
                              type="button"
                              onClick={() => moveSubOption(idx, -1)}
                              disabled={idx === 0}
                              className="p-1 text-slate-500 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveSubOption(idx, 1)}
                              disabled={idx === editingService.options.length - 1}
                              className="p-1 text-slate-500 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => duplicateSubOption(idx)}
                              className="p-1 text-slate-500 cursor-pointer"
                              title="Duplicate option"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                patchEditingService({
                                  options: editingService.options.filter((_, i) => i !== idx),
                                })
                              }
                              className="p-1 text-rose-500 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <input
                          value={opt.description}
                          onChange={(e) => updateSubOption(idx, { description: e.target.value })}
                          placeholder="Short description for this sub-service"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-accent"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Documents Checklist */}
                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                      Required / Optional Documents ({editingService.documents.length})
                    </h4>
                    <button
                      type="button"
                      onClick={addDocItem}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:border-accent cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Add Document
                    </button>
                  </div>
                  <div className="space-y-2">
                    {editingService.documents.map((doc, idx) => (
                      <div
                        key={`${doc.id}_${idx}`}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-3 space-y-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            value={doc.label}
                            onChange={(e) => updateDocItem(idx, { label: e.target.value })}
                            placeholder="Document name"
                            className="flex-1 min-w-[160px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold outline-none"
                          />
                          <label className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer">
                            <input
                              type="checkbox"
                              checked={doc.required}
                              onChange={(e) => updateDocItem(idx, { required: e.target.checked })}
                              className="accent-accent"
                            />
                            Required
                          </label>
                          <button
                            type="button"
                            onClick={() => moveDocItem(idx, -1)}
                            disabled={idx === 0}
                            className="p-1 text-slate-500 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveDocItem(idx, 1)}
                            disabled={idx === editingService.documents.length - 1}
                            className="p-1 text-slate-500 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              patchEditingService({
                                documents: editingService.documents.filter((_, i) => i !== idx),
                              })
                            }
                            className="p-1 text-rose-500 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_150px_90px] gap-2">
                          <input
                            value={doc.description}
                            onChange={(e) => updateDocItem(idx, { description: e.target.value })}
                            placeholder="Helper note"
                            className="w-full min-w-0 sm:col-span-2 lg:col-span-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none"
                          />
                          <input
                            value={(doc.acceptedFileTypes || []).join(', ')}
                            onChange={(e) =>
                              updateDocItem(idx, {
                                acceptedFileTypes: e.target.value
                                  .split(',')
                                  .map((t) => t.trim().toLowerCase().replace(/^\./, ''))
                                  .filter(Boolean),
                              })
                            }
                            placeholder="pdf, jpg, png"
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none"
                          />
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={doc.maxFileSizeMb ?? 5}
                            onChange={(e) =>
                              updateDocItem(idx, {
                                maxFileSizeMb: Math.max(1, Math.min(20, Number(e.target.value) || 5)),
                              })
                            }
                            title="Max MB"
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Overview Highlights & Notes */}
                <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                    Overview Highlights & Guidance Notes
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {(editingService.overviewHighlights || []).map((hl, idx) => (
                      <span
                        key={`${hl}_${idx}`}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent-soft text-accent px-2.5 py-1 text-[11px] font-semibold"
                      >
                        {hl}
                        <button
                          type="button"
                          onClick={() =>
                            patchEditingService({
                              overviewHighlights: (editingService.overviewHighlights || []).filter(
                                (_, i) => i !== idx
                              ),
                            })
                          }
                          className="cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      value={newHighlightText}
                      onChange={(e) => setNewHighlightText(e.target.value)}
                      placeholder="Add short overview highlight (e.g. Digital PDF delivered on completion)"
                      className="flex-1 min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-1.5 text-xs outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newHighlightText.trim()) return;
                        patchEditingService({
                          overviewHighlights: [
                            ...(editingService.overviewHighlights || []),
                            newHighlightText.trim(),
                          ],
                        });
                        setNewHighlightText('');
                      }}
                      className="rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-4 py-1.5 text-xs font-semibold cursor-pointer shrink-0"
                    >
                      Add
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Customer Instructions
                      </label>
                      <textarea
                        rows={2}
                        value={editingService.customerInstructions}
                        onChange={(e) =>
                          patchEditingService({ customerInstructions: e.target.value })
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Disclaimer
                      </label>
                      <textarea
                        rows={2}
                        value={editingService.disclaimer || ''}
                        onChange={(e) => patchEditingService({ disclaimer: e.target.value })}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Visit / Verification Note
                      </label>
                      <input
                        value={editingService.visitNote || ''}
                        onChange={(e) => patchEditingService({ visitNote: e.target.value })}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Partner / Specialist Note
                      </label>
                      <input
                        value={editingService.partnerNote || ''}
                        onChange={(e) => patchEditingService({ partnerNote: e.target.value })}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {studioTab === 'form' && (
              <FieldBuilderPanel
                service={editingService}
                mode="builder"
                onChange={(nextFields) => patchEditingService({ fields: nextFields })}
              />
            )}

            {studioTab === 'validation' && (
              <FieldBuilderPanel
                service={editingService}
                mode="validation"
                onChange={(nextFields) => patchEditingService({ fields: nextFields })}
              />
            )}

            {studioTab === 'buttons' && (
              <ButtonsWorkflowPanel
                service={editingService}
                mode="buttons"
                onChange={patchEditingService}
              />
            )}

            {studioTab === 'workflow' && (
              <ButtonsWorkflowPanel
                service={editingService}
                mode="workflow"
                onChange={patchEditingService}
              />
            )}

            {studioTab === 'preview' && (
              <LivePreviewPanel
                service={editingService}
                category={categoryMap.get(editingService.categoryId)}
                cardStyle={cardStyle as CardStyle}
              />
            )}
          </div>
        </div>
      ) : (
        /* VIEW A: CATALOGUE STRUCTURE (SERVICES & CATEGORIES) */
        <div className="w-full min-w-0 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <div className="grid grid-cols-2 sm:inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setSection('services')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                  section === 'services'
                    ? 'bg-accent text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>Services ({services.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setSection('categories')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                  section === 'categories'
                    ? 'bg-accent text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                <span>Categories ({categories.length})</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:border-rose-400 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Reset Default</span>
              </button>
              {section === 'services' ? (
                <button
                  type="button"
                  onClick={openNewService}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>New Service</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openNewCategory}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                  <span>New Category</span>
                </button>
              )}
            </div>
          </div>

          {section === 'services' ? (
            <div className="space-y-3 min-w-0">
              {/* Filter Bar */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_200px_180px] gap-2.5">
                <div className="relative sm:col-span-2 lg:col-span-1 min-w-0">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search services, authority, slug..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                  />
                </div>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="w-full min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                >
                  <option value="all">All Categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as typeof statusFilter)
                  }
                  className="w-full min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="hidden">Hidden</option>
                  <option value="coming_soon">Coming Soon</option>
                </select>
              </div>

              {/* Service Rows */}
              <div className="space-y-2.5">
                {filteredServices.map((svc) => {
                  const cat = categoryMap.get(svc.categoryId);
                  const Icon = getCatalogueIcon(cat?.icon);
                  const feeRange = getServiceFeeRange(svc);
                  const extraTotal = getServiceExtraChargesTotal(svc).total;
                  const vis = svc.visibility || 'public';
                  const fullIdx = services.findIndex((s) => s.id === svc.id);

                  return (
                    <div
                      key={svc.id}
                      className="w-full min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 hover:border-slate-300 dark:hover:border-slate-700 transition"
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
                          <Icon className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-sm font-bold text-slate-900 dark:text-white break-words">
                              {svc.name}
                            </span>
                            {!svc.active && (
                              <span className="rounded px-1.5 py-0.5 bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold">
                                Inactive
                              </span>
                            )}
                            {vis === 'hidden' && (
                              <span className="rounded px-1.5 py-0.5 bg-rose-100 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                                Hidden
                              </span>
                            )}
                            {vis === 'coming_soon' && (
                              <span className="rounded px-1.5 py-0.5 bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                                Coming Soon
                              </span>
                            )}
                            {svc.popular && (
                              <span className="rounded px-1.5 py-0.5 bg-accent-soft text-accent text-[10px] font-bold">
                                Popular
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                            {cat?.name || 'Uncategorized'} · ₹{feeRange.min}
                            {feeRange.max !== feeRange.min ? `–₹${feeRange.max}` : ''}
                            {extraTotal > 0 ? ` (+₹${extraTotal})` : ''} · {svc.options.length}{' '}
                            opts · {svc.fields.length} fields · {svc.documents.length} docs
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 w-full lg:w-auto pt-2.5 lg:pt-0 border-t lg:border-t-0 border-slate-100 dark:border-slate-800 shrink-0">
                        <div className="flex flex-wrap items-center gap-1">
                          <select
                            value={vis}
                            onChange={(e) =>
                              setServiceVisibility(svc.id, e.target.value as ServiceVisibility)
                            }
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1.5 text-[11px] font-medium outline-none"
                            title="Visibility"
                          >
                            <option value="public">Public</option>
                            <option value="coming_soon">Coming Soon</option>
                            <option value="hidden">Hidden</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => moveService(svc.id, -1)}
                            disabled={fullIdx <= 0}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 disabled:opacity-30 cursor-pointer"
                            title="Move up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveService(svc.id, 1)}
                            disabled={fullIdx >= services.length - 1}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 disabled:opacity-30 cursor-pointer"
                            title="Move down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleServiceActive(svc.id)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                            title={svc.active ? 'Deactivate' : 'Activate'}
                          >
                            {svc.active ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicateService(svc)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                            title="Duplicate service"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteService(svc)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                            title="Delete service"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => openEditService(svc)}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white cursor-pointer hover:opacity-90 whitespace-nowrap"
                        >
                          <Edit3 className="w-3.5 h-3.5 shrink-0" />
                          <span>Edit in Studio</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
                {filteredServices.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center text-xs text-slate-500">
                    No services match your current filters.
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Categories List */
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              {categories.map((cat, idx) => {
                const Icon = getCatalogueIcon(cat.icon);
                const svcCount = services.filter((s) => s.categoryId === cat.id).length;
                return (
                  <div
                    key={cat.id}
                    className="w-full min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-4 flex flex-col gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
                        <Icon className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-slate-900 dark:text-white break-words">
                            {cat.name}
                          </span>
                          {!cat.active && (
                            <span className="rounded px-1.5 py-0.5 bg-slate-200 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                              Inactive
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 break-words">
                          {svcCount} service{svcCount === 1 ? '' : 's'} · #{cat.sortOrder} · {cat.slug}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => moveCategory(cat.id, -1)}
                        disabled={idx === 0}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 disabled:opacity-30 cursor-pointer"
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveCategory(cat.id, 1)}
                        disabled={idx === categories.length - 1}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 disabled:opacity-30 cursor-pointer"
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleCategoryActive(cat.id)}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                        title={cat.active ? 'Deactivate' : 'Activate'}
                      >
                        {cat.active ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDuplicateCategory(cat)}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                        title="Duplicate category"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCategory(cloneState(cat));
                          setIsNewCategory(false);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-accent/40 bg-accent-soft text-accent text-[11px] font-semibold cursor-pointer"
                        title="Edit category"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCategory(cat)}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        title="Delete category"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Category Edit Modal */}
      {editingCategory && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isNewCategory ? 'New Category' : `Edit Category: ${editingCategory.name}`}
              </h3>
              <button
                type="button"
                onClick={() => setEditingCategory(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Category Name *
                </label>
                <input
                  value={editingCategory.name}
                  onChange={(e) => setEditingCategory({ ...editingCategory, name: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Short Label
                </label>
                <input
                  value={editingCategory.shortLabel}
                  onChange={(e) =>
                    setEditingCategory({ ...editingCategory, shortLabel: e.target.value })
                  }
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Icon
                </label>
                <select
                  value={editingCategory.icon}
                  onChange={(e) => setEditingCategory({ ...editingCategory, icon: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                >
                  {AVAILABLE_CATEGORY_ICONS.map((iconName) => (
                    <option key={iconName} value={iconName}>
                      {iconName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end pb-2">
                <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingCategory.active}
                    onChange={(e) =>
                      setEditingCategory({ ...editingCategory, active: e.target.checked })
                    }
                    className="accent-accent w-4 h-4"
                  />
                  Active in catalogue
                </label>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editingCategory.description}
                  onChange={(e) =>
                    setEditingCategory({ ...editingCategory, description: e.target.value })
                  }
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs outline-none focus:border-accent"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingCategory(null)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCategory}
                className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                Save Category
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
