import type { Blueprint } from '@coach/blueprint';
import type { CriterionResult } from '@coach/checker';
import { retrieveTaskContext } from '@coach/ml';
import { buildFollowUp, buildPrompt, mergeBanditStates, selectFollowUpStrategy, taskStatus, type BanditState, type FollowUpStrategy } from '@coach/prompts';
import type {
  AttemptDetailDTO, AttemptSummaryDTO, FollowUpDTO, ProjectDTO, ProjectExportDTO, PromptDTO, SourceBuildxRef, TaskDetailDTO, TaskDTO, TaskPromptsDTO, TaskStatus,
} from '@coach/shared';
import type { AttemptRow, ProjectRow, TaskRow } from './store.js';
import type { ProjectStore } from './store-interface.js';

/** Builds what the web app sees from what is stored. Task statuses are derived, never stored. */

function statusOf(task: TaskRow, results: Map<string, CriterionResult>, counts: Record<string, number>): TaskStatus {
  if (task.criteria.length === 0) return task.manualDone ? 'confirmed' : 'manual';
  return taskStatus(task.criteria, results, counts);
}

export interface ProjectView {
  project: ProjectRow;
  blueprint: Blueprint;
  tasks: TaskRow[];
  statuses: Map<string, TaskStatus>;
  latest: AttemptRow | null;
  results: Map<string, CriterionResult>;
  counts: Record<string, number>;
  banditState: BanditState;
  currentTaskId: string | null;
}

export async function loadView(store: ProjectStore, projectId: string): Promise<ProjectView | null> {
  const [project, blueprint] = await Promise.all([store.getProject(projectId), store.getBlueprint(projectId)]);
  if (!project || !blueprint) return null;
  const [tasks, latest, counts, localBandit, globalBandit] = await Promise.all([
    store.listTasks(projectId),
    store.latestDoneAttempt(projectId),
    store.failureCounts(projectId),
    store.getBanditState(projectId),
    store.getGlobalBanditState(),
  ]);
  const banditState = mergeBanditStates(globalBandit, localBandit);
  const results = new Map((latest?.results ?? []).map((r) => [r.criterionId, r]));
  const statuses = new Map(tasks.map((t) => [t.id, statusOf(t, results, counts)]));
  const current = tasks.find((t) => {
    const s = statuses.get(t.id);
    return s !== 'complete' && s !== 'confirmed';
  });
  return { project, blueprint, tasks, statuses, latest, results, counts, banditState, currentTaskId: current?.id ?? null };
}

export function cleanSourceBuildx(raw: unknown): SourceBuildxRef | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const ref: SourceBuildxRef = {};
  if (typeof obj.id === 'string' && obj.id.trim()) ref.id = obj.id.trim();
  if (typeof obj.url === 'string' && obj.url.trim()) ref.url = obj.url.trim();
  if (typeof obj.apiUrl === 'string' && obj.apiUrl.trim()) ref.apiUrl = obj.apiUrl.trim();
  if (typeof obj.githubUrl === 'string' && obj.githubUrl.trim()) ref.githubUrl = obj.githubUrl.trim();
  return Object.keys(ref).length > 0 ? ref : undefined;
}

export function projectDTO(view: ProjectView): ProjectDTO {
  const done = [...view.statuses.values()].filter((s) => s === 'complete' || s === 'confirmed').length;
  const stack: ProjectDTO['stack'] = {};
  const bp = view.blueprint.stack;
  if (bp?.framework) stack.framework = bp.framework;
  if (bp?.db) stack.db = bp.db;
  if (bp?.auth) stack.auth = bp.auth;
  const sourceBuildx = cleanSourceBuildx((view.blueprint as { sourceBuildx?: SourceBuildxRef }).sourceBuildx);
  return {
    id: view.project.id,
    name: view.project.name,
    description: view.project.description,
    profile: view.project.profile,
    createdAt: view.project.createdAt,
    stack,
    ...(sourceBuildx ? { sourceBuildx } : {}),
    progress: { total: view.tasks.length, complete: done, checkable: view.tasks.filter((t) => t.criteria.length > 0).length },
    latestScore: view.latest?.score ?? null,
    currentTaskId: view.currentTaskId,
  };
}

