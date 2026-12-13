import type { Blueprint } from '@coach/blueprint';
import type { Criterion, CriterionResult } from '@coach/checker';
import type { Profile } from '@coach/shared';
import type { FollowUpStrategy } from './bandit.js';
import { REPORT_BACK, ROLE, assemble, type TaskLike } from './templates.js';
import { stripPeriod } from './text.js';

export interface FollowUp {
  kind: 'targeted' | 'explain-first';
  strategy: FollowUpStrategy;
  text: string;
  /** A sentence for the person, not for the AI tool. */
  advice: string;
  /** Criterion ids this follow-up is about. */
  failing: string[];
}

/** How many failed attempts in a row on the same item before the approach changes. */
export const ESCALATE_AFTER = 2;

/**
 * Turns failed checks into the next prompt. It never writes code: it writes
 * the prompt that makes the person's own AI tool fix exactly what is missing.
 * Returns null when nothing is missing, so there is nothing to ask for.
 */
export function buildFollowUp(input: {
  blueprint: Blueprint;
  task: TaskLike;
  results: CriterionResult[];
  /** Consecutive failed attempts per criterion id, including the latest one. */
  failureCounts: Record<string, number>;
  profile: Profile;
  strategy?: FollowUpStrategy | undefined;
}): FollowUp | null {
  const { blueprint, task, results, failureCounts, profile, strategy } = input;
  const byId = new Map<string, Criterion>(task.criteria.map((c) => [c.id, c]));
  const failing = results.filter((r) => (r.status === 'missing' || r.status === 'mismatch') && byId.has(r.criterionId));
  if (failing.length === 0) return null;

  const maxFail = Math.max(...failing.map((r) => failureCounts[r.criterionId] ?? 0));
  const stuck = strategy === 'explain-first' || (strategy === undefined && maxFail >= ESCALATE_AFTER);
  const lines = failing.map((r) => {
    const c = byId.get(r.criterionId)!;
    let specNote = '';
    if (c.kind === 'column_exists') {
      const tbl = blueprint.schema.find((t) => t.table.toLowerCase() === c.expected.table.toLowerCase());
      const col = tbl?.columns.find((x) => x.name.toLowerCase() === c.expected.column.toLowerCase());
      if (col?.type) specNote = ` Expected definition: ${col.name} ${col.type}.`;
    } else if (c.kind === 'endpoint_exists' || c.kind === 'auth_guard') {
      const ep = blueprint.endpoints.find((e) => e.method === c.expected.method && e.path === c.expected.path);
      if (ep) specNote = ` Blueprint spec: ${ep.method} ${ep.path}${ep.description ? ` (${stripPeriod(ep.description)})` : ''}${ep.auth ? ', signed-in users only' : ''}.`;
    } else if (c.kind === 'screen_route_exists') {
      const scr = blueprint.screens.find((s) => s.path === c.expected.path || s.name === c.expected.name);
      if (scr) specNote = ` Expected screen route: ${c.expected.path}${scr.components ? ` (${stripPeriod(scr.components)})` : ''}.`;
    }
    const loc = r.evidence ? ` Look in ${r.evidence.file}${r.evidence.line ? ` (line ${r.evidence.line})` : ''}.` : '';
    return `- ${c.label}. What the check found: ${stripPeriod(r.detail)}.${specNote}${loc}`;
  });
  const context = `I am building ${blueprint.appName}. The current step is "${task.title}". I checked the project against the plan and some parts are not there yet.`;

  if (stuck) {
    const text = assemble({
      role: ROLE[profile],
      context,
      task: 'Before changing anything, explain in plain words why these parts are still missing:\n' + lines.join('\n') + '\nThen propose the smallest change that would fix them, and wait for me to say OK.',
      constraints: ['Do not change any files or settings yet.', 'Keep the explanation short and free of jargon.'],
      steps: [],
      done: failing.map((r) => byId.get(r.criterionId)!.label),
      reportBack: 'Wait for my answer before you start.',
    });
    return {
      kind: 'explain-first',
      strategy: 'explain-first',
      text,
      advice:
        profile === 'editor-agent'
          ? 'This has failed more than once. Ask your AI tool to explain before it changes anything, or split this step into smaller steps.'
          : 'This has failed more than once. Ask the tool to explain first, then try one small change at a time.',
      failing: failing.map((r) => r.criterionId),
    };
  }

  const extraConstraint =
    strategy === 'split-hint'
      ? ['Focus on just the first failing item above before moving to the next.']
      : strategy === 'example-guided'
        ? ['Mirror the file structure and patterns already working in the rest of this project.']
        : [];

  const text = assemble({
    role: ROLE[profile],
    context,
    task: `Fix only these ${failing.length === 1 ? 'thing' : `${failing.length} things`}:\n${lines.join('\n')}`,
    constraints:
      profile === 'editor-agent'
        ? ['Change only what is needed to fix the items above.', ...extraConstraint, 'Do not touch other files or add new packages unless needed.', 'Keep everything that already works.']
        : ['Change only what is needed to fix the items above.', ...extraConstraint, 'Do not change other parts of the app.', 'Keep everything that already works.'],
    steps: [],
    done: failing.map((r) => byId.get(r.criterionId)!.label),
    reportBack: REPORT_BACK[profile],
  });
  return {
    kind: 'targeted',
    strategy: strategy ?? 'targeted',
    text,
    advice: 'Paste this into your AI tool, let it finish, then upload the project again.',
    failing: failing.map((r) => r.criterionId),
  };
}
