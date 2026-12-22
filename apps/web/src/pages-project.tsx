import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Profile, ProjectDTO, TaskDTO } from '@coach/shared';
import { AnimatePresence, m } from 'motion/react';
import {
  ArrowUpRight, Check, ChevronDown, ChevronRight, Copy, Download, FileCode2, GitBranch, GitFork, History, Layers,
  Link2, ListChecks, Play, Settings, Terminal, Trash2, Upload, Workflow,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from './api';
import { CodeViewer } from './code-viewer';
import {
  Breadcrumb, ErrorBox, InstrumentRouteLoader, ProfileKeys, Region, Skeleton, StatusChip, useDocumentTitle,
} from './components';
import { formatWhen, rangeText, scoreText } from './format';
import {
  HardwareTabs, LedBankMeter, MachinedPlate, MatrixLedSpinner, MechanicalDecode, MechanicalShutter, OpticalLed,
  RollingNumber, ScoreSparkline, SegmentedGroove, useCopyFeedback, type HardwareTone,
} from './hardware-ui';
import { forget, remember } from './recent';
import { playHardwareTick } from './sound';
import { openVerifyTray } from './verify-tray';

const DagView = lazy(() => import('./dag-view').then((mod) => ({ default: mod.DagView })));

type ProjectTab = 'plan' | 'history' | 'cli' | 'settings';
type CliSubtab = 'cli' | 'ci' | 'smoke';
type StepFilter = 'all' | 'pending' | 'done';

function parseProjectTab(raw: string | null): ProjectTab {
  switch (raw) {
    case 'history':
    case 'cli':
    case 'settings':
      return raw;
    default:
      return 'plan';
  }
}

function parseCliSubtab(raw: string | null): CliSubtab {
  switch (raw) {
    case 'ci':
    case 'smoke':
      return raw;
    default:
      return 'cli';
  }
}

function isStepDone(status: TaskDTO['status']): boolean {
  return status === 'complete' || status === 'confirmed';
}

function safeBuildxLinks(sourceBuildx: ProjectDTO['sourceBuildx']): {
  sourceUrl: string | null;
  cortexUrl: string | null;
  githubUrl: string | null;
} {
  if (!sourceBuildx?.url) {
    return { sourceUrl: null, cortexUrl: null, githubUrl: null };
  }
  let parsedSource: URL | null = null;
  try {
    const u = new URL(sourceBuildx.url);
    if (u.protocol === 'http:' || u.protocol === 'https:') parsedSource = u;
  } catch {
    parsedSource = null;
  }
  if (!parsedSource) {
    return { sourceUrl: null, cortexUrl: null, githubUrl: null };
  }

  const trimmedId = sourceBuildx.id?.trim();
  const cortexUrl = trimmedId ? `${parsedSource.origin}/agent/${encodeURIComponent(trimmedId)}` : null;

  let githubUrl: string | null = null;
  if (sourceBuildx.githubUrl) {
    try {
      const gh = new URL(sourceBuildx.githubUrl);
      if (gh.protocol === 'http:' || gh.protocol === 'https:') githubUrl = gh.toString();
    } catch {
      githubUrl = null;
    }
  }

  return { sourceUrl: parsedSource.toString(), cortexUrl, githubUrl };
}

function PrereqLinks({
  projectId,
  task,
  allTasks,
}: {
  projectId: string;
  task: TaskDTO;
  allTasks: ReadonlyArray<TaskDTO>;
}) {
  if (task.dependsOn.length === 0) return null;
  const byId = new Map(allTasks.map((x) => [x.id, x]));
  const deps = (task.dependsOnIds ?? []).map((id, idx) => ({
    id,
    title: byId.get(id)?.title ?? task.dependsOn[idx] ?? 'Prerequisite',
    done: isStepDone(byId.get(id)?.status ?? 'todo'),
  }));

  if (deps.length === 0) {
    return (
      <p className="mt-1 font-mono text-[11px] text-[var(--signal-amber-ink)]">
        Suggested first: {task.dependsOn.join(', ')}
      </p>
    );
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
      <span className="inline-flex items-center gap-1 text-[var(--ink-muted)]">
        <GitFork className="h-3 w-3" />
        <span>PREREQS:</span>
      </span>
      {deps.map((dep) => (
        <Link
          key={dep.id}
          to={`/p/${projectId}/tasks/${dep.id}`}
          onClick={(e) => e.stopPropagation()}
          className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 transition hover:border-[var(--signal-cobalt)] ${
            dep.done
              ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
              : 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]'
          }`}
        >
          <OpticalLed tone={dep.done ? 'mint' : 'amber'} size="xs" />
          <span>{dep.title}</span>
        </Link>
      ))}
    </div>
  );
}

function InlineStepTray({
  projectId,
  task,
  allTasks,
}: {
  projectId: string;
  task: TaskDTO;
  allTasks: ReadonlyArray<TaskDTO>;
}) {
  const queryClient = useQueryClient();
  const { copied, copy } = useCopyFeedback(`Copied prompt for "${task.title}"`);
  const detail = useQuery({
    queryKey: ['task', task.id],
    queryFn: () => api.task(task.id),
  });
  const prompts = useQuery({
    queryKey: ['prompts', task.id],
    queryFn: () => api.prompts(task.id),
  });

  const confirm = useMutation({
    mutationFn: (done: boolean) => api.markDone(task.id, done),
    onSuccess: (_data, done) => {
      playHardwareTick('chime');
      toast.success(done ? `Marked "${task.title}" built` : `Marked "${task.title}" not done`);
      void queryClient.invalidateQueries({ queryKey: ['task', task.id] });
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });

  const activePrompt = prompts.data?.followUp?.text ?? prompts.data?.initial.text;
  const promptKindLabel = prompts.data?.followUp ? 'NEXT REPAIR PROMPT' : 'STEP PROMPT';
  const criteria = detail.data?.criteria ?? [];

  return (
    <m.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      className="overflow-hidden border-t border-[var(--seam)] bg-[var(--chassis-recess)]"
    >
      <div className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-2xl">
            <p className="text-xs leading-relaxed text-[var(--ink-2)]">{task.summary}</p>
            <PrereqLinks projectId={projectId} task={task} allTasks={allTasks} />
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {activePrompt && (
              <button
                type="button"
                onClick={() => void copy(activePrompt)}
                className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-[11px] font-semibold"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--signal-mint-ink)]" /> : <Copy className="h-3.5 w-3.5 text-[var(--signal-orange)]" />}
                <span>{copied ? 'COPIED PROMPT' : `COPY ${promptKindLabel}`}</span>
              </button>
            )}
            {task.criteriaCount === 0 && (
              <button
                type="button"
                onClick={() => confirm.mutate(task.status !== 'confirmed')}
                disabled={confirm.isPending}
                className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-[11px] font-semibold"
              >
                <Check className="h-3.5 w-3.5 text-[var(--signal-mint-ink)]" />
                <span>{task.status === 'confirmed' ? 'Mark not done' : 'I built this'}</span>
              </button>
            )}
            <Link
              to={`/p/${projectId}/tasks/${task.id}`}
              className="hw-key-primary inline-flex h-8 items-center gap-1 px-3 font-mono text-[11px] font-semibold"
            >
              <span>OPEN WORKBENCH</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {criteria.length > 0 && (
          <div className="hw-panel p-3 space-y-1.5">
            <div className="font-mono text-[10px] font-semibold text-[var(--ink-muted)]">
              VERIFICATION CRITERIA ({criteria.length})
            </div>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {criteria.map((c) => {
                const ok = c.latest?.status === 'found';
                return (
                  <li key={c.id} className="flex items-center gap-2 text-xs text-[var(--ink-2)]">
                    <OpticalLed
                      tone={c.latest ? (ok ? 'mint' : c.latest.status === 'undetermined' ? 'cobalt' : 'amber') : 'neutral'}
                      size="sm"
                    />
                    <span className="truncate">{c.label}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </m.div>
  );
}

function ActiveStepSpotlight({
  projectId,
  task,
  allTasks,
  allDone,
  latestAttemptId,
}: {
  projectId: string;
  task: TaskDTO | undefined;
  allTasks: ReadonlyArray<TaskDTO>;
  allDone: boolean;
  latestAttemptId: string | undefined;
}) {
  const { copied, copy } = useCopyFeedback('Step prompt copied to clipboard');
  const prompts = useQuery({
    queryKey: ['prompts', task?.id ?? ''],
    queryFn: () => api.prompts(task!.id),
    enabled: Boolean(task) && !allDone,
  });

  if (allDone) {
    return (
      <MachinedPlate
        tiltDeg={2.4}
        className="hw-panel border-l-4 border-l-[var(--signal-mint)] p-5 flex flex-wrap items-center justify-between gap-4"
      >
        <div className="space-y-1">
          <div className="font-mono text-[11px] font-semibold text-[var(--signal-mint-ink)]">ALL STEPS COMPLETE · SHIP READY</div>
          <h3 className="text-lg font-bold text-[var(--ink)]">Every blueprint step is verified</h3>
          <p className="text-xs text-[var(--ink-2)]">Run final smoke tests in CLI &amp; CI or re-check an updated build archive.</p>
        </div>
        <div className="relative z-20 flex flex-wrap gap-2">
          {latestAttemptId && (
            <Link to={`/p/${projectId}/attempts/${latestAttemptId}`} className="hw-key inline-flex h-9 items-center gap-1.5 px-3 font-mono text-xs font-semibold">
              Open Latest Report →
            </Link>
          )}
          <button
            type="button"
            onClick={() => openVerifyTray(projectId)}
            className="hw-key-primary inline-flex h-9 items-center gap-1.5 px-3.5 font-mono text-xs font-semibold"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>RE-CHECK BUILD</span>
          </button>
        </div>
      </MachinedPlate>
    );
  }

  if (!task) return null;
  const textToCopy = prompts.data?.followUp?.text ?? prompts.data?.initial.text;

  return (
    <MachinedPlate
      key={task.id}
      tiltDeg={2.4}
      className="hw-panel border-l-4 border-l-[var(--signal-orange)] p-5 flex flex-wrap items-center justify-between gap-4"
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <span className="rounded-[2px] border border-[var(--signal-orange)] bg-[var(--signal-orange-soft)] px-1.5 py-0.5 font-semibold text-[var(--ink)]">
            <MechanicalDecode text={`${task.isCurrent ? 'NEXT UP' : 'FOCUS STEP'} · S-${String(task.order).padStart(2, '0')}`} triggerKey={task.id} />
          </span>
          <StatusChip status={task.status} />
          <span className="text-[var(--ink-muted)]">
            {task.criteriaCount === 0 ? 'MANUAL STEP' : `${task.criteriaCount} AUTO CHECKS`}
          </span>
        </div>
        <h3 className="text-lg font-bold text-[var(--ink)]">{task.title}</h3>
        <p className="text-xs text-[var(--ink-2)] max-w-2xl">{task.summary}</p>
        <PrereqLinks projectId={projectId} task={task} allTasks={allTasks} />
      </div>

      <div className="relative z-20 flex flex-wrap items-center gap-2 shrink-0">
        {textToCopy && (
          <button
            type="button"
            onClick={() => void copy(textToCopy)}
            className="hw-key inline-flex h-9 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[var(--signal-mint-ink)]" /> : <Copy className="h-3.5 w-3.5 text-[var(--signal-orange)]" />}
            <span>{copied ? 'COPIED PROMPT' : prompts.data?.followUp ? 'COPY FIX PROMPT' : 'COPY PROMPT'}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => openVerifyTray(projectId)}
          className="hw-key inline-flex h-9 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
        >
          <Upload className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
          <span>CHECK CODE</span>
        </button>
        <Link
          to={`/p/${projectId}/tasks/${task.id}`}
          className="hw-key-primary inline-flex h-9 items-center gap-1.5 px-3.5 font-mono text-xs font-semibold"
        >
          <Play className="h-3.5 w-3.5" />
          <span>OPEN STEP</span>
        </Link>
      </div>
    </MachinedPlate>
  );
}

export function ProjectPage() {
  const { projectId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [confirming, setConfirming] = useState(false);
  const [viewMode, setViewMode] = useState<'table' | 'dag'>('table');
  const [stepFilter, setStepFilter] = useState<StepFilter>('all');
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [smokePreview, setSmokePreview] = useState<{ filename: string; content: string } | null>(null);

  const activeTab = parseProjectTab(searchParams.get('tab'));
  const cliSubtab = parseCliSubtab(searchParams.get('subtab'));

  const linkCopy = useCopyFeedback('Workspace link copied');
  const cliCopy = useCopyFeedback('CLI command copied');

  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.project(projectId) });
  const tasks = useQuery({ queryKey: ['tasks', projectId], queryFn: () => api.tasks(projectId) });
  const history = useQuery({
    queryKey: ['history', projectId],
    queryFn: () => api.history(projectId),
    refetchInterval: (q) => (q.state.data?.some((a) => a.status === 'running') ? 1500 : false),
  });

  const wasRunningRef = useRef(false);
  useEffect(() => {
    const runningNow = history.data?.some((a) => a.status === 'running') ?? false;
    if (wasRunningRef.current && !runningNow) {
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
    }
    wasRunningRef.current = runningNow;
  }, [history.data, projectId, queryClient]);

  useDocumentTitle(project.data?.name ?? 'Project');

  useEffect(() => {
    if (project.data) remember(project.data);
  }, [project.data]);

  function selectTab(next: ProjectTab) {
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    if (next !== 'cli') params.delete('subtab');
    setSearchParams(params, { replace: true });
  }

  function selectCliSubtab(next: CliSubtab) {
    const params = new URLSearchParams(searchParams);
    params.set('tab', 'cli');
    params.set('subtab', next);
    setSearchParams(params, { replace: true });
  }

  const setProfile = useMutation({
    mutationFn: (profile: Profile) => api.setProfile(projectId, profile),
    onSuccess: (updated) => {
      playHardwareTick('tick');
      toast.success(`Switched prompts to ${updated.profile === 'editor-agent' ? 'Editor agent' : 'No-code builder'}`);
      queryClient.setQueryData(['project', projectId], updated);
      void queryClient.invalidateQueries({ queryKey: ['prompts'] });
      void queryClient.invalidateQueries({ queryKey: ['attempt'] });
    },
  });

  const exportReport = useMutation({
    mutationFn: () => api.exportProject(projectId),
    onSuccess: (data) => {
      playHardwareTick('tick');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${data.project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'project'}-report.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Exported JSON report');
    },
  });

  const downloadBlueprint = useMutation({
    mutationFn: () => api.blueprintJson(projectId),
    onSuccess: (data) => {
      playHardwareTick('tick');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(project.data?.name ?? 'blueprint').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.blueprint.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Downloaded blueprint JSON');
    },
  });

  const downloadSmoke = useMutation({
    mutationFn: () => api.smokeTests(projectId),
    onSuccess: ({ filename, content }) => {
      playHardwareTick('tick');
      setSmokePreview({ filename, content });
      const blob = new Blob([content], { type: 'text/typescript' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Generated ${filename}`);
    },
  });

  const remove = useMutation({
    mutationFn: () => api.deleteProject(projectId),
    onSuccess: () => {
      playHardwareTick('thud');
      forget(projectId);
      queryClient.removeQueries({ queryKey: ['project', projectId] });
      queryClient.removeQueries({ queryKey: ['tasks', projectId] });
      queryClient.removeQueries({ queryKey: ['history', projectId] });
      toast.success('Project deleted');
      navigate('/new');
    },
  });

  const projectUrl = typeof window !== 'undefined' ? `${window.location.origin}/p/${projectId}` : `/p/${projectId}`;
  const watchCmd = `npx build-coach watch . --project ${projectUrl}`;
  const ghActionYaml = `name: Build Coach Verification
on: [pull_request]
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22' }
      - run: npx build-coach check . --blueprint ./blueprint.json`;

  const latestAttempt = history.data?.[0];
  const sparkPoints = useMemo(
    () =>
      [...(history.data ?? [])]
        .reverse()
        .map((a, idx) => ({
          id: a.id,
          label: `Run #${idx + 1}`,
          percent: a.score?.percent ?? null,
          when: formatWhen(a.createdAt),
        })),
    [history.data],
  );

  return (
    <div className="space-y-6">
      <Breadcrumb trail={[{ to: '/', label: 'HOME' }, { to: '/new', label: 'STUDIO' }, { label: project.data?.name ?? 'PROJECT' }]} />

      <Region query={project} skeleton={<Skeleton rows={3} />}>
        {(p) => {
          const pct = p.progress.total > 0 ? Math.round((p.progress.complete / p.progress.total) * 100) : 0;
          const buildxLinks = safeBuildxLinks(p.sourceBuildx);
          return (
            <header className="hw-panel p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-muted)]">
                      WORKSPACE PLATE // {p.id.slice(0, 8)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void linkCopy.copy(projectUrl)}
                      className="hw-key inline-flex h-6 items-center gap-1 px-2 font-mono text-[10px] font-medium"
                    >
                      {linkCopy.copied ? <Check className="h-3 w-3 text-[var(--signal-mint-ink)]" /> : <Link2 className="h-3 w-3 text-[var(--ink-muted)]" />}
                      <span>{linkCopy.copied ? 'COPIED LINK' : 'COPY LINK'}</span>
                    </button>
                    {buildxLinks.sourceUrl && (
                      <>
                        <a
                          href={buildxLinks.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-6 items-center gap-1 rounded-[3px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-2 font-mono text-[10px] font-semibold text-[var(--ink)] transition hover:border-[var(--signal-orange)]"
                        >
                          <OpticalLed tone="cobalt" size="xs" />
                          <span>SOURCE // BUILDX</span>
                          <ArrowUpRight className="h-3 w-3 text-[var(--signal-cobalt)]" />
                        </a>
                        {buildxLinks.cortexUrl && (
                          <a
                            href={buildxLinks.cortexUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hw-key inline-flex h-6 items-center gap-1 px-2 font-mono text-[10px] font-semibold"
                          >
                            <span>CORTEX WORKSPACE</span>
                            <ArrowUpRight className="h-3 w-3 text-[var(--signal-orange)]" />
                          </a>
                        )}
                        {buildxLinks.githubUrl && (
                          <a
                            href={buildxLinks.githubUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hw-key inline-flex h-6 items-center gap-1 px-2 font-mono text-[10px] font-semibold"
                          >
                            <GitBranch className="h-3 w-3 text-[var(--ink-muted)]" />
                            <span>GITHUB</span>
                            <ArrowUpRight className="h-3 w-3 text-[var(--ink-muted)]" />
                          </a>
                        )}
                      </>
                    )}
                  </div>
                  <h1 className="text-3xl font-bold tracking-tight text-[var(--ink)]">{p.name}</h1>
                  <p className="text-sm text-[var(--ink-2)] max-w-2xl">{p.description}</p>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 font-mono text-[11px]">
                    {p.stack.framework && (
                      <span className="rounded-[2px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-2 py-0.5 font-semibold text-[var(--ink)]">
                        {p.stack.framework}
                      </span>
                    )}
                    {p.stack.db && (
                      <span className="rounded-[2px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-2 py-0.5 text-[var(--ink)]">
                        {p.stack.db}
                      </span>
                    )}
                    {p.stack.auth && (
                      <span className="rounded-[2px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-2 py-0.5 text-[var(--ink)]">
                        auth:{p.stack.auth}
                      </span>
                    )}
                    <span className="rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-2 py-0.5 text-[var(--ink-muted)]">
                      {p.progress.checkable} AUTO · {p.progress.total - p.progress.checkable} MANUAL
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openVerifyTray(projectId)}
                    className="hw-key inline-flex h-9 items-center gap-1.5 px-3.5 font-mono text-xs font-semibold"
                  >
                    <Upload className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                    <span>CHECK CODE</span>
                  </button>
                  {p.currentTaskId && (
                    <Link
                      to={`/p/${projectId}/tasks/${p.currentTaskId}`}
                      className="hw-key-primary inline-flex h-9 items-center gap-1.5 px-3.5 font-mono text-xs font-semibold"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>OPEN ACTIVE STEP</span>
                    </Link>
                  )}
                </div>
              </div>

              <LedBankMeter
                label="BLUEPRINT COMPLETION METER"
                found={p.progress.complete}
                total={Math.max(1, p.progress.total)}
                summaryNode={
                  <span className="inline-flex items-baseline gap-1.5">
                    <span>{p.progress.complete}/{p.progress.total} STEPS</span>
                    <span>·</span>
                    <RollingNumber value={pct} suffix="%" />
                  </span>
                }
              />

              <dl className="grid gap-3 sm:grid-cols-2">
                <div className="hw-lcd p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">LATEST AUDIT SCORE</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-mint)] tabular-nums">
                      {p.latestScore?.percent !== null && p.latestScore?.percent !== undefined ? (
                        <RollingNumber value={p.latestScore.percent} suffix="%" />
                      ) : (
                        scoreText(p.latestScore)
                      )}
                    </dd>
                  </div>
                  {latestAttempt && (
                    <Link
                      to={`/p/${projectId}/attempts/${latestAttempt.id}`}
                      className="rounded-[3px] border border-[var(--lcd-border)] bg-[var(--lcd-active)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--lcd-ink)] hover:brightness-110"
                    >
                      Open Report →
                    </Link>
                  )}
                </div>
                <div className="hw-lcd p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">CONFIDENCE &amp; AI TARGET</dt>
                    <dd className="mt-1 font-mono text-xs text-[var(--lcd-ink)]">
                      {rangeText(p.latestScore) ? rangeText(p.latestScore) : p.latestScore ? 'Zero ambiguity' : 'Awaiting snapshot'}
                    </dd>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectTab('settings')}
                    className="rounded-[3px] border border-[var(--lcd-border)] bg-[var(--lcd-active)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--lcd-ink)] hover:brightness-110"
                  >
                    {p.profile === 'editor-agent' ? 'Editor agent' : 'No-code builder'}
                  </button>
                </div>
              </dl>
            </header>
          );
        }}
      </Region>

      <HardwareTabs
        value={activeTab}
        onValueChange={(val) => selectTab(parseProjectTab(val))}
        layoutGroupId="project-main-tabs"
        ariaLabel="Project workspace sections"
        tabs={[
          { id: 'plan', label: 'Build Plan', count: tasks.data?.length, icon: <ListChecks className="h-3.5 w-3.5 text-[var(--signal-orange)]" /> },
          { id: 'history', label: 'Check History', count: history.data?.length, icon: <History className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" /> },
          { id: 'cli', label: 'CLI & CI', icon: <Terminal className="h-3.5 w-3.5 text-[var(--signal-mint-ink)]" /> },
          { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5 text-[var(--ink-muted)]" /> },
        ]}
      >
        {/* Tab 1: Build Plan */}
        <Tabs.Content value="plan" className="space-y-6 focus:outline-none">
          <MechanicalShutter key="tab-plan" direction="horizontal" duration={0.2} className="space-y-6">
          <Region
            query={tasks}
            skeleton={<Skeleton rows={6} />}
            isEmpty={(t) => t.length === 0}
            empty={<p className="text-sm text-[var(--ink-muted)]">This blueprint has no steps. Check that it lists tables, endpoints or screens.</p>}
          >
            {(list) => {
              const spotlight =
                list.find((t) => t.isCurrent) ??
                list.find((t) => !isStepDone(t.status)) ??
                list[0];
              const filtered = list.filter((t) => {
                if (stepFilter === 'pending') return !isStepDone(t.status);
                if (stepFilter === 'done') return isStepDone(t.status);
                return true;
              });

              return (
                <div className="space-y-6">
                  <ActiveStepSpotlight
                    projectId={projectId}
                    task={spotlight}
                    allTasks={list}
                    allDone={list.every((t) => isStepDone(t.status))}
                    latestAttemptId={latestAttempt?.id}
                  />

                  <section aria-labelledby="steps-title" className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <h2 id="steps-title" className="text-xl font-bold text-[var(--ink)]">Steps</h2>
                        {viewMode === 'table' && (
                          <SegmentedGroove<StepFilter>
                            value={stepFilter}
                            onChange={setStepFilter}
                            layoutGroupId="project-step-filter"
                            ariaLabel="Filter steps"
                            compact
                            options={[
                              { id: 'all', label: 'ALL' },
                              { id: 'pending', label: 'PENDING' },
                              { id: 'done', label: 'DONE' },
                            ]}
                          />
                        )}
                      </div>

                      <SegmentedGroove<'table' | 'dag'>
                        value={viewMode}
                        onChange={setViewMode}
                        layoutGroupId="project-view-mode"
                        ariaLabel="Step layout view"
                        options={[
                          { id: 'table', label: 'Register', icon: <ListChecks className="h-3.5 w-3.5" /> },
                          { id: 'dag', label: 'Dependency Graph', icon: <Workflow className="h-3.5 w-3.5" /> },
                        ]}
                      />
                    </div>

                    {viewMode === 'dag' ? (
                      <Suspense
                        fallback={
                          <div className="flex min-h-[340px] items-center justify-center">
                            <InstrumentRouteLoader
                              label="MOUNTING CIRCUIT TOPOLOGY…"
                              channels={['NODES', 'EDGES', 'WIRES']}
                            />
                          </div>
                        }
                      >
                        <DagView projectId={projectId} tasks={list} />
                      </Suspense>
                    ) : filtered.length === 0 ? (
                      <div className="hw-bay p-5 text-xs text-[var(--ink-2)]">No steps match the `{stepFilter}` filter.</div>
                    ) : (
                      <>
                        {/* Desktop Table Register */}
                        <div className="hidden md:block hw-panel overflow-hidden">
                          <table className="w-full text-left text-sm">
                            <thead className="border-b border-[var(--seam)] bg-[var(--chassis)] font-mono text-[11px] text-[var(--ink-muted)]">
                              <tr>
                                <th scope="col" className="w-16 px-4 py-2.5 font-semibold">STEP</th>
                                <th scope="col" className="px-4 py-2.5 font-semibold">TASK</th>
                                <th scope="col" className="w-24 px-4 py-2.5 font-semibold text-right">CHECKS</th>
                                <th scope="col" className="w-40 px-4 py-2.5 font-semibold">STATUS</th>
                                <th scope="col" className="w-12 px-3 py-2.5 text-right"><span className="sr-only">Expand</span></th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--seam)]">
                              {filtered.map((t) => {
                                const expanded = expandedTaskId === t.id;
                                return (
                                  <tr key={t.id} data-current={t.isCurrent || undefined} className="group">
                                    <td colSpan={5} className="p-0">
                                      <div
                                        className={`flex items-center transition hover:bg-[var(--chassis)] ${
                                          t.isCurrent ? 'bg-[var(--signal-orange-soft)] border-l-4 border-l-[var(--signal-orange)]' : ''
                                        }`}
                                      >
                                        <div className="w-16 shrink-0 px-4 py-3 font-mono text-xs font-semibold text-[var(--ink-muted)] tabular-nums">
                                          {String(t.order).padStart(2, '0')}
                                        </div>
                                        <div className="min-w-0 flex-1 px-4 py-3">
                                          <Link
                                            to={`/p/${projectId}/tasks/${t.id}`}
                                            aria-current={t.isCurrent ? 'step' : undefined}
                                            className="font-semibold text-[var(--ink)] hover:text-[var(--signal-cobalt)] transition"
                                          >
                                            {t.title}
                                          </Link>
                                          {!t.prereqsComplete && !isStepDone(t.status) && t.dependsOn.length > 0 && (
                                            <p className="mt-0.5 font-mono text-[11px] text-[var(--signal-amber-ink)]">
                                              Suggested first: {t.dependsOn.join(', ')}
                                            </p>
                                          )}
                                        </div>
                                        <div className="w-24 shrink-0 px-4 py-3 text-right font-mono text-xs text-[var(--ink-2)] tabular-nums">
                                          {t.criteriaCount === 0 ? 'MANUAL' : t.criteriaCount}
                                        </div>
                                        <div className="w-40 shrink-0 px-4 py-3">
                                          <div className="flex flex-col items-start gap-1">
                                            <StatusChip status={t.status} />
                                            {t.isCurrent && <span className="font-mono text-[10px] font-bold text-[var(--signal-orange)]">ACTIVE STEP</span>}
                                          </div>
                                        </div>
                                        <div className="w-12 shrink-0 px-3 py-3 text-right">
                                          <button
                                            type="button"
                                            aria-expanded={expanded}
                                            aria-label={`${expanded ? 'Collapse' : 'Inspect'} ${t.title}`}
                                            onClick={() => {
                                              playHardwareTick('tick');
                                              setExpandedTaskId(expanded ? null : t.id);
                                            }}
                                            className="hw-key inline-flex h-7 w-7 items-center justify-center"
                                          >
                                            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                          </button>
                                        </div>
                                      </div>
                                      <AnimatePresence initial={false}>
                                        {expanded && <InlineStepTray projectId={projectId} task={t} allTasks={list} />}
                                      </AnimatePresence>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* Mobile Step Cards (< md) */}
                        <ul className="space-y-3 md:hidden">
                          {filtered.map((t) => {
                            const expanded = expandedTaskId === t.id;
                            return (
                            <li
                              key={t.id}
                              data-current={t.isCurrent || undefined}
                              className={`hw-panel hw-panel-lift overflow-hidden ${t.isCurrent ? 'border-l-4 border-l-[var(--signal-orange)]' : ''}`}
                            >
                                <div className="p-4 space-y-2.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono text-xs font-semibold text-[var(--ink-muted)]">
                                      STEP {String(t.order).padStart(2, '0')} · {t.criteriaCount === 0 ? 'MANUAL' : `${t.criteriaCount} CHECKS`}
                                    </span>
                                    <StatusChip status={t.status} />
                                  </div>
                                  <Link
                                    to={`/p/${projectId}/tasks/${t.id}`}
                                    aria-current={t.isCurrent ? 'step' : undefined}
                                    className="block text-base font-bold text-[var(--ink)] hover:text-[var(--signal-cobalt)]"
                                  >
                                    {t.title}
                                  </Link>
                                  <div className="flex items-center justify-between gap-2 pt-1">
                                    <button
                                      type="button"
                                      aria-expanded={expanded}
                                      onClick={() => {
                                        playHardwareTick('tick');
                                        setExpandedTaskId(expanded ? null : t.id);
                                      }}
                                      className="hw-key inline-flex h-7 items-center gap-1 px-2 font-mono text-[11px]"
                                    >
                                      {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                      <span>{expanded ? 'Hide details' : 'Preview & copy'}</span>
                                    </button>
                                    <Link
                                      to={`/p/${projectId}/tasks/${t.id}`}
                                      className="font-mono text-xs font-semibold text-[var(--signal-cobalt)]"
                                    >
                                      Open step →
                                    </Link>
                                  </div>
                                </div>
                                <AnimatePresence initial={false}>
                                  {expanded && <InlineStepTray projectId={projectId} task={t} allTasks={list} />}
                                </AnimatePresence>
                              </li>
                            );
                          })}
                        </ul>
                      </>
                    )}
                  </section>
                </div>
              );
            }}
          </Region>
          </MechanicalShutter>
        </Tabs.Content>

        {/* Tab 2: Check History */}
        <Tabs.Content value="history" className="space-y-5 focus:outline-none">
          <MechanicalShutter key="tab-history" direction="horizontal" duration={0.2} className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-[var(--ink)]">Checks so far</h2>
              <p className="text-xs text-[var(--ink-2)]">Live snapshots uploaded via browser or streamed from `npx build-coach watch`.</p>
            </div>
            <button
              type="button"
              onClick={() => openVerifyTray(projectId)}
              className="hw-key-primary inline-flex h-9 items-center gap-1.5 px-3.5 font-mono text-xs font-semibold"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>RUN NEW CHECK</span>
            </button>
          </div>

          <ScoreSparkline
            points={sparkPoints}
            onSelect={(attemptId) => navigate(`/p/${projectId}/attempts/${attemptId}`)}
          />

          <Region
            query={history}
            skeleton={<Skeleton rows={3} />}
            isEmpty={(h) => h.length === 0}
            empty={
              <div className="hw-bay p-6 text-xs text-[var(--ink-2)] space-y-3">
                <p>No checks yet. Copy a step prompt into your AI tool, then click Check Code to upload a snapshot.</p>
                <button
                  type="button"
                  onClick={() => openVerifyTray(projectId)}
                  className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
                >
                  <Upload className="h-3.5 w-3.5" /> Check your code now
                </button>
              </div>
            }
          >
            {(list) => (
              <div className="hw-panel overflow-hidden">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-[var(--seam)] bg-[var(--chassis)] font-mono text-[11px] text-[var(--ink-muted)]">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-semibold">WHEN</th>
                      <th scope="col" className="px-4 py-2.5 font-semibold">RESULT</th>
                      <th scope="col" className="px-4 py-2.5 font-semibold text-right">SCORE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--seam)]">
                    {list.map((a, idx) => {
                      const prev = list.slice(idx + 1).find((x) => x.status === 'done' && x.score?.percent !== null);
                      const delta =
                        a.score?.percent !== null && a.score?.percent !== undefined && prev?.score?.percent !== null && prev?.score?.percent !== undefined
                          ? a.score.percent - prev.score.percent
                          : null;
                      return (
                        <tr key={a.id} className="hover:bg-[var(--chassis)] transition">
                          <td className="px-4 py-3">
                            <Link to={`/p/${projectId}/attempts/${a.id}`} className="font-mono text-xs font-semibold text-[var(--ink)] hover:text-[var(--signal-cobalt)]">
                              {formatWhen(a.createdAt)}
                            </Link>
                            {a.error && <p className="mt-0.5 text-xs text-[var(--signal-crimson)]">{a.error}</p>}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-[var(--ink-2)]">
                            {a.status === 'done' ? 'FINISHED' : a.status === 'running' ? 'CHECKING…' : 'FAILED'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                            <span className="font-bold text-[var(--ink)]">{scoreText(a.score)}</span>
                            {delta !== null && (
                              <span
                                className={`ml-2 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                                  delta > 0
                                    ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                                    : delta < 0
                                      ? 'border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] text-[var(--ink)]'
                                      : 'border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink-muted)]'
                                }`}
                              >
                                {delta > 0 ? `+${delta}%` : delta === 0 ? '0%' : `${delta}%`}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Region>
          </MechanicalShutter>
        </Tabs.Content>

        {/* Tab 3: CLI & CI */}
        <Tabs.Content value="cli" className="space-y-6 focus:outline-none">
          <MechanicalShutter key="tab-cli" direction="horizontal" duration={0.2} className="space-y-6">
          <section className="hw-panel p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[var(--ink)]">
                <Terminal className="h-4 w-4 text-[var(--signal-orange)]" />
                <span>CLI WATCH, SMOKE TESTS &amp; GITHUB CI</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => downloadBlueprint.mutate()}
                  disabled={downloadBlueprint.isPending}
                  className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-medium"
                >
                  {downloadBlueprint.isPending ? (
                    <MatrixLedSpinner size="sm" tone="orange" decorative />
                  ) : (
                    <FileCode2 className="h-3.5 w-3.5" />
                  )}
                  <span>{downloadBlueprint.isPending ? 'Downloading…' : 'Download blueprint JSON'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => exportReport.mutate()}
                  disabled={exportReport.isPending}
                  className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-medium"
                >
                  {exportReport.isPending ? (
                    <MatrixLedSpinner size="sm" tone="orange" decorative />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>{exportReport.isPending ? 'Exporting…' : 'Export report (JSON)'}</span>
                </button>
              </div>
            </div>

            {exportReport.isError && <ErrorBox error={exportReport.error} />}
            {downloadBlueprint.isError && <ErrorBox error={downloadBlueprint.error} />}

            <Tabs.Root
              value={cliSubtab}
              onValueChange={(v) => {
                playHardwareTick('tick');
                selectCliSubtab(parseCliSubtab(v));
              }}
              className="space-y-4"
            >
              <Tabs.List className="hw-groove inline-flex max-w-full flex-wrap p-1 text-xs gap-1">
                {([
                  { id: 'cli', label: 'CLI Watch' },
                  { id: 'ci', label: 'GitHub Actions' },
                  { id: 'smoke', label: 'Smoke Tests' },
                ] as const).map((sub) => {
                  const active = cliSubtab === sub.id;
                  return (
                    <Tabs.Trigger
                      key={sub.id}
                      value={sub.id}
                      className={`relative rounded-[3px] px-3 py-1 font-mono text-[11px] font-medium transition-colors cursor-pointer ${
                        active ? 'text-[var(--ink)] font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {active && (
                        <m.span
                          layoutId="project-cli-subtab-pill"
                          transition={{ type: 'spring', stiffness: 680, damping: 42 }}
                          className="hw-key pointer-events-none absolute inset-0"
                        />
                      )}
                      <span className="relative z-10">{sub.label}</span>
                    </Tabs.Trigger>
                  );
                })}
              </Tabs.List>

              <Tabs.Content value="cli" className="space-y-3">
                <p className="text-xs text-[var(--ink-2)]">
                  Run from your project root to re-verify on file save and update Check History continuously.
                </p>
                <div className="hw-lcd flex items-center justify-between gap-2 p-3 font-mono text-xs text-[var(--lcd-ink)]">
                  <span className="truncate">{watchCmd}</span>
                  <button
                    type="button"
                    onClick={() => void cliCopy.copy(watchCmd)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--lcd-border)] bg-[var(--lcd-active)] px-2 py-1 text-[11px] text-[var(--lcd-ink)] hover:brightness-110"
                  >
                    {cliCopy.copied ? <Check className="h-3 w-3 text-[var(--lcd-mint)]" /> : <Copy className="h-3 w-3" />}
                    <span>{cliCopy.copied ? 'COPIED' : 'COPY'}</span>
                  </button>
                </div>
              </Tabs.Content>

              <Tabs.Content value="ci" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[var(--ink-2)]">
                    Add a PR verification gate using your downloaded <code className="font-mono text-[var(--ink)]">blueprint.json</code>. Exits non-zero if checks fail.
                  </p>
                  <button
                    type="button"
                    onClick={() => downloadBlueprint.mutate()}
                    disabled={downloadBlueprint.isPending}
                    className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-[11px] font-semibold"
                  >
                    <Download className="h-3 w-3" />
                    <span>Download blueprint.json</span>
                  </button>
                </div>
                <CodeViewer code={ghActionYaml} file=".github/workflows/build-coach.yml" language="yaml" maxHeight="15rem" />
              </Tabs.Content>

              <Tabs.Content value="smoke" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[var(--ink-2)]">
                    Vitest + Supertest suite generated from blueprint endpoints: <code className="font-mono text-[var(--ink)]">APP_URL=http://127.0.0.1:3000 npx vitest run coach.smoke.test.ts</code>
                  </p>
                  <button
                    type="button"
                    onClick={() => downloadSmoke.mutate()}
                    disabled={downloadSmoke.isPending}
                    className="hw-key inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs font-semibold"
                  >
                    {downloadSmoke.isPending ? (
                      <MatrixLedSpinner size="sm" tone="orange" decorative />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>{downloadSmoke.isPending ? 'GENERATING…' : 'Download smoke tests'}</span>
                  </button>
                </div>
                {downloadSmoke.isError && <ErrorBox error={downloadSmoke.error} />}
                {smokePreview && <CodeViewer code={smokePreview.content} file={smokePreview.filename} language="typescript" maxHeight="18rem" />}
              </Tabs.Content>
            </Tabs.Root>
          </section>
          </MechanicalShutter>
        </Tabs.Content>

        {/* Tab 4: Settings */}
        <Tabs.Content value="settings" className="space-y-6 focus:outline-none">
          <MechanicalShutter key="tab-settings" direction="horizontal" duration={0.2} className="space-y-6">
          <section aria-labelledby="tool-title" className="hw-panel p-6 space-y-4">
            <h2 id="tool-title" className="flex items-center gap-2 font-mono text-xs font-semibold text-[var(--ink)]">
              <Layers className="h-4 w-4 text-[var(--signal-orange)]" />
              <span>AI TARGET PROFILE</span>
            </h2>
            <p className="text-xs text-[var(--ink-2)] max-w-2xl">
              Tailors generated prompts and repair instructions to match whether your AI tool edits local files or scaffolds no-code specs.
            </p>
            {project.data && (
              <ProfileKeys
                name="project-profile"
                value={project.data.profile}
                onChange={(v) => setProfile.mutate(v)}
                disabled={setProfile.isPending}
              />
            )}
            {setProfile.isError && <ErrorBox error={setProfile.error} />}
          </section>

          <section aria-labelledby="delete-title" className="rounded-[6px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] p-6 space-y-3">
            <h2 id="delete-title" className="font-mono text-xs font-bold text-[var(--ink)]">DELETE PROJECT</h2>
            <p className="text-xs text-[var(--ink-2)]">Removes the project, step statuses, and every audit result. This cannot be undone.</p>
            <AnimatePresence mode="wait" initial={false}>
              {!confirming ? (
                <m.div
                  key="delete-idle"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.12 }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      playHardwareTick('tick');
                      setConfirming(true);
                    }}
                    className="hw-key inline-flex h-9 items-center gap-1.5 px-3.5 font-mono text-xs font-semibold text-[var(--signal-crimson)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete project</span>
                  </button>
                </m.div>
              ) : (
                <m.div
                  key="delete-confirm"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.12 }}
                  className="flex flex-wrap gap-2"
                  role="group"
                  aria-label="Confirm deleting the project"
                >
                  <button
                    type="button"
                    onClick={() => remove.mutate()}
                    disabled={remove.isPending}
                    className="hw-key-danger inline-flex h-9 items-center px-4 font-mono text-xs font-semibold"
                  >
                    {remove.isPending ? 'Deleting…' : 'Yes, delete everything'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playHardwareTick('tick');
                      setConfirming(false);
                    }}
                    className="hw-key inline-flex h-9 items-center px-3.5 font-mono text-xs font-medium"
                  >
                    Keep it
                  </button>
                </m.div>
              )}
            </AnimatePresence>
            {remove.isError && <ErrorBox error={remove.error} />}
          </section>
          </MechanicalShutter>
        </Tabs.Content>
      </HardwareTabs>
    </div>
  );
}
