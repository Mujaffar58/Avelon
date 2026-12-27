import { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { LanguageCode, TranslationDict, TRANSLATIONS } from './translations';

const LANG_STORAGE_KEY = 'avelon_lang_v1';

interface LanguageContextValue {
  lang: LanguageCode;
  t: TranslationDict;
  setLang: (next: LanguageCode) => void;
  toggleLang: () => void;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'en',
  t: TRANSLATIONS.en,
  setLang: () => undefined,
  toggleLang: () => undefined,
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<LanguageCode>(() => {
    try {
      const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
      return saved === 'hi' ? 'hi' : 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => {
    document.documentElement.lang = lang === 'hi' ? 'hi' : 'en';
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore storage quota errors
    }
  }, [lang]);

  const setLang = (next: LanguageCode) => setLangState(next);
  const toggleLang = () => setLangState((prev) => (prev === 'en' ? 'hi' : 'en'));

  return (
    <LanguageContext.Provider
      value={{ lang, t: TRANSLATIONS[lang], setLang, toggleLang }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
