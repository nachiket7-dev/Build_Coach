import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, ArrowRight, Check, Code2, Cpu, Edit3, FileBarChart2, GitFork, HelpCircle,
  Sparkles, Split, Upload, X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { toast } from 'sonner';
import type { Profile, ProjectDTO, TaskDTO, TaskDetailDTO, TriageResultDTO } from '@coach/shared';
import { api } from './api';
import { CodeViewer } from './code-viewer';
import { Breadcrumb, CopyBlock, ErrorBox, EvidenceLine, Region, Skeleton, Stamp, StatusChip, useDocumentTitle } from './components';
import {
  HardwareTabs, MatrixLedSpinner, MechanicalDecode, MechanicalShutter, OpticalLed, SegmentedGroove, SmoothCollapse,
} from './hardware-ui';
import { playHardwareTick } from './sound';
import { openVerifyTray } from './verify-tray';

function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return desktop;
}

function canSplitTask(t: TaskDetailDTO): boolean {
  if (t.criteria.length <= 1) return false;
  if (t.kind === 'resource' || t.kind === 'auth') {
    return (t.refs?.length ?? 0) > 1;
  }
  return true;
}

export function TaskPage() {
  const { projectId = '', taskId = '' } = useParams();
  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.project(projectId) });
  const tasks = useQuery({ queryKey: ['tasks', projectId], queryFn: () => api.tasks(projectId) });
  const history = useQuery({ queryKey: ['history', projectId], queryFn: () => api.history(projectId) });
  const task = useQuery({ queryKey: ['task', taskId], queryFn: () => api.task(taskId) });
  useDocumentTitle(task.data?.title ?? 'Step');

  return (
    <div className="space-y-6">
      <Breadcrumb trail={[{ to: '/', label: 'HOME' }, { to: `/p/${projectId}`, label: project.data?.name ?? 'PROJECT' }, { label: task.data?.title ?? 'STEP' }]} />

      <Region query={task} skeleton={<Skeleton rows={4} />}>
        {(t) => (
          <TaskWorkbenchInner
            key={t.id}
            projectId={projectId}
            project={project.data}
            task={t}
            allTasks={tasks.data ?? []}
            latestAttemptId={history.data?.[0]?.id}
          />
        )}
      </Region>
    </div>
  );
}

