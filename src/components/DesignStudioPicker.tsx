import { ArrowRight, Check, Smartphone } from 'lucide-react';
import { DESIGN_PRESETS, DesignPresetOption } from '../data/designPresets';
import { DesignPresetId } from '../types/avelon';

interface DesignStudioPickerProps {
  activePreset: DesignPresetId;
  onSelectPreset: (preset: DesignPresetOption) => void;
  onPreviewHome: () => void;
  onToggleMobileFrame: () => void;
}

/** Crisp miniature wireframe preview that reflects each theme's REAL menu & home arrangement */
function ArchitectureWireframe({ preset }: { preset: DesignPresetOption }) {
  const dark = preset.defaultDark;
  const line = dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.10)';
  const subtle = dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)';
  const r =
    preset.id === 'vault'
      ? '4px'
      : preset.id === 'obsidian'
        ? '6px'
        : preset.id === 'express'
          ? '12px'
          : preset.id === 'bento'
            ? '14px'
            : '8px';

  return (
    <div
      className="w-full h-44 p-3 border overflow-hidden flex flex-col"
      style={{
        backgroundColor: preset.swatches.canvas,
        borderColor: line,
        borderRadius: r,
        color: preset.swatches.ink,
      }}
    >
      {/* 01. CIVIC — Left sidebar + Hero + 4-KPI + Grid */}
      {preset.id === 'civic' && (
        <div className="flex-1 grid grid-cols-12 gap-2.5 h-full">
          <div className="col-span-3 rounded-md border p-2 flex flex-col gap-1.5" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
            <div className="h-2.5 w-10 rounded-sm" style={{ backgroundColor: preset.swatches.accent }} />
            <div className="h-1.5 w-full rounded-sm mt-1" style={{ backgroundColor: preset.swatches.accent, opacity: 0.25 }} />
            <div className="h-1.5 w-4/5 rounded-sm" style={{ backgroundColor: line }} />
            <div className="h-1.5 w-3/4 rounded-sm" style={{ backgroundColor: line }} />
            <div className="h-1.5 w-4/5 rounded-sm" style={{ backgroundColor: line }} />
          </div>
          <div className="col-span-9 flex flex-col gap-2">
            <div className="h-12 rounded-md border p-2 flex items-center justify-between" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
              <div className="space-y-1 w-3/5">
                <div className="h-2 w-4/5 rounded-sm" style={{ backgroundColor: preset.swatches.ink, opacity: 0.7 }} />
                <div className="h-1.5 w-full rounded-sm" style={{ backgroundColor: line }} />
              </div>
              <div className="h-6 w-12 rounded-sm" style={{ backgroundColor: preset.swatches.accent }} />
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-7 rounded-md border" style={{ backgroundColor: preset.swatches.surface, borderColor: line }} />
              ))}
            </div>
            <div className="grid grid-cols-4 gap-1.5 flex-1">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="rounded-md border p-1.5" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
                  <div className="w-3.5 h-3.5 rounded-sm mb-1" style={{ backgroundColor: preset.swatches.accent, opacity: 0.2 }} />
                  <div className="h-1.5 w-4/5 rounded-sm" style={{ backgroundColor: line }} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 02. EXPRESS — Top search + 4×2 Icon Grid + Urgent banner + Floating Bottom Dock */}
      {preset.id === 'express' && (
        <div className="flex-1 flex flex-col justify-between gap-2 h-full">
          <div className="h-7 rounded-full border px-3 flex items-center justify-between" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
            <div className="h-1.5 w-24 rounded-full" style={{ backgroundColor: line }} />
            <div className="h-4 w-10 rounded-full" style={{ backgroundColor: preset.swatches.accent }} />
          </div>
          <div className="grid grid-cols-4 gap-1.5 px-1">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <div key={n} className="flex flex-col items-center gap-1">
                <div
                  className="w-7 h-7 rounded-xl border"
                  style={{
                    backgroundColor: n === 1 || n === 6 ? preset.swatches.accent : preset.swatches.surface,
                    borderColor: line,
                    opacity: n === 1 || n === 6 ? 0.9 : 1,
                  }}
                />
                <div className="h-1 w-7 rounded-full" style={{ backgroundColor: line }} />
              </div>
            ))}
          </div>
          <div className="h-6 rounded-full mx-auto w-3/4 border flex items-center justify-around px-3 shadow-sm" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
            <div className="w-6 h-2 rounded-full" style={{ backgroundColor: preset.swatches.accent }} />
            <div className="w-4 h-2 rounded-full" style={{ backgroundColor: line }} />
            <div className="w-4 h-2 rounded-full" style={{ backgroundColor: line }} />
            <div className="w-4 h-2 rounded-full" style={{ backgroundColor: line }} />
          </div>
        </div>
      )}

      {/* 03. VAULT — Centered Serif Masthead + Ruled Ledger Rows */}
      {preset.id === 'vault' && (
        <div className="flex-1 flex flex-col gap-2.5 h-full">
          <div className="border-b pb-2 flex flex-col items-center gap-1" style={{ borderColor: line }}>
            <span className="text-xs font-bold" style={{ fontFamily: '"Fraunces", serif', color: preset.swatches.ink }}>
              Avelon
            </span>
            <div className="flex items-center gap-3">
              <div className="h-1 w-7" style={{ backgroundColor: preset.swatches.accent }} />
              <div className="h-1 w-7" style={{ backgroundColor: line }} />
              <div className="h-1 w-7" style={{ backgroundColor: line }} />
              <div className="h-1 w-7" style={{ backgroundColor: line }} />
            </div>
          </div>
          <div className="grid grid-cols-4 border-b pb-2 text-center" style={{ borderColor: line }}>
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="border-r last:border-r-0 px-1" style={{ borderColor: line }}>
                <div className="h-2.5 w-6 mx-auto rounded-sm" style={{ backgroundColor: preset.swatches.accent, opacity: 0.8 }} />
                <div className="h-1 w-8 mx-auto mt-1" style={{ backgroundColor: line }} />
              </div>
            ))}
          </div>
          <div className="flex-1 divide-y" style={{ borderColor: line }}>
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="py-1.5 flex items-center justify-between gap-2" style={{ borderColor: line }}>
                <div className="flex items-center gap-2">
                  <span className="text-[8px] font-mono opacity-60">0{n}</span>
                  <div className="h-1.5 w-24" style={{ backgroundColor: preset.swatches.ink, opacity: 0.5 }} />
                </div>
                <div className="h-1.5 w-10" style={{ backgroundColor: preset.swatches.accent, opacity: 0.65 }} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 04. OBSIDIAN — Slim Icon Rail + Command Header + Split Queue/Pad */}
      {preset.id === 'obsidian' && (
        <div className="flex-1 flex gap-2 h-full">
          <div className="w-7 rounded-md border py-2 flex flex-col items-center gap-2" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
            <div className="w-3.5 h-3.5 rounded-sm" style={{ backgroundColor: preset.swatches.accent }} />
            <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: line }} />
            <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: line }} />
            <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: line }} />
          </div>
          <div className="flex-1 flex flex-col gap-2">
            <div className="h-6 rounded-md border px-2 flex items-center justify-between" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
              <div className="h-1.5 w-16 rounded-sm" style={{ backgroundColor: line }} />
              <div className="h-3 w-12 rounded-sm" style={{ backgroundColor: subtle }} />
            </div>
            <div className="flex-1 grid grid-cols-12 gap-2">
              <div className="col-span-7 rounded-md border p-2 space-y-1.5" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-3.5 rounded-sm px-1.5 flex items-center justify-between" style={{ backgroundColor: subtle }}>
                    <div className="h-1 w-14 rounded-sm" style={{ backgroundColor: line }} />
                    <div className="h-1 w-4 rounded-sm" style={{ backgroundColor: preset.swatches.accent }} />
                  </div>
                ))}
              </div>
              <div className="col-span-5 grid grid-cols-2 gap-1.5">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="rounded-md border p-1.5 flex flex-col justify-between" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
                    <div className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: preset.swatches.accent, opacity: 0.5 }} />
                    <div className="h-1 w-full rounded-sm" style={{ backgroundColor: line }} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 05. BENTO — Floating Top Pill Dock + Asymmetric Bento Grid */}
      {preset.id === 'bento' && (
        <div className="flex-1 flex flex-col gap-2 h-full">
          <div className="h-6 rounded-full mx-auto w-2/3 border px-3 flex items-center justify-between" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
            <div className="h-2 w-8 rounded-full" style={{ backgroundColor: preset.swatches.accent }} />
            <div className="h-1.5 w-6 rounded-full" style={{ backgroundColor: line }} />
            <div className="h-1.5 w-6 rounded-full" style={{ backgroundColor: line }} />
            <div className="h-1.5 w-6 rounded-full" style={{ backgroundColor: line }} />
          </div>
          <div className="flex-1 grid grid-cols-12 gap-2">
            <div className="col-span-7 rounded-xl border p-2.5 flex flex-col justify-between" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
              <div className="h-2.5 w-2/3 rounded-md" style={{ backgroundColor: preset.swatches.ink, opacity: 0.8 }} />
              <div className="h-5 w-full rounded-full" style={{ backgroundColor: subtle }} />
            </div>
            <div className="col-span-5 rounded-xl p-2.5 flex flex-col justify-between text-white" style={{ backgroundColor: preset.swatches.accent }}>
              <div className="h-1.5 w-10 rounded-full bg-white/40" />
              <div className="h-3 w-12 rounded-md bg-white/90" />
            </div>
            <div className="col-span-4 rounded-xl border p-2" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
              <div className="h-4 w-7 rounded-md" style={{ backgroundColor: preset.swatches.ink, opacity: 0.75 }} />
            </div>
            <div className="col-span-8 rounded-xl border p-2 grid grid-cols-4 gap-1.5" style={{ backgroundColor: preset.swatches.surface, borderColor: line }}>
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="rounded-lg" style={{ backgroundColor: subtle }} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function DesignStudioPicker({
  activePreset,
  onSelectPreset,
  onPreviewHome,
  onToggleMobileFrame,
}: DesignStudioPickerProps) {
  return (
    <div className="avelon-enter space-y-6 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-accent mb-1">
            Full Experience Themes · Not Just Colors
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
            5 Complete App Architectures for Avelon
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Each option below completely rearranges Avelon&apos;s navigation menu, Home dashboard layout, Services directory format, Profile &amp; Vault structure, typography, and colors. Select any card and open Home, Services, or Profile to experience the full difference.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleMobileFrame}
            className="min-h-[42px] px-4 rounded-xl border avelon-border avelon-surface text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5" />
            Android Frame
          </button>
          <button
            type="button"
            onClick={onPreviewHome}
            className="min-h-[42px] px-4 rounded-xl bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            Inspect Full App
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 5 Architectural Comparison Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {DESIGN_PRESETS.map((preset) => {
          const isSelected = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectPreset(preset)}
              className={`group text-left avelon-surface border p-5 transition-all cursor-pointer flex flex-col justify-between ${
                isSelected
                  ? 'border-accent ring-2 ring-current/10'
                  : 'hover:border-slate-400 dark:hover:border-slate-600'
              }`}
            >
              <ArchitectureWireframe preset={preset} />

              <div className="mt-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {preset.index}. {preset.archetype}
                    </p>
                    <h2
                      className="text-xl font-bold text-slate-900 dark:text-white mt-0.5"
                      style={{ fontFamily: `"${preset.displayFont}", system-ui, sans-serif` }}
                    >
                      {preset.name}
                    </h2>
                  </div>

                  {isSelected ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent shrink-0 pt-1">
                      <Check className="w-4 h-4" />
                      Active
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400 group-hover:text-accent shrink-0 pt-1">
                      Switch theme →
                    </span>
                  )}
                </div>

                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {preset.summary}
                </p>

                {/* Explicit Architectural Diff Table */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
                  <div>
                    <span className="text-slate-400 block">Navigation Menu</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{preset.menuStyle}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Home Arrangement</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{preset.homeArrangement}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Services View</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{preset.servicesLayout}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Profile &amp; Vault</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{preset.profileLayout}</span>
                  </div>
                </div>

                <div className="pt-2.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>{preset.displayFont} · {preset.radiusLabel}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded-full border border-slate-300/60" style={{ backgroundColor: preset.swatches.canvas }} />
                    <span className="w-3.5 h-3.5 rounded-full border border-slate-300/60" style={{ backgroundColor: preset.swatches.ink }} />
                    <span className="w-3.5 h-3.5 rounded-full border border-slate-300/60" style={{ backgroundColor: preset.swatches.accent }} />
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
