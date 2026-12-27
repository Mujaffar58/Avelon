import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FileText,
  GitBranch,
  IndianRupee,
  ListChecks,
  Loader2,
  Plus,
  Save,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCatalogue } from '../context/CatalogueContext';
import {
  CatalogueService,
  DELIVERY_MODE_META,
  SimpleDocConfig,
  SimpleFieldConfig,
  SimpleFieldType,
  slugifyCatalogueId,
} from '../types/catalogue';
import { getCatalogueIcon } from './ServiceIcon';

const FIELD_TYPES: { value: SimpleFieldType; label: string }[] = [
  { value: 'text', label: 'Short Text' },
  { value: 'textarea', label: 'Long Text' },
  { value: 'tel', label: 'Phone / Mobile' },
  { value: 'email', label: 'Email' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Dropdown Select' },
  { value: 'radio', label: 'Radio Choice' },
  { value: 'checkbox', label: 'Checkbox' },
];

type EditorTab = 'fields' | 'documents' | 'pricing' | 'instructions' | 'stages';

interface AdminWorkflowManagerProps {
  cardStyle: string;
}

export const AdminWorkflowManager: React.FC<AdminWorkflowManagerProps> = ({ cardStyle }) => {
  const { catalogue, categories, services, saving, saveStudioDraft, publishStudioDraft } = useCatalogue();

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(() => services[0]?.id || '');
  const [draft, setDraft] = useState<CatalogueService | null>(null);
  const [tab, setTab] = useState<EditorTab>('fields');
  const [newStage, setNewStage] = useState('');
  const [newStatus, setNewStatus] = useState('');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const categoryMap = useMemo(() => {
    const map = new Map<string, (typeof categories)[number]>();
    for (const c of categories) map.set(c.id, c);
    return map;
  }, [categories]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return services;
    return services.filter((s) => {
      const cat = categoryMap.get(s.categoryId);
      return (
        s.name.toLowerCase().includes(q) ||
        s.shortName.toLowerCase().includes(q) ||
        (cat?.name.toLowerCase().includes(q) ?? false)
      );
    });
  }, [services, search, categoryMap]);

  useEffect(() => {
    const found = services.find((s) => s.id === selectedId) || services[0];
    if (found) {
      if (found.id !== selectedId) setSelectedId(found.id);
      setDraft({
        ...found,
        options: found.options.map((o) => ({ ...o })),
        fields: found.fields.map((f) => ({
          ...f,
          options: f.options ? f.options.map((o) => ({ ...o })) : undefined,
          showWhenOptionIds: f.showWhenOptionIds ? [...f.showWhenOptionIds] : undefined,
        })),
        documents: found.documents.map((d) => ({
          ...d,
          showWhenOptionIds: d.showWhenOptionIds ? [...d.showWhenOptionIds] : undefined,
        })),
        processingStages: [...found.processingStages],
        customerStatuses: [...found.customerStatuses],
      });
    } else {
      setDraft(null);
    }
  }, [selectedId, services]);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  const handleSave = async () => {
    if (!draft) return;
    const cleanedFields: SimpleFieldConfig[] = draft.fields
      .filter((f) => f.label.trim().length > 0)
      .map((f, idx) => ({
        ...f,
        id: f.id.trim() || slugifyCatalogueId(f.label, `field-${idx + 1}`),
        label: f.label.trim(),
        placeholder: f.placeholder?.trim() || undefined,
        helper: f.helper?.trim() || undefined,
        showWhenOptionId: undefined,
        showWhenOptionIds:
          f.showWhenOptionIds && f.showWhenOptionIds.length > 0
            ? f.showWhenOptionIds
            : undefined,
        showWhenFieldId: f.showWhenFieldId?.trim() || undefined,
        showWhenEquals:
          f.showWhenFieldId?.trim() ? f.showWhenEquals ?? '' : undefined,
      }));

    const cleanedDocs: SimpleDocConfig[] = draft.documents
      .filter((d) => d.label.trim().length > 0)
      .map((d, idx) => ({
        ...d,
        id: d.id.trim() || slugifyCatalogueId(d.label, `doc-${idx + 1}`),
        label: d.label.trim(),
        description: d.description.trim(),
        showWhenOptionId: undefined,
        showWhenOptionIds:
          d.showWhenOptionIds && d.showWhenOptionIds.length > 0
            ? d.showWhenOptionIds
            : undefined,
      }));

    const updated: CatalogueService = {
      ...draft,
      fields: cleanedFields,
      documents: cleanedDocs,
      consultationFee: Math.max(0, Number(draft.consultationFee) || 0),
      options: draft.options.map((o) => ({
        ...o,
        feeAmount: Math.max(0, Number(o.feeAmount) || 0),
      })),
      processingStages: draft.processingStages.map((s) => s.trim()).filter(Boolean),
      customerStatuses: draft.customerStatuses.map((s) => s.trim()).filter(Boolean),
    };

    const nextServices = services.map((s) => (s.id === updated.id ? updated : s));
    const nextCatalogue = {
      ...catalogue,
      version: 2 as const,
      categories,
      services: nextServices,
    };
    const draftRes = await saveStudioDraft(nextCatalogue);
    if (!draftRes.ok) {
      showToast('err', draftRes.error);
      return;
    }
    const pubRes = await publishStudioDraft(
      draftRes.draft,
      `Updated workflow for ${updated.name}`
    );
    if (pubRes.ok) {
      showToast('ok', `Published workflow v${pubRes.versionEntry.versionNumber} for "${updated.name}".`);
    } else {
      showToast('err', pubRes.error);
    }
  };

  // --- Fields CRUD ---
  const addField = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      fields: [
        ...draft.fields,
        {
          id: `field_${Date.now().toString(36).slice(-4)}`,
          label: '',
          type: 'text',
          required: false,
          placeholder: '',
        },
      ],
    });
  };

  const updateField = (idx: number, patch: Partial<SimpleFieldConfig>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      fields: draft.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    });
  };

  const removeField = (idx: number) => {
    if (!draft) return;
    setDraft({ ...draft, fields: draft.fields.filter((_, i) => i !== idx) });
  };

  const moveField = (idx: number, dir: -1 | 1) => {
    if (!draft) return;
    const target = idx + dir;
    if (target < 0 || target >= draft.fields.length) return;
    const next = [...draft.fields];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    setDraft({ ...draft, fields: next });
  };

  const toggleFieldOptionCondition = (idx: number, optionId: string) => {
    if (!draft) return;
    const field = draft.fields[idx];
    const current = field.showWhenOptionIds || (field.showWhenOptionId ? [field.showWhenOptionId] : []);
    const next = current.includes(optionId)
      ? current.filter((x) => x !== optionId)
      : [...current, optionId];
    updateField(idx, { showWhenOptionId: undefined, showWhenOptionIds: next });
  };

  // --- Docs CRUD ---
  const addDoc = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      documents: [
        ...draft.documents,
        {
          id: `doc_${Date.now().toString(36).slice(-4)}`,
          label: '',
          description: '',
          required: false,
        },
      ],
    });
  };

  const updateDoc = (idx: number, patch: Partial<SimpleDocConfig>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      documents: draft.documents.map((d, i) => (i === idx ? { ...d, ...patch } : d)),
    });
  };

  const removeDoc = (idx: number) => {
    if (!draft) return;
    setDraft({ ...draft, documents: draft.documents.filter((_, i) => i !== idx) });
  };

  const toggleDocOptionCondition = (idx: number, optionId: string) => {
    if (!draft) return;
    const doc = draft.documents[idx];
    const current = doc.showWhenOptionIds || (doc.showWhenOptionId ? [doc.showWhenOptionId] : []);
    const next = current.includes(optionId)
      ? current.filter((x) => x !== optionId)
      : [...current, optionId];
    updateDoc(idx, { showWhenOptionId: undefined, showWhenOptionIds: next });
  };

  const addStage = () => {
    if (!draft || !newStage.trim()) return;
    setDraft({
      ...draft,
      processingStages: [...draft.processingStages, newStage.trim()],
    });
    setNewStage('');
  };

  const addStatus = () => {
    if (!draft || !newStatus.trim()) return;
    setDraft({
      ...draft,
      customerStatuses: [...draft.customerStatuses, newStatus.trim()],
    });
    setNewStatus('');
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className={`${cardStyle} p-5`}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <GitBranch className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Service Workflow Manager
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Independently configure each service&apos;s simple 6-step request form, conditional questions, document checklist, Pay Now / Consult First options, instructions, and status flow.
            </p>
          </div>
          {draft && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save Workflow
            </button>
          )}
        </div>

        {toast && (
          <div
            className={`mt-3 flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium ${
              toast.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
            }`}
          >
            {toast.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        )}
      </div>

      {/* Main split view */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left service selector */}
        <div className={`${cardStyle} p-4 lg:col-span-4`}>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find a service..."
              className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </div>

          <div className="mt-3 max-h-[60vh] space-y-1 overflow-y-auto pr-1">
            {filteredServices.map((svc) => {
              const cat = categoryMap.get(svc.categoryId);
              const Icon = getCatalogueIcon(cat?.icon);
              const active = svc.id === selectedId;
              return (
                <button
                  key={svc.id}
                  type="button"
                  onClick={() => setSelectedId(svc.id)}
                  className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                    active
                      ? 'border-blue-600 bg-blue-50/80 dark:border-blue-500 dark:bg-blue-950/40'
                      : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                      {svc.name}
                    </p>
                    <p className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                      {svc.fields.length} field{svc.fields.length === 1 ? '' : 's'} · {svc.documents.length} doc{svc.documents.length === 1 ? '' : 's'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right focused editor */}
        <div className={`${cardStyle} p-5 lg:col-span-8`}>
          {!draft ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Select a service from the list to configure its workflow.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {draft.name}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {DELIVERY_MODE_META[draft.deliveryMode].label} · Assigned to {draft.assignedTeam}
                  </p>
                </div>
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  6-Step Simple Flow
                </span>
              </div>

              {/* Editor tabs */}
              <div className="flex flex-wrap gap-1.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
                {(
                  [
                    { id: 'fields', label: 'Request Fields', icon: ListChecks },
                    { id: 'documents', label: 'Documents', icon: Upload },
                    { id: 'pricing', label: 'Pay & Consult', icon: IndianRupee },
                    { id: 'instructions', label: 'Instructions', icon: FileText },
                    { id: 'stages', label: 'Stages & Statuses', icon: GitBranch },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold transition ${
                        tab === item.id
                          ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* TAB: FIELDS */}
              {tab === 'fields' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Minimal Step 3 questions shown only after customer selects a service option.
                    </p>
                    <button
                      type="button"
                      onClick={addField}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Field
                    </button>
                  </div>

                  {draft.fields.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700">
                      No extra Step 3 questions. Customers move directly from selecting an option to Documents.
                    </div>
                  ) : (
                    draft.fields.map((field, idx) => {
                      const activeCond =
                        field.showWhenOptionIds ||
                        (field.showWhenOptionId ? [field.showWhenOptionId] : []);
                      return (
                        <div
                          key={field.id || idx}
                          className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-900/40"
                        >
                          <div className="grid gap-2 sm:grid-cols-12">
                            <input
                              type="text"
                              value={field.label}
                              onChange={(e) => updateField(idx, { label: e.target.value })}
                              placeholder="Question label (e.g. Existing PAN Number)"
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-5 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                            <select
                              value={field.type}
                              onChange={(e) =>
                                updateField(idx, { type: e.target.value as SimpleFieldType })
                              }
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-3 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            >
                              {FIELD_TYPES.map((ft) => (
                                <option key={ft.value} value={ft.value}>
                                  {ft.label}
                                </option>
                              ))}
                            </select>
                            <label className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 sm:col-span-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                              <input
                                type="checkbox"
                                checked={field.required}
                                onChange={(e) => updateField(idx, { required: e.target.checked })}
                              />
                              Mandatory
                            </label>
                            <div className="flex items-center justify-end gap-1 sm:col-span-2">
                              <button
                                type="button"
                                onClick={() => moveField(idx, -1)}
                                disabled={idx === 0}
                                className="rounded p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-800"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveField(idx, 1)}
                                disabled={idx === draft.fields.length - 1}
                                className="rounded p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-800"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeField(idx)}
                                className="rounded p-1 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="grid gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              value={field.placeholder || ''}
                              onChange={(e) => updateField(idx, { placeholder: e.target.value })}
                              placeholder="Placeholder text"
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                            <input
                              type="text"
                              value={field.helper || ''}
                              onChange={(e) => updateField(idx, { helper: e.target.value })}
                              placeholder="Optional helper note"
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                          </div>

                          {(field.type === 'select' || field.type === 'radio') && (
                            <div>
                              <label className="mb-1 block text-[10px] font-semibold text-slate-500">
                                Choices (one per line)
                              </label>
                              <textarea
                                rows={2}
                                value={(field.options || []).map((o) => o.label).join('\n')}
                                onChange={(e) => {
                                  const lines = e.target.value.split('\n');
                                  updateField(idx, {
                                    options: lines
                                      .filter((l) => l.length > 0)
                                      .map((l) => ({
                                        value: l.trim(),
                                        label: l.trim(),
                                      })),
                                  });
                                }}
                                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                              />
                            </div>
                          )}

                          {/* Conditional: show only for selected service options */}
                          {draft.options.length > 0 && (
                            <div>
                              <p className="mb-1 text-[10px] font-semibold text-slate-500">
                                Show only for options (leave all unchecked to show for every option):
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {draft.options.map((opt) => {
                                  const checked = activeCond.includes(opt.id);
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => toggleFieldOptionCondition(idx, opt.id)}
                                      className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                                        checked
                                          ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                                          : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
                                      }`}
                                    >
                                      {opt.label || opt.id}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* TAB: DOCUMENTS */}
              {tab === 'documents' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Documents shown when the customer chooses &ldquo;Upload Now&rdquo; in Step 4. Customers can always choose &ldquo;Provide Later&rdquo;.
                    </p>
                    <button
                      type="button"
                      onClick={addDoc}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Document
                    </button>
                  </div>

                  {draft.documents.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700">
                      No preset documents. Customers can still upload general files or provide later.
                    </div>
                  ) : (
                    draft.documents.map((doc, idx) => {
                      const activeCond =
                        doc.showWhenOptionIds || (doc.showWhenOptionId ? [doc.showWhenOptionId] : []);
                      return (
                        <div
                          key={doc.id || idx}
                          className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-900/40"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={doc.label}
                              onChange={(e) => updateDoc(idx, { label: e.target.value })}
                              placeholder="Document name (e.g. Address Proof)"
                              className="min-w-[180px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                            <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300">
                              <input
                                type="checkbox"
                                checked={doc.required}
                                onChange={(e) => updateDoc(idx, { required: e.target.checked })}
                              />
                              Suggested / Key
                            </label>
                            <button
                              type="button"
                              onClick={() => removeDoc(idx)}
                              className="rounded p-1 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <input
                            type="text"
                            value={doc.description}
                            onChange={(e) => updateDoc(idx, { description: e.target.value })}
                            placeholder="Short guidance note (e.g. Aadhaar, passport, or utility bill)"
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                          {draft.options.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {draft.options.map((opt) => {
                                const checked = activeCond.includes(opt.id);
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => toggleDocOptionCondition(idx, opt.id)}
                                    className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                                      checked
                                        ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                                        : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
                                    }`}
                                  >
                                    {opt.label || opt.id}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* TAB: PRICING & PROCEED */}
              {tab === 'pricing' && (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                      <div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-white">
                          Pay Now – Get Started
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Allow customers to pay immediately in Step 5
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.payNowEnabled}
                        onChange={(e) => setDraft({ ...draft, payNowEnabled: e.target.checked })}
                      />
                    </label>
                    <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                      <div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-white">
                          Consult First – Talk to Team
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Allow callback / guidance request before paying
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.consultFirstEnabled}
                        onChange={(e) =>
                          setDraft({ ...draft, consultFirstEnabled: e.target.checked })
                        }
                      />
                    </label>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      Consultation Fee (INR, 0 = Free Consultation)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={draft.consultationFee}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          consultationFee: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full max-w-xs rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <p className="mb-2 text-xs font-bold text-slate-900 dark:text-white">
                      Quick Option Charge Editor
                    </p>
                    <div className="space-y-2">
                      {draft.options.map((opt, idx) => (
                        <div
                          key={opt.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/40"
                        >
                          <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {opt.label}
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-slate-500">INR</span>
                            <input
                              type="number"
                              min={0}
                              value={opt.feeAmount}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                setDraft({
                                  ...draft,
                                  options: draft.options.map((o, i) =>
                                    i === idx ? { ...o, feeAmount: val } : o
                                  ),
                                });
                              }}
                              className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB: INSTRUCTIONS */}
              {tab === 'instructions' && (
                <div className="space-y-3.5">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      Customer-Facing Instructions
                    </label>
                    <textarea
                      rows={3}
                      value={draft.customerInstructions}
                      onChange={(e) =>
                        setDraft({ ...draft, customerInstructions: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      Verification / Physical Visit Note (Optional)
                    </label>
                    <textarea
                      rows={2}
                      value={draft.visitNote || ''}
                      onChange={(e) => setDraft({ ...draft, visitNote: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      Partner / Professional Note (Optional)
                    </label>
                    <textarea
                      rows={2}
                      value={draft.partnerNote || ''}
                      onChange={(e) => setDraft({ ...draft, partnerNote: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      Service Disclaimer
                    </label>
                    <textarea
                      rows={2}
                      value={draft.disclaimer || ''}
                      onChange={(e) => setDraft({ ...draft, disclaimer: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              )}

              {/* TAB: STAGES & STATUSES */}
              {tab === 'stages' && (
                <div className="grid gap-5 sm:grid-cols-2">
                  <div>
                    <p className="mb-2 text-xs font-bold text-slate-900 dark:text-white">
                      Admin Processing Stages
                    </p>
                    <div className="space-y-1.5">
                      {draft.processingStages.map((stage, idx) => (
                        <div
                          key={`${stage}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900"
                        >
                          <span className="text-slate-700 dark:text-slate-200">
                            {idx + 1}. {stage}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                processingStages: draft.processingStages.filter((_, i) => i !== idx),
                              })
                            }
                            className="text-rose-500 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex gap-1.5">
                      <input
                        type="text"
                        value={newStage}
                        onChange={(e) => setNewStage(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addStage();
                          }
                        }}
                        placeholder="Add stage..."
                        className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={addStage}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white dark:bg-slate-700"
                      >
                        Add
                      </button>
                    </div>
                  </div>

                  <div>
                    <p className="mb-2 text-xs font-bold text-slate-900 dark:text-white">
                      Customer-Visible Statuses
                    </p>
                    <div className="space-y-1.5">
                      {draft.customerStatuses.map((st, idx) => (
                        <div
                          key={`${st}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900"
                        >
                          <span className="text-slate-700 dark:text-slate-200">{st}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                customerStatuses: draft.customerStatuses.filter((_, i) => i !== idx),
                              })
                            }
                            className="text-rose-500 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex gap-1.5">
                      <input
                        type="text"
                        value={newStatus}
                        onChange={(e) => setNewStatus(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addStatus();
                          }
                        }}
                        placeholder="Add status..."
                        className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={addStatus}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white dark:bg-slate-700"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