function TaskWorkbenchInner({
  projectId,
  project,
  task: t,
  allTasks,
  latestAttemptId,
}: {
  projectId: string;
  project: ProjectDTO | undefined;
  task: TaskDetailDTO;
  allTasks: ReadonlyArray<TaskDTO>;
  latestAttemptId: string | undefined;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isDesktop = useIsDesktop();

  const [pastedReply, setPastedReply] = useState('');
  const [triageOut, setTriageOut] = useState<TriageResultDTO | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [showTriage, setShowTriage] = useState(t.status === 'blocked' || t.status === 'needs_work');
  const [promptTab, setPromptTab] = useState<'followup' | 'initial'>('followup');
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(t.title);
  const [editSummary, setEditSummary] = useState(t.summary);
  const [confirmSplit, setConfirmSplit] = useState(false);

  const prompts = useQuery({ queryKey: ['prompts', t.id], queryFn: () => api.prompts(t.id) });

  const idx = Math.max(0, allTasks.findIndex((x) => x.id === t.id));
  const prevStep = idx > 0 ? allTasks[idx - 1] : undefined;
  const nextStep = idx >= 0 && idx < allTasks.length - 1 ? allTasks[idx + 1] : undefined;
  const taskById = new Map(allTasks.map((x) => [x.id, x]));

  const setProfile = useMutation({
    mutationFn: (nextProfile: Profile) => api.setProfile(projectId, nextProfile),
    onSuccess: (updated) => {
      playHardwareTick('tick');
      queryClient.setQueryData(['project', projectId], updated);
      void queryClient.invalidateQueries({ queryKey: ['prompts', t.id] });
      toast.success(`Prompts tuned for ${updated.profile === 'editor-agent' ? 'Editor agent' : 'No-code builder'}`);
    },
  });

  const split = useMutation({
    mutationFn: () => api.splitTask(t.id),
    onSuccess: (splitTasks) => {
      playHardwareTick('chime');
      toast.success(`Split into ${splitTasks.length} smaller steps`);
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      const firstNew = splitTasks.find((x) => x.status !== 'complete' && x.status !== 'confirmed');
      if (firstNew) navigate(`/p/${projectId}/tasks/${firstNew.id}`);
      else navigate(`/p/${projectId}`);
    },
  });

  const updateMeta = useMutation({
    mutationFn: () => api.updateTask(t.id, { title: editTitle.trim(), summary: editSummary.trim() }),
    onSuccess: (updated) => {
      playHardwareTick('tick');
      queryClient.setQueryData(['task', t.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      setEditing(false);
      toast.success('Updated step metadata');
    },
  });

  const triage = useMutation({
    mutationFn: () => api.triageTask(t.id, pastedReply),
    onSuccess: (data) => {
      playHardwareTick('chime');
      setTriageOut(data);
    },
  });

  const confirm = useMutation({
    mutationFn: (done: boolean) => api.markDone(t.id, done),
    onSuccess: (_data, done) => {
      playHardwareTick('chime');
      toast.success(done ? 'Marked step built' : 'Reopened step');
      void queryClient.invalidateQueries({ queryKey: ['task', t.id] });
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });

  const foundCount = t.criteria.filter((c) => c.latest?.status === 'found').length;
  const splittable = canSplitTask(t);

  const prereqs = (t.dependsOnIds ?? []).map((id, i) => {
    const dep = taskById.get(id);
    const done = dep?.status === 'complete' || dep?.status === 'confirmed';
    return { id, title: dep?.title ?? t.dependsOn[i] ?? 'Prerequisite', done };
  });

  const promptPane = (
    <section aria-labelledby="prompt-title" className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="prompt-title" className="text-xl font-bold text-[var(--ink)]">Prompt</h2>
          <p className="text-xs text-[var(--ink-2)]">Copy this into your AI tool, wait for it to finish, then check your code.</p>
        </div>
        {project && (
          <SegmentedGroove<Profile>
            value={project.profile}
            onChange={(prof) => {
              if (!setProfile.isPending && prof !== project.profile) setProfile.mutate(prof);
            }}
            layoutGroupId={`task-profile-${t.id}`}
            ariaLabel="AI target profile"
            compact
            disabled={setProfile.isPending}
            options={[
              { id: 'editor-agent', label: 'Editor' },
              { id: 'no-code-builder', label: 'No-code' },
            ]}
          />
        )}
      </div>

      <Region query={prompts} skeleton={<Skeleton rows={6} />}>
        {(p) => (
          <div className="space-y-5">
            {p.followUp ? (
              <HardwareTabs
                value={promptTab}
                onValueChange={(v) => setPromptTab(v === 'initial' ? 'initial' : 'followup')}
                layoutGroupId={`task-prompt-tabs-${t.id}`}
                ariaLabel="Prompt versions"
                tabs={[
                  { id: 'followup', label: 'Repair Prompt', icon: <Sparkles className="h-3 w-3 text-[var(--signal-orange)]" /> },
                  { id: 'initial', label: 'Original Prompt' },
                ]}
              >
                <Tabs.Content value="followup" className="space-y-2 focus:outline-none">
                  {p.followUp.advice && <p className="text-xs text-[var(--ink-2)]">{p.followUp.advice}</p>}
                  <CopyBlock
                    label="Next prompt"
                    text={p.followUp.text}
                    strategy={p.followUp.strategy ?? p.followUp.kind}
                  />
                </Tabs.Content>
                <Tabs.Content value="initial" className="focus:outline-none">
                  <CopyBlock
                    label="Prompt for this step"
                    text={p.initial.text}
                    warning={p.initial.tooLong ? 'This prompt is long. If your AI tool loses the thread, split the step into smaller ones.' : undefined}
                  />
                </Tabs.Content>
              </HardwareTabs>
            ) : (
              <CopyBlock
                label="Prompt for this step"
                text={p.initial.text}
                warning={p.initial.tooLong ? 'This prompt is long. If your AI tool loses the thread, split the step into smaller ones.' : undefined}
              />
            )}

            {p.relevantChunks && p.relevantChunks.length > 0 && (
              <div className="hw-panel p-4 space-y-3 border-l-4 border-l-[var(--signal-cobalt)]">
                <button
                  type="button"
                  aria-expanded={showContext}
                  onClick={() => {
                    playHardwareTick('tick');
                    setShowContext((v) => !v);
                  }}
                  className="flex w-full items-center justify-between text-left font-mono text-xs font-semibold text-[var(--ink)]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Cpu className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                    <span>INJECTED AST CONTEXT ({p.relevantChunks.length} CHUNKS)</span>
                  </span>
                  <span className="hw-key px-2 py-0.5 text-[11px]">{showContext ? 'HIDE' : 'INSPECT'}</span>
                </button>
                <SmoothCollapse open={showContext}>
                  <div className="space-y-3 pt-1">
                    {p.relevantChunks.map((rc) => (
                      <div key={`${rc.file}:${rc.startLine}`} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[var(--ink-2)]">
                          <span className="truncate">{rc.symbolName}</span>
                          <span className="shrink-0">SIMILARITY {Math.round(rc.similarity * 100)}%</span>
                        </div>
                        <CodeViewer code={rc.code} file={rc.file} startLine={rc.startLine} maxHeight="12rem" />
                      </div>
                    ))}
                  </div>
                </SmoothCollapse>
              </div>
            )}

            <div className="hw-panel p-4 space-y-3">
              <button
                type="button"
                aria-expanded={showTriage}
                onClick={() => {
                  playHardwareTick('tick');
                  setShowTriage((v) => !v);
                }}
                className="flex w-full items-center justify-between gap-2 text-left font-mono text-xs font-semibold text-[var(--ink)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <HelpCircle className="h-3.5 w-3.5 text-[var(--signal-amber-ink)]" />
                  <span>STUCK OR GOT AN ERROR? TRIAGE AI REPLY</span>
                </span>
                <span className="hw-key px-2 py-0.5 text-[11px]">{showTriage ? 'HIDE' : 'OPEN'}</span>
              </button>

              <SmoothCollapse open={showTriage}>
                <form
                  className="space-y-3 pt-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    triage.mutate();
                  }}
                >
                  <label htmlFor="triage-input" className="block text-xs text-[var(--ink-2)]">
                    Paste your AI tool&apos;s explanation or stack trace to generate a targeted recovery prompt.
                  </label>
                  <textarea
                    id="triage-input"
                    rows={4}
                    value={pastedReply}
                    onChange={(e) => setPastedReply(e.target.value)}
                    placeholder="Reply or error trace returned by Cursor, Claude Code, or Lovable"
                    className="hw-lcd w-full p-3 font-mono text-xs text-[var(--lcd-ink)] placeholder:text-[var(--lcd-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--signal-cobalt)]"
                  />
                  {triage.isError && <ErrorBox error={triage.error} />}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={triage.isPending || pastedReply.trim() === ''}
                      className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
                    >
                      {triage.isPending ? (
                        <MatrixLedSpinner size="sm" tone="orange" decorative />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                      )}
                      <span>{triage.isPending ? 'Analyzing reply…' : 'Get tailored next prompt'}</span>
                    </button>
                    {pastedReply && (
                      <button
                        type="button"
                        onClick={() => {
                          setPastedReply('');
                          setTriageOut(null);
                        }}
                        className="hw-key inline-flex h-8 items-center px-2.5 font-mono text-xs"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <SmoothCollapse open={triageOut !== null}>
                    {triageOut && (
                      <div className="space-y-3 border-t border-[var(--seam)] pt-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--ink)]">DIAGNOSIS</span>
                          <span className="rounded-[2px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-2)]">
                            {triageOut.source === 'llm' ? 'AI DIAGNOSIS' : 'LOCAL RULE'}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--ink-2)] leading-relaxed">{triageOut.diagnosis}</p>
                        <CopyBlock label="Tailored prompt" text={triageOut.nextPrompt} />
                        {triageOut.suggestSplit && splittable && (
                          <button
                            type="button"
                            onClick={() => split.mutate()}
                            disabled={split.isPending}
                            className="hw-key inline-flex h-8 items-center gap-1.5 border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-3 font-mono text-xs font-semibold text-[var(--ink)]"
                          >
                            <Split className="h-3.5 w-3.5" />
                            <span>Recommended: Split this step now</span>
                          </button>
                        )}
                      </div>
                    )}
                  </SmoothCollapse>
                </form>
              </SmoothCollapse>
            </div>
          </div>
        )}
      </Region>
    </section>
  );

  const checklistPane = (
    <section aria-labelledby="done-title" className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="done-title" className="text-xl font-bold text-[var(--ink)]">What done looks like</h2>
        {splittable && !confirmSplit && (
          <button
            type="button"
            onClick={() => setConfirmSplit(true)}
            className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
          >
            <Split className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            <span>Split into smaller steps</span>
          </button>
        )}
      </div>

      <SmoothCollapse open={confirmSplit}>
        <div className="hw-bay flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
          <span className="text-[var(--ink-2)]">Break this step into individual endpoint sub-steps?</span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={split.isPending}
              onClick={() => split.mutate()}
              className="hw-key-primary inline-flex items-center gap-1.5 px-3 py-1 font-mono text-[11px] font-semibold"
            >
              {split.isPending && <MatrixLedSpinner size="sm" tone="orange" decorative />}
              <span>{split.isPending ? 'Splitting…' : 'Confirm split'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                playHardwareTick('tick');
                setConfirmSplit(false);
              }}
              className="hw-key px-2.5 py-1 font-mono text-[11px]"
            >
              Cancel
            </button>
          </div>
        </div>
      </SmoothCollapse>
      {split.isError && <ErrorBox error={split.error} />}

      {t.criteria.length === 0 ? (
        <div className="hw-panel p-5 space-y-4">
          <p className="text-sm text-[var(--ink-2)]">
            There is no automatic check for this UI/manual step yet. Build the view, inspect it in your browser, then mark it done below.
          </p>
          {confirm.isError && <ErrorBox error={confirm.error} />}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => confirm.mutate(t.status !== 'confirmed')}
              disabled={confirm.isPending}
              className={t.status === 'confirmed' ? 'hw-key h-10 px-4 font-mono text-xs font-semibold' : 'hw-key-primary h-10 px-4 text-sm font-semibold'}
            >
              {t.status === 'confirmed' ? 'Mark as not done' : 'I built this'}
            </button>
            {t.status === 'confirmed' && nextStep && (
              <Link
                to={`/p/${projectId}/tasks/${nextStep.id}`}
                className="hw-key-primary inline-flex h-10 items-center gap-1.5 px-4 text-sm font-semibold"
              >
                <span>Open next step</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
            )}
          </div>
        </div>
      ) : (
        <>
          <ul className="hw-panel divide-y divide-[var(--seam)] overflow-hidden">
            {t.criteria.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-4 p-4">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Code2 className="h-3.5 w-3.5 text-[var(--signal-cobalt)] shrink-0" />
                    <p className="text-sm font-semibold text-[var(--ink)]">{c.label}</p>
                    {(c.failureCount ?? 0) > 0 && (
                      <span className="rounded-[2px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                        {c.failureCount}× FAILED
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--ink-muted)]">{c.why}</p>
                  {c.latest ? (
                    <p className="text-xs text-[var(--ink-2)]">{c.latest.detail}</p>
                  ) : (
                    <p className="font-mono text-xs text-[var(--ink-muted)]">WAITING FOR CHECK</p>
                  )}
                  <EvidenceLine evidence={c.latest?.evidence} detail={c.latest?.detail} />
                </div>
                <div className="shrink-0">
                  {c.latest ? (
                    <Stamp status={c.latest.status} confidence={c.latest.confidence} />
                  ) : (
                    <span className="inline-flex items-center rounded-[3px] border border-dashed border-[var(--seam-strong)] bg-[var(--chassis)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                      Waiting
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <div className="hw-panel p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="font-mono text-xs font-semibold text-[var(--ink)]">READY TO VERIFY STEP {String(t.order).padStart(2, '0')}?</div>
              <p className="text-xs text-[var(--ink-2)]">Open the intake bay to check your folder, ZIP archive, or GitHub branch against these criteria.</p>
            </div>
            <button
              type="button"
              onClick={() => openVerifyTray(projectId)}
              className="hw-key-primary inline-flex h-10 items-center gap-2 px-4 text-sm font-semibold"
            >
              <Upload className="h-4 w-4" />
              <span>Check my code</span>
            </button>
          </div>
        </>
      )}
    </section>
  );

  const activePhase = t.status === 'complete' || t.status === 'confirmed'
    ? 3
    : t.status === 'needs_work' || t.status === 'blocked'
      ? 2
      : 1;

  return (
    <MechanicalShutter
      key={t.id}
      direction="vertical"
      duration={0.22}
      className="space-y-6"
    >
      <header className="hw-panel p-6 space-y-4">
        <AnimatePresence mode="wait" initial={false}>
        {editing ? (
          <m.form
            key="edit-meta"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.14 }}
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              updateMeta.mutate();
            }}
          >
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="hw-input w-full px-3 py-2 text-lg font-bold"
            />
            <textarea
              rows={2}
              value={editSummary}
              onChange={(e) => setEditSummary(e.target.value)}
              className="hw-input w-full px-3 py-2 text-sm"
            />
            {updateMeta.isError && <ErrorBox error={updateMeta.error} />}
            <div className="flex gap-2">
              <button type="submit" disabled={updateMeta.isPending || !editTitle.trim()} className="hw-key-primary inline-flex h-8 items-center gap-1 px-3 font-mono text-xs font-semibold">
                <Check className="h-3.5 w-3.5" /> Save changes
              </button>
              <button
                type="button"
                onClick={() => {
                  playHardwareTick('tick');
                  setEditing(false);
                }}
                className="hw-key inline-flex h-8 items-center gap-1 px-3 font-mono text-xs"
              >
                <X className="h-3.5 w-3.5" /> Cancel
              </button>
            </div>
          </m.form>
        ) : (
          <m.div
            key="view-meta"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.14 }}
            className="flex flex-wrap items-start justify-between gap-4"
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                  <MechanicalDecode
                    text={`S-${String(t.order).padStart(2, '0')}${allTasks.length > 0 ? ` / ${String(allTasks.length).padStart(2, '0')}` : ''} // ${t.kind.toUpperCase()}`}
                    triggerKey={t.id}
                  />
                </span>
                <StatusChip status={t.status} />
                {t.criteria.length > 0 && (
                  <span className="rounded-[3px] border border-[var(--seam)] bg-[var(--chassis)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-2)] tabular-nums">
                    {foundCount}/{t.criteria.length} VERIFIED
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-2xl font-bold tracking-tight text-[var(--ink)] sm:text-3xl">{t.title}</h1>
                <button
                  type="button"
                  aria-label="Edit step title and summary"
                  onClick={() => {
                    playHardwareTick('tick');
                    setEditTitle(t.title);
                    setEditSummary(t.summary);
                    setEditing(true);
                  }}
                  className="hw-key p-1.5 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="text-sm text-[var(--ink-2)] max-w-2xl">{t.summary}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {latestAttemptId && (
                <Link
                  to={`/p/${projectId}/attempts/${latestAttemptId}`}
                  onClick={() => playHardwareTick('tick')}
                  className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
                >
                  <FileBarChart2 className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                  <span>Latest Report</span>
                </Link>
              )}
              {prevStep && (
                <Link to={`/p/${projectId}/tasks/${prevStep.id}`} onClick={() => playHardwareTick('tick')} className="hw-key inline-flex h-8 items-center gap-1 px-2.5 font-mono text-xs font-medium">
                  <ArrowLeft className="h-3.5 w-3.5" /> Prev
                </Link>
              )}
              {nextStep && (
                <Link to={`/p/${projectId}/tasks/${nextStep.id}`} onClick={() => playHardwareTick('tick')} className="hw-key inline-flex h-8 items-center gap-1 px-2.5 font-mono text-xs font-medium">
                  Next <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>
          </m.div>
        )}
        </AnimatePresence>

        {prereqs.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--seam)] pt-3 font-mono text-xs text-[var(--ink-muted)]">
            <GitFork className="h-3.5 w-3.5" />
            <span>PREREQUISITES:</span>
            {prereqs.map((dep) => (
              <Link
                key={dep.id}
                to={`/p/${projectId}/tasks/${dep.id}`}
                className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2 py-0.5 transition hover:border-[var(--signal-cobalt)] ${
                  dep.done
                    ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                    : 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]'
                }`}
              >
                <OpticalLed tone={dep.done ? 'mint' : 'amber'} size="xs" />
                <span>{dep.title}</span>
              </Link>
            ))}
            {!t.prereqsComplete && (
              <span className="text-[var(--signal-amber-ink)]">Complete prerequisites first to prevent rework.</span>
            )}
          </div>
        )}
      </header>

      {/* Guided 1-2-3 Loop Bar */}
      <div className="hw-groove grid gap-2 p-2 sm:grid-cols-3 font-mono text-[11px] text-[var(--ink-2)]">
        {[
          { num: 1, tag: '01 COPY', desc: 'Paste prompt into your AI coding tool', tone: 'orange' as const, textCls: 'text-[var(--signal-orange)]', activeBorder: 'border-[var(--signal-orange)] bg-[var(--signal-orange-soft)]' },
          { num: 2, tag: '02 BUILD', desc: 'Let the agent edit or run commands', tone: 'cobalt' as const, textCls: 'text-[var(--signal-cobalt)]', activeBorder: 'border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)]' },
          { num: 3, tag: '03 CHECK', desc: 'Verify against step criteria', tone: 'mint' as const, textCls: 'text-[var(--signal-mint-ink)]', activeBorder: 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)]' },
        ].map((ph) => {
          const isCurrent = activePhase === ph.num;
          return (
            <div
              key={ph.num}
              className={`relative flex items-center gap-2 rounded-[4px] border px-3 py-2 transition-colors ${
                isCurrent
                  ? `${ph.activeBorder} text-[var(--ink)]`
                  : 'border-[var(--seam)] bg-[var(--chassis-raised)]'
              }`}
            >
              <OpticalLed tone={isCurrent ? ph.tone : 'neutral'} size="xs" pulse={isCurrent && ph.num !== 3} />
              <span>
                <span className={`font-bold ${ph.textCls}`}>{ph.tag}</span> · {ph.desc}
              </span>
            </div>
          );
        })}
      </div>

      {isDesktop ? (
        <Group orientation="horizontal" className="items-stretch">
          <Panel defaultSize="50%" minSize="34%">
            <div className="pr-4">{promptPane}</div>
          </Panel>
          <Separator
            aria-label="Resize prompt and checklist panels"
            className="hw-groove mx-1 my-1 flex w-2.5 cursor-col-resize items-center justify-center self-stretch rounded-full hover:border-[var(--signal-orange)] transition"
          >
            <span className="h-12 w-0.5 bg-[var(--seam-strong)]" />
          </Separator>
          <Panel defaultSize="50%" minSize="34%">
            <div className="pl-4">{checklistPane}</div>
          </Panel>
        </Group>
      ) : (
        <div className="space-y-8">
          {promptPane}
          {checklistPane}
        </div>
      )}
    </MechanicalShutter>
  );
}
