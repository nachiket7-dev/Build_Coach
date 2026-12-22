import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight, Check, CheckCircle2, Code2, Copy, Cpu, FileCode2, Info, Lock, Rocket, ShieldAlert,
  Sparkles, Terminal, Upload, Zap,
} from 'lucide-react';
import { m } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import type { AttemptDetailDTO, CodeChunkDTO, FeatureTraceDTO, ReportItem, Status } from '@coach/shared';
import { api } from './api';
import {
  AUTH_STRENGTH_LABEL, CRUD_INTENT_LABEL, CodeInspectorDrawer, IMPL_QUALITY_LABEL, VERDICT_LABEL,
  type InspectorTarget,
} from './code-viewer';
import { Breadcrumb, CopyBlock, ErrorBox, EvidenceLine, Region, Skeleton, Stamp, StatusChip, useDocumentTitle } from './components';
import { formatWhen, rangeText, scoreText } from './format';
import {
  ConfidenceVuMeter, HardwareTabs, LedBankMeter, MachinedPlate, MechanicalDecode, MechanicalShutter,
  RollingNumber, ScanProgressStage, SegmentedGroove, useCopyFeedback,
} from './hardware-ui';
import { playHardwareTick } from './sound';
import { openVerifyTray } from './verify-tray';

type ReportTab = 'fix' | 'checklist' | 'onnx';
type ChecklistFilter = 'all' | 'gaps' | 'changed';
type DiffTag = 'fixed' | 'regressed' | null;

function parseReportTab(raw: string | null): ReportTab {
  switch (raw) {
    case 'checklist':
    case 'onnx':
      return raw;
    default:
      return 'fix';
  }
}

function findChunkForLocation(chunks: CodeChunkDTO[] | undefined, file?: string, line?: number): CodeChunkDTO | undefined {
  if (!chunks || !file) return undefined;
  if (line !== undefined) {
    const exact = chunks.find((c) => c.file === file && line >= c.startLine && line <= c.endLine);
    if (exact) return exact;
  }
  return chunks.find((c) => c.file === file);
}

function buildMarkdownReport(attempt: AttemptDetailDTO, projectName: string): string {
  const r = attempt.report;
  if (!r) return '';
  const lines = [
    `# ${projectName} — Verification Report (${r.score.percent ?? 0}%)`,
    '',
    `> ${r.headline}`,
    '',
    `- **Found**: ${r.score.found}`,
    `- **Not found**: ${r.score.missing}`,
    `- **Different**: ${r.score.mismatch}`,
    `- **Could not tell**: ${r.score.undetermined}`,
    '',
  ];

  const gapTasks = r.tasks.filter((t) => t.items.some((i) => i.status !== 'found'));
  if (gapTasks.length > 0) {
    lines.push('## Remaining Gaps');
    for (const t of gapTasks) {
      lines.push(`### ${t.title}`);
      for (const item of t.items) {
        if (item.status === 'found') continue;
        lines.push(`- **[${item.status.toUpperCase()}]** ${item.label}: ${item.detail}`);
      }
      lines.push('');
    }
  }

  if (r.semanticFindings && r.semanticFindings.length > 0) {
    lines.push('## Semantic & ONNX Route Checks');
    for (const sf of r.semanticFindings) {
      lines.push(`- \`${sf.method} ${sf.path}\` (${sf.file}:${sf.line}) — **${sf.verdict}** [${sf.source}]`);
    }
  }
  return lines.join('\n');
}

export function ReportPage() {
  const { projectId = '', attemptId = '' } = useParams();
  const location = useLocation();
  const queryClient = useQueryClient();

  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.project(projectId) });
  const attempt = useQuery({
    queryKey: ['attempt', attemptId],
    queryFn: () => api.attempt(attemptId),
    refetchInterval: (q) => {
      const data = q.state.data;
      return data?.status === 'running' || (data?.status === 'done' && !data.report) ? 1000 : false;
    },
  });

  const scorePart = attempt.data?.report ? scoreText(attempt.data.report.score) : 'Check results';
  const projectName = project.data?.name ?? 'Project';
  useDocumentTitle(attempt.data?.report ? `${scorePart} — ${projectName}` : 'Check results');

  useEffect(() => {
    if (attempt.data?.status === 'done') {
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['history', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['task'] });
      void queryClient.invalidateQueries({ queryKey: ['prompts'] });
    }
  }, [attempt.data?.status, projectId, queryClient]);

  const cachedUpload = Boolean((location.state as { cached?: boolean } | null)?.cached);

  return (
    <div className="space-y-6">
      <Breadcrumb trail={[{ to: '/', label: 'HOME' }, { to: `/p/${projectId}`, label: project.data?.name ?? 'PROJECT' }, { label: 'AUDIT REPORT' }]} />
      <Region query={attempt} skeleton={<Skeleton rows={5} />}>
        {(a) => <Body attempt={a} projectId={projectId} projectName={projectName} cachedUpload={cachedUpload} />}
      </Region>
    </div>
  );
}

