import * as React from 'react';
import {
  DEFAULT_LOCALE,
  getLocale,
  initLocale,
  setLocale,
  subscribeLocale,
  translate,
  type Locale,
  type MessageKey,
  type TranslationVars,
} from './core';

export * from './core';

export type Translator = (key: MessageKey, vars?: TranslationVars) => string;

/** Subscribe to locale changes and return the active locale. */
export function useLocale(): Locale {
  return React.useSyncExternalStore(subscribeLocale, getLocale, () => DEFAULT_LOCALE);
}

/** Subscribe to locale changes and return a translator bound to the active locale. */
export function useT(): Translator {
  const locale = useLocale();
  return React.useCallback<Translator>(
    (key, vars) => translate(locale, key, vars),
    [locale],
  );
}

export { initLocale, setLocale };
