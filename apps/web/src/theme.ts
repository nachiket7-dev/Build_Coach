import { useCallback, useEffect, useSyncExternalStore } from 'react';

export type ThemeMode = 'day' | 'night';

export const THEME_STORAGE_KEY = 'build-coach:theme';
const THEME_EVENT = 'coach:theme-change';
let themeSwitchTimer: number | undefined;
let initialThemeApplied = false;

function normalizeTheme(value: unknown): ThemeMode {
  return value === 'night' ? 'night' : 'day';
}

function readSearchParams(): URLSearchParams | null {
  if (typeof window === 'undefined') return null;
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return null;
  }
}

function readStoredTheme(): ThemeMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return raw === 'night' || raw === 'day' ? raw : null;
  } catch {
    return null;
  }
}

export function resolveInitialTheme(): ThemeMode {
  const params = readSearchParams();
  const qTheme = params?.get('theme');
  if (qTheme === 'night' || qTheme === 'day') return qTheme;

  const stored = readStoredTheme();
  if (stored !== null) return stored;

  if (params && (params.has('buildxId') || params.has('buildxUrl'))) {
    return 'night';
  }
  return 'day';
}

function applyInitialTheme(): ThemeMode {
  const mode = resolveInitialTheme();
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = mode;
  }
  initialThemeApplied = true;
  return mode;
}

if (typeof document !== 'undefined') {
  applyInitialTheme();
}

export function getTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'day' || attr === 'night') return attr;
  }
  return resolveInitialTheme();
}

export function setTheme(mode: ThemeMode): void {
  const next = normalizeTheme(mode);
  initialThemeApplied = true;
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (root.dataset.theme && root.dataset.theme !== next) {
      root.dataset.themeSwitching = '1';
      if (themeSwitchTimer !== undefined) window.clearTimeout(themeSwitchTimer);
      themeSwitchTimer = window.setTimeout(() => {
        delete root.dataset.themeSwitching;
        themeSwitchTimer = undefined;
      }, 220);
    }
    root.dataset.theme = next;
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Ignore storage access restrictions (e.g. private browsing).
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_EVENT, { detail: next }));
  }
}

export function toggleTheme(): ThemeMode {
  const next: ThemeMode = getTheme() === 'night' ? 'day' : 'night';
  setTheme(next);
  return next;
}

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = normalizeTheme(event.newValue);
    }
    onStoreChange();
  };
  const onThemeEvent = () => onStoreChange();
  window.addEventListener('storage', onStorage);
  window.addEventListener(THEME_EVENT, onThemeEvent);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(THEME_EVENT, onThemeEvent);
  };
}

/**
 * React hook subscribing synchronously to the active Daylight / Night chassis theme.
 */
export function useTheme(): [ThemeMode, (mode: ThemeMode) => void, () => void] {
  useEffect(() => {
    if (!initialThemeApplied) applyInitialTheme();
  }, []);
  const theme = useSyncExternalStore<ThemeMode>(subscribeTheme, getTheme, () => 'day');
  const toggle = useCallback(() => {
    toggleTheme();
  }, []);
  return [theme, setTheme, toggle];
}
