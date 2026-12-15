import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
} from '../../src/client/i18n/core';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

async function freshLocaleCore() {
  vi.resetModules();
  return import('../../src/client/i18n/core');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('locale defaults', () => {
  it('uses Simplified Chinese by default even for an English browser', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] });

    expect(DEFAULT_LOCALE).toBe('zh');
    const core = await freshLocaleCore();
    expect(core.initLocale()).toBe('zh');
  });

  it('honours a stored language choice', async () => {
    vi.stubGlobal('localStorage', memoryStorage({ [LOCALE_STORAGE_KEY]: 'en' }));
    const core = await freshLocaleCore();
    expect(core.initLocale()).toBe('en');
  });

  it('calls an unsupported stored value the Chinese default', async () => {
    vi.stubGlobal('localStorage', memoryStorage({ [LOCALE_STORAGE_KEY]: 'fr' }));
    const core = await freshLocaleCore();
    expect(core.initLocale()).toBe('zh');
  });

  it('normalizes stored language tags and persists an explicit switch', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const core = await freshLocaleCore();

    expect(core.normalizeLocale('zh-Hans-CN')).toBe('zh');
    expect(core.normalizeLocale('en_GB')).toBe('en');
    expect(core.normalizeLocale('fr')).toBeNull();

    core.initLocale();
    core.setLocale('en');
    expect(core.getLocale()).toBe('en');
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
  });
});
