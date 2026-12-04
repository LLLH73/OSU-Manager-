import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import type { UiLanguage } from './types';
import { meowify, startMeowDomObserver } from './utils/meowify';

export type { UiLanguage };

export const UI_LANGUAGE_STORAGE_KEY = 'osu_mgr_lang';

export function normalizeLang(val: unknown): UiLanguage {
  return val === 'en' ? 'en' : val === 'meow' ? 'meow' : 'zh';
}

function readStoredLang(): UiLanguage {
  if (typeof window === 'undefined') return 'zh';
  try {
    return normalizeLang(window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY));
  } catch {
    return 'zh';
  }
}

let activeLang: UiLanguage = readStoredLang();
const listeners = new Set<(lang: UiLanguage) => void>();

function applyDomLang(lang: UiLanguage): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.documentElement.dataset.lang = lang;
  }
}

applyDomLang(activeLang);

export function getCurrentLang(): UiLanguage {
  return activeLang;
}

export function setGlobalLang(next: UiLanguage): void {
  const normalized = normalizeLang(next);
  applyDomLang(normalized);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage error
    }
  }
  if (normalized === activeLang) return;
  activeLang = normalized;
  for (const listener of listeners) {
    listener(normalized);
  }
}

export function maybeMeow(text: string, lang: UiLanguage = activeLang): string {
  return lang === 'meow' ? meowify(text) : text;
}

export function tx(zh: string, en: string, lang: UiLanguage = activeLang): string {
  if (lang === 'en') return en;
  if (lang === 'meow') return meowify(zh);
  return zh;
}

export interface I18nContextValue {
  lang: UiLanguage;
  isEn: boolean;
  isMeow: boolean;
  setLang: (next: UiLanguage) => void;
  t: (zh: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: activeLang,
  isEn: activeLang === 'en',
  isMeow: activeLang === 'meow',
  setLang: setGlobalLang,
  t: (zh, en) => tx(zh, en, activeLang),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<UiLanguage>(() => activeLang);

  useEffect(() => {
    const onChange = (next: UiLanguage) => setLangState(next);
    listeners.add(onChange);

    const onStorage = (e: StorageEvent) => {
      if (e.key === UI_LANGUAGE_STORAGE_KEY) {
        const next = normalizeLang(e.newValue);
        if (next !== activeLang) {
          activeLang = next;
          applyDomLang(next);
          for (const listener of listeners) {
            listener(next);
          }
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useLayoutEffect(() => {
    if (lang !== 'meow') return undefined;
    return startMeowDomObserver();
  }, [lang]);

  const setLang = useCallback((next: UiLanguage) => {
    setGlobalLang(next);
  }, []);

  const t = useCallback(
    (zh: string, en: string) => tx(zh, en, lang),
    [lang],
  );

  return (
    <I18nContext.Provider value={{ lang, isEn: lang === 'en', isMeow: lang === 'meow', setLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
