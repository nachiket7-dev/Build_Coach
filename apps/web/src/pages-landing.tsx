import * as Tabs from '@radix-ui/react-tabs';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowRight, CheckCircle2, Code2, Cpu, GitBranch, Layers, Play, RotateCw, ShieldAlert, Terminal, Workflow,
} from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from './api';
import { CodeViewer } from './code-viewer';
import { ErrorBox, useDocumentTitle } from './components';
import {
  ConfidenceVuMeter, MachinedPlate, MatrixLedSpinner, MechanicalDecode, MechanicalShutter, OpticalLed, RollingNumber,
  SignalOscilloscope,
} from './hardware-ui';
import { remember } from './recent';
import { playHardwareTick } from './sound';
import { BLUEPRINT_TEMPLATES } from './templates';

const DEMO_HANDLER_CODE = `router.post('/api/orders', async (req, res) => {
  // Missing JWT auth middleware & stock validation
  const { items } = req.body;
  const order = await db.query(
    'INSERT INTO orders (total_cents) VALUES ($1) RETURNING *',
    [calculateTotal(items)],
  );
  res.status(201).json(order.rows[0]);
});`;

const DEMO_BLUEPRINT_SNIPPET = `{
  "appName": "Corner Shop",
  "stack": { "framework": "express", "db": "postgres", "auth": "jwt" },
  "schema": [
    { "table": "orders", "columns": ["id", "user_id", "total_cents", "created_at"] }
  ],
  "endpoints": [
    { "method": "POST", "path": "/api/orders", "auth": true }
  ]
}`;

const DEMO_PROMPT_SNIPPET = `Role: Careful full-stack developer working in an existing Express + PostgreSQL repo.

Fix only these 2 gaps in src/routes/orders.ts:
1. Add requireAuth middleware to POST /api/orders (401 when JWT missing).
2. Persist user_id alongside total_cents using req.user.id.

Context injected from AST:
- src/middleware/auth.ts (requireAuth, line 12)`;

