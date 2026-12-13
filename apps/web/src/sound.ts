import { useCallback, useSyncExternalStore } from 'react';

export const SFX_STORAGE_KEY = 'build-coach:sfx';
const SFX_EVENT = 'coach:sfx-change';

let sharedAudioCtx: AudioContext | null = null;

export function getSoundEnabled(): boolean {
  try {
    return window.localStorage.getItem(SFX_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SFX_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage restrictions.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<boolean>(SFX_EVENT, { detail: enabled }));
  }
}

export function playHardwareTick(kind: 'tick' | 'thud' | 'chime' = 'tick'): void {
  if (!getSoundEnabled() || typeof window === 'undefined') return;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  try {
    if (!sharedAudioCtx) sharedAudioCtx = new Ctor();
    const ctx = sharedAudioCtx;
    if (ctx.state === 'suspended') void ctx.resume();

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (kind === 'tick') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(760, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.025);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
      osc.start(now);
      osc.stop(now + 0.03);
    } else if (kind === 'thud') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.055);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.start(now);
      osc.stop(now + 0.065);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.setValueAtTime(880, now + 0.045);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.start(now);
      osc.stop(now + 0.12);
    }
  } catch {
    // Audio playback failure must never interfere with UI controls.
  }
}

function subscribeSound(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === SFX_STORAGE_KEY) onStoreChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(SFX_EVENT, onStoreChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(SFX_EVENT, onStoreChange);
  };
}

/**
 * Subscribe to the opt-in Web Audio hardware click preference (defaults to off).
 */
export function useSoundEnabled(): [boolean, (next: boolean) => void, () => void] {
  const enabled = useSyncExternalStore<boolean>(subscribeSound, getSoundEnabled, () => false);
  const toggle = useCallback(() => {
    const next = !getSoundEnabled();
    setSoundEnabled(next);
    if (next) playHardwareTick('tick');
  }, []);
  return [enabled, setSoundEnabled, toggle];
}
