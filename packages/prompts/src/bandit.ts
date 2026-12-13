import type { CriterionKind } from '@coach/checker';
import type { Profile } from '@coach/shared';

export type FollowUpStrategy = 'targeted' | 'split-hint' | 'example-guided' | 'explain-first';

export interface BanditArm {
  alpha: number;
  beta: number;
}

export type BanditState = Record<string, Record<FollowUpStrategy, BanditArm>>;

const STRATEGIES: FollowUpStrategy[] = ['targeted', 'split-hint', 'example-guided', 'explain-first'];

export function banditBucketKey(kind: CriterionKind, profile: Profile): string {
  return `${kind}:${profile}`;
}

export function defaultArm(): BanditArm {
  return { alpha: 1, beta: 1 };
}

/** Deterministic approximation of Beta(alpha, beta) Thompson sample using Box-Muller + Gamma/Beta ratio. */
function sampleGamma(shape: number, rng: () => number): number {
  if (shape < 1) {
    return sampleGamma(1 + shape, rng) * Math.pow(Math.max(rng(), 1e-12), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    const u1 = Math.max(rng(), 1e-12);
    const u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const v = Math.pow(1 + c * z, 3);
    if (v <= 0) continue;
    const u = Math.max(rng(), 1e-12);
    if (u < 1 - 0.0331 * Math.pow(z, 4) || Math.log(u) < 0.5 * z * z + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

function sampleBeta(alpha: number, beta: number, rng: () => number): number {
  const x = sampleGamma(Math.max(alpha, 0.1), rng);
  const y = sampleGamma(Math.max(beta, 0.1), rng);
  return x + y > 0 ? x / (x + y) : 0.5;
}

/**
 * Thompson Sampling contextual bandit selecting the highest-expected follow-up
 * strategy for `(criterionKind, profile)` while balancing exploration.
 */
export function selectFollowUpStrategy(
  state: BanditState,
  kind: CriterionKind,
  profile: Profile,
  consecutiveFailures: number,
  rng: () => number = Math.random,
): FollowUpStrategy {
  const key = banditBucketKey(kind, profile);
  const arms = state[key];
  // On first failure without prior data, start with targeted; after >= 2 failures, allow full bandit selection.
  if (!arms && consecutiveFailures < 2) return 'targeted';

  let bestStrategy: FollowUpStrategy = consecutiveFailures >= 2 ? 'explain-first' : 'targeted';
  let bestScore = -1;
  for (const s of STRATEGIES) {
    const arm = arms?.[s] ?? defaultArm();
    // Slight prior bias toward explain-first once stuck >= 2 failures
    const priorBoost = consecutiveFailures >= 2 && s === 'explain-first' ? 0.15 : 0;
    const sample = sampleBeta(arm.alpha, arm.beta, rng) + priorBoost;
    if (sample > bestScore) {
      bestScore = sample;
      bestStrategy = s;
    }
  }
  return bestStrategy;
}

/** Updates Beta posterior with observed outcome (`reward = true` when a failing criterion became `found`). */
export function updateBanditState(
  state: BanditState,
  kind: CriterionKind,
  profile: Profile,
  strategy: FollowUpStrategy,
  reward: boolean,
): BanditState {
  const key = banditBucketKey(kind, profile);
  const current = state[key] ?? {
    targeted: defaultArm(),
    'split-hint': defaultArm(),
    'example-guided': defaultArm(),
    'explain-first': defaultArm(),
  };
  const prev = current[strategy] ?? defaultArm();
  return {
    ...state,
    [key]: {
      ...current,
      [strategy]: {
        alpha: prev.alpha + (reward ? 1 : 0),
        beta: prev.beta + (reward ? 0 : 1),
      },
    },
  };
}

/**
 * Combines anonymized cross-project global bandit priors (attenuated by `globalWeight`)
 * with project-specific feedback so brand-new projects start warm while preserving local adaptation.
 */
export function mergeBanditStates(
  globalState: BanditState,
  localState: BanditState,
  globalWeight = 0.25,
): BanditState {
  const keys = new Set([...Object.keys(globalState), ...Object.keys(localState)]);
  const merged: BanditState = {};
  for (const key of keys) {
    const gArms = globalState[key];
    const lArms = localState[key];
    const bucket = {} as Record<FollowUpStrategy, BanditArm>;
    for (const strat of STRATEGIES) {
      const g = gArms?.[strat] ?? defaultArm();
      const l = lArms?.[strat] ?? defaultArm();
      bucket[strat] = {
        alpha: 1 + Math.max(0, g.alpha - 1) * globalWeight + Math.max(0, l.alpha - 1),
        beta: 1 + Math.max(0, g.beta - 1) * globalWeight + Math.max(0, l.beta - 1),
      };
    }
    merged[key] = bucket;
  }
  return merged;
}
