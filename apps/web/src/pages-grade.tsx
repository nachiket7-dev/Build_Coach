import { useMutation } from '@tanstack/react-query';
import { ArrowRight, FileArchive, Layers, Sparkles, Upload } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { GradeResultDTO } from '@coach/shared';
import { api } from './api';
import { ErrorBox, EvidenceLine, Stamp, StatusChip, UploadCheckForm, useDocumentTitle } from './components';
import { formatWhen, rangeText, scoreText } from './format';
import { LedBankMeter, MatrixLedSpinner, MechanicalShutter, RollingNumber, ScanProgressStage } from './hardware-ui';
import { remember } from './recent';
import { SAMPLE_BLUEPRINT } from './sample';
import { playHardwareTick } from './sound';
import { BLUEPRINT_TEMPLATES } from './templates';

export function GradePage() {
  useDocumentTitle('Quick check');
  const navigate = useNavigate();
  const [blueprint, setBlueprint] = useState('');
  const [lastCheckedFile, setLastCheckedFile] = useState<File | null>(null);
  const [result, setResult] = useState<GradeResultDTO | null>(null);

  const grade = useMutation({
    mutationFn: (file: File) => api.grade(blueprint, file),
    onMutate: (file) => {
      setLastCheckedFile(file);
    },
    onSuccess: (data) => {
      playHardwareTick('chime');
      setResult(data);
    },
  });

  const inferZip = useMutation({
    mutationFn: (file: File) => api.inferBlueprintFromZip(file),
    onSuccess: (res) => {
      playHardwareTick('chime');
      setBlueprint(res.blueprintJson);
      toast.success(
        res.origin === 'zip-embedded'
          ? 'Loaded embedded spec from ZIP'
          : 'Inferred blueprint spec from ZIP',
      );
    },
  });

  const promote = useMutation({
    mutationFn: async () => {
      let spec = blueprint.trim();
      if (!spec && lastCheckedFile) {
        const inferred = await api.inferBlueprintFromZip(lastCheckedFile);
        spec = inferred.blueprintJson;
        setBlueprint(spec);
      }
      return api.createProject(spec, 'editor-agent');
    },
    onSuccess: ({ project }) => {
      playHardwareTick('chime');
      remember(project);
      toast.success(`Created coached workspace "${project.name}"`);
      navigate(`/p/${project.id}`);
    },
  });

  async function onBlueprintFile(file: File | undefined) {
    if (file) setBlueprint(await file.text());
  }

  const totalSum = result
    ? result.report.score.found + result.report.score.missing + result.report.score.mismatch + result.report.score.undetermined
    : 0;

  return (
    <div className="space-y-8">
      <header className="space-y-2 border-b border-[var(--seam)] pb-6">
        <div className="font-mono text-[11px] font-semibold text-[var(--ink-muted)]">DISKLESS ONE-SHOT VERIFICATION</div>
        <h1 className="text-3xl font-bold tracking-tight text-[var(--ink)]">Quick check</h1>
        <p className="text-sm text-[var(--ink-2)] max-w-2xl">
          Check any folder or ZIP archive against a blueprint (or embedded <code className="font-mono text-[var(--ink)]">blueprint.json</code> / <code className="font-mono text-[var(--ink)]">openapi.json</code>) in one stateless pass without storing a workspace.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <div className="hw-panel p-5 space-y-4">
          <div className="flex items-center justify-between font-mono text-xs">
            <label htmlFor="grade-bp" className="font-semibold text-[var(--ink)]">BLUEPRINT JSON</label>
            <span className="text-[var(--ink-muted)] tabular-nums">
              {blueprint.length > 0 ? `${blueprint.length.toLocaleString()} chars` : 'AUTO-DETECT IF EMBEDDED'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="grade-bp-file"
              className="hw-key inline-flex h-8 cursor-pointer items-center gap-1.5 px-3 font-mono text-xs font-medium"
            >
              <Upload className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
              <span>Choose a .json file</span>
            </label>
            <input
              id="grade-bp-file"
              className="sr-only"
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                void onBlueprintFile(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />

            <label
              htmlFor="grade-infer-zip"
              className="hw-key inline-flex h-8 cursor-pointer items-center gap-1.5 px-3 font-mono text-xs font-medium"
            >
              {inferZip.isPending ? (
                <MatrixLedSpinner size="sm" tone="cobalt" decorative />
              ) : (
                <FileArchive className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
              )}
              <span>{inferZip.isPending ? 'Inferring ZIP…' : 'Infer spec from ZIP'}</span>
            </label>
            <input
              id="grade-infer-zip"
              className="sr-only"
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) inferZip.mutate(file);
                e.currentTarget.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => setBlueprint(SAMPLE_BLUEPRINT)}
              className="hw-key inline-flex h-8 items-center gap-1.5 border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-3 font-mono text-xs font-semibold"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
              <span>Use sample shop blueprint</span>
            </button>
            {BLUEPRINT_TEMPLATES.filter((t) => t.id !== 'shop').map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setBlueprint(t.json)}
                className="hw-key inline-flex h-8 items-center gap-1 px-2.5 font-mono text-xs"
              >
                <Layers className="h-3 w-3 text-[var(--ink-muted)]" />
                <span>{t.name}</span>
              </button>
            ))}
          </div>

          <textarea
            id="grade-bp"
            rows={9}
            value={blueprint}
            onChange={(e) => setBlueprint(e.target.value)}
            spellCheck={false}
            aria-describedby="grade-bp-help"
            placeholder='{ "appName": "Corner Shop" }'
            className="hw-lcd w-full p-3 font-mono text-xs text-[var(--lcd-ink)] placeholder:text-[var(--lcd-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--signal-cobalt)]"
          />
          <p id="grade-bp-help" className="text-xs text-[var(--ink-muted)]">
            Leave empty if your ZIP contains <code className="font-mono text-[var(--ink-2)]">blueprint.json</code> or <code className="font-mono text-[var(--ink-2)]">openapi.json</code>, or load a spec above.
          </p>

          {inferZip.isError && <ErrorBox error={inferZip.error} />}
        </div>

        <UploadCheckForm
          onUploadFile={(file) => grade.mutate(file)}
          isPending={grade.isPending}
          error={grade.error as Error | null}
          buttonLabel="Run quick check"
          canSubmitExtra={true}
        />
      </div>

      <AnimatePresence mode="wait">
        {grade.isPending ? (
          <ScanProgressStage key="grade-scanning" />
        ) : result ? (
          <MechanicalShutter
            key={`grade-res-${result.checkedAt}`}
            direction="vertical"
            duration={0.24}
          >
          <section
            aria-labelledby="grade-res-title"
            className="space-y-6"
          >
          <header className="hw-panel p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="grade-res-title" className="text-2xl font-bold text-[var(--ink)]">{result.appName}</h2>
                <p className="mt-1 text-sm text-[var(--ink-2)]">{result.report.headline}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="hw-bay px-2.5 py-1 font-mono text-xs text-[var(--ink-2)]">
                  CHECKED {formatWhen(result.checkedAt)}
                </span>
                <button
                  type="button"
                  disabled={promote.isPending || (blueprint.trim() === '' && !lastCheckedFile)}
                  onClick={() => promote.mutate()}
                  className="hw-key-primary inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
                >
                  {promote.isPending && <MatrixLedSpinner size="sm" tone="orange" decorative />}
                  <span>{promote.isPending ? 'Creating…' : 'Promote to Coached Project'}</span>
                  {!promote.isPending && <ArrowRight className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
            {promote.isError && <ErrorBox error={promote.error} />}

            <LedBankMeter
              label="SNAPSHOT LED BANK"
              summaryNode={`${result.report.score.found} OF ${totalSum} PASSING`}
              found={result.report.score.found}
              mismatch={result.report.score.mismatch}
              unclear={result.report.score.undetermined}
              total={Math.max(1, totalSum)}
              showLegend
            />

            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="hw-lcd p-3">
                <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">SCORE</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-orange)] tabular-nums">
                  {result.report.score.percent !== null ? <RollingNumber value={result.report.score.percent} suffix="%" /> : scoreText(result.report.score)}
                </dd>
              </div>
              <div className="hw-lcd p-3">
                <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">FOUND</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-mint)] tabular-nums">
                  <RollingNumber value={result.report.score.found} />
                </dd>
              </div>
              <div className="hw-lcd p-3">
                <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">NOT FOUND</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-ink)] tabular-nums">
                  <RollingNumber value={result.report.score.missing} />
                </dd>
              </div>
              <div className="hw-lcd p-3">
                <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">DIFFERENT</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-[var(--lcd-amber)] tabular-nums">
                  <RollingNumber value={result.report.score.mismatch} />
                </dd>
              </div>
              <div className="col-span-2 sm:col-span-1 hw-lcd p-3">
                <dt className="font-mono text-[10px] text-[var(--lcd-muted)]">COULD NOT TELL</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-[var(--signal-cobalt)] tabular-nums">
                  <RollingNumber value={result.report.score.undetermined} />
                </dd>
              </div>
            </dl>
            {rangeText(result.report.score) && <p className="text-xs text-[var(--ink-2)]">Confidence band: {rangeText(result.report.score)}.</p>}
          </header>

          {result.report.notes.length > 0 && (
            <div className="rounded-[5px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] p-4 text-xs text-[var(--ink)]">
              <ul className="list-disc pl-5 space-y-1">{result.report.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}

          <div className="space-y-4">
            {result.report.tasks
              .filter((t) => t.items.length > 0)
              .sort((a, b) => Number(a.status === 'complete') - Number(b.status === 'complete'))
              .map((t) => {
                const list = (
                  <ul className="hw-panel divide-y divide-[var(--seam)] overflow-hidden">
                    {t.items.map((item) => (
                      <li key={item.criterionId} className="flex flex-wrap items-start justify-between gap-4 p-4">
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-sm font-semibold text-[var(--ink)]">{item.label}</p>
                          <p className="text-xs text-[var(--ink-2)]">{item.detail}</p>
                          {item.status !== 'found' && <p className="text-xs font-medium text-[var(--signal-amber-ink)]">{item.why}</p>}
                          <EvidenceLine evidence={item.evidence} detail={item.detail} />
                        </div>
                        <Stamp status={item.status} confidence={item.confidence} />
                      </li>
                    ))}
                  </ul>
                );

                return t.status === 'complete' ? (
                  <details key={t.taskId} className="hw-bay overflow-hidden">
                    <summary className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-[var(--ink)] hover:bg-[var(--chassis)] transition">
                      <span className="truncate">{t.title}</span>
                      <span className="flex items-center gap-2 shrink-0">
                        <StatusChip status={t.status} />
                        <span className="font-mono text-xs text-[var(--ink-muted)]">{t.items.length} found</span>
                      </span>
                    </summary>
                    <div className="border-t border-[var(--seam)] p-3 bg-[var(--chassis)]">{list}</div>
                  </details>
                ) : (
                  <div key={t.taskId} className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-bold text-[var(--ink)]">{t.title}</h3>
                      <StatusChip status={t.status} />
                    </div>
                    {list}
                  </div>
                );
              })}
          </div>

          <section className="hw-bay p-5 space-y-2">
            <h3 className="font-mono text-xs font-bold text-[var(--ink)]">WHAT THIS CHECK CANNOT SEE</h3>
            <ul className="list-disc pl-5 space-y-1 text-xs text-[var(--ink-2)]">
              {result.report.limitations.map((l) => <li key={l}>{l}</li>)}
            </ul>
          </section>
          </section>
          </MechanicalShutter>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
