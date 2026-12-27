import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  GripVertical,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  CatalogueService,
  ConditionOperator,
  FIELD_TYPE_META,
  FieldConditionRule,
  getNormalizedWorkflow,
  InputFormatMode,
  SimpleFieldConfig,
  SimpleFieldOption,
  SimpleFieldType,
  slugifyCatalogueId,
  ValidationPreset,
} from '../../types/catalogue';
import { VALIDATION_PRESET_LABELS } from '../../utils/studioValidation';

interface FieldBuilderPanelProps {
  service: CatalogueService;
  mode: 'builder' | 'validation';
  onChange: (nextFields: SimpleFieldConfig[]) => void;
}

const FIELD_GROUPS: { group: 'Input' | 'Choice' | 'Upload' | 'Layout'; label: string }[] = [
  { group: 'Input', label: 'Inputs' },
  { group: 'Choice', label: 'Choices' },
  { group: 'Upload', label: 'Uploads' },
  { group: 'Layout', label: 'Layout & Info' },
];

const CONDITION_OPERATORS: { value: ConditionOperator; label: string }[] = [
  { value: 'equals', label: 'Equals' },
  { value: 'not_equals', label: 'Does not equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'not_empty', label: 'Is filled / non-empty' },
];

const INPUT_FORMATS: { value: InputFormatMode; label: string }[] = [
  { value: 'none', label: 'No auto-format' },
  { value: 'uppercase', label: 'UPPERCASE' },
  { value: 'lowercase', label: 'lowercase' },
  { value: 'digits', label: 'Digits only (0-9)' },
];

const ALL_FIELD_TYPES = Object.keys(FIELD_TYPE_META) as SimpleFieldType[];

function makeUniqueFieldId(base: string, existing: SimpleFieldConfig[]): string {
  const clean = slugifyCatalogueId(base, 'field').replace(/-/g, '_');
  const set = new Set(existing.map((f) => f.id));
  if (!set.has(clean)) return clean;
  let i = 2;
  while (set.has(`${clean}_${i}`)) i += 1;
  return `${clean}_${i}`;
}

export const FieldBuilderPanel: React.FC<FieldBuilderPanelProps> = ({
  service,
  mode,
  onChange,
}) => {
  const fields = service.fields || [];
  const [selectedId, setSelectedId] = useState<string | null>(fields[0]?.id ?? null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [newFieldType, setNewFieldType] = useState<SimpleFieldType>('text');

  const workflowSteps = useMemo(() => getNormalizedWorkflow(service).steps, [service]);
  const assignableSteps = useMemo(() => {
    const base = workflowSteps.filter((s) => s.kind === 'basic_info' || s.kind === 'custom');
    if (base.length === 0) return [{ key: 'basic_info', title: 'Basic Info' }];
    return base.map((s) => ({ key: s.key, title: s.title }));
  }, [workflowSteps]);

  const activeField = useMemo(
    () => fields.find((f) => f.id === selectedId) ?? fields[0] ?? null,
    [fields, selectedId]
  );

  const updateField = (idx: number, patch: Partial<SimpleFieldConfig>) => {
    const next = fields.map((f, i) => (i === idx ? { ...f, ...patch } : f));
    onChange(next);
  };

  const switchFieldType = (idx: number, nextType: SimpleFieldType) => {
    const current = fields[idx];
    if (!current) return;
    const nextMeta = FIELD_TYPE_META[nextType];
    const patch: Partial<SimpleFieldConfig> = { type: nextType };
    if (nextMeta.supportsOptions && (!current.options || current.options.length === 0)) {
      patch.options = [
        { value: 'option_1', label: 'Option 1' },
        { value: 'option_2', label: 'Option 2' },
      ];
    }
    if (nextMeta.isLayoutOnly) {
      patch.required = false;
      if (nextType === 'info' && !current.noticeTone) {
        patch.noticeTone = 'info';
      }
    }
    updateField(idx, patch);
  };

  const addField = (type: SimpleFieldType) => {
    const meta = FIELD_TYPE_META[type];
    const id = makeUniqueFieldId(meta.label, fields);
    const nextField: SimpleFieldConfig = {
      id,
      label:
        type === 'section_heading'
          ? 'New Section'
          : type === 'info'
            ? 'Important Note'
            : `New ${meta.label}`,
      type,
      required: false,
      placeholder: meta.isLayoutOnly || meta.isUpload ? '' : `Enter ${meta.label.toLowerCase()}`,
      helper: '',
      description: '',
      stepKey: 'basic_info',
      ...(meta.supportsOptions
        ? {
            options: [
              { value: 'option_1', label: 'Option 1' },
              { value: 'option_2', label: 'Option 2' },
            ],
          }
        : {}),
      ...(type === 'info' ? { noticeTone: 'info' as const } : {}),
    };
    onChange([...fields, nextField]);
    setSelectedId(id);
  };

  const duplicateField = (idx: number) => {
    const src = fields[idx];
    if (!src) return;
    const copyId = makeUniqueFieldId(`${src.id}_copy`, fields);
    const copy: SimpleFieldConfig = {
      ...JSON.parse(JSON.stringify(src)),
      id: copyId,
      label: `${src.label} (Copy)`,
    };
    const next = [...fields.slice(0, idx + 1), copy, ...fields.slice(idx + 1)];
    onChange(next);
    setSelectedId(copyId);
  };

  const deleteField = (idx: number) => {
    const target = fields[idx];
    if (!target) return;
    const next = fields.filter((_, i) => i !== idx);
    onChange(next);
    if (selectedId === target.id) {
      setSelectedId(next[Math.min(idx, next.length - 1)]?.id ?? null);
    }
  };

  const moveField = (from: number, to: number) => {
    if (from === to || to < 0 || to >= fields.length) return;
    const next = [...fields];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onChange(next);
  };

  const activeIdx = activeField ? fields.findIndex((f) => f.id === activeField.id) : -1;
  const otherFields = fields.filter((f) => f.id !== activeField?.id && !FIELD_TYPE_META[f.type]?.isLayoutOnly);

  const toggleOptionVisibility = (idx: number, optionId: string) => {
    const f = fields[idx];
    if (!f) return;
    const current = new Set(f.showWhenOptionIds || (f.showWhenOptionId ? [f.showWhenOptionId] : []));
    if (current.has(optionId)) current.delete(optionId);
    else current.add(optionId);
    const arr = Array.from(current);
    updateField(idx, {
      showWhenOptionId: undefined,
      showWhenOptionIds: arr.length > 0 ? arr : undefined,
    });
  };

  const addConditionRule = (idx: number) => {
    const f = fields[idx];
    if (!f) return;
    const defaultTarget = otherFields[0]?.id || '';
    const nextRules: FieldConditionRule[] = [
      ...(f.conditionalRules || []),
      { fieldId: defaultTarget, operator: 'equals', value: '' },
    ];
    updateField(idx, { conditionalRules: nextRules });
  };

  const updateConditionRule = (idx: number, ruleIdx: number, patch: Partial<FieldConditionRule>) => {
    const f = fields[idx];
    if (!f) return;
    const nextRules = (f.conditionalRules || []).map((r, i) => (i === ruleIdx ? { ...r, ...patch } : r));
    updateField(idx, { conditionalRules: nextRules });
  };

  const removeConditionRule = (idx: number, ruleIdx: number) => {
    const f = fields[idx];
    if (!f) return;
    const nextRules = (f.conditionalRules || []).filter((_, i) => i !== ruleIdx);
    updateField(idx, { conditionalRules: nextRules.length > 0 ? nextRules : undefined });
  };

  const addChoiceOption = (idx: number) => {
    const f = fields[idx];
    if (!f) return;
    const current = f.options || [];
    const num = current.length + 1;
    updateField(idx, {
      options: [...current, { value: `option_${num}`, label: `Option ${num}` }],
    });
  };

  const updateChoiceOption = (idx: number, optIdx: number, patch: Partial<SimpleFieldOption>) => {
    const f = fields[idx];
    if (!f) return;
    const nextOpts = (f.options || []).map((o, i) => (i === optIdx ? { ...o, ...patch } : o));
    updateField(idx, { options: nextOpts });
  };

  const removeChoiceOption = (idx: number, optIdx: number) => {
    const f = fields[idx];
    if (!f) return;
    updateField(idx, { options: (f.options || []).filter((_, i) => i !== optIdx) });
  };

  const moveChoiceOption = (idx: number, from: number, to: number) => {
    const f = fields[idx];
    if (!f || !f.options) return;
    if (to < 0 || to >= f.options.length) return;
    const nextOpts = [...f.options];
    const [moved] = nextOpts.splice(from, 1);
    nextOpts.splice(to, 0, moved);
    updateField(idx, { options: nextOpts });
  };

  return (
    <div className="w-full min-w-0 space-y-4">
      {mode === 'builder' && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
          <div className="flex flex-wrap items-center gap-2 min-w-0 w-full sm:w-auto">
            <div className="flex items-center gap-1.5 shrink-0">
              <SlidersHorizontal className="w-4 h-4 text-accent shrink-0" />
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Add Component
              </span>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto min-w-0">
              <select
                value={newFieldType}
                onChange={(e) => setNewFieldType(e.target.value as SimpleFieldType)}
                className="flex-1 min-w-0 sm:flex-none sm:w-52 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 outline-none focus:border-accent"
              >
                {FIELD_GROUPS.map((g) => (
                  <optgroup key={g.group} label={g.label}>
                    {ALL_FIELD_TYPES.filter((t) => FIELD_TYPE_META[t].group === g.group).map((t) => (
                      <option key={t} value={t}>
                        {FIELD_TYPE_META[t].label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                onClick={() => addField(newFieldType)}
                className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Field
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Drag rows to reorder or use arrows. {fields.length} component{fields.length === 1 ? '' : 's'}.
          </p>
        </div>
      )}

      {fields.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center">
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            No custom form fields yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Applicant name, mobile, email, and city are always collected automatically. Add fields above for service-specific inputs.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Ordered Field List */}
          <div className="lg:col-span-5 space-y-2">
            {fields.map((field, idx) => {
              const meta = FIELD_TYPE_META[field.type] || { label: field.type, group: 'Input' as const };
              const isSelected = activeField?.id === field.id;
              const isDragTarget = dragOverIndex === idx && dragIndex !== idx;
              const hasValidation =
                (field.validationPreset && field.validationPreset !== 'none') ||
                typeof field.minLength === 'number' ||
                typeof field.maxLength === 'number' ||
                typeof field.minValue === 'number' ||
                typeof field.maxValue === 'number' ||
                Boolean(field.conditionalRequired?.fieldId);
              const hasCondition =
                Boolean(field.conditionalRules?.length) ||
                Boolean(field.showWhenOptionIds?.length) ||
                Boolean(field.showWhenOptionId) ||
                Boolean(field.showWhenFieldId);

              return (
                <div
                  key={`${field.id}_${idx}`}
                  draggable={mode === 'builder'}
                  onDragStart={() => setDragIndex(idx)}
                  onDragOver={(e) => {
                    if (mode !== 'builder') return;
                    e.preventDefault();
                    setDragOverIndex(idx);
                  }}
                  onDragLeave={() => setDragOverIndex(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragIndex !== null && dragIndex !== idx) {
                      moveField(dragIndex, idx);
                    }
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  onClick={() => setSelectedId(field.id)}
                  className={`group rounded-xl border p-2.5 transition cursor-pointer ${
                    isDragTarget
                      ? 'border-accent border-dashed bg-accent-soft/50'
                      : isSelected
                        ? 'border-accent bg-accent-soft/35 dark:bg-accent/10 shadow-xs'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start gap-2 min-w-0">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {mode === 'builder' && (
                        <GripVertical className="w-4 h-4 text-slate-400 mt-0.5 shrink-0 cursor-grab" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white break-words">
                            {field.label || '(Untitled)'}
                          </span>
                          {field.required && !meta.isLayoutOnly && (
                            <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400">
                              *
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[10px]">
                          <span className="rounded px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium">
                            {meta.label}
                          </span>
                          {hasCondition && (
                            <span className="rounded px-1.5 py-0.5 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-medium">
                              Conditional
                            </span>
                          )}
                          {hasValidation && (
                            <span className="rounded px-1.5 py-0.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-medium">
                              Rule
                            </span>
                          )}
                          {field.stepKey && field.stepKey !== 'basic_info' && (
                            <span className="rounded px-1.5 py-0.5 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium break-all">
                              Step: {field.stepKey}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {mode === 'builder' && (
                      <div className="flex items-center justify-end gap-0.5 shrink-0 pt-1 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-slate-800" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => moveField(idx, idx - 1)}
                          disabled={idx === 0}
                          className="p-1.5 sm:p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30 cursor-pointer"
                          title="Move up"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveField(idx, idx + 1)}
                          disabled={idx === fields.length - 1}
                          className="p-1.5 sm:p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30 cursor-pointer"
                          title="Move down"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => duplicateField(idx)}
                          className="p-1.5 sm:p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                          title="Duplicate field"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteField(idx)}
                          className="p-1.5 sm:p-1 rounded hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                          title="Delete field"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right: Active Field Inspector */}
          <div className="lg:col-span-7">
            {activeField && activeIdx >= 0 ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                      {mode === 'builder' ? 'Field Configuration' : 'Validation & Formatting Rules'}
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      ID: <code className="font-mono">{activeField.id}</code> ·{' '}
                      {FIELD_TYPE_META[activeField.type]?.label || activeField.type}
                    </p>
                  </div>
                  {!FIELD_TYPE_META[activeField.type]?.isLayoutOnly && (
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeField.required}
                        onChange={(e) => updateField(activeIdx, { required: e.target.checked })}
                        className="accent-accent w-4 h-4 rounded"
                      />
                      Required
                    </label>
                  )}
                </div>

                {mode === 'builder' ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Label
                        </label>
                        <input
                          value={activeField.label}
                          onChange={(e) => updateField(activeIdx, { label: e.target.value })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Field Key (ID)
                        </label>
                        <input
                          value={activeField.id}
                          onChange={(e) => {
                            const clean = e.target.value.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 48);
                            updateField(activeIdx, { id: clean || activeField.id });
                            setSelectedId(clean || activeField.id);
                          }}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-accent"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Component Type
                        </label>
                        <select
                          value={activeField.type}
                          onChange={(e) =>
                            switchFieldType(activeIdx, e.target.value as SimpleFieldType)
                          }
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                        >
                          {FIELD_GROUPS.map((g) => (
                            <optgroup key={g.group} label={g.label}>
                              {ALL_FIELD_TYPES.filter(
                                (t) => FIELD_TYPE_META[t].group === g.group
                              ).map((t) => (
                                <option key={t} value={t}>
                                  {FIELD_TYPE_META[t].label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Show on Step
                        </label>
                        <select
                          value={activeField.stepKey || 'basic_info'}
                          onChange={(e) => updateField(activeIdx, { stepKey: e.target.value })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                        >
                          {assignableSteps.map((s) => (
                            <option key={s.key} value={s.key}>
                              {s.title} ({s.key})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {activeField.type === 'info' && (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Notice Tone
                        </label>
                        <select
                          value={activeField.noticeTone || 'info'}
                          onChange={(e) =>
                            updateField(activeIdx, {
                              noticeTone: e.target.value as 'info' | 'warning' | 'success',
                            })
                          }
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                        >
                          <option value="info">Info (Blue)</option>
                          <option value="warning">Warning (Amber)</option>
                          <option value="success">Tip / Success (Green)</option>
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {!FIELD_TYPE_META[activeField.type]?.isLayoutOnly &&
                        !FIELD_TYPE_META[activeField.type]?.isUpload && (
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                              Placeholder Text
                            </label>
                            <input
                              value={activeField.placeholder || ''}
                              onChange={(e) =>
                                updateField(activeIdx, { placeholder: e.target.value })
                              }
                              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                            />
                          </div>
                        )}
                      {!FIELD_TYPE_META[activeField.type]?.isLayoutOnly &&
                        !FIELD_TYPE_META[activeField.type]?.isUpload && (
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                              Default Value
                            </label>
                            <input
                              value={activeField.defaultValue || ''}
                              onChange={(e) =>
                                updateField(activeIdx, { defaultValue: e.target.value })
                              }
                              placeholder={
                                activeField.type === 'checkbox'
                                  ? 'true or false'
                                  : activeField.type === 'yes_no'
                                    ? 'Yes or No'
                                    : 'Optional default'
                              }
                              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                            />
                          </div>
                        )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        {FIELD_TYPE_META[activeField.type]?.isLayoutOnly
                          ? 'Message / Subheading Text'
                          : 'Description / Helper Text'}
                      </label>
                      <textarea
                        rows={2}
                        value={activeField.description || activeField.helper || ''}
                        onChange={(e) =>
                          updateField(activeIdx, {
                            description: e.target.value,
                            helper: e.target.value,
                          })
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                      />
                    </div>

                    {/* Choice options */}
                    {FIELD_TYPE_META[activeField.type]?.supportsOptions && (
                      <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                            Choices ({activeField.options?.length || 0})
                          </span>
                          <button
                            type="button"
                            onClick={() => addChoiceOption(activeIdx)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-accent cursor-pointer"
                          >
                            <Plus className="w-3 h-3" /> Add Choice
                          </button>
                        </div>
                        <div className="space-y-1.5">
                          {(activeField.options || []).map((opt, optIdx) => (
                            <div key={optIdx} className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_120px_auto] gap-1.5 items-center rounded-lg border border-slate-200 dark:border-slate-800 sm:border-0 p-2 sm:p-0 bg-slate-50/50 dark:bg-slate-950/30 sm:bg-transparent">
                              <input
                                value={opt.label}
                                onChange={(e) =>
                                  updateChoiceOption(activeIdx, optIdx, { label: e.target.value })
                                }
                                placeholder="Label"
                                className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                              />
                              <input
                                value={opt.value}
                                onChange={(e) =>
                                  updateChoiceOption(activeIdx, optIdx, { value: e.target.value })
                                }
                                placeholder="value"
                                className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-accent"
                              />
                              <div className="flex items-center justify-end gap-0.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => moveChoiceOption(activeIdx, optIdx, optIdx - 1)}
                                  disabled={optIdx === 0}
                                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveChoiceOption(activeIdx, optIdx, optIdx + 1)}
                                  disabled={optIdx === (activeField.options?.length || 0) - 1}
                                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeChoiceOption(activeIdx, optIdx)}
                                  className="p-1 rounded hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Sub-service visibility */}
                    {service.options.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <span className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                          Show for Sub-Services (leave empty for all)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {service.options.map((opt) => {
                            const selected =
                              activeField.showWhenOptionIds?.includes(opt.id) ||
                              activeField.showWhenOptionId === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => toggleOptionVisibility(activeIdx, opt.id)}
                                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                                  selected
                                    ? 'border-accent bg-accent text-white'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-accent'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Conditional show/hide rules */}
                    <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                            Conditional Visibility Rules (AND)
                          </span>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Show this field only when previous answers match these rules.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => addConditionRule(activeIdx)}
                          disabled={otherFields.length === 0}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-accent disabled:opacity-40 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" /> Add Rule
                        </button>
                      </div>
                      {(activeField.conditionalRules || []).map((rule, rIdx) => (
                        <div
                          key={rIdx}
                          className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_135px_minmax(0,1fr)_auto] gap-2 items-center rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-2"
                        >
                          <select
                            value={rule.fieldId}
                            onChange={(e) =>
                              updateConditionRule(activeIdx, rIdx, { fieldId: e.target.value })
                            }
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-white outline-none"
                          >
                            <option value="">Select field...</option>
                            {otherFields.map((of) => (
                              <option key={of.id} value={of.id}>
                                {of.label} ({of.id})
                              </option>
                            ))}
                          </select>
                          <select
                            value={rule.operator}
                            onChange={(e) =>
                              updateConditionRule(activeIdx, rIdx, {
                                operator: e.target.value as ConditionOperator,
                              })
                            }
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-white outline-none"
                          >
                            {CONDITION_OPERATORS.map((op) => (
                              <option key={op.value} value={op.value}>
                                {op.label}
                              </option>
                            ))}
                          </select>
                          <input
                            value={rule.value}
                            disabled={rule.operator === 'not_empty'}
                            onChange={(e) =>
                              updateConditionRule(activeIdx, rIdx, { value: e.target.value })
                            }
                            placeholder={rule.operator === 'not_empty' ? 'N/A' : 'Expected value'}
                            className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none disabled:opacity-50"
                          />
                          <button
                            type="button"
                            onClick={() => removeConditionRule(activeIdx, rIdx)}
                            className="justify-self-end p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                ) : FIELD_TYPE_META[activeField.type]?.isLayoutOnly ? (
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    Layout elements ({FIELD_TYPE_META[activeField.type].label}) do not collect user input or require validation rules.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Preset & Formatting */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Format Validation Preset
                        </label>
                        <select
                          value={activeField.validationPreset || 'none'}
                          onChange={(e) =>
                            updateField(activeIdx, {
                              validationPreset: e.target.value as ValidationPreset,
                            })
                          }
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                        >
                          {(Object.keys(VALIDATION_PRESET_LABELS) as ValidationPreset[]).map(
                            (preset) => (
                              <option key={preset} value={preset}>
                                {VALIDATION_PRESET_LABELS[preset]}
                              </option>
                            )
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Live Input Formatting
                        </label>
                        <select
                          value={activeField.inputFormat || 'none'}
                          onChange={(e) =>
                            updateField(activeIdx, {
                              inputFormat: e.target.value as InputFormatMode,
                            })
                          }
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                        >
                          {INPUT_FORMATS.map((fmt) => (
                            <option key={fmt.value} value={fmt.value}>
                              {fmt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {activeField.validationPreset === 'custom_regex' && (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Custom Regex Pattern (without slashes)
                        </label>
                        <input
                          value={activeField.validationPattern || ''}
                          onChange={(e) =>
                            updateField(activeIdx, { validationPattern: e.target.value })
                          }
                          placeholder="e.g. ^[A-Z]{2}[0-9]{6}$"
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-accent"
                        />
                      </div>
                    )}

                    {/* Length & Numeric Bounds */}
                    {!FIELD_TYPE_META[activeField.type]?.isUpload && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Min Length
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={activeField.minLength ?? ''}
                            onChange={(e) =>
                              updateField(activeIdx, {
                                minLength: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            placeholder="None"
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Max Length
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={activeField.maxLength ?? ''}
                            onChange={(e) =>
                              updateField(activeIdx, {
                                maxLength: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            placeholder="None"
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                          />
                        </div>
                        {activeField.type === 'number' && (
                          <>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                Min Value
                              </label>
                              <input
                                type="number"
                                value={activeField.minValue ?? ''}
                                onChange={(e) =>
                                  updateField(activeIdx, {
                                    minValue: e.target.value === '' ? undefined : Number(e.target.value),
                                  })
                                }
                                placeholder="None"
                                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                Max Value
                              </label>
                              <input
                                type="number"
                                value={activeField.maxValue ?? ''}
                                onChange={(e) =>
                                  updateField(activeIdx, {
                                    maxValue: e.target.value === '' ? undefined : Number(e.target.value),
                                  })
                                }
                                placeholder="None"
                                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                              />
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {/* Upload restrictions */}
                    {FIELD_TYPE_META[activeField.type]?.isUpload && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Allowed File Types (comma separated)
                          </label>
                          <input
                            value={(activeField.acceptedFileTypes || []).join(', ')}
                            onChange={(e) => {
                              const parts = e.target.value
                                .split(',')
                                .map((s) => s.trim().toLowerCase().replace(/^\./, ''))
                                .filter(Boolean);
                              updateField(activeIdx, {
                                acceptedFileTypes: parts.length > 0 ? parts : undefined,
                              });
                            }}
                            placeholder="pdf, jpg, jpeg, png"
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Max File Size (MB, max 20)
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={activeField.maxFileSizeMb ?? ''}
                            onChange={(e) =>
                              updateField(activeIdx, {
                                maxFileSizeMb:
                                  e.target.value === ''
                                    ? undefined
                                    : Math.max(1, Math.min(20, Number(e.target.value))),
                              })
                            }
                            placeholder="5"
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                          />
                        </div>
                      </div>
                    )}

                    {/* Custom error message */}
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Custom Validation Error Message
                      </label>
                      <input
                        value={activeField.validationErrorMessage || ''}
                        onChange={(e) =>
                          updateField(activeIdx, { validationErrorMessage: e.target.value })
                        }
                        placeholder="Leave blank to use AVELON's default helpful message"
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-accent"
                      />
                    </div>

                    {/* Conditional Required */}
                    <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                        Conditional Required Rule
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Make this field mandatory only when another field matches a value.
                      </p>
                      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_135px_minmax(0,1fr)_auto] gap-2 items-center">
                        <select
                          value={activeField.conditionalRequired?.fieldId || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateField(activeIdx, {
                              conditionalRequired: val
                                ? {
                                    fieldId: val,
                                    operator: activeField.conditionalRequired?.operator || 'equals',
                                    value: activeField.conditionalRequired?.value || '',
                                  }
                                : undefined,
                            });
                          }}
                          className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none"
                        >
                          <option value="">None (always use Required toggle)</option>
                          {otherFields.map((of) => (
                            <option key={of.id} value={of.id}>
                              {of.label} ({of.id})
                            </option>
                          ))}
                        </select>
                        <select
                          disabled={!activeField.conditionalRequired?.fieldId}
                          value={activeField.conditionalRequired?.operator || 'equals'}
                          onChange={(e) =>
                            activeField.conditionalRequired &&
                            updateField(activeIdx, {
                              conditionalRequired: {
                                ...activeField.conditionalRequired,
                                operator: e.target.value as ConditionOperator,
                              },
                            })
                          }
                          className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none disabled:opacity-40"
                        >
                          {CONDITION_OPERATORS.map((op) => (
                            <option key={op.value} value={op.value}>
                              {op.label}
                            </option>
                          ))}
                        </select>
                        <input
                          disabled={
                            !activeField.conditionalRequired?.fieldId ||
                            activeField.conditionalRequired?.operator === 'not_empty'
                          }
                          value={activeField.conditionalRequired?.value || ''}
                          onChange={(e) =>
                            activeField.conditionalRequired &&
                            updateField(activeIdx, {
                              conditionalRequired: {
                                ...activeField.conditionalRequired,
                                value: e.target.value,
                              },
                            })
                          }
                          placeholder="Expected value"
                          className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none disabled:opacity-40"
                        />
                        {activeField.conditionalRequired?.fieldId && (
                          <button
                            type="button"
                            onClick={() => updateField(activeIdx, { conditionalRequired: undefined })}
                            className="justify-self-end p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
                Select a field on the left to inspect and edit its settings.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
