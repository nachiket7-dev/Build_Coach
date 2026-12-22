import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import type { Confidence, Evidence, Profile, Status, TaskStatus } from '@coach/shared';
import {
  AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Command as CommandIcon, Copy, FileArchive, FileBarChart2, FolderUp, GitBranch,
  Layers, Moon, Play, ShieldCheck, Sun, Upload, Volume2, VolumeX, X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { ApiFailure, api } from './api';
import { CommandPalette } from './command-palette';
import { packFolderAsZip } from './folder-zip';
import { STATUS_LABEL, scoreText } from './format';
import { MatrixLedSpinner, MechanicalShutter, OpticalLed, RollingNumber, SegmentedGroove, useCopyFeedback, type HardwareTone } from './hardware-ui';
import { playHardwareTick, useSoundEnabled } from './sound';
import { useTheme } from './theme';
import { VerifyTray, openVerifyTray } from './verify-tray';

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} — Build Coach` : 'Build Coach';
  }, [title]);
}

function BrandMark() {
  return (
    <span data-coach-brand="mark" className="hw-key pointer-events-none inline-flex h-6 w-6 items-center justify-center">
      <OpticalLed tone="orange" size="sm" />
    </span>
  );
}

function EngineStatusReadout() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api.health(),
    staleTime: 60_000,
    retry: false,
  });

  const onnx = health.data?.engines.onnxAstVerifier ?? false;
  const llm = health.data?.engines.hasLlm ? `LLM:${health.data.engines.llmProvider}` : 'OFFLINE';

  return (
    <div className="hw-groove hidden sm:inline-flex items-center gap-2 px-2.5 py-1 font-mono text-[11px] text-[var(--ink-2)]">
      <OpticalLed tone={onnx ? 'mint' : 'amber'} size="sm" />
      <span>AST + {onnx ? 'ONNX 10.8M' : 'HEURISTIC'}</span>
      <span className="text-[var(--ink-muted)]">/</span>
      <span className="text-[var(--ink-muted)] uppercase">{llm}</span>
    </div>
  );
}

function ThemeRocker() {
  const [theme, setTheme] = useTheme();
  return (
    <m.div
      animate={{ rotateY: theme === 'day' ? -4 : 4 }}
      transition={{ type: 'spring', stiffness: 460, damping: 28 }}
      style={{ transformPerspective: 320 }}
    >
      <SegmentedGroove
        value={theme}
        onChange={setTheme}
        layoutGroupId="chassis-theme-rocker"
        ariaLabel="Chassis theme"
        compact
        options={[
          {
            id: 'day',
            label: 'DAY',
            ariaLabel: 'Switch to Daylight Aluminum theme',
            title: 'Daylight Aluminum',
            icon: (
              <m.span
                animate={{ rotate: theme === 'day' ? 0 : -45 }}
                transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                className="inline-flex"
              >
                <Sun className={`h-3 w-3 ${theme === 'day' ? 'text-[var(--signal-orange)]' : ''}`} />
              </m.span>
            ),
          },
          {
            id: 'night',
            label: 'NIGHT',
            ariaLabel: 'Switch to Night Gunmetal theme',
            title: 'Night Gunmetal',
            icon: (
              <m.span
                animate={{ rotate: theme === 'night' ? 0 : 30 }}
                transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                className="inline-flex"
              >
                <Moon className={`h-3 w-3 ${theme === 'night' ? 'text-[var(--signal-orange)]' : ''}`} />
              </m.span>
            ),
          },
        ]}
      />
    </m.div>
  );
}

function SoundToggle() {
  const [enabled, , toggle] = useSoundEnabled();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={enabled}
      aria-label={enabled ? 'Mute hardware click sounds' : 'Enable hardware click sounds'}
      title={enabled ? 'Hardware SFX: ON' : 'Hardware SFX: OFF'}
      className="hw-key hidden sm:inline-flex h-8 w-8 items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink)]"
    >
      <m.span
        key={String(enabled)}
        initial={{ scale: 0.8, opacity: 0.5 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.14 }}
        className="inline-flex"
      >
        {enabled ? <Volume2 className="h-3.5 w-3.5 text-[var(--signal-orange)]" /> : <VolumeX className="h-3.5 w-3.5" />}
      </m.span>
    </button>
  );
}

function FloatingTransportDock({ projectId }: { projectId: string | undefined }) {
  const { pathname } = useLocation();
  const [stepPickerOpen, setStepPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const project = useQuery({
    queryKey: ['project', projectId ?? ''],
    queryFn: () => api.project(projectId!),
    enabled: Boolean(projectId),
  });
  const tasks = useQuery({
    queryKey: ['tasks', projectId ?? ''],
    queryFn: () => api.tasks(projectId!),
    enabled: Boolean(projectId),
  });
  const history = useQuery({
    queryKey: ['history', projectId ?? ''],
    queryFn: () => api.history(projectId!),
    enabled: Boolean(projectId),
  });

  useEffect(() => {
    setStepPickerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!stepPickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setStepPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStepPickerOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [stepPickerOpen]);

  if (projectId) {
    const p = project.data;
    const list = tasks.data ?? [];
    const latestAttemptId = history.data?.[0]?.id;
    const activeTaskMatch = pathname.match(/\/tasks\/([0-9a-f-]+)/);
    const activeTaskId = activeTaskMatch?.[1] ?? p?.currentTaskId ?? list[0]?.id;
    const activeIdx = Math.max(0, list.findIndex((t) => t.id === activeTaskId));
    const prevTask = activeIdx > 0 ? list[activeIdx - 1] : undefined;
    const nextTask = activeIdx >= 0 && activeIdx < list.length - 1 ? list[activeIdx + 1] : undefined;
    const onOverview = pathname === `/p/${projectId}`;
    const onReport = pathname.includes('/attempts/');

    return (
      <nav
        ref={pickerRef}
        aria-label="Workspace transport dock"
        style={{ boxShadow: '0 4px 0 var(--key-edge), var(--dock-shadow)', backgroundImage: 'var(--panel-face)' }}
        className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-40 flex max-w-[96vw] -translate-x-1/2 items-center gap-1 rounded-[6px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)] p-1 sm:gap-1.5 sm:p-1.5"
      >
        <AnimatePresence>
          {stepPickerOpen && list.length > 0 && (
            <div className="absolute bottom-full left-1/2 mb-2.5 w-[min(92vw,22rem)] -translate-x-1/2">
              <m.div
                role="menu"
                aria-label="Jump to build step"
                initial={{ opacity: 0, clipPath: 'inset(100% 0% 0% 0%)', y: 10 }}
                animate={{ opacity: 1, clipPath: 'inset(0% 0% 0% 0%)', y: 0 }}
                exit={{ opacity: 0, clipPath: 'inset(100% 0% 0% 0%)', y: 8 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                style={{ boxShadow: '0 6px 0 var(--key-edge), var(--palette-shadow)' }}
                className="overflow-hidden rounded-[6px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)]"
              >
                <div className="flex items-center justify-between border-b border-[var(--seam)] bg-[var(--chassis)] px-3 py-2 font-mono text-[10px] font-semibold text-[var(--ink-muted)]">
                  <span>STEP JUMPER ({list.length})</span>
                  <button type="button" onClick={() => setStepPickerOpen(false)} aria-label="Close step jumper" className="hover:text-[var(--ink)]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <ul className="max-h-60 divide-y divide-[var(--seam)] overflow-y-auto p-1">
                  {list.map((step) => {
                    const ledTone: HardwareTone =
                      step.status === 'complete' || step.status === 'confirmed'
                        ? 'mint'
                        : step.status === 'blocked'
                          ? 'crimson'
                          : step.status === 'needs_work'
                            ? 'amber'
                            : step.isCurrent
                              ? 'orange'
                              : 'neutral';
                    const current = step.id === activeTaskId;
                    return (
                      <li key={step.id}>
                        <Link
                          to={`/p/${projectId}/tasks/${step.id}`}
                          onClick={() => {
                            playHardwareTick('tick');
                            setStepPickerOpen(false);
                          }}
                          className={`flex items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-xs transition ${
                            current ? 'bg-[var(--signal-orange-soft)] font-semibold text-[var(--ink)]' : 'text-[var(--ink)] hover:bg-[var(--chassis)]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <OpticalLed tone={ledTone} size="sm" pulse={Boolean(step.isCurrent)} />
                            <span className="font-mono text-[11px] text-[var(--ink-muted)]">{String(step.order).padStart(2, '0')}</span>
                            <span className="truncate">{step.title}</span>
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)]">{STATUS_LABEL[step.status]}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </m.div>
            </div>
          )}
        </AnimatePresence>

        <Link
          to="/new"
          onClick={() => playHardwareTick('tick')}
          className="hw-key hidden sm:inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 font-mono text-[11px] font-medium whitespace-nowrap"
        >
          <Layers className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
          <span>STUDIO</span>
        </Link>

        <Link
          to={`/p/${projectId}`}
          onClick={() => playHardwareTick('tick')}
          className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-[4px] border px-2 font-mono text-[10px] font-medium whitespace-nowrap transition sm:gap-1.5 sm:px-2.5 sm:text-[11px] ${
            onOverview
              ? 'border-[var(--signal-orange)] bg-[var(--signal-orange-soft)] text-[var(--ink)]'
              : 'hw-key'
          }`}
        >
          <span>OVERVIEW</span>
          {p?.latestScore?.percent !== null && p?.latestScore?.percent !== undefined && (
            <span className="rounded-[2px] bg-[var(--lcd)] px-1 py-0.5 text-[10px] text-[var(--lcd-ink)] tabular-nums sm:px-1.5">
              <RollingNumber value={p.latestScore.percent} suffix="%" />
            </span>
          )}
        </Link>

        {latestAttemptId && (
          <Link
            to={`/p/${projectId}/attempts/${latestAttemptId}`}
            onClick={() => playHardwareTick('tick')}
            className={`hidden sm:inline-flex h-8 shrink-0 items-center gap-1 rounded-[4px] border px-2 font-mono text-[10px] font-medium whitespace-nowrap transition sm:px-2.5 sm:text-[11px] ${
              onReport
                ? 'border-[var(--signal-orange)] bg-[var(--signal-orange-soft)] text-[var(--ink)]'
                : 'hw-key'
            }`}
          >
            <FileBarChart2 className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            <span>REPORT</span>
          </Link>
        )}

        {list.length > 0 ? (
          <div className="hw-groove flex shrink-0 items-center gap-1 px-1 py-0.5 sm:px-1.5">
            {prevTask ? (
              <Link
                to={`/p/${projectId}/tasks/${prevTask.id}`}
                onClick={() => playHardwareTick('tick')}
                aria-label="Previous step"
                className="hw-key inline-flex h-7 w-7 items-center justify-center"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Link>
            ) : (
              <span className="inline-flex h-7 w-7 items-center justify-center text-[var(--ink-muted)] opacity-40">
                <ChevronLeft className="h-3.5 w-3.5" />
              </span>
            )}

            <button
              type="button"
              onClick={() => {
                playHardwareTick('tick');
                setStepPickerOpen((v) => !v);
              }}
              aria-expanded={stepPickerOpen}
              aria-label="Open step jumper"
              className="inline-flex items-center gap-1 px-1.5 font-mono text-[10px] font-medium text-[var(--ink)] whitespace-nowrap hover:text-[var(--signal-cobalt)] sm:px-2 sm:text-[11px]"
            >
              <span>{String(activeIdx + 1).padStart(2, '0')}/{String(list.length).padStart(2, '0')}</span>
              <ChevronDown className={`h-3 w-3 text-[var(--ink-muted)] transition-transform duration-150 ${stepPickerOpen ? 'rotate-180' : ''}`} />
            </button>

            {nextTask ? (
              <Link
                to={`/p/${projectId}/tasks/${nextTask.id}`}
                onClick={() => playHardwareTick('tick')}
                aria-label="Next step"
                className="hw-key inline-flex h-7 w-7 items-center justify-center"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            ) : (
              <span className="inline-flex h-7 w-7 items-center justify-center text-[var(--ink-muted)] opacity-40">
                <ChevronRight className="h-3.5 w-3.5" />
              </span>
            )}
          </div>
        ) : (
          <div className="hw-groove h-8 w-24 animate-pulse rounded-[4px]" aria-hidden="true" />
        )}

        <button
          type="button"
          onClick={() => openVerifyTray(projectId)}
          className="hw-key-primary inline-flex h-8 shrink-0 items-center gap-1 px-2.5 font-mono text-[10px] font-semibold whitespace-nowrap sm:text-[11px]"
        >
          <Upload className="h-3 w-3" />
          <span>CHECK</span>
        </button>
      </nav>
    );
  }

  const navItems = [
    { to: '/', code: '01', label: 'ANALYZER' },
    { to: '/new', code: '02', label: 'STUDIO' },
    { to: '/grade', code: '03', label: 'CHECK' },
    { to: '/privacy', code: '04', label: 'PRIVACY' },
  ];

  return (
    <nav
      aria-label="Main"
      style={{ boxShadow: '0 4px 0 var(--key-edge), var(--dock-shadow)', backgroundImage: 'var(--panel-face)' }}
      className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-40 flex max-w-[96vw] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-[6px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)] p-1 sm:p-1.5"
    >
      {navItems.map((item) => {
        const active = pathname === item.to;
        return (
          <Link
            key={item.to}
            to={item.to}
            onClick={() => playHardwareTick('tick')}
            aria-current={active ? 'page' : undefined}
            className={`relative inline-flex h-8 shrink-0 items-center gap-1 rounded-[4px] border px-2 font-mono text-[10px] font-medium whitespace-nowrap transition-colors sm:gap-1.5 sm:px-3 sm:text-[11px] ${
              active
                ? 'border-transparent text-[var(--ink-on-signal)]'
                : 'hw-key text-[var(--ink)]'
            }`}
          >
            {active && (
              <m.span
                layoutId="dock-global-pill"
                transition={{ type: 'spring', stiffness: 680, damping: 42 }}
                style={{ backgroundImage: 'var(--key-primary-face)' }}
                className="pointer-events-none absolute inset-0 rounded-[4px] border border-[var(--signal-orange-edge)] bg-[var(--signal-orange)] shadow-[inset_0_1px_0_var(--signal-orange-highlight),0_1px_0_var(--signal-orange-edge)]"
              />
            )}
            <span className={`relative z-10 ${active ? 'text-[var(--ink-on-signal)] opacity-85' : 'text-[var(--ink-muted)]'}`}>{item.code}</span>
            <span className="relative z-10">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const projectId = pathname.startsWith('/p/') ? pathname.split('/')[2] : undefined;

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--chassis)] text-[var(--ink)]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[4px] focus:border focus:border-[var(--signal-orange)] focus:bg-[var(--chassis-raised)] focus:px-3 focus:py-2 focus:font-mono focus:text-xs"
      >
        Skip to content
      </a>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <VerifyTray currentProjectId={projectId} />
      <Toaster position="bottom-right" offset={76} toastOptions={{ duration: 2400 }} />

      {/* Top Machined 48px Bezel */}
      <header className="sticky top-0 z-30 border-b border-[var(--seam)] bg-[var(--chassis-raised)]">
        <div className="mx-auto flex h-12 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/" className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[var(--ink)] whitespace-nowrap" aria-label="Build Coach, home">
              <BrandMark />
              <span data-coach-brand="wordmark" style={{ fontFamily: 'var(--font-display)' }}>Build Coach</span>
            </Link>
            <span className="hidden md:inline font-mono text-[11px] text-[var(--ink-muted)]">
              / SYS.VERIFIER
            </span>
          </div>

          <div className="flex items-center gap-2">
            <EngineStatusReadout />
            <SoundToggle />
            <ThemeRocker />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command index"
              className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-xs font-medium whitespace-nowrap"
            >
              <CommandIcon className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
              <span>⌘K</span>
            </button>
            <Link
              to="/new"
              className="hw-key-primary hidden sm:inline-flex h-8 items-center gap-1.5 px-3 font-mono text-[11px] font-semibold whitespace-nowrap"
            >
              <Play className="h-3 w-3" />
              <span>STUDIO</span>
            </Link>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-7 pb-24 sm:px-6">
        <MechanicalShutter key={pathname} direction="vertical" duration={0.22}>
          {children}
        </MechanicalShutter>
      </main>

      <footer className="border-t border-[var(--seam)] bg-[var(--chassis-recess)] pb-20">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-5 font-mono text-[11px] text-[var(--ink-muted)] sm:px-6">
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--ink-2)]" />
            BUILD COACH · MEMORY-ONLY ARCHIVE INSPECTION · ZERO CODE EXECUTION
          </span>
          <span>CLI: npx build-coach watch .</span>
        </div>
      </footer>

      <FloatingTransportDock projectId={projectId} />
    </div>
  );
}

export function Breadcrumb({ trail }: { trail: { to?: string; label: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-mono text-xs text-[var(--ink-muted)] flex-wrap">
      <ol className="flex items-center gap-1.5 flex-wrap">
        {trail.map((item, i) => (
          <li key={item.label} className="inline-flex items-center gap-1.5">
            {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-[var(--seam-strong)]" aria-hidden="true" />}
            {item.to && i < trail.length - 1 ? (
              <Link to={item.to} className="hover:text-[var(--ink)] underline-offset-2 hover:underline transition">{item.label}</Link>
            ) : (
              <span aria-current="page" className="font-semibold text-[var(--ink)]">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function Region<T>({
  query, skeleton, isEmpty, empty, children,
}: {
  query: UseQueryResult<T, Error>;
  skeleton: ReactNode;
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <div aria-busy="true" aria-live="polite">{skeleton}</div>;
  if (query.isError) return <ErrorBox error={query.error} onRetry={() => void query.refetch()} />;
  if (isEmpty?.(query.data) && empty) return <>{empty}</>;
  return <>{children(query.data)}</>;
}

export function ErrorBox({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  const problems = error instanceof ApiFailure ? error.problems : [];
  return (
    <div className="rounded-[6px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] p-4 space-y-2 text-sm text-[var(--ink)]" role="alert">
      <div className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4 text-[var(--signal-crimson)] shrink-0" />
        <span>{error.message}</span>
      </div>
      {problems.length > 0 && (
        <ul className="list-disc pl-5 space-y-1 text-xs text-[var(--ink-2)]">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      {onRetry && (
        <button type="button" onClick={onRetry} className="hw-key px-3 py-1 font-mono text-xs font-medium">
          RETRY
        </button>
      )}
    </div>
  );
}

export function InstrumentRouteLoader({
  label = 'CALIBRATING INSTRUMENT MODULE…',
  channels = ['AST', 'ONNX 10.8M', 'BANDIT', 'READY'],
}: {
  label?: string | undefined;
  channels?: readonly string[] | undefined;
}) {
  return (
    <div
      className="hw-panel mx-auto my-6 max-w-xl p-6 space-y-4"
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <MatrixLedSpinner size="md" tone="orange" decorative />
          <div className="min-w-0">
            <div className="font-mono text-[10px] font-semibold text-[var(--ink-muted)]">SYS.VERIFIER // BUS SYNC</div>
            <div className="truncate font-mono text-xs font-semibold text-[var(--ink)]">{label}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {channels.map((ch, idx) => (
            <span
              key={ch}
              style={{ animationDelay: `${idx * 0.22}s` }}
              className="hw-diode-step inline-flex items-center gap-1 rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--ink-2)]"
            >
              <OpticalLed tone={idx === channels.length - 1 ? 'mint' : 'orange'} size="xs" />
              <span className="hidden sm:inline">{ch}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="hw-lcd hw-lcd-grid relative h-3 overflow-hidden px-1">
        <div
          aria-hidden="true"
          className="hw-bay-sweep absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-[var(--signal-orange)]/45 to-transparent"
        />
      </div>

      <Skeleton rows={3} />
    </div>
  );
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2.5" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="hw-bay relative flex h-11 items-center justify-between overflow-hidden px-3.5"
        >
          <span className="font-mono text-[10px] font-semibold text-[var(--ink-muted)]/60">
            CH-{String(i + 1).padStart(2, '0')}
          </span>
          <span className="h-1.5 w-24 rounded-[1px] bg-[var(--seam-strong)]/45" />
          <span
            style={{ animationDelay: `${i * 0.14}s` }}
            className="hw-bay-sweep pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-[var(--chassis-specular)] to-transparent"
          />
        </div>
      ))}
    </div>
  );
}

export function StatusChip({ status }: { status: TaskStatus }) {
  const frame: Record<TaskStatus, string> = {
    complete: 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]',
    confirmed: 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]',
    needs_work: 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]',
    needs_review: 'border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] text-[var(--ink)]',
    blocked: 'border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] text-[var(--ink)]',
    manual: 'border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink-2)]',
    todo: 'border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink-2)]',
  };
  const ledTone: Record<TaskStatus, HardwareTone> = {
    complete: 'mint',
    confirmed: 'mint',
    needs_work: 'amber',
    needs_review: 'cobalt',
    blocked: 'crimson',
    manual: 'neutral',
    todo: 'neutral',
  };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap ${frame[status]}`}>
      <OpticalLed tone={ledTone[status]} size="xs" />
      {STATUS_LABEL[status]}
    </span>
  );
}

