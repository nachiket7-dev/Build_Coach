import { LIMITATIONS, type Criterion, type CriterionResult, type Score } from '@coach/checker';
import type { Report, ReportItem, ReportTask, TaskStatus } from '@coach/shared';

export interface ReportTaskInput {
  id: string;
  title: string;
  criteria: Criterion[];
}

/**
 * Task status uses words that make no claim about behaviour:
 * "complete" means every check found its item in the code, not that it works.
 */
export function taskStatus(criteria: Criterion[], results: Map<string, CriterionResult>, failureCounts: Record<string, number>): TaskStatus {
  if (criteria.length === 0) return 'manual';
  const mine = criteria.map((c) => results.get(c.id)).filter((r): r is CriterionResult => Boolean(r));
  if (mine.length === 0) return 'todo';
  const failing = mine.filter((r) => r.status === 'missing' || r.status === 'mismatch');
  if (failing.length > 0) return failing.some((r) => (failureCounts[r.criterionId] ?? 0) >= 2) ? 'blocked' : 'needs_work';
  if (mine.some((r) => r.status === 'undetermined')) return 'needs_review';
  return 'complete';
}

export function headline(score: Score): string {
  if (score.percent === null) return 'Nothing could be checked automatically yet.';
  const checked = score.found + score.missing + score.mismatch;
  const range = score.undetermined > 0 && score.low !== null && score.high !== null && score.low !== score.high
    ? ` It could be anywhere from ${score.low}% to ${score.high}% once the ${score.undetermined} unclear ${score.undetermined === 1 ? 'item is' : 'items are'} counted.`
    : '';
  return `${score.found} of ${checked} checked ${checked === 1 ? 'item was' : 'items were'} found in the code (${score.percent}%).${range}`;
}

export function buildReport(input: {
  tasks: ReportTaskInput[];
  results: CriterionResult[];
  score: Score;
  notes: string[];
  failureCounts: Record<string, number>;
}): Report {
  const byId = new Map(input.results.map((r) => [r.criterionId, r]));
  const tasks: ReportTask[] = input.tasks.map((t) => {
    const items: ReportItem[] = t.criteria.flatMap((c) => {
      const r = byId.get(c.id);
      if (!r) return [];
      const item: ReportItem = { criterionId: c.id, label: c.label, why: c.why, status: r.status, confidence: r.confidence, detail: r.detail };
      if (r.evidence) item.evidence = r.evidence;
      return [item];
    });
    return { taskId: t.id, title: t.title, status: taskStatus(t.criteria, byId, input.failureCounts), items };
  });
  return { headline: headline(input.score), score: input.score, tasks, notes: input.notes, limitations: LIMITATIONS };
}
