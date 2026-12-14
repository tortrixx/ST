import { en, zh, type MessageKey } from './messages';

export type Locale = 'en' | 'zh';

export type TranslationVars = Record<string, string | number>;

export const LOCALE_STORAGE_KEY = 'substracker_locale';
export const DEFAULT_LOCALE: Locale = 'en';

const listeners = new Set<() => void>();
let currentLocale: Locale = DEFAULT_LOCALE;
let initialized = false;

export function normalizeLocale(value: unknown): Locale | null {
  if (typeof value !== 'string') return null;
  const lowered = value.trim().toLowerCase();
  if (!lowered) return null;
  if (lowered === 'zh' || lowered.startsWith('zh-') || lowered.startsWith('zh_')) return 'zh';
  if (lowered === 'en' || lowered.startsWith('en-') || lowered.startsWith('en_')) return 'en';
  return null;
}

function detectBrowserLocale(): Locale {
  try {
    const languages =
      typeof navigator !== 'undefined' && Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : typeof navigator !== 'undefined' && navigator.language
          ? [navigator.language]
          : [];
    for (const candidate of languages) {
      const normalized = normalizeLocale(candidate);
      if (normalized) return normalized;
    }
  } catch {
    // ignore privacy-mode / SSR failures
  }
  return DEFAULT_LOCALE;
}

function readStoredLocale(): Locale | null {
  try {
    return normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function intlLocale(locale: Locale = currentLocale): string {
  return locale === 'zh' ? 'zh-CN' : 'en-US';
}

function applyDocumentLocale(locale: Locale): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('lang', locale === 'zh' ? 'zh-CN' : 'en');
  root.setAttribute('data-locale', locale);
  document.title = translate(locale, 'app.title');
}

/** Resolve the initial locale once (stored preference > browser language > English). */
export function initLocale(): Locale {
  if (initialized) return currentLocale;
  initialized = true;
  const stored = readStoredLocale();
  currentLocale = stored ?? detectBrowserLocale();
  applyDocumentLocale(currentLocale);
  return currentLocale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setLocale(locale: Locale): void {
  if (locale === currentLocale) {
    applyDocumentLocale(locale);
    return;
  }
  currentLocale = locale;
  initialized = true;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // ignore storage failures (private mode)
  }
  applyDocumentLocale(locale);
  for (const listener of listeners) listener();
}

export function translate(locale: Locale, key: MessageKey, vars?: TranslationVars): string {
  const table = locale === 'zh' ? zh : en;
  let template: string | undefined = table[key];
  if (template === undefined) template = en[key];
  if (template === undefined) return key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/** Translate using the current locale (for formatters and plain-JS engines). */
export function t(key: MessageKey, vars?: TranslationVars): string {
  return translate(currentLocale, key, vars);
}

export type { MessageKey };