const STAMP: Record<Status, { text: string; tone: 'found' | 'grey' | 'unclear' }> = {
  found: { text: 'Found in code', tone: 'found' },
  missing: { text: 'Not found', tone: 'grey' },
  mismatch: { text: 'Different', tone: 'grey' },
  undetermined: { text: 'Could not tell', tone: 'unclear' },
};

export function Stamp({ status, confidence }: { status: Status; confidence: Confidence }) {
  const base = STAMP[status];
  const text = status === 'found' && confidence !== 'high' ? 'Found, check it' : base.text;
  const style =
    base.tone === 'found'
      ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
      : base.tone === 'unclear'
        ? 'border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] text-[var(--ink)]'
        : 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] text-[var(--ink)]';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap ${style}`}>
      {text}
    </span>
  );
}

export function EvidenceLine({ evidence, detail }: { evidence?: Evidence | undefined; detail?: string | undefined }) {
  if (!evidence || detail?.includes(evidence.file)) return null;
  return (
    <p className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-2)]">
      {evidence.file}{evidence.line ? `:${evidence.line}` : ''}
    </p>
  );
}

export function CopyBlock({
  text,
  label,
  warning,
  strategy,
}: {
  text: string;
  label: string;
  warning?: string | undefined;
  strategy?: string | undefined;
}) {
  const { copied, copy } = useCopyFeedback(`Copied "${label}"`);

  return (
    <div className="hw-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--seam)] bg-[var(--chassis)] px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <OpticalLed tone={copied ? 'mint' : 'orange'} size="sm" />
          <span className="text-xs font-semibold text-[var(--ink)] truncate">{label}</span>
          {strategy && (
            <span className="rounded-[3px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--ink)]">
              {strategy}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void copy(text)}
          className="hw-key inline-flex h-7 items-center gap-1.5 px-2.5 font-mono text-[11px] font-medium"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--signal-mint-ink)]" /> : <Copy className="h-3 w-3 text-[var(--ink-muted)]" />}
          <span>{copied ? 'Copied' : 'Copy prompt'}</span>
        </button>
      </div>
      {warning && (
        <div className="border-b border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-3.5 py-2 text-xs text-[var(--ink)]">
          {warning}
        </div>
      )}
      <div className="relative m-2 overflow-hidden rounded-[var(--r-bay)]">
        {copied && (
          <div
            aria-hidden="true"
            className="hw-latch-gleam pointer-events-none absolute inset-y-0 left-0 z-10 w-2/3 bg-gradient-to-r from-transparent via-[oklch(72%_0.15_152_/_0.22)] to-transparent"
          />
        )}
        <pre
          className="hw-lcd max-h-96 overflow-y-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-[var(--lcd-ink)]"
          tabIndex={0}
          aria-label={label}
        >
          {text}
        </pre>
      </div>
      <span className="sr-only" role="status">{copied ? 'Prompt copied to the clipboard' : ''}</span>
    </div>
  );
}

