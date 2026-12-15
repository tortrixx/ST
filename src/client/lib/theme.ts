import * as React from 'react';

export type Theme = 'light' | 'dark';

const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)';

/** Read the browser/OS colour scheme. The app no longer stores a manual override. */
export function getSystemTheme(): Theme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia(DARK_SCHEME_QUERY).matches ? 'dark' : 'light';
}

function applyDocumentTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', theme);
}

function subscribeToSystemTheme(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_SCHEME_QUERY);
  const listener = () => {
    // Apply before notifying React so a scheme change repaints the tokens immediately.
    applyDocumentTheme(media.matches ? 'dark' : 'light');
    onChange();
  };
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }
  media.addListener(listener);
  return () => media.removeListener(listener);
}

/**
 * Follow `prefers-color-scheme` for the whole life of the page. The external
 * theme-init script applies the same choice before first paint; this hook keeps
 * `data-theme` (and theme-aware charts) in sync when the browser preference
 * changes while the app is open.
 */
export function useSystemTheme(): Theme {
  const theme = React.useSyncExternalStore(
    subscribeToSystemTheme,
    getSystemTheme,
    (): Theme => 'light',
  );
  React.useEffect(() => {
    applyDocumentTheme(theme);
  }, [theme]);
  return theme;
}
