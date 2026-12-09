import React, { createContext, useContext, useMemo } from 'react';
import type { Language } from '../types/contracts';
import { en, type TranslationDict } from './en';
import { vi } from './vi';

const dictionaries: Record<Language, TranslationDict> = {
  en,
  vi: vi as unknown as TranslationDict,
};

export interface I18nContextValue {
  lang: Language;
  setLang: (lang: Language) => void;
  t: TranslationDict;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  setLang: () => {},
  t: en,
});

export interface I18nProviderProps {
  lang: Language;
  setLang: (lang: Language) => void;
  children: React.ReactNode;
}

export function I18nProvider({ lang, setLang, children }: I18nProviderProps) {
  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      t: dictionaries[lang] ?? en,
    }),
    [lang, setLang],
  );

  return React.createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}