function Body({
  attempt,
  projectId,
  projectName,
  cachedUpload,
}: {
  attempt: AttemptDetailDTO;
  projectId: string;
  projectName: string;
  cachedUpload: boolean;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [inspecting, setInspecting] = useState<InspectorTarget | null>(null);
  const [checkFilter, setCheckFilter] = useState<ChecklistFilter>('all');
  const mdCopy = useCopyFeedback('Markdown report copied');

  const activeTab = parseReportTab(searchParams.get('tab'));
  function selectTab(next: ReportTab) {
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  }

  const prevAttempt = useQuery({
    queryKey: ['attempt', attempt.previousAttemptId],
    queryFn: () => api.attempt(attempt.previousAttemptId!),
    enabled: attempt.status === 'done' && Boolean(attempt.previousAttemptId),
  });

  const diffStats = useMemo(() => {
    const prevReport = prevAttempt.data?.report;
    const currReport = attempt.report;
    if (!prevReport || !currReport) return null;
    const prevItems = new Map<string, Status>(
      prevReport.tasks.flatMap((t) => t.items.map((i) => [i.criterionId, i.status] as const)),
    );
    const itemDiff = new Map<string, DiffTag>();
    let newlyFixed = 0;
    let regressions = 0;

    for (const t of currReport.tasks) {
      for (const item of t.items) {
        const before = prevItems.get(item.criterionId);
        if (!before) continue;
        if (before !== 'found' && item.status === 'found') {
          newlyFixed++;
          itemDiff.set(item.criterionId, 'fixed');
        } else if (before === 'found' && item.status !== 'found') {
          regressions++;
          itemDiff.set(item.criterionId, 'regressed');
        }
      }
    }
    const scoreDelta =
      currReport.score.percent !== null && prevReport.score.percent !== null
        ? currReport.score.percent - prevReport.score.percent
        : null;
    return { newlyFixed, regressions, scoreDelta, itemDiff };
  }, [prevAttempt.data?.report, attempt.report]);

  if (attempt.status === 'running' || (attempt.status === 'done' && !attempt.report)) {
    return <ScanProgressStage backTo={`/p/${projectId}`} />;
  }

  if (attempt.status === 'failed' || !attempt.report) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-[var(--ink)]">The check could not finish</h1>
        <ErrorBox error={new Error(attempt.error ?? 'Something went wrong while checking the project.')} />
        <p><Link to={`/p/${projectId}`} className="hw-key inline-flex h-9 items-center px-3.5 font-mono text-xs font-semibold">Back to the steps</Link></p>
      </div>
    );
  }

  const { report } = attempt;
  const withItems = report.tasks
    .filter((t) => t.items.length > 0)
    .sort((a, b) => Number(a.status === 'complete') - Number(b.status === 'complete'));
  const reportTaskById = new Map(report.tasks.map((t) => [t.taskId, t]));
  const totalSum = report.score.found + report.score.missing + report.score.mismatch + report.score.undetermined;
  const range = rangeText(report.score);

  const groupedTraces = new Map<FeatureTraceDTO['featureGroup'], FeatureTraceDTO[]>();
  for (const ft of report.featureTraces ?? []) {
    const arr = groupedTraces.get(ft.featureGroup) ?? [];
    arr.push(ft);
    groupedTraces.set(ft.featureGroup, arr);
  }

  const neuralByEndpoint = new Map(
    (report.neuralSignals ?? []).map((ns) => [`${ns.method} ${ns.path}`, ns]),
  );

  // Surface flagged handlers first (falling back to sample verified handlers) inside Fix Next for instant inspection
  const semanticFindings = report.semanticFindings ?? [];
  const prioritizedHandlers = semanticFindings
    .slice()
    .sort((a, b) => Number(a.verdict === 'implemented') - Number(b.verdict === 'implemented'))
    .slice(0, 4);

  const gapCount = report.score.missing + report.score.mismatch + report.score.undetermined;

  return (
    <>
      <CodeInspectorDrawer target={inspecting} onClose={() => setInspecting(null)} />

      {/* Sticky Telemetry Bank Header */}
      <header className="hw-panel p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="font-mono text-[11px] font-semibold text-[var(--ink-muted)]">TELEMETRY DIAGNOSTIC BANK</div>
            <h1 className="text-3xl font-bold tracking-tight text-[var(--ink)]">Check results</h1>
            <p className="text-sm text-[var(--ink-2)]">{report.headline}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {diffStats && diffStats.scoreDelta !== null && (
              attempt.previousAttemptId ? (
                <Link
                  to={`/p/${projectId}/attempts/${attempt.previousAttemptId}`}
                  className={`rounded-[3px] border px-2.5 py-1 font-mono text-xs font-semibold transition hover:brightness-105 ${
                    diffStats.scoreDelta > 0
                      ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                      : diffStats.scoreDelta < 0
                        ? 'border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] text-[var(--ink)]'
                        : 'border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink-2)]'
                  }`}
                >
                  {diffStats.scoreDelta > 0
                    ? `+${diffStats.scoreDelta}% VS PRIOR`
                    : diffStats.scoreDelta === 0
                      ? 'UNCHANGED VS PRIOR'
                      : `${diffStats.scoreDelta}% VS PRIOR`}
                </Link>
              ) : null
            )}
            <span className="hw-bay px-2.5 py-1 font-mono text-xs text-[var(--ink-2)]">
              CHECKED {formatWhen(attempt.createdAt)}
            </span>
            <button
              type="button"
              onClick={() => void mdCopy.copy(buildMarkdownReport(attempt, projectName))}
              className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
            >
              {mdCopy.copied ? <Check className="h-3.5 w-3.5 text-[var(--signal-mint-ink)]" /> : <Copy className="h-3.5 w-3.5 text-[var(--ink-muted)]" />}
              <span>{mdCopy.copied ? 'COPIED MD' : 'Copy Markdown'}</span>
            </button>
            <button
              type="button"
              onClick={() => openVerifyTray(projectId)}
              className="hw-key-primary inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Re-check Code</span>
            </button>
          </div>
        </div>

        <LedBankMeter
          label="SNAPSHOT LED BANK"
          summaryNode={`${report.score.found} OF ${totalSum} PASSING`}
          found={report.score.found}
          mismatch={report.score.mismatch}
          unclear={report.score.undetermined}
          total={Math.max(1, totalSum)}
          showLegend
        />

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="hw-lcd p-3">
            <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">SCORE</dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-orange)] tabular-nums">
              {report.score.percent !== null ? <RollingNumber value={report.score.percent} suffix="%" /> : scoreText(report.score)}
            </dd>
          </div>
          <div className="hw-lcd p-3">
            <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">FOUND</dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-mint)] tabular-nums">
              <RollingNumber value={report.score.found} />
            </dd>
          </div>
          <div className="hw-lcd p-3">
            <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">NOT FOUND</dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-ink)] tabular-nums">
              <RollingNumber value={report.score.missing} />
            </dd>
          </div>
          <div className="hw-lcd p-3">
            <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">DIFFERENT</dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-amber)] tabular-nums">
              <RollingNumber value={report.score.mismatch} />
            </dd>
          </div>
          <div className="col-span-2 sm:col-span-1 hw-lcd p-3">
            <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">COULD NOT TELL</dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[var(--signal-cobalt)] tabular-nums">
              <RollingNumber value={report.score.undetermined} />
            </dd>
          </div>
        </dl>

        {range && <p className="text-xs text-[var(--ink-2)]">Confidence band: {range}.</p>}

        {diffStats && (diffStats.newlyFixed > 0 || diffStats.regressions > 0) && (
          <div className="flex flex-wrap gap-2 border-t border-[var(--seam)] pt-3 text-xs">
            {diffStats.newlyFixed > 0 && (
              <span className="rounded-[3px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-2.5 py-1 font-mono font-semibold text-[var(--ink)]">
                +{diffStats.newlyFixed} RESOLVED SINCE PREVIOUS
              </span>
            )}
            {diffStats.regressions > 0 && (
              <span className="rounded-[3px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-2.5 py-1 font-mono font-semibold text-[var(--ink)]">
                {diffStats.regressions} REGRESSED SINCE PREVIOUS
              </span>
            )}
          </div>
        )}
      </header>

      {cachedUpload && (
        <div className="flex items-center gap-2 rounded-[5px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-4 py-3 text-xs text-[var(--ink)]">
          <Info className="h-4 w-4 text-[var(--signal-cobalt)] shrink-0" />
          <span>Identical project archive SHA-256 hash matched — loaded cached telemetry immediately without re-scanning.</span>
        </div>
      )}

      {report.notes.length > 0 && (
        <section className="rounded-[5px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] p-4 text-xs text-[var(--ink)]" aria-label="Notes about this check">
          <ul className="list-disc pl-5 space-y-1">{report.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </section>
      )}

      <HardwareTabs
        value={activeTab}
        onValueChange={(val) => selectTab(parseReportTab(val))}
        layoutGroupId="report-main-tabs"
        ariaLabel="Audit report channels"
        tabs={[
          { id: 'fix', label: 'Fix Next', count: attempt.followUps.length, icon: <Zap className="h-3.5 w-3.5 text-[var(--signal-orange)]" /> },
          { id: 'checklist', label: 'Checklist', count: totalSum, icon: <CheckCircle2 className="h-3.5 w-3.5 text-[var(--signal-mint-ink)]" /> },
          { id: 'onnx', label: 'ONNX & Features', count: semanticFindings.length + (report.featureTraces?.length ?? 0), icon: <Cpu className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" /> },
        ]}
      >
        {/* Tab 1: Fix Next */}
        <Tabs.Content value="fix" className="space-y-6 focus:outline-none">
          <MechanicalShutter key="tab-fix" direction="horizontal" duration={0.2} className="space-y-6">
          <section aria-labelledby="followups-title" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="followups-title" className="text-xl font-bold text-[var(--ink)]">What to ask your AI tool next</h2>
              {gapCount > 0 && (
                <button
                  type="button"
                  onClick={() => selectTab('checklist')}
                  className="font-mono text-xs font-semibold text-[var(--signal-cobalt)] hover:underline"
                >
                  View all {gapCount} gaps →
                </button>
              )}
            </div>

            {attempt.followUps.length === 0 ? (
              <div className="hw-panel border-l-4 border-l-[var(--signal-mint)] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Rocket className="h-5 w-5 text-[var(--signal-mint-ink)]" />
                    <div>
                      <h3 className="text-base font-bold text-[var(--ink)]">All checkable blueprint items passed</h3>
                      <p className="text-xs text-[var(--ink-2)]">Nothing is missing from the steps that can be checked. Copy a PR summary or run endpoint smoke tests.</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void mdCopy.copy(buildMarkdownReport(attempt, projectName))}
                      className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
                    >
                      <span>{mdCopy.copied ? 'COPIED PR REPORT' : 'Copy Markdown report'}</span>
                    </button>
                    <Link
                      to={`/p/${projectId}?tab=cli`}
                      className="hw-key-primary inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                      <span>Smoke tests &amp; CLI</span>
                    </Link>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {attempt.followUps.map((f) => {
                  const taskItems = reportTaskById.get(f.taskId)?.items ?? [];
                  const failingItems = taskItems.filter((i) => i.status !== 'found');
                  return (
                    <article key={f.taskId} className="hw-panel p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-[var(--ink)]">{f.taskTitle}</h3>
                        <div className="flex items-center gap-2">
                          <Link
                            to={`/p/${projectId}/tasks/${f.taskId}`}
                            className="font-mono text-xs font-semibold text-[var(--signal-cobalt)] hover:underline"
                          >
                            Open workbench →
                          </Link>
                        </div>
                      </div>
                      {f.prompt.advice && <p className="text-xs text-[var(--ink-2)]">{f.prompt.advice}</p>}

                      {failingItems.length > 0 && (
                        <ul className="hw-bay p-3 space-y-1.5 text-xs">
                          {failingItems.map((fi) => (
                            <li key={fi.criterionId} className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[var(--ink-2)]">
                                <strong className="font-semibold text-[var(--ink)]">{fi.label}</strong> — {fi.detail}
                              </span>
                              <Stamp status={fi.status} confidence={fi.confidence} />
                            </li>
                          ))}
                        </ul>
                      )}

                      <CopyBlock
                        label={`Follow-up prompt for ${f.taskTitle}`}
                        text={f.prompt.text}
                        strategy={f.prompt.strategy ?? f.prompt.kind}
                      />
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {prioritizedHandlers.length > 0 && (
            <section aria-labelledby="fix-probes-title" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 id="fix-probes-title" className="flex items-center gap-2 text-base font-bold text-[var(--ink)]">
                  <Cpu className="h-4 w-4 text-[var(--signal-orange)]" />
                  <span>Priority AST &amp; ONNX Handler Probes</span>
                </h2>
                <button
                  type="button"
                  onClick={() => selectTab('onnx')}
                  className="font-mono text-xs font-semibold text-[var(--signal-cobalt)] hover:underline"
                >
                  All {semanticFindings.length} handlers →
                </button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {prioritizedHandlers.map((sf, idx) => {
                  const ns = neuralByEndpoint.get(`${sf.method} ${sf.path}`);
                  const chunk = findChunkForLocation(attempt.chunks, sf.file, sf.line);
                  const confPct = ns ? Math.round(ns.confidence * 100) : null;
                  return (
                    <MachinedPlate
                      key={sf.criterionId}
                      tiltDeg={2.8}
                      className="hw-panel p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs font-bold text-[var(--ink)]">{sf.method} {sf.path}</span>
                          <span
                            className={`rounded-[3px] border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              sf.verdict === 'implemented'
                                ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                                : 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]'
                            }`}
                          >
                            {VERDICT_LABEL[sf.verdict]}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--ink-2)]">{sf.plainExplanation}</p>
                        {sf.fixHint && <p className="text-xs font-medium text-[var(--signal-amber-ink)]">{sf.fixHint}</p>}
                        {confPct !== null && (
                          <ConfidenceVuMeter
                            value={confPct}
                            tone={sf.verdict === 'implemented' ? 'mint' : 'cobalt'}
                            segments={14}
                          />
                        )}
                      </div>
                      <div className="relative z-20 flex flex-wrap items-center justify-between gap-2">
                        <EvidenceLine evidence={{ file: sf.file, line: sf.line }} />
                        <button
                          type="button"
                          onClick={() => {
                            playHardwareTick('tick');
                            setInspecting({
                              title: `${sf.method} ${sf.path}`,
                              file: sf.file,
                              line: sf.line,
                              chunk,
                              neural: ns,
                              finding: sf,
                            });
                          }}
                          className="hw-key inline-flex items-center gap-1.5 px-2.5 py-1 font-mono text-[11px] font-semibold text-[var(--signal-cobalt)]"
                        >
                          <FileCode2 className="h-3.5 w-3.5" />
                          <span>Inspect AST &amp; Code</span>
                        </button>
                      </div>
                    </MachinedPlate>
                  );
                })}
              </div>
            </section>
          )}
          </MechanicalShutter>
        </Tabs.Content>

        {/* Tab 2: Full Checklist */}
        <Tabs.Content value="checklist" className="space-y-6 focus:outline-none">
          <MechanicalShutter key="tab-checklist" direction="horizontal" duration={0.2} className="space-y-6">
          <section aria-labelledby="register-title" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="register-title" className="text-xl font-bold text-[var(--ink)]">What was found, step by step</h2>
              <SegmentedGroove<ChecklistFilter>
                value={checkFilter}
                onChange={setCheckFilter}
                layoutGroupId="report-check-filter"
                ariaLabel="Filter checklist"
                compact
                options={[
                  { id: 'all', label: 'ALL' },
                  { id: 'gaps', label: 'GAPS ONLY' },
                  ...(diffStats ? [{ id: 'changed' as const, label: 'CHANGED VS PRIOR' }] : []),
                ]}
              />
            </div>

            <div className="space-y-4">
              {withItems.map((t) => {
                const items = t.items.filter((item) => {
                  if (checkFilter === 'gaps') return item.status !== 'found';
                  if (checkFilter === 'changed') return diffStats?.itemDiff.get(item.criterionId) !== undefined;
                  return true;
                });
                if (items.length === 0) return null;

                const finished = t.status === 'complete' && checkFilter === 'all';
                const fixedCount = t.items.filter((i) => diffStats?.itemDiff.get(i.criterionId) === 'fixed').length;
                const regressedCount = t.items.filter((i) => diffStats?.itemDiff.get(i.criterionId) === 'regressed').length;

                const list = (
                  <ul className="hw-panel divide-y divide-[var(--seam)] overflow-hidden">
                    {items.map((item) => {
                      const matchedChunk = findChunkForLocation(attempt.chunks, item.evidence?.file, item.evidence?.line);
                      const diffTag = diffStats?.itemDiff.get(item.criterionId) ?? null;
                      return (
                        <li key={item.criterionId} className="flex flex-wrap items-start justify-between gap-4 p-4">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-semibold text-[var(--ink)]">{item.label}</p>
                              {diffTag === 'fixed' && (
                                <span className="rounded-[2px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                                  FIXED
                                </span>
                              )}
                              {diffTag === 'regressed' && (
                                <span className="rounded-[2px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                                  REGRESSED
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[var(--ink-2)]">{item.detail}</p>
                            {item.status !== 'found' && <p className="text-xs font-medium text-[var(--signal-amber-ink)]">{item.why}</p>}
                            <div className="flex flex-wrap items-center gap-2">
                              <EvidenceLine evidence={item.evidence} detail={item.detail} />
                              {item.evidence && (
                                <button
                                  type="button"
                                  onClick={() => setInspecting({
                                    title: item.label,
                                    file: item.evidence!.file,
                                    line: item.evidence!.line,
                                    chunk: matchedChunk,
                                  })}
                                  className="hw-key inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--signal-cobalt)]"
                                >
                                  <Code2 className="h-3 w-3" /> Inspect snippet
                                </button>
                              )}
                            </div>
                          </div>
                          <Stamp status={item.status} confidence={item.confidence} />
                        </li>
                      );
                    })}
                  </ul>
                );

                return finished ? (
                  <details key={t.taskId} className="hw-bay overflow-hidden">
                    <summary className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-[var(--ink)] hover:bg-[var(--chassis)] transition">
                      <span className="truncate">{t.title}</span>
                      <span className="flex items-center gap-2 shrink-0">
                        {fixedCount > 0 && (
                          <span className="rounded-[2px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                            +{fixedCount} FIXED
                          </span>
                        )}
                        <StatusChip status={t.status} />
                        <span className="font-mono text-xs text-[var(--ink-muted)]">{t.items.length} found</span>
                      </span>
                    </summary>
                    <div className="border-t border-[var(--seam)] p-3 bg-[var(--chassis)]">{list}</div>
                  </details>
                ) : (
                  <div key={t.taskId} className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-base font-bold">
                        <Link to={`/p/${projectId}/tasks/${t.taskId}`} className="text-[var(--ink)] hover:text-[var(--signal-cobalt)] inline-flex items-center gap-1">
                          <span>{t.title}</span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        </Link>
                      </h3>
                      <div className="flex items-center gap-2">
                        {regressedCount > 0 && (
                          <span className="rounded-[2px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                            {regressedCount} REGRESSED
                          </span>
                        )}
                        <StatusChip status={t.status} />
                      </div>
                    </div>
                    {list}
                  </div>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="limits-title" className="hw-bay p-5 space-y-2.5">
            <h2 id="limits-title" className="flex items-center gap-2 font-mono text-xs font-bold text-[var(--ink)]">
              <CheckCircle2 className="h-4 w-4 text-[var(--ink-muted)]" />
              <span>WHAT THIS CHECK CANNOT SEE</span>
            </h2>
            <ul className="list-disc pl-5 space-y-1 text-xs text-[var(--ink-2)]">
              {report.limitations.map((l) => <li key={l}>{l}</li>)}
            </ul>
          </section>
          </MechanicalShutter>
        </Tabs.Content>

        {/* Tab 3: ONNX & Features */}
        <Tabs.Content value="onnx" className="space-y-6 focus:outline-none">
          <MechanicalShutter key="tab-onnx" direction="horizontal" duration={0.2} className="space-y-6">
          {attempt.summary && (
            <section className="hw-bay p-5 space-y-3">
              <h2 className="font-mono text-xs font-semibold text-[var(--ink)]">DETECTED CODEBASE TOPOLOGY</h2>
              <div className="grid gap-3 sm:grid-cols-4 text-xs">
                <div className="hw-panel p-3">
                  <div className="font-mono text-[10px] text-[var(--ink-muted)]">FRAMEWORK</div>
                  <div className="mt-1 font-mono font-bold text-[var(--signal-cobalt)]">{attempt.summary.framework ?? 'Unknown'}</div>
                </div>
                <div className="hw-panel p-3">
                  <div className="font-mono text-[10px] text-[var(--ink-muted)]">SCHEMA SOURCES</div>
                  <div className="mt-1 font-mono font-semibold text-[var(--ink)]">{attempt.summary.schemaSources.join(', ') || 'None'}</div>
                </div>
                <div className="hw-panel p-3">
                  <div className="font-mono text-[10px] text-[var(--ink-muted)]">ROUTE / GUARD FILES</div>
                  <div className="mt-1 font-mono font-semibold text-[var(--ink)]">
                    {attempt.summary.routeFiles.length} routes · {attempt.summary.guardFiles.length} guards
                  </div>
                </div>
                <div className="hw-panel p-3">
                  <div className="font-mono text-[10px] text-[var(--ink-muted)]">AST CHUNKS INDEXED</div>
                  <div className="mt-1 font-mono font-bold text-[var(--signal-mint-ink)]">{attempt.chunks?.length ?? 0} chunks</div>
                </div>
              </div>
            </section>
          )}

          {semanticFindings.length > 0 && (
            <section aria-labelledby="logic-title" className="space-y-4">
              <h2 id="logic-title" className="flex items-center gap-2 text-xl font-bold text-[var(--ink)]">
                <Cpu className="h-5 w-5 text-[var(--signal-orange)]" />
                <span>Behavior, ONNX AST &amp; logic channels</span>
              </h2>

              <div className="space-y-3">
                {semanticFindings.map((sf) => {
                  const ns = neuralByEndpoint.get(`${sf.method} ${sf.path}`);
                  const chunk = findChunkForLocation(attempt.chunks, sf.file, sf.line);
                  const confPct = ns ? Math.round(ns.confidence * 100) : null;
                  return (
                    <MachinedPlate
                      key={sf.criterionId}
                      tiltDeg={2.4}
                      className="hw-panel p-4 flex flex-wrap items-start justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-[var(--ink)]">{sf.method} {sf.path}</span>
                          <span className="rounded-[2px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink-2)]">
                            {sf.source.toUpperCase()}
                          </span>
                          {ns && (
                            <>
                              <span className="rounded-[2px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                                {IMPL_QUALITY_LABEL[ns.implQuality]} · <MechanicalDecode text={`${confPct}%`} triggerKey={attempt.id} />
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-2)]">
                                <Lock className="h-3 w-3" />
                                {AUTH_STRENGTH_LABEL[ns.authStrength]}
                              </span>
                              <span className="rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                                {CRUD_INTENT_LABEL[ns.crudIntent]}
                              </span>
                            </>
                          )}
                        </div>

                        <p className="text-xs text-[var(--ink-2)] leading-relaxed">{sf.plainExplanation}</p>
                        {sf.fixHint && <p className="text-xs font-medium text-[var(--signal-amber-ink)]">{sf.fixHint}</p>}

                        {confPct !== null && (
                          <div className="max-w-xs">
                            <ConfidenceVuMeter
                              value={confPct}
                              label="ONNX HANDLER CERTAINTY"
                              tone={sf.verdict === 'implemented' ? 'mint' : 'cobalt'}
                              segments={16}
                            />
                          </div>
                        )}

                        {sf.securityFlags.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {sf.securityFlags.map((flag) => (
                              <span key={flag} className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--ink)]">
                                <ShieldAlert className="h-3 w-3 text-[var(--signal-crimson)]" /> {flag}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="relative z-20 flex flex-wrap items-center gap-2 pt-1">
                          <EvidenceLine evidence={{ file: sf.file, line: sf.line }} detail={sf.plainExplanation} />
                          <button
                            type="button"
                            onClick={() => {
                              playHardwareTick('tick');
                              setInspecting({
                                title: `${sf.method} ${sf.path}`,
                                file: sf.file,
                                line: sf.line,
                                chunk,
                                neural: ns,
                                finding: sf,
                              });
                            }}
                            className="hw-key inline-flex items-center gap-1.5 px-2.5 py-1 font-mono text-[11px] font-semibold text-[var(--signal-cobalt)]"
                          >
                            <FileCode2 className="h-3.5 w-3.5" />
                            <span>Inspect AST &amp; Code</span>
                          </button>
                        </div>
                      </div>

                      <span
                        className={`shrink-0 rounded-[3px] border px-2.5 py-1 font-mono text-xs font-semibold ${
                          sf.verdict === 'implemented'
                            ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                            : 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]'
                        }`}
                      >
                        {VERDICT_LABEL[sf.verdict]}
                      </span>
                    </MachinedPlate>
                  );
                })}
              </div>
            </section>
          )}

          {groupedTraces.size > 0 && (
            <section aria-labelledby="features-title" className="space-y-4">
              <h2 id="features-title" className="flex items-center gap-2 text-xl font-bold text-[var(--ink)]">
                <Sparkles className="h-5 w-5 text-[var(--signal-mint-ink)]" />
                <span>Feature coverage in code</span>
              </h2>
              <div className="space-y-5">
                {[...groupedTraces.entries()].map(([group, traces]) => (
                  <div key={group} className="space-y-2">
                    <h3 className="font-mono text-xs font-bold uppercase text-[var(--ink-muted)]">{group}</h3>
                    <ul className="hw-panel divide-y divide-[var(--seam)] overflow-hidden">
                      {traces.map((ft) => {
                        const simPct = Math.round(ft.score * 100);
                        return (
                          <li key={`${ft.featureGroup}:${ft.featureText}`} className="flex flex-wrap items-start justify-between gap-4 p-4">
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm font-semibold text-[var(--ink)]">{ft.featureText}</p>
                                <span className="font-mono text-[11px] font-medium text-[var(--ink-muted)] tabular-nums">{simPct}% MATCH</span>
                              </div>
                              <div className="max-w-xs">
                                <ConfidenceVuMeter
                                  value={simPct}
                                  tone={ft.status === 'traced' ? 'mint' : ft.status === 'weak' ? 'cobalt' : 'amber'}
                                  segments={12}
                                />
                              </div>
                              {ft.evidenceChunks.length > 0 ? (
                                <div className="flex flex-wrap gap-2">
                                  {ft.evidenceChunks.map((ec, idx) => {
                                    const chunk = findChunkForLocation(attempt.chunks, ec.file, ec.startLine);
                                    return (
                                      <button
                                        key={`${ec.file}:${ec.startLine}:${idx}`}
                                        type="button"
                                        onClick={() => setInspecting({
                                          title: ft.featureText,
                                          file: ec.file,
                                          line: ec.startLine,
                                          chunk,
                                        })}
                                        className="hw-key inline-flex max-w-full flex-wrap items-center gap-1.5 px-2 py-1 text-left font-mono text-[11px] text-[var(--ink)]"
                                      >
                                        <span className="truncate font-semibold">{ec.file}:L{ec.startLine}–{ec.endLine}</span>
                                        <span className="max-w-[14rem] truncate text-[var(--ink-muted)]">({ec.symbolName} · {Math.round(ec.similarity * 100)}%)</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : (
                                <p className="text-xs text-[var(--ink-muted)]">No matching code block found yet.</p>
                              )}
                            </div>
                            <span
                              className={`shrink-0 rounded-[3px] border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                                ft.status === 'traced'
                                  ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                                  : ft.status === 'weak'
                                    ? 'border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] text-[var(--ink)]'
                                    : 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]'
                              }`}
                            >
                              {ft.status === 'traced' ? 'Matched in code' : ft.status === 'weak' ? 'Needs a look' : 'Not matched'}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          )}
          </MechanicalShutter>
        </Tabs.Content>
      </HardwareTabs>
    </>
  );
}