const PROFILES: { value: Profile; label: string; description: string }[] = [
  { value: 'editor-agent', label: 'Editor agent', description: 'Reads and edits your project files and can run commands, like Cursor or Claude Code.' },
  { value: 'no-code-builder', label: 'No-code builder', description: 'Builds from a description and hides the code, like Lovable or Bolt.' },
];

export function ProfileKeys({ value, onChange, disabled, name }: { value: Profile; onChange: (p: Profile) => void; disabled?: boolean; name: string }) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="font-mono text-xs font-medium text-[var(--ink)]">AI TARGET PROFILE</legend>
      <div className="hw-groove grid gap-2 p-2 sm:grid-cols-2">
        {PROFILES.map((p) => {
          const checked = value === p.value;
          return (
            <label
              key={p.value}
              className={`relative flex cursor-pointer flex-col gap-1 rounded-[4px] border p-3 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--signal-cobalt)] ${
                checked
                  ? 'border-[var(--signal-orange)] text-[var(--ink)]'
                  : 'hw-key bg-[var(--chassis-raised)]'
              }`}
            >
              {checked && (
                <m.span
                  layoutId={`profile-card-pill-${name}`}
                  transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                  className="pointer-events-none absolute inset-0 rounded-[3px] bg-[var(--signal-orange-soft)] [box-shadow:var(--key-inset-glow)]"
                />
              )}
              <input
                type="radio"
                name={name}
                value={p.value}
                checked={checked}
                onChange={() => onChange(p.value)}
                className="absolute inset-0 z-20 h-full w-full cursor-pointer opacity-0"
              />
              <span className="relative z-10 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[var(--ink)]">{p.label}</span>
                <OpticalLed tone={checked ? 'orange' : 'neutral'} size="sm" />
              </span>
              <span className="relative z-10 text-xs leading-relaxed text-[var(--ink-2)]">{p.description}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

type IntakeMode = 'folder' | 'zip' | 'github';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UploadCheckForm({
  onUploadFile,
  onUploadGithub,
  isPending,
  error,
  buttonLabel = 'Check my project',
  canSubmitExtra = true,
  disabledReason,
  idPrefix = '',
}: {
  onUploadFile: (file: File) => void;
  onUploadGithub?: ((repoUrl: string, ref?: string) => void) | undefined;
  isPending: boolean;
  error: Error | null;
  buttonLabel?: string | undefined;
  canSubmitExtra?: boolean | undefined;
  disabledReason?: string | undefined;
  idPrefix?: string | undefined;
}) {
  const [mode, setMode] = useState<IntakeMode>(() =>
    typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches ? 'zip' : 'folder',
  );
  const [folderZip, setFolderZip] = useState<File | null>(null);
  const [folderSummary, setFolderSummary] = useState('');
  const [pickedZip, setPickedZip] = useState<File | null>(null);
  const [zipSummary, setZipSummary] = useState('');
  const [dragging, setDragging] = useState(false);
  const [packError, setPackError] = useState<Error | null>(null);
  const [packing, setPacking] = useState(false);
  const [repoUrl, setRepoUrl] = useState('');
  const [ref, setRef] = useState('');

  const pfx = idPrefix ? `${idPrefix}-` : '';
  const folderId = `${pfx}folder-pick`;
  const folderHelpId = `${pfx}folder-help`;
  const zipId = `${pfx}zip-pick`;
  const zipHelpId = `${pfx}zip-help`;
  const ghUrlId = `${pfx}gh-url`;
  const ghRefId = `${pfx}gh-ref`;

  async function handleFolder(files: FileList | null) {
    if (!files || files.length === 0) return;
    setPackError(null);
    setPacking(true);
    try {
      const packed = await packFolderAsZip(files);
      setFolderZip(packed.file);
      const parts = [`${packed.included} files · ${formatBytes(packed.file.size)}`];
      if (packed.skippedSecrets > 0) parts.push(`${packed.skippedSecrets} secrets skipped`);
      const text = parts.join(' · ');
      setFolderSummary(text);
      toast.success(`Packed folder: ${text}`);
    } catch (err) {
      setFolderZip(null);
      setFolderSummary('');
      setPackError(err instanceof Error ? err : new Error('Could not read that folder.'));
    } finally {
      setPacking(false);
    }
  }

  function handleZip(files: FileList | null) {
    const f = files?.[0] ?? null;
    setPackError(null);
    setPickedZip(f);
    setZipSummary(f ? `${f.name} (${formatBytes(f.size)})` : '');
    if (f) playHardwareTick('tick');
  }

  function handleZipDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragging(false);
    handleZip(e.dataTransfer.files);
  }

  const activeFile = mode === 'folder' ? folderZip : mode === 'zip' ? pickedZip : null;
  const canSubmit =
    !isPending &&
    !packing &&
    canSubmitExtra &&
    (mode === 'github' ? repoUrl.trim().length > 0 : activeFile !== null);

  return (
    <form
      className="hw-panel p-5 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === 'github' && onUploadGithub) {
          onUploadGithub(repoUrl.trim(), ref.trim() || undefined);
        } else if (activeFile) {
          onUploadFile(activeFile);
        }
      }}
    >
      <SegmentedGroove<IntakeMode>
        value={mode}
        onChange={(next) => {
          setMode(next);
          setPackError(null);
        }}
        layoutGroupId={`${pfx}upload-mode`}
        ariaLabel="How to send your project"
        className={`grid w-full p-1 ${onUploadGithub ? 'grid-cols-3' : 'grid-cols-2'}`}
        buttonClassName="w-full py-1.5"
        options={[
          {
            id: 'folder',
            label: 'Project folder',
            mobileLabel: 'Folder',
            icon: <FolderUp className="h-3.5 w-3.5 shrink-0" />,
          },
          {
            id: 'zip',
            label: 'ZIP file',
            icon: <FileArchive className="h-3.5 w-3.5 shrink-0" />,
          },
          ...(onUploadGithub
            ? [
                {
                  id: 'github' as const,
                  label: 'GitHub repo',
                  mobileLabel: 'GitHub',
                  icon: <GitBranch className="h-3.5 w-3.5 shrink-0" />,
                },
              ]
            : []),
        ]}
      />

      <AnimatePresence mode="wait" initial={false}>
      {mode === 'folder' && (
        <m.div
          key="folder"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.13, ease: 'easeOut' }}
          className="space-y-1.5"
        >
          <div className="flex items-center justify-between">
            <span className="block font-mono text-[11px] font-medium text-[var(--ink-2)]">CHOOSE PROJECT DIRECTORY</span>
            {folderZip && (
              <button
                type="button"
                onClick={() => {
                  setFolderZip(null);
                  setFolderSummary('');
                }}
                className="font-mono text-[10px] font-semibold text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                CLEAR
              </button>
            )}
          </div>
          <label
            htmlFor={folderId}
            className={`flex cursor-pointer flex-col gap-2 rounded-[4px] border border-dashed p-4 transition ${
              folderSummary ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)]' : 'border-[var(--seam-strong)] bg-[var(--chassis)] hover:bg-[var(--chassis-raised)]'
            }`}
          >
            <input
              id={folderId}
              type="file"
              className="sr-only"
              multiple
              {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
              onChange={(e) => {
                void handleFolder(e.target.files);
                e.currentTarget.value = '';
              }}
              aria-describedby={folderHelpId}
            />
            <span className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                {folderSummary ? 'Folder packed for inspection' : 'Select local folder'}
              </span>
              <span className="hw-key inline-flex items-center gap-1.5 px-2 py-0.5 font-mono text-[11px] shrink-0">
                {packing && <OpticalLed tone="orange" size="xs" pulse />}
                <span>{packing ? 'PACKING…' : folderSummary ? 'READY' : 'BROWSE'}</span>
              </span>
            </span>
            <span id={folderHelpId} className={`text-xs ${folderSummary ? 'font-mono font-medium text-[var(--signal-mint-ink)]' : 'text-[var(--ink-muted)]'}`}>
              {folderSummary || 'Skips node_modules, .git, and .env files in your browser before anything is uploaded.'}
            </span>
          </label>
        </m.div>
      )}

      {mode === 'zip' && (
        <m.div
          key="zip"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.13, ease: 'easeOut' }}
          className="space-y-1.5"
        >
          <div className="flex items-center justify-between">
            <span className="block font-mono text-[11px] font-medium text-[var(--ink-2)]">CHOOSE PROJECT ZIP</span>
            {pickedZip && (
              <button
                type="button"
                onClick={() => {
                  setPickedZip(null);
                  setZipSummary('');
                }}
                className="font-mono text-[10px] font-semibold text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                CLEAR
              </button>
            )}
          </div>
          <label
            htmlFor={zipId}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleZipDrop}
            className={`flex cursor-pointer flex-col gap-2 rounded-[4px] border border-dashed p-4 transition ${
              dragging || zipSummary ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)]' : 'border-[var(--seam-strong)] bg-[var(--chassis)] hover:bg-[var(--chassis-raised)]'
            }`}
          >
            <input
              id={zipId}
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              onChange={(e) => {
                handleZip(e.target.files);
                e.currentTarget.value = '';
              }}
              aria-describedby={zipHelpId}
            />
            <span className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                {zipSummary ? 'Archive cartridge loaded' : 'Drop .zip archive or click to browse'}
              </span>
              <span className="hw-key px-2 py-0.5 font-mono text-[11px] shrink-0">
                {zipSummary ? 'READY' : 'SELECT .ZIP'}
              </span>
            </span>
            <span id={zipHelpId} className={`text-xs ${zipSummary ? 'font-mono font-medium text-[var(--signal-mint-ink)]' : 'text-[var(--ink-muted)]'}`}>
              {zipSummary || 'Leave out node_modules if you can. Your files are read in memory and never stored.'}
            </span>
          </label>
        </m.div>
      )}

      {mode === 'github' && onUploadGithub && (
        <m.div
          key="github"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.13, ease: 'easeOut' }}
          className="space-y-3"
        >
          <div className="space-y-1">
            <label htmlFor={ghUrlId} className="block font-mono text-[11px] font-medium text-[var(--ink-2)]">PUBLIC GITHUB URL</label>
            <input
              id={ghUrlId}
              type="url"
              className="hw-input w-full px-3 py-2 font-mono text-xs"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/owner/repo"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={ghRefId} className="block font-mono text-[11px] font-medium text-[var(--ink-2)]">BRANCH OR TAG (OPTIONAL)</label>
            <input
              id={ghRefId}
              type="text"
              className="hw-input w-full px-3 py-2 font-mono text-xs"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              placeholder="main"
            />
          </div>
        </m.div>
      )}
      </AnimatePresence>

      {(packError || error) && <ErrorBox error={(packError ?? error)!} />}
      {!canSubmitExtra && disabledReason && (
        <p className="font-mono text-[11px] text-[var(--signal-amber-ink)]">{disabledReason}</p>
      )}

      <button
        type="submit"
        disabled={!canSubmit}
        aria-busy={isPending || packing}
        className="hw-key-primary inline-flex h-10 w-full items-center justify-center gap-2 px-4 text-sm font-semibold"
      >
        {(packing || isPending) && <MatrixLedSpinner size="sm" tone="cobalt" decorative />}
        <span>{packing ? 'Preparing folder…' : isPending ? 'Checking snapshot…' : buttonLabel}</span>
      </button>
    </form>
  );
}
