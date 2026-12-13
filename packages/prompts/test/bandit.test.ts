import { describe, expect, it } from 'vitest';
import { mergeBanditStates, selectFollowUpStrategy, updateBanditState, type BanditState } from '../src/index.js';

function seededRng(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Thompson Sampling follow-up bandit', () => {
  it('starts with targeted on first failure without prior history', () => {
    const strategy = selectFollowUpStrategy({}, 'auth_guard', 'editor-agent', 1);
    expect(strategy).toBe('targeted');
  });

  it('learns to prefer strategies with higher observed rewards', () => {
    let state: BanditState = {};
    for (let i = 0; i < 20; i++) {
      state = updateBanditState(state, 'endpoint_exists', 'editor-agent', 'split-hint', true);
      state = updateBanditState(state, 'endpoint_exists', 'editor-agent', 'targeted', false);
      state = updateBanditState(state, 'endpoint_exists', 'editor-agent', 'example-guided', false);
      state = updateBanditState(state, 'endpoint_exists', 'editor-agent', 'explain-first', false);
    }
    const rng = seededRng(123);
    let splitWins = 0;
    for (let i = 0; i < 30; i++) {
      if (selectFollowUpStrategy(state, 'endpoint_exists', 'editor-agent', 1, rng) === 'split-hint') splitWins++;
    }
    expect(splitWins).toBeGreaterThanOrEqual(27);
  });

  it('merges cross-project global priors gently with local project experience', () => {
    let globalState: BanditState = {};
    for (let i = 0; i < 12; i++) {
      globalState = updateBanditState(globalState, 'auth_guard', 'editor-agent', 'example-guided', true);
      globalState = updateBanditState(globalState, 'auth_guard', 'editor-agent', 'targeted', false);
    }

    const warmStart = mergeBanditStates(globalState, {}, 0.5);
    const arm = warmStart['auth_guard:editor-agent']!['example-guided']!;
    expect(arm.alpha).toBeCloseTo(1 + 12 * 0.5, 4);

    // Local wins override global priors proportionally
    let localState: BanditState = {};
    for (let i = 0; i < 8; i++) {
      localState = updateBanditState(localState, 'auth_guard', 'editor-agent', 'targeted', true);
    }
    const blended = mergeBanditStates(globalState, localState, 0.25);
    expect(blended['auth_guard:editor-agent']!.targeted.alpha).toBeCloseTo(1 + 8, 4);
  });
});
