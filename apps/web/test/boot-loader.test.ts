import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasCoachBooted, markCoachBooted, shouldShowCoachBoot } from '../src/boot-loader.js';

function stubSessionStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  });
  return store;
}

describe('Signature boot loader gating & session flag', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tracks session boot state in sessionStorage and reads it cleanly', () => {
    expect(hasCoachBooted()).toBe(false);

    const store = stubSessionStorage();
    expect(hasCoachBooted()).toBe(false);

    markCoachBooted();
    expect(store.get('coach_booted')).toBe('1');
    expect(hasCoachBooted()).toBe(true);
    expect(shouldShowCoachBoot('/', '')).toBe(false);
  });

  it('fails open when sessionStorage access throws in restricted environments', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    });

    expect(hasCoachBooted()).toBe(false);
    expect(() => markCoachBooted()).not.toThrow();
  });

  it('shows the preloader only on "/" when unbooted and without handoff params', () => {
    stubSessionStorage();
    expect(shouldShowCoachBoot('/')).toBe(true);
    expect(shouldShowCoachBoot('/', '?theme=night')).toBe(true);
    expect(shouldShowCoachBoot('/', '', true)).toBe(false);
  });

  it('skips the preloader on incoming BuildX handoffs, explicit skipBoot, and deep links', () => {
    stubSessionStorage();
    expect(shouldShowCoachBoot('/', '?buildxId=bp_123')).toBe(false);
    expect(shouldShowCoachBoot('/', '?buildxUrl=https://my-buildx.vercel.app/p/abc')).toBe(false);
    expect(shouldShowCoachBoot('/', '?skipBoot=1')).toBe(false);
    expect(shouldShowCoachBoot('/new')).toBe(false);
    expect(shouldShowCoachBoot('/grade')).toBe(false);
    expect(shouldShowCoachBoot('/p/demo_123')).toBe(false);
    expect(shouldShowCoachBoot('/p/demo_123/check/chk_456')).toBe(false);
  });
});
