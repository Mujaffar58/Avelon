import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  MousePointerClick,
  Plus,
  RotateCcw,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import {
  CatalogueService,
  DEFAULT_CUSTOMER_STATUSES,
  DEFAULT_PROCESSING_STAGES,
  DEFAULT_SERVICE_BUTTONS,
  FIELD_TYPE_META,
  getDefaultWorkflowSteps,
  getNormalizedWorkflow,
  getServiceButtonConfig,
  ServiceButtonConfig,
  ServiceButtonKey,
  ServiceWorkflowConfig,
  slugifyCatalogueId,
  WorkflowStepConfig,
} from '../../types/catalogue';

interface ButtonsWorkflowPanelProps {
  service: CatalogueService;
  mode: 'buttons' | 'workflow';
  onChange: (patch: Partial<CatalogueService>) => void;
}

const BUTTON_KEYS: ServiceButtonKey[] = [
  'applyService',
  'submitRequest',
  'payNow',
  'consultFirst',
  'uploadDocuments',
  'saveContinue',
  'back',
  'cancelRequest',
  'getAssistance',
];

const BUTTON_KEY_TITLES: Record<ServiceButtonKey, string> = {
  applyService: 'Apply Service (Overview CTA)',
  submitRequest: 'Submit Request (Final Action)',
  payNow: 'Pay Now Mode',
  consultFirst: 'Consult First / Help Mode',
  uploadDocuments: 'Upload Documents Action',
  saveContinue: 'Save & Continue (Next Step)',
  back: 'Back Navigation',
  cancelRequest: 'Cancel Request',
  getAssistance: 'Get Assistance Link',
};

const PLACEMENTS: NonNullable<ServiceButtonConfig['placement']>[] = [
  'primary',
  'secondary',
  'inline',
  'footer',
];

const VARIANTS: NonNullable<ServiceButtonConfig['variant']>[] = [
  'primary',
  'secondary',
  'outline',
  'ghost',
  'danger',
];