export function LandingPage() {
  useDocumentTitle('Blueprint Verification Instrument');
  const navigate = useNavigate();
  const reducedMotion = useReducedMotion();
  const [analyzerTab, setAnalyzerTab] = useState<'spec' | 'verdict' | 'prompt'>('verdict');
  const [scanCycle, setScanCycle] = useState(1);
  const [scanActive, setScanActive] = useState(true);
  const [onnxConfidence, setOnnxConfidence] = useState(0);
  const [pipelineCh, setPipelineCh] = useState<1 | 2 | 3>(2);

  useEffect(() => {
    setOnnxConfidence(0);
    setScanActive(true);
    const id = window.setTimeout(() => setOnnxConfidence(93), 180);
    const endId = window.setTimeout(() => setScanActive(false), 1850);
    return () => {
      window.clearTimeout(id);
      window.clearTimeout(endId);
    };
  }, [scanCycle, analyzerTab]);

  const demoRun = useMutation({
    mutationFn: (variant: 'shop-partial' | 'shop-complete') => api.demo(variant),
    onSuccess: ({ project, attempt }) => {
      playHardwareTick('chime');
      remember(project);
      navigate(`/p/${project.id}/attempts/${attempt.id}`);
    },
  });

  function replayScan() {
    playHardwareTick('tick');
    setAnalyzerTab('verdict');
    setPipelineCh(2);
    setScanCycle((c) => c + 1);
  }

  return (
    <div className="space-y-16 pb-10">
      {/* Counter-Posture Hardware Workbench Hero */}
      <section className="grid gap-8 lg:grid-cols-12 lg:items-start pt-2">
        <m.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: 'easeOut' }}
          className="min-w-0 space-y-6 lg:col-span-6"
        >
          <div className="hw-groove inline-flex items-center gap-2 px-3 py-1 font-mono text-[11px] font-medium text-[var(--ink-2)]">
            <OpticalLed tone="orange" size="sm" pulse />
            <span>UNIT 01 · NEURO-SYMBOLIC AST VERIFIER</span>
          </div>

          <h1 className="text-4xl font-bold tracking-tight text-[var(--ink)] sm:text-5xl leading-[1.04]">
            Lock your AI coding agent to the blueprint.
          </h1>

          <p className="max-w-xl text-base text-[var(--ink-2)] leading-relaxed">
            Works with any Node, Express, Fastify, or Next.js repo—start from the plain-text idea compiler, OpenAPI/SQL import, or optional BuildX blueprints, then inspect real AST schemas and ONNX 10.8M handler verdicts before shipping.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              to="/new"
              onClick={() => playHardwareTick('tick')}
              className="hw-key-primary inline-flex h-10 items-center gap-2 px-4 text-sm font-semibold"
            >
              <Layers className="h-4 w-4" />
              <span>Open Studio</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <button
              type="button"
              onClick={() => {
                playHardwareTick('tick');
                demoRun.mutate('shop-partial');
              }}
              disabled={demoRun.isPending}
              className="hw-key inline-flex h-10 items-center gap-2 px-4 text-sm font-semibold"
            >
              {demoRun.isPending ? (
                <MatrixLedSpinner size="sm" tone="orange" decorative />
              ) : (
                <Play className="h-4 w-4 text-[var(--signal-orange)]" />
              )}
              <span>{demoRun.isPending ? 'Loading cartridge…' : 'Run Live Demo Audit'}</span>
            </button>
            <Link
              to="/grade"
              onClick={() => playHardwareTick('tick')}
              className="hw-key inline-flex h-10 items-center px-3.5 font-mono text-xs font-medium text-[var(--ink-2)]"
            >
              Quick check
            </Link>
          </div>

          {demoRun.isError && <ErrorBox error={demoRun.error} />}

          {/* Bounded LCD Spec Readout Strip */}
          <div className="grid grid-cols-3 gap-2.5 pt-2">
            <div className="hw-lcd hw-lcd-grid p-3">
              <div className="font-mono text-lg font-bold text-[var(--lcd-ink)] tabular-nums">
                <RollingNumber value={10.8} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} suffix="M" />
              </div>
              <div className="font-mono text-[10px] text-[var(--lcd-muted)]">ONNX AST JUDGE</div>
            </div>
            <div className="hw-lcd hw-lcd-grid p-3">
              <div className="font-mono text-lg font-bold text-[var(--lcd-mint)] tabular-nums">
                <RollingNumber value={4} suffix=" ORMs" />
              </div>
              <div className="font-mono text-[10px] text-[var(--lcd-muted)]">SQL · PRISMA · DRIZZLE</div>
            </div>
            <div className="hw-lcd hw-lcd-grid p-3">
              <div className="font-mono text-lg font-bold text-[var(--lcd-orange)] tabular-nums">0 EXEC</div>
              <div className="font-mono text-[10px] text-[var(--lcd-muted)]">STATIC MEMORY SCAN</div>
            </div>
          </div>

          <SignalOscilloscope
            activeChannel={pipelineCh}
            scanning={scanActive && analyzerTab === 'verdict'}
            height={46}
            label="LIVE VERIFIER BUS // AST + ONNX WAVEFORM"
          />
        </m.div>

        {/* 3-Mode Field Analyzer Unit */}
        <m.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.26, delay: 0.06, ease: 'easeOut' }}
          className="min-w-0 lg:col-span-6"
        >
          <MachinedPlate tiltDeg={2.2} className="hw-panel overflow-hidden">
            <Tabs.Root
              value={analyzerTab}
              onValueChange={(v) => {
                playHardwareTick('tick');
                const next = v === 'spec' || v === 'prompt' ? v : 'verdict';
                setAnalyzerTab(next);
                setPipelineCh(next === 'spec' ? 1 : next === 'verdict' ? 2 : 3);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--seam)] bg-[var(--chassis)] px-4 py-2.5">
                <Tabs.List className="hw-groove flex items-center gap-1 p-1 text-xs">
                  {([
                    { id: 'spec', label: '1. SPEC' },
                    { id: 'verdict', label: '2. AST + ONNX' },
                    { id: 'prompt', label: '3. REPAIR' },
                  ] as const).map((tab) => {
                    const active = analyzerTab === tab.id;
                    return (
                      <Tabs.Trigger
                        key={tab.id}
                        value={tab.id}
                        className={`relative rounded-[3px] px-2.5 py-1 font-mono text-[11px] font-medium transition-colors cursor-pointer ${
                          active ? 'text-[var(--ink)] font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {active && (
                          <m.span
                            layoutId="landing-analyzer-pill"
                            transition={{ type: 'spring', stiffness: 680, damping: 42 }}
                            className="hw-key pointer-events-none absolute inset-0"
                          />
                        )}
                        <span className="relative z-10">{tab.label}</span>
                      </Tabs.Trigger>
                    );
                  })}
                </Tabs.List>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={replayScan}
                    aria-label="Replay live AST scan"
                    className="hw-key inline-flex h-7 items-center gap-1 px-2 font-mono text-[10px] font-semibold text-[var(--ink-2)]"
                  >
                    <RotateCw className="h-3 w-3 text-[var(--signal-orange)]" />
                    <span>SCAN</span>
                  </button>
                  <span className="hidden sm:inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--ink-muted)]">
                    <OpticalLed tone="mint" size="xs" />
                    CORNER SHOP
                  </span>
                </div>
              </div>

              <Tabs.Content value="spec" className="p-4 bg-[var(--chassis-raised)] focus:outline-none">
                <MechanicalShutter key="tab-spec" direction="horizontal" duration={0.2}>
                  <CodeViewer code={DEMO_BLUEPRINT_SNIPPET} file="shop.blueprint.json" language="json" maxHeight="20rem" />
                </MechanicalShutter>
              </Tabs.Content>

              <Tabs.Content value="verdict" className="p-4 bg-[var(--chassis-raised)] focus:outline-none">
                <MechanicalShutter key={`tab-verdict-${scanCycle}`} direction="horizontal" duration={0.22} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-3 py-2 text-xs">
                    <span className="flex items-center gap-2 font-medium text-[var(--ink)]">
                      <ShieldAlert className="h-4 w-4 text-[var(--signal-amber)] shrink-0" />
                      POST /api/orders missing auth guard &amp; user_id write
                    </span>
                    <span className="rounded-[3px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)] tabular-nums">
                      ONNX <MechanicalDecode text={`${onnxConfidence}%`} triggerKey={`${scanCycle}-${onnxConfidence}`} />
                    </span>
                  </div>
                  <CodeViewer
                    code={DEMO_HANDLER_CODE}
                    file="src/routes/orders.ts"
                    startLine={12}
                    highlightLine={13}
                    scanningKey={scanCycle}
                    maxHeight="14rem"
                  />
                  <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
                    <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                      {[
                        { label: '<DbCreate>', cls: 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]' },
                        { label: 'no_auth', cls: 'border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] text-[var(--ink)]' },
                        { label: 'intent: create', cls: 'border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink-2)]' },
                      ].map((tok, i) => (
                        <m.span
                          key={tok.label}
                          initial={reducedMotion ? false : { opacity: 0, clipPath: 'inset(0% 100% 0% 0%)' }}
                          animate={{ opacity: 1, clipPath: 'inset(0% 0% 0% 0%)' }}
                          transition={reducedMotion ? { duration: 0 } : { duration: 0.18, delay: 0.14 + i * 0.08 }}
                          className={`rounded-[3px] border px-2 py-0.5 ${tok.cls}`}
                        >
                          {tok.label}
                        </m.span>
                      ))}
                    </div>
                    <ConfidenceVuMeter value={onnxConfidence} tone="cobalt" segments={10} className="w-full sm:w-40" />
                  </div>
                </MechanicalShutter>
              </Tabs.Content>

              <Tabs.Content value="prompt" className="p-4 bg-[var(--chassis-raised)] focus:outline-none">
                <MechanicalShutter key="tab-prompt" direction="horizontal" duration={0.2}>
                  <CodeViewer code={DEMO_PROMPT_SNIPPET} file="follow-up-prompt.txt" language="markdown" maxHeight="20rem" />
                </MechanicalShutter>
              </Tabs.Content>
            </Tabs.Root>
          </MachinedPlate>
        </m.div>
      </section>

      {/* 3-Channel Hardware Subsystem Strip (Interactive Signal Bus Rack) */}
      <section className="space-y-5 border-t border-[var(--seam)] pt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-2xl font-bold text-[var(--ink)]">Three-stage verification pipeline</h2>
          <span className="font-mono text-xs text-[var(--ink-muted)]">CLICK OR HOVER CHANNEL TO PROBE LIVE SIGNAL</span>
        </div>

        <div className="hw-panel grid divide-y divide-[var(--seam)] md:grid-cols-3 md:divide-x md:divide-y-0 overflow-hidden">
          {([
            {
              ch: 1 as const,
              code: 'CH-01 // AST PARSER',
              title: 'Multi-Stack Static Engine',
              desc: 'Extracts Express, Fastify, and Next.js routes plus SQL, Prisma, Drizzle, and Mongoose schemas—resolving mounted routers and TypeScript path aliases.',
              metric: 'ROUTES · SCHEMAS · MOUNTS',
              tone: 'cobalt' as const,
              icon: <Code2 className="h-4 w-4 text-[var(--signal-cobalt)]" />,
              tab: 'spec' as const,
            },
            {
              ch: 2 as const,
              code: 'CH-02 // NEURAL JUDGE',
              title: 'ONNX 10.76M Handler Verifier',
              desc: 'Linearizes matched route handlers into structural AST tokens to separate genuine DB queries and JWT verification from empty stubs or mock returns.',
              metric: 'INT8 ONNX · 99.9% HOLD-OUT',
              tone: 'mint' as const,
              icon: <Cpu className="h-4 w-4 text-[var(--signal-mint)]" />,
              tab: 'verdict' as const,
            },
            {
              ch: 3 as const,
              code: 'CH-03 // CIRCUIT & BANDIT',
              title: 'DAG Planner & Prompt Bandit',
              desc: 'Orders tasks into a live circuit dependency graph and selects targeted, split-hint, or explain-first recovery prompts via Thompson Sampling.',
              metric: 'THOMPSON BETA ARMS · DPO',
              tone: 'orange' as const,
              icon: <Workflow className="h-4 w-4 text-[var(--signal-orange)]" />,
              tab: 'prompt' as const,
            },
          ]).map((stage) => {
            const active = pipelineCh === stage.ch;
            return (
              <button
                key={stage.ch}
                type="button"
                onMouseEnter={() => setPipelineCh(stage.ch)}
                onClick={() => {
                  playHardwareTick('tick');
                  setPipelineCh(stage.ch);
                  setAnalyzerTab(stage.tab);
                }}
                className={`relative cursor-pointer p-5 space-y-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--signal-cobalt)] ${
                  active ? 'bg-[var(--chassis-hover)]' : 'hover:bg-[var(--chassis-raised)]'
                }`}
              >
                {active && (
                  <m.span
                    layoutId="landing-pipeline-focus"
                    transition={{ type: 'spring', stiffness: 520, damping: 36 }}
                    className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-[var(--signal-orange)]"
                  />
                )}
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold text-[var(--ink-muted)]">
                    <OpticalLed tone={active ? stage.tone : 'neutral'} pulse={active} size="xs" />
                    <span>{stage.code}</span>
                  </span>
                  {stage.icon}
                </div>
                <h3 className="text-base font-bold text-[var(--ink)]">{stage.title}</h3>
                <p className="text-sm text-[var(--ink-2)] leading-relaxed">{stage.desc}</p>
                <div className="pt-1 flex items-center justify-between font-mono text-[10px] text-[var(--ink-muted)]">
                  <span>{stage.metric}</span>
                  {active && <span className="font-semibold text-[var(--signal-orange)]">PROBING</span>}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Snap-In Sample Test Cartridges */}
      <section className="hw-bay p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-xl font-bold text-[var(--ink)]">Snap-in test cartridges</h2>
            <p className="mt-1 text-sm text-[var(--ink-2)]">Load a bundled ZIP repository snapshot immediately and inspect live AST + ONNX audit results.</p>
          </div>
          <span className="font-mono text-[11px] text-[var(--ink-muted)]">FIXTURES // READY</span>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <MachinedPlate tiltDeg={3.6} className="hw-panel p-5 flex flex-col justify-between gap-4 border-l-4 border-l-[var(--signal-amber)]">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-[var(--ink)]">shop-partial.zip</span>
                <span className="rounded-[3px] border border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                  25/30 · 82%
                </span>
              </div>
              <h3 className="text-base font-bold text-[var(--ink)]">Partial Build (Planted Gaps &amp; Mismatches)</h3>
              <p className="text-xs text-[var(--ink-2)] leading-relaxed">
                Missing <code className="font-mono text-[var(--ink)]">user_id</code> column, mismatched <code className="font-mono text-[var(--ink)]">total_cents</code> column type, missing POST handler, and unguarded DELETE route.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                playHardwareTick('tick');
                demoRun.mutate('shop-partial');
              }}
              disabled={demoRun.isPending}
              className="hw-key relative z-20 inline-flex h-9 items-center justify-center gap-2 px-3 font-mono text-xs font-semibold"
            >
              {demoRun.isPending ? (
                <MatrixLedSpinner size="sm" tone="orange" decorative />
              ) : (
                <Play className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
              )}
              <span>{demoRun.isPending ? 'Loading cartridge…' : 'Inspect Partial Audit Live'}</span>
            </button>
          </MachinedPlate>

          <MachinedPlate tiltDeg={3.6} className="hw-panel p-5 flex flex-col justify-between gap-4 border-l-4 border-l-[var(--signal-mint)]">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-[var(--ink)]">shop-complete.zip</span>
                <span className="rounded-[3px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                  30/30 · 100%
                </span>
              </div>
              <h3 className="text-base font-bold text-[var(--ink)]">Complete Build (Full Passing Telemetry)</h3>
              <p className="text-xs text-[var(--ink-2)] leading-relaxed">
                Every SQL schema table, JWT auth guard, and Express endpoint verified—ready for generated Vitest smoke tests and CI watch mode.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                playHardwareTick('tick');
                demoRun.mutate('shop-complete');
              }}
              disabled={demoRun.isPending}
              className="hw-key relative z-20 inline-flex h-9 items-center justify-center gap-2 px-3 font-mono text-xs font-semibold"
            >
              {demoRun.isPending ? (
                <MatrixLedSpinner size="sm" tone="mint" decorative />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--signal-mint)]" />
              )}
              <span>{demoRun.isPending ? 'Loading cartridge…' : 'Inspect 100% Audit Live'}</span>
            </button>
          </MachinedPlate>
        </div>
      </section>

      {/* Starter Blueprint Modules */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-[var(--ink)]">Starter blueprint specs</h2>
            <p className="mt-1 text-sm text-[var(--ink-2)]">Open any multi-stack blueprint in the Patchbay Studio, compile plain-text ideas, or import OpenAPI, SQL, Prisma, or optional BuildX blueprints.</p>
          </div>
          <Link to="/new" className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-medium">
            <span>Custom blueprint</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {BLUEPRINT_TEMPLATES.map((tpl, i) => (
            <MachinedPlate key={tpl.id} tiltDeg={3.5} className="hw-panel p-5 flex flex-col justify-between gap-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between font-mono text-[11px] text-[var(--ink-muted)]">
                  <span>SPEC-0{i + 1}</span>
                  <span className="text-[var(--signal-cobalt)] font-medium">{tpl.stackLabel}</span>
                </div>
                <h3 className="text-base font-bold text-[var(--ink)]">{tpl.name}</h3>
                <p className="text-xs text-[var(--ink-2)] leading-relaxed">{tpl.tagline}</p>
              </div>
              <div className="space-y-3 border-t border-[var(--seam)] pt-3">
                <div className="flex items-center gap-3 font-mono text-[11px] text-[var(--ink-muted)]">
                  <span>{tpl.tablesCount} tables</span>
                  <span>{tpl.endpointsCount} routes</span>
                  <span>{tpl.screensCount} views</span>
                </div>
                <Link
                  to={`/new?template=${tpl.id}`}
                  onClick={() => playHardwareTick('tick')}
                  className="hw-key relative z-20 inline-flex h-8 w-full items-center justify-center gap-1.5 font-mono text-xs font-semibold"
                >
                  <span>Load in Studio</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </MachinedPlate>
          ))}
        </div>
      </section>

      {/* Serial Bus CLI Strip */}
      <section className="hw-panel grid gap-6 p-6 sm:p-8 lg:grid-cols-12 lg:items-center">
        <div className="min-w-0 space-y-3 lg:col-span-6">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[var(--signal-orange)]">
            <GitBranch className="h-3.5 w-3.5" />
            <span>LOCAL CLI WATCHER</span>
          </div>
          <h2 className="text-xl font-bold text-[var(--ink)]">Re-verify automatically while Cursor or Claude Code edits.</h2>
          <p className="text-sm text-[var(--ink-2)] leading-relaxed">
            Pair any web workspace with the local watcher to push diffs and refresh status LEDs immediately on file save.
          </p>
          <div className="pt-1">
            <Link to="/new" className="hw-key-primary inline-flex h-9 items-center gap-2 px-4 text-xs font-semibold">
              <span>Create a project now</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
        <div className="min-w-0 lg:col-span-6">
          <div className="hw-lcd hw-lcd-grid overflow-hidden font-mono text-xs">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--lcd-border)] bg-[var(--lcd-well)] px-3.5 py-2 text-[var(--lcd-muted)]">
              <span className="inline-flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 text-[var(--signal-mint)]" />
                <span>zsh — repository root</span>
              </span>
              <OpticalLed tone="mint" size="xs" pulse />
            </div>
            <div className="overflow-x-auto p-4 space-y-1.5 text-[var(--lcd-ink)]">
              <m.div
                initial={{ opacity: 0, x: -6 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true, amount: 0.4 }}
                transition={{ duration: 0.18 }}
                className="whitespace-nowrap"
              >
                <span className="text-[var(--signal-orange)]">$</span> npx build-coach watch . --project http://localhost:5173/p/&lt;id&gt;
              </m.div>
              <m.div
                initial={{ opacity: 0, x: -6 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true, amount: 0.4 }}
                transition={{ duration: 0.18, delay: 0.12 }}
                className="whitespace-nowrap text-[var(--lcd-muted)]"
              >
                watching 14 files… detected edit in src/routes/orders.ts
              </m.div>
              <m.div
                initial={{ opacity: 0, x: -6 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true, amount: 0.4 }}
                transition={{ duration: 0.18, delay: 0.24 }}
                className="whitespace-nowrap text-[var(--signal-mint)]"
              >
                ✔ 30 / 30 criteria passing (100%) — all endpoints guarded
              </m.div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
