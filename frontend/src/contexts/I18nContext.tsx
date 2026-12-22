import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { DICT, formatMessage, type I18nEntry } from './i18nMessages';

export type Lang = 'zh' | 'en';

interface I18nCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  toggleLang: () => void;
  t: (key: string, fallback?: string) => string;
}

const STORAGE_KEY = 'trmd_lang_v2';
const I18nContext = createContext<I18nCtx>({
  lang: 'zh',
  setLang: () => {},
  toggleLang: () => {},
  t: (k, f) => DICT[k]?.zh ?? f ?? k,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      // ignore
    }
    return 'zh';
  });

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  }, [lang]);

  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
      localStorage.setItem('language', l);
    } catch {
      // ignore
    }
  };

  const toggleLang = () => setLang(lang === 'zh' ? 'en' : 'zh');

  const t = (key: string, fallback?: string): string => {
    const entry = DICT[key];
    if (entry) return entry[lang];
    return fallback ?? key;
  };

  return (
    <I18nContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nCtx {
  return useContext(I18nContext);
}

export function useMessage() {
  const { t } = useI18n();
  return (key: string, params: Record<string, string | number> = {}) =>
    formatMessage(t, key, params);
}

export type { I18nEntry };