export function taskDTO(view: ProjectView, task: TaskRow): TaskDTO {
  const prereqTasks = task.dependsOn.flatMap((dep) =>
    view.tasks.filter((t) => t.key === dep || t.key.startsWith(`${dep}:`)),
  );
  const prereqsComplete = prereqTasks.every((t) => {
    const s = view.statuses.get(t.id);
    return s === 'complete' || s === 'confirmed';
  });
  return {
    id: task.id,
    order: task.order,
    kind: task.kind,
    title: task.title,
    summary: task.summary,
    status: view.statuses.get(task.id) ?? 'todo',
    criteriaCount: task.criteria.length,
    isCurrent: view.currentTaskId === task.id,
    dependsOn: prereqTasks.map((t) => t.title),
    dependsOnIds: prereqTasks.map((t) => t.id),
    refs: task.refs,
    prereqsComplete,
  };
}

export function taskDetailDTO(view: ProjectView, task: TaskRow): TaskDetailDTO {
  return {
    ...taskDTO(view, task),
    criteria: task.criteria.map((c) => {
      const r = view.results.get(c.id);
      const item: TaskDetailDTO['criteria'][number] = {
        id: c.id,
        kind: c.kind,
        label: c.label,
        why: c.why,
        failureCount: view.counts[c.id] ?? 0,
      };
      if (r) {
        item.latest = { status: r.status, confidence: r.confidence, detail: r.detail };
        if (r.evidence) item.latest.evidence = r.evidence;
      }
      return item;
    }),
  };
}

export function followUpFor(view: ProjectView, task: TaskRow, results: Map<string, CriterionResult>, counts: Record<string, number>): FollowUpDTO | null {
  const taskResults = task.criteria.map((c) => results.get(c.id)).filter((r): r is CriterionResult => Boolean(r));
  const failing = taskResults.filter((r) => r.status === 'missing' || r.status === 'mismatch');
  let strategy: FollowUpStrategy | undefined;
  if (failing.length > 0 && Object.keys(view.banditState).length > 0) {
    const firstCrit = task.criteria.find((c) => c.id === failing[0]!.criterionId);
    const maxFails = Math.max(...failing.map((r) => counts[r.criterionId] ?? 0));
    if (firstCrit && maxFails < 2) {
      strategy = selectFollowUpStrategy(view.banditState, firstCrit.kind, view.project.profile, maxFails);
    }
  }
  const built = buildFollowUp({
    blueprint: view.blueprint,
    task,
    results: taskResults,
    failureCounts: counts,
    profile: view.project.profile,
    strategy,
  });
  if (!built) return null;
  const prompt: PromptDTO = { kind: built.kind, strategy: built.strategy, text: built.text, tooLong: false, advice: built.advice, createdAt: new Date().toISOString() };
  return { taskId: task.id, taskTitle: task.title, prompt };
}

/** One follow-up per task that still has something missing, written for the person's current tool. */
export function followUpsFor(view: ProjectView, results: Map<string, CriterionResult>, counts: Record<string, number>): FollowUpDTO[] {
  return view.tasks.flatMap((t) => {
    const f = followUpFor(view, t, results, counts);
    return f ? [f] : [];
  });
}

export async function taskPrompts(view: ProjectView, task: TaskRow): Promise<TaskPromptsDTO> {
  const chunks = view.latest?.chunks ?? [];
  const relevantChunks =
    chunks.length > 0
      ? await retrieveTaskContext(`${task.title} ${task.summary} ${task.refs.join(' ')}`, chunks, 2)
      : undefined;
  const built = buildPrompt({
    blueprint: view.blueprint,
    task,
    profile: view.project.profile,
    projectSummary: view.latest?.summary ?? undefined,
    relevantChunks,
  });
  return {
    initial: { kind: 'initial', text: built.text, tooLong: built.tooLong, createdAt: view.project.createdAt },
    followUp: followUpFor(view, task, view.results, view.counts)?.prompt ?? null,
    ...(relevantChunks && relevantChunks.length > 0 ? { relevantChunks } : {}),
  };
}

export function attemptSummaryDTO(a: AttemptRow): AttemptSummaryDTO {
  const out: AttemptSummaryDTO = { id: a.id, createdAt: a.createdAt, status: a.status, score: a.score };
  if (a.error) out.error = a.error;
  return out;
}

export function attemptDetailDTO(a: AttemptRow, previousAttemptId: string | null = null): AttemptDetailDTO {
  return {
    ...attemptSummaryDTO(a),
    report: a.report,
    followUps: a.followUps ?? [],
    summary: a.summary,
    chunks: a.chunks ?? [],
    previousAttemptId,
  };
}

export function projectExportDTO(view: ProjectView): ProjectExportDTO {
  return {
    version: '1.0',
    exportedAt: new Date().toISOString(),
    project: projectDTO(view),
    tasks: view.tasks.map((t) => taskDTO(view, t)),
    latestReport: view.latest?.report ?? null,
    followUps: view.latest?.followUps ?? [],
  };
}
