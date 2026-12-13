import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getTheme, resolveInitialTheme, setTheme, THEME_STORAGE_KEY } from '../src/theme.js';

function mockBrowserEnv(search: string, initialStored: string | null = null) {
  const storage = new Map<string, string>();
  if (initialStored !== null) storage.set(THEME_STORAGE_KEY, initialStored);

  const rootDataset: Record<string, string | undefined> = {};
  const listeners = new Map<string, Set<EventListener>>();

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      documentElement: {
        dataset: rootDataset,
      },
    },
  });

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { search },
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
      },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: () => true,
    },
  });

  return { storage, rootDataset };
}

describe('theme query & BuildX defaults', () => {
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
  });

  afterEach(() => {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else delete (globalThis as Record<string, unknown>).window;

    if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
    else delete (globalThis as Record<string, unknown>).document;
  });

  it('defaults to day when no query params or saved preference exist', () => {
    mockBrowserEnv('');
    expect(resolveInitialTheme()).toBe('day');
    expect(getTheme()).toBe('day');
  });

  it('applies ?theme=night or ?theme=day explicitly', () => {
    mockBrowserEnv('?theme=night');
    expect(resolveInitialTheme()).toBe('night');
    expect(getTheme()).toBe('night');

    mockBrowserEnv('?theme=day&buildxId=123', 'night');
    expect(resolveInitialTheme()).toBe('day');
    expect(getTheme()).toBe('day');
  });

  it('defaults to night when ?buildxId= or ?buildxUrl= is present and no saved preference exists', () => {
    mockBrowserEnv('?buildxId=proj_123');
    expect(resolveInitialTheme()).toBe('night');
    expect(getTheme()).toBe('night');

    mockBrowserEnv('?buildxUrl=https://buildx.example/p/123');
    expect(resolveInitialTheme()).toBe('night');
    expect(getTheme()).toBe('night');
  });

  it('preserves user toggle once switched in localStorage', () => {
    const { rootDataset, storage } = mockBrowserEnv('?buildxId=proj_123');
    expect(getTheme()).toBe('night');

    setTheme('day');
    expect(rootDataset.theme).toBe('day');
    expect(storage.get(THEME_STORAGE_KEY)).toBe('day');
    expect(getTheme()).toBe('day');
    expect(resolveInitialTheme()).toBe('day');
  });
});
