import { ArrowRight, Check, CreditCard, Fingerprint, Globe, ReceiptText, Smartphone } from 'lucide-react';
import { EXPRESS_COLOR_THEMES, ExpressColorTheme } from '../data/colorThemes';
import { ExpressColorId } from '../types/avelon';

interface ColorStudioViewProps {
  activeColor: ExpressColorId;
  onSelectColor: (colorId: ExpressColorId) => void;
  onPreviewHome: () => void;
  onToggleMobileFrame: () => void;
}

const REFERENCE_SCREENSHOT =
  '/assets/aistudio/Screenshot_2026-12-23-14-26-38-40_40deb401b9ffe8e1df2f1cc5ba480b12_c67ebfe8.jpg';

function ColorMiniSpecimen({ theme }: { theme: ExpressColorTheme }) {
  const { swatches } = theme;
  const icons = [CreditCard, Fingerprint, Globe, ReceiptText];

  return (
    <div
      className="w-full p-4 border rounded-[18px] space-y-3"
      style={{
        backgroundColor: swatches.canvas,
        borderColor: swatches.border,
        color: swatches.ink,
      }}
    >
      {/* Mini Search Bar */}
      <div
        className="h-9 rounded-full border px-3 flex items-center justify-between"
        style={{ backgroundColor: swatches.surface, borderColor: swatches.border }}
      >
        <span className="text-[11px] opacity-55">Search PAN, GST, Licence...</span>
        <span
          className="text-[10px] font-semibold px-2.5 py-1 rounded-full text-white"
          style={{ backgroundColor: swatches.accent }}
        >
          All 17
        </span>
      </div>

      {/* Mini 4-Tile Launcher */}
      <div
        className="p-3 rounded-[16px] border grid grid-cols-4 gap-2"
        style={{ backgroundColor: swatches.surface, borderColor: swatches.border }}
      >
        {icons.map((Icon, i) => (
          <div key={i} className="flex flex-col items-center gap-1">
            <span
              className="w-9 h-9 rounded-xl flex items-center justify-center"
              style={{
                backgroundColor: i % 2 === 0 ? swatches.soft : swatches.canvas,
                color: swatches.accent,
              }}
            >
              <Icon className="w-4 h-4" strokeWidth={1.9} />
            </span>
            <span className="h-1.5 w-7 rounded-full opacity-20" style={{ backgroundColor: swatches.ink }} />
          </div>
        ))}
      </div>

      {/* Mini Banner */}
      <div
        className="px-3.5 py-2.5 rounded-[14px] flex items-center justify-between text-white"
        style={{ backgroundColor: swatches.banner }}
      >
        <div>
          <p className="text-[9px] font-medium" style={{ color: swatches.bannerAccent }}>
            Live · AVL-2026-4821
          </p>
          <p className="text-[11px] font-bold">PAN Card — In Review</p>
        </div>
        <span
          className="text-[10px] font-semibold px-2.5 py-1 rounded-full border border-white/20"
          style={{ backgroundColor: swatches.accent }}
        >
          Track
        </span>
      </div>
    </div>
  );
}

export function ColorStudioView({
  activeColor,
  onSelectColor,
  onPreviewHome,
  onToggleMobileFrame,
}: ColorStudioViewProps) {
  const current = EXPRESS_COLOR_THEMES.find((c) => c.id === activeColor) ?? EXPRESS_COLOR_THEMES[0];

  return (
    <div className="avelon-enter space-y-6 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-accent mb-1">
            Bharat Express Final Architecture · Color Options
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
            Choose Avelon&apos;s Color Theme
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Your approved <strong>Bharat Express</strong> layout stays locked. Click any palette below — including the preserved original Saffron and the Crimson theme extracted from your attached app — to preview it live across every screen.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleMobileFrame}
            className="min-h-[42px] px-4 rounded-full border avelon-border avelon-surface text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5" />
            Android Frame
          </button>
          <button
            type="button"
            onClick={onPreviewHome}
            className="min-h-[42px] px-5 rounded-full bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            Open Home
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 6 Color Palette Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {EXPRESS_COLOR_THEMES.map((theme) => {
          const active = activeColor === theme.id;
          return (
            <button
              key={theme.id}
              type="button"
              onClick={() => onSelectColor(theme.id)}
              className={`group text-left avelon-surface border p-4 sm:p-5 transition-all cursor-pointer flex flex-col justify-between ${
                active
                  ? 'border-accent ring-2 ring-current/10'
                  : 'hover:border-slate-400 dark:hover:border-slate-600'
              }`}
            >
              <ColorMiniSpecimen theme={theme} />

              <div className="mt-4 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {theme.index} · {theme.tag}
                    </p>
                    <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                      {theme.name}
                    </h2>
                  </div>

                  {active ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent shrink-0 pt-1">
                      <Check className="w-4 h-4" />
                      Active
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400 group-hover:text-accent shrink-0 pt-1">
                      Apply →
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {theme.description}
                </p>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    <span>{theme.swatches.accent.toUpperCase()}</span>
                    <span aria-hidden="true">·</span>
                    <span>{theme.swatches.canvas.toUpperCase()}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-4 h-4 rounded-full border border-slate-300/70" style={{ backgroundColor: theme.swatches.canvas }} />
                    <span className="w-4 h-4 rounded-full border border-slate-300/70" style={{ backgroundColor: theme.swatches.soft }} />
                    <span className="w-4 h-4 rounded-full border border-slate-300/70" style={{ backgroundColor: theme.swatches.accent }} />
                    <span className="w-4 h-4 rounded-full border border-slate-300/70" style={{ backgroundColor: theme.swatches.banner }} />
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Reference Comparison Card for User's Attached App Screenshot */}
      <section className="avelon-surface border p-5 sm:p-6 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
        <div className="md:col-span-3 flex justify-center">
          <div className="w-36 rounded-2xl overflow-hidden border avelon-border shadow-sm bg-white">
            <img
              src={REFERENCE_SCREENSHOT}
              alt="Reference color palette from your attached app"
              className="w-full h-auto object-cover"
            />
          </div>
        </div>
        <div className="md:col-span-9 space-y-2.5">
          <p className="text-xs font-medium text-accent">Palette Reference Match</p>
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Crimson Sovereign is matched directly to your attached app
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            It pairs deep imperial maroon (<strong>#7C0B23</strong>) with warm ivory-blush backgrounds (<strong>#FAF6F5</strong>), soft rose action fills (<strong>#F5ECEB</strong>), and muted bronze undertones — while keeping Bharat Express&apos;s launcher grid, pill search, and floating dock intact.
          </p>
          <div className="pt-1 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onSelectColor('crimson')}
              className="min-h-[40px] px-4 rounded-full text-xs font-semibold text-white cursor-pointer"
              style={{ backgroundColor: '#7C0B23' }}
            >
              Preview Crimson Sovereign
            </button>
            <button
              type="button"
              onClick={() => onSelectColor('saffron')}
              className="min-h-[40px] px-4 rounded-full text-xs font-semibold border avelon-border text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              Back to Original Saffron
            </button>
            <span className="self-center text-xs text-slate-500 dark:text-slate-400 pl-1">
              Current: <strong>{current.name}</strong>
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
