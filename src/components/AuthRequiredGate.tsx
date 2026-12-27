import { Lock, LogIn, Grid2x2 } from 'lucide-react';
import { CardStyle } from '../types/avelon';

interface AuthRequiredGateProps {
  title: string;
  description: string;
  cardStyle?: CardStyle;
  primaryLabel?: string;
  secondaryLabel?: string;
  onSignIn: () => void;
  onBrowseServices?: () => void;
}

export function AuthRequiredGate({
  title,
  description,
  cardStyle = 'elevated',
  primaryLabel = 'Sign In / Create Account',
  secondaryLabel = 'Browse Services',
  onSignIn,
  onBrowseServices,
}: AuthRequiredGateProps) {
  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  return (
    <div className="py-6 sm:py-10">
      <div
        className={`${cardSurface} rounded-3xl p-6 sm:p-10 max-w-lg mx-auto text-center space-y-4`}
      >
        <div className="w-14 h-14 rounded-2xl bg-accent-soft text-accent flex items-center justify-center mx-auto">
          <Lock className="w-7 h-7" strokeWidth={1.9} />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            {title}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {description}
          </p>
        </div>
        <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onSignIn}
            className="w-full sm:w-auto min-h-[44px] px-6 rounded-full bg-accent text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer shadow-sm"
          >
            <LogIn className="w-4 h-4" />
            {primaryLabel}
          </button>
          {onBrowseServices && (
            <button
              type="button"
              onClick={onBrowseServices}
              className="w-full sm:w-auto min-h-[44px] px-5 rounded-full border avelon-border text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-2 hover:border-accent hover:text-accent transition-colors cursor-pointer"
            >
              <Grid2x2 className="w-4 h-4" />
              {secondaryLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
