import type { Score, TaskStatus } from '@coach/shared';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatWhen = (iso: string) => when.format(new Date(iso));

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'Not checked yet',
  complete: 'Complete in code',
  needs_work: 'Needs work',
  needs_review: 'Needs a look',
  blocked: 'Stuck',
  manual: 'No automatic check',
  confirmed: 'Marked done by you',
};

export function scoreText(score: Score | null): string {
  if (!score || score.percent === null) return 'Not checked';
  return `${score.percent}%`;
}

export function rangeText(score: Score | null): string | null {
  if (!score || score.percent === null || score.low === null || score.high === null || score.low === score.high) return null;
  return `${score.low}% to ${score.high}% with the ${score.undetermined} unclear ${score.undetermined === 1 ? 'item' : 'items'}`;
}
