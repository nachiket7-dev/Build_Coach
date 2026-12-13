/** Path (forward slashes, relative to the project root) -> file text. */
export type ProjectFiles = Record<string, string>;

export type TypeFamily = 'text' | 'integer' | 'number' | 'boolean' | 'timestamp' | 'uuid' | 'json' | 'other';

export type CriterionKind =
  | 'dependency_present'
  | 'endpoint_exists'
  | 'auth_guard'
  | 'table_exists'
  | 'column_exists'
  | 'screen_route_exists'
  | 'screen_api_wired';

interface CriterionBase {
  /** Stable across re-plans, e.g. "ep:POST /api/orders". */
  id: string;
  /** Plain-language statement of what "done" means for this item. */
  label: string;
  weight: number;
  /** One sentence on why it matters, for people who do not code. */
  why: string;
}

export type Criterion = CriterionBase &
  (
    | { kind: 'dependency_present'; expected: { anyOf: string[]; role: string } }
    | { kind: 'endpoint_exists'; expected: { method: string; path: string } }
    | { kind: 'auth_guard'; expected: { method: string; path: string } }
    | { kind: 'table_exists'; expected: { table: string } }
    | { kind: 'column_exists'; expected: { table: string; column: string; typeFamily: TypeFamily | null } }
    | { kind: 'screen_route_exists'; expected: { path: string; name: string } }
    | { kind: 'screen_api_wired'; expected: { path: string } }
  );

export type { Status, Confidence, Evidence, CriterionResult, Score } from '@coach/shared';

export interface StackSpec {
  framework?: string | undefined;
  db?: string | undefined;
  auth?: string | undefined;
}

export const WEIGHTS: Record<CriterionKind, number> = {
  endpoint_exists: 3,
  auth_guard: 3,
  table_exists: 3,
  column_exists: 2,
  screen_route_exists: 2,
  screen_api_wired: 1,
  dependency_present: 1,
};
