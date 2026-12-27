import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
}

function isSafeImageSrc(src: string): boolean {
  if (!src) return false;
  if (src.startsWith('/') || src.startsWith('https://') || src.startsWith('http://')) {
    return true;
  }
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(src);
}

export function SafeImage({ src, alt, className = '', fallbackTitle }: SafeImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed || !isSafeImageSrc(src)) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200 dark:from-slate-800 dark:to-slate-900 text-slate-500 dark:text-slate-400 p-6 ${className}`}
        role="img"
        aria-label={alt}
      >
        <ShieldCheck className="w-8 h-8 mb-2 opacity-70" strokeWidth={1.5} />
        {fallbackTitle && (
          <span className="text-xs font-medium tracking-tight text-center">{fallbackTitle}</span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