export const ButtonsWorkflowPanel: React.FC<ButtonsWorkflowPanelProps> = ({
  service,
  mode,
  onChange,
}) => {
  const [newStageText, setNewStageText] = useState('');
  const [newStatusText, setNewStatusText] = useState('');

  if (mode === 'buttons') {
    const updateButton = (key: ServiceButtonKey, patch: Partial<ServiceButtonConfig>) => {
      const current = getServiceButtonConfig(service, key);
      onChange({
        buttons: {
          ...(service.buttons || {}),
          [key]: { ...current, ...patch },
        },
      });
    };

    const resetAllButtons = () => {
      onChange({ buttons: { ...DEFAULT_SERVICE_BUTTONS } });
    };

    return (
      <div className="w-full min-w-0 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <MousePointerClick className="w-4 h-4 text-accent shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Customer-Facing Buttons & Actions
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Customize labels, visibility, placement, style, and action notes for this service only.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={resetAllButtons}
            className="self-start sm:self-auto shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset Labels
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {BUTTON_KEYS.map((key) => {
            const cfg = getServiceButtonConfig(service, key);
            return (
              <div
                key={key}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {BUTTON_KEY_TITLES[key]}
                    </p>
                    <p className="text-[10px] font-mono text-slate-400">{key}</p>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={cfg.visible}
                      onChange={(e) => updateButton(key, { visible: e.target.checked })}
                      className="accent-accent w-4 h-4"
                    />
                    Visible
                  </label>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                    Button Label
                  </label>
                  <input
                    value={cfg.label}
                    onChange={(e) => updateButton(key, { label: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                      Placement
                    </label>
                    <select
                      value={cfg.placement || 'primary'}
                      onChange={(e) =>
                        updateButton(key, {
                          placement: e.target.value as ServiceButtonConfig['placement'],
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-900 dark:text-white outline-none"
                    >
                      {PLACEMENTS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                      Style Variant
                    </label>
                    <select
                      value={cfg.variant || 'primary'}
                      onChange={(e) =>
                        updateButton(key, {
                          variant: e.target.value as ServiceButtonConfig['variant'],
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-900 dark:text-white outline-none"
                    >
                      {VARIANTS.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                    Action Description
                  </label>
                  <input
                    value={cfg.actionDescription || ''}
                    onChange={(e) => updateButton(key, { actionDescription: e.target.value })}
                    placeholder="What happens when customer taps this button?"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // WORKFLOW BUILDER MODE
  const wf = getNormalizedWorkflow(service);
  const steps = wf.steps;

  const updateWorkflow = (patch: Partial<ServiceWorkflowConfig>) => {
    onChange({
      workflow: {
        ...wf,
        ...patch,
      },
    });
  };

  const updateStep = (idx: number, patch: Partial<WorkflowStepConfig>) => {
    const nextSteps = steps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    updateWorkflow({ steps: nextSteps });
  };

  const moveStep = (from: number, to: number) => {
    if (to < 0 || to >= steps.length) return;
    const next = [...steps];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    updateWorkflow({ steps: next.map((s, i) => ({ ...s, order: i })) });
  };

  const addCustomStep = () => {
    const count = steps.filter((s) => s.kind === 'custom').length + 1;
    const key = slugifyCatalogueId(`extra_step_${count}`, 'extra_step').replace(/-/g, '_');
    const uniqueKey = steps.some((s) => s.key === key) ? `${key}_${Date.now().toString().slice(-3)}` : key;
    const newStep: WorkflowStepConfig = {
      id: `step_${uniqueKey}`,
      key: uniqueKey,
      title: `Additional Details ${count}`,
      description: 'Collect extra service-specific inputs on this step.',
      enabled: true,
      order: Math.max(0, steps.length - 1),
      kind: 'custom',
      collectFieldIds: [],
    };
    const next = [...steps];
    const reviewIdx = next.findIndex((s) => s.kind === 'review');
    if (reviewIdx >= 0) next.splice(reviewIdx, 0, newStep);
    else next.push(newStep);
    updateWorkflow({ steps: next.map((s, i) => ({ ...s, order: i })) });
  };

  const removeStep = (idx: number) => {
    const target = steps[idx];
    if (!target || target.kind !== 'custom') return;
    const next = steps.filter((_, i) => i !== idx).map((s, i) => ({ ...s, order: i }));
    updateWorkflow({ steps: next });
  };

  const toggleStepField = (stepIdx: number, fieldId: string) => {
    const step = steps[stepIdx];
    if (!step) return;
    const set = new Set(step.collectFieldIds || []);
    if (set.has(fieldId)) set.delete(fieldId);
    else set.add(fieldId);
    updateStep(stepIdx, { collectFieldIds: Array.from(set) });
  };

  const resetWorkflow = () => {
    updateWorkflow({ steps: getDefaultWorkflowSteps(service) });
  };

  const nonLayoutFields = (service.fields || []).filter(
    (f) => !FIELD_TYPE_META[f.type]?.isLayoutOnly || f.type === 'section_heading' || f.type === 'info'
  );

  const stages = service.processingStages?.length ? service.processingStages : DEFAULT_PROCESSING_STAGES;
  const statuses = service.customerStatuses?.length ? service.customerStatuses : DEFAULT_CUSTOMER_STATUSES;

  const moveItem = (arr: string[], from: number, to: number) => {
    if (to < 0 || to >= arr.length) return arr;
    const next = [...arr];
    const [m] = next.splice(from, 1);
    next.splice(to, 0, m);
    return next;
  };

  return (
    <div className="w-full min-w-0 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
        <div className="flex items-start sm:items-center gap-2 min-w-0">
          <Workflow className="w-4 h-4 text-accent shrink-0 mt-0.5 sm:mt-0" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Service Workflow & Step Sequencer
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Changes here apply exclusively to <strong>{service.name}</strong>.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={addCustomStep}
            className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add Custom Step
          </button>
          <button
            type="button"
            onClick={resetWorkflow}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset Steps
          </button>
        </div>
      </div>

      {/* Overview before apply toggle */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-slate-900 dark:text-white">
            Show Service Overview Before Sub-Service Selection
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Customers see service summary, fees, documents, and “Apply Service” button before selecting sub-services.
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={wf.showOverviewBeforeApply !== false}
            onChange={(e) => updateWorkflow({ showOverviewBeforeApply: e.target.checked })}
            className="accent-accent w-4 h-4"
          />
          Enabled
        </label>
      </div>

      {/* Step Cards */}
      <div className="space-y-2.5">
        {steps.map((step, idx) => (
          <div
            key={step.id || `${step.key}_${idx}`}
            className={`rounded-2xl border p-3.5 space-y-3 transition ${
              step.enabled
                ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60'
                : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/30 opacity-75'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="w-6 h-6 rounded-full bg-accent-soft text-accent text-xs font-bold flex items-center justify-center shrink-0">
                  {idx + 1}
                </span>
                <input
                  value={step.title}
                  onChange={(e) => updateStep(idx, { title: e.target.value })}
                  className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1 text-xs font-bold text-slate-900 dark:text-white outline-none focus:border-accent"
                />
                <span className="shrink-0 rounded px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500">
                  {step.kind}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer mr-1">
                  <input
                    type="checkbox"
                    checked={step.enabled}
                    onChange={(e) => updateStep(idx, { enabled: e.target.checked })}
                    className="accent-accent w-4 h-4"
                  />
                  Active
                </label>
                <button
                  type="button"
                  onClick={() => moveStep(idx, idx - 1)}
                  disabled={idx === 0}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => moveStep(idx, idx + 1)}
                  disabled={idx === steps.length - 1}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                {step.kind === 'custom' && (
                  <button
                    type="button"
                    onClick={() => removeStep(idx)}
                    className="p-1 rounded hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                    title="Delete custom step"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <input
              value={step.description || ''}
              onChange={(e) => updateStep(idx, { description: e.target.value })}
              placeholder="Short customer-facing step description"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200 outline-none focus:border-accent"
            />

            {step.kind === 'documents' && (
              <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-200">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(step.requireDocs)}
                    onChange={(e) => updateStep(idx, { requireDocs: e.target.checked })}
                    className="accent-accent"
                  />
                  Require documents before continuing
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={step.allowUploadLater !== false}
                    onChange={(e) => updateStep(idx, { allowUploadLater: e.target.checked })}
                    className="accent-accent"
                  />
                  Allow “Upload Later”
                </label>
              </div>
            )}

            {step.kind === 'payment' && (
              <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-200">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(step.requirePayment)}
                    onChange={(e) => updateStep(idx, { requirePayment: e.target.checked })}
                    className="accent-accent"
                  />
                  Payment required (hide free skip)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={step.allowConsultFirst !== false}
                    onChange={(e) => updateStep(idx, { allowConsultFirst: e.target.checked })}
                    className="accent-accent"
                  />
                  Allow “Consult First / Get Help”
                </label>
              </div>
            )}

            {step.kind === 'custom' && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Fields collected on this step (also assign via Form Builder step picker)
                </p>
                {nonLayoutFields.length === 0 ? (
                  <p className="text-[11px] text-slate-400">
                    Add fields in the Form Builder tab first.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {nonLayoutFields.map((f) => {
                      const active =
                        step.collectFieldIds?.includes(f.id) || f.stepKey === step.key;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => toggleStepField(idx, f.id)}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                            active
                              ? 'border-accent bg-accent text-white'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Confirmation Screen Config */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          <h4 className="text-xs font-bold text-slate-900 dark:text-white">
            Confirmation Screen Settings
          </h4>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Confirmation Title
            </label>
            <input
              value={wf.confirmationTitle || ''}
              onChange={(e) => updateWorkflow({ confirmationTitle: e.target.value })}
              placeholder="Request Confirmed!"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:pb-2 text-xs text-slate-700 dark:text-slate-200">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={wf.showReceiptButton !== false}
                onChange={(e) => updateWorkflow({ showReceiptButton: e.target.checked })}
                className="accent-accent"
              />
              Show Receipt Button
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={wf.showTrackButton !== false}
                onChange={(e) => updateWorkflow({ showTrackButton: e.target.checked })}
                className="accent-accent"
              />
              Show Track Request Button
            </label>
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Confirmation Message
          </label>
          <textarea
            rows={2}
            value={wf.confirmationMessage || ''}
            onChange={(e) => updateWorkflow({ confirmationMessage: e.target.value })}
            placeholder="Custom confirmation guidance shown after submission."
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
          />
        </div>
      </div>

      {/* Processing Stages & Customer Statuses */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-slate-900 dark:text-white">
              Internal Processing Stages
            </h4>
            <button
              type="button"
              onClick={() => onChange({ processingStages: [...DEFAULT_PROCESSING_STAGES] })}
              className="text-[11px] font-semibold text-accent hover:underline cursor-pointer"
            >
              Reset
            </button>
          </div>
          <div className="space-y-1.5">
            {stages.map((st, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  value={st}
                  onChange={(e) => {
                    const next = [...stages];
                    next[idx] = e.target.value;
                    onChange({ processingStages: next });
                  }}
                  className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => onChange({ processingStages: moveItem(stages, idx, idx - 1) })}
                  disabled={idx === 0}
                  className="p-1 text-slate-500 disabled:opacity-30 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onChange({ processingStages: moveItem(stages, idx, idx + 1) })}
                  disabled={idx === stages.length - 1}
                  className="p-1 text-slate-500 disabled:opacity-30 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onChange({ processingStages: stages.filter((_, i) => i !== idx) })}
                  className="p-1 text-rose-500 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-1.5 pt-1">
            <input
              value={newStageText}
              onChange={(e) => setNewStageText(e.target.value)}
              placeholder="Add stage..."
              className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => {
                if (!newStageText.trim()) return;
                onChange({ processingStages: [...stages, newStageText.trim()] });
                setNewStageText('');
              }}
              className="rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3 py-1.5 text-xs font-semibold cursor-pointer shrink-0"
            >
              Add
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-slate-900 dark:text-white">
              Customer-Facing Statuses
            </h4>
            <button
              type="button"
              onClick={() => onChange({ customerStatuses: [...DEFAULT_CUSTOMER_STATUSES] })}
              className="text-[11px] font-semibold text-accent hover:underline cursor-pointer"
            >
              Reset
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {statuses.map((st, idx) => (
              <span
                key={`${st}_${idx}`}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200"
              >
                {st}
                <button
                  type="button"
                  onClick={() => onChange({ customerStatuses: statuses.filter((_, i) => i !== idx) })}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-1.5 pt-1">
            <input
              value={newStatusText}
              onChange={(e) => setNewStatusText(e.target.value)}
              placeholder="Add status label..."
              className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => {
                if (!newStatusText.trim()) return;
                onChange({ customerStatuses: [...statuses, newStatusText.trim()] });
                setNewStatusText('');
              }}
              className="rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-3 py-1.5 text-xs font-semibold cursor-pointer shrink-0"
            >
              Add
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
