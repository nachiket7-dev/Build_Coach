import * as Dialog from '@radix-ui/react-dialog';
import type { CodeChunkDTO, NeuralHandlerSignalDTO, SemanticFindingDTO } from '@coach/shared';
import { AnimatePresence, m } from 'motion/react';
import { Check, Copy, Cpu, FileCode2, ShieldAlert, Sparkles, X } from 'lucide-react';
import { Highlight, themes } from 'prism-react-renderer';
import { useEffect, useRef, useState } from 'react';
import { ConfidenceVuMeter, MechanicalDecode, MechanicalShutter, OpticalLed, useCopyFeedback } from './hardware-ui';
import { playHardwareTick } from './sound';

export const IMPL_QUALITY_LABEL: Record<NeuralHandlerSignalDTO['implQuality'], string> = {
  real_implementation: 'Real logic',
  partial_logic: 'Partial logic',
  stub_or_mock: 'Stub / mock',
};

export const AUTH_STRENGTH_LABEL: Record<NeuralHandlerSignalDTO['authStrength'], string> = {
  verified_token_or_session: 'Verified auth',
  noop_or_weak: 'Weak guard',
  no_auth: 'No auth guard',
};

export const CRUD_INTENT_LABEL: Record<NeuralHandlerSignalDTO['crudIntent'], string> = {
  create: 'Create',
  list: 'List',
  read_one: 'Read one',
  update: 'Update',
  delete: 'Delete',
};

export const VERDICT_LABEL: Record<SemanticFindingDTO['verdict'], string> = {
  implemented: 'Logic present',
  stub_or_mock: 'Looks like stub',
  logic_gap: 'Needs a look',
};

function guessLanguage(file?: string): string {
  if (!file) return 'typescript';
  if (file.endsWith('.sql')) return 'sql';
  if (file.endsWith('.json') || file.endsWith('.prisma')) return 'json';
  if (file.endsWith('.py')) return 'python';
  if (file.endsWith('.tsx')) return 'tsx';
  if (file.endsWith('.jsx')) return 'jsx';
  if (file.endsWith('.yml') || file.endsWith('.yaml')) return 'yaml';
  if (file.endsWith('.sh') || file.endsWith('.bash')) return 'bash';
  return 'typescript';
}

export function CodeViewer({
  code,
  language,
  file,
  startLine = 1,
  highlightLine,
  scanningKey,
  maxHeight = '24rem',
}: {
  code: string;
  language?: string | undefined;
  file?: string | undefined;
  startLine?: number | undefined;
  highlightLine?: number | undefined;
  scanningKey?: number | undefined;
  maxHeight?: string | undefined;
}) {
  const { copied, copy } = useCopyFeedback('Code copied to clipboard');
  const lang = language ?? guessLanguage(file);
  const highlightRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (highlightLine === undefined || !highlightRef.current) return;
    const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    highlightRef.current.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  }, [highlightLine, code]);

  return (
    <div className="hw-lcd overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--lcd-border)] bg-[var(--lcd-well)] px-3 py-2 text-xs">
        <div className="flex items-center gap-2 font-mono text-[var(--lcd-ink)] truncate">
          <OpticalLed tone={scanningKey ? 'orange' : 'mint'} size="xs" pulse={Boolean(scanningKey)} />
          <FileCode2 className="h-3.5 w-3.5 text-[var(--lcd-muted)] shrink-0" />
          <span className="truncate">{file ?? lang}</span>
          {startLine > 1 && <span className="text-[var(--lcd-muted)]">L{startLine}+</span>}
        </div>
        <button
          type="button"
          onClick={() => void copy(code)}
          className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--lcd-border)] bg-[var(--lcd-active)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--lcd-ink)] hover:brightness-110 transition"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--lcd-mint)]" /> : <Copy className="h-3 w-3 text-[var(--lcd-muted)]" />}
          <span>{copied ? 'COPIED' : 'COPY'}</span>
        </button>
      </div>
      <div className="relative overflow-auto p-3 text-xs leading-relaxed font-mono" style={{ maxHeight }}>
        {scanningKey !== undefined && scanningKey > 0 && (
          <div
            key={scanningKey}
            aria-hidden="true"
            className="hw-scan-beam pointer-events-none absolute inset-x-0 top-0 z-10 h-10 border-t-2 border-[var(--signal-orange)] bg-gradient-to-b from-[oklch(63%_0.21_36_/_0.22)] to-transparent"
          />
        )}
        <Highlight theme={themes.vsDark} code={code.trimEnd()} language={lang}>
          {({ tokens, getLineProps, getTokenProps }) => (
            <pre className="m-0 bg-transparent p-0 font-mono text-xs">
              {tokens.map((line, i) => {
                const lineNum = startLine + i;
                const isTarget = highlightLine !== undefined && lineNum === highlightLine;
                return (
                  <div
                    key={i}
                    ref={isTarget ? highlightRef : undefined}
                    {...getLineProps({ line })}
                    className={`flex gap-3 px-1.5 ${
                      isTarget
                        ? 'border-l-2 border-[var(--signal-orange)] bg-[oklch(61%_0.21_36_/_0.18)]'
                        : ''
                    }`}
                  >
                    <span className="w-8 shrink-0 select-none text-right text-[var(--lcd-muted)] opacity-60 tabular-nums">{lineNum}</span>
                    <span className="min-w-0 flex-1 whitespace-pre">
                      {line.map((token, key) => (
                        <span key={key} {...getTokenProps({ token })} />
                      ))}
                    </span>
                  </div>
                );
              })}
            </pre>
          )}
        </Highlight>
      </div>
    </div>
  );
}

export interface InspectorTarget {
  title: string;
  file: string;
  line?: number | undefined;
  chunk?: CodeChunkDTO | undefined;
  neural?: NeuralHandlerSignalDTO | undefined;
  finding?: SemanticFindingDTO | undefined;
}

export function CodeInspectorDrawer({
  target,
  onClose,
}: {
  target: InspectorTarget | null;
  onClose: () => void;
}) {
  const [cachedTarget, setCachedTarget] = useState<InspectorTarget | null>(target);

  useEffect(() => {
    if (target !== null) setCachedTarget(target);
  }, [target]);

  const active = target ?? cachedTarget;
  const open = target !== null;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          playHardwareTick('tick');
          onClose();
        }
      }}
    >
      <AnimatePresence onExitComplete={() => setCachedTarget(null)}>
        {open && active && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                className={`fixed inset-0 z-50 bg-[var(--scrim)] ${open ? '' : 'pointer-events-none'}`}
              />
            </Dialog.Overlay>
            <Dialog.Content asChild forceMount>
              <m.div
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                transition={{ type: 'spring', stiffness: 420, damping: 38 }}
                style={{ boxShadow: 'var(--drawer-shadow)' }}
                className={`fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-2xl flex-col border-l-2 border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink)] focus:outline-none ${open ? '' : 'pointer-events-none'}`}
              >
                <div className="flex items-start justify-between gap-4 border-b border-[var(--seam)] bg-[var(--chassis-raised)] px-6 py-4">
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] uppercase text-[var(--ink-muted)]">Logic Probe Tray</div>
                    <Dialog.Title className="mt-0.5 text-lg font-semibold text-[var(--ink)] truncate">{active.title}</Dialog.Title>
                    <Dialog.Description className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--ink-2)] break-all">
                      <span>{active.file}{active.line ? `:${active.line}` : ''}</span>
                      {active.chunk && (
                        <span className="rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-1.5 py-0.5 text-[11px] text-[var(--ink)]">
                          {active.chunk.kind} · {active.chunk.symbolName}
                        </span>
                      )}
                    </Dialog.Description>
                  </div>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close inspector"
                      className="hw-key inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>CLOSE</span>
                    </button>
                  </Dialog.Close>
                </div>

                <div className="flex-1 space-y-5 overflow-y-auto p-6">
                  {active.neural && (
                    <MechanicalShutter direction="horizontal" duration={0.22}>
                    <div className="hw-panel p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-mono text-xs font-medium text-[var(--ink)]">
                          <OpticalLed tone="cobalt" size="sm" />
                          <Cpu className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                          AST Neural Classifier ({active.neural.backend === 'onnx' ? 'ONNX 10.8M' : 'Heuristic'})
                        </span>
                        <span className="rounded-[3px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-2 py-0.5 font-mono text-xs font-medium text-[var(--ink)] tabular-nums">
                          <MechanicalDecode text={`${Math.round(active.neural.confidence * 100)}% CONF`} triggerKey={active.title} />
                        </span>
                      </div>
                      <ConfidenceVuMeter
                        value={Math.round(active.neural.confidence * 100)}
                        label="CALIBRATED HANDLER CERTAINTY"
                        tone="cobalt"
                        segments={20}
                      />
                      <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
                        <div className="hw-bay p-2.5 min-w-0">
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">QUALITY</div>
                          <div className="mt-1 font-mono font-semibold text-[var(--ink)] break-words">
                            {IMPL_QUALITY_LABEL[active.neural.implQuality]}
                          </div>
                        </div>
                        <div className="hw-bay p-2.5 min-w-0">
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">AUTH GUARD</div>
                          <div className="mt-1 font-mono font-semibold text-[var(--ink)] break-words">
                            {AUTH_STRENGTH_LABEL[active.neural.authStrength]}
                          </div>
                        </div>
                        <div className="hw-bay p-2.5 min-w-0">
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">INTENT</div>
                          <div className="mt-1 font-mono font-semibold text-[var(--ink)] break-words">
                            {CRUD_INTENT_LABEL[active.neural.crudIntent]}
                          </div>
                        </div>
                      </div>
                    </div>
                    </MechanicalShutter>
                  )}

                  {active.finding && (
                    <div className="hw-panel p-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-[var(--ink)]">
                          <Sparkles className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                          Semantic Judgment ({active.finding.source.toUpperCase()})
                        </span>
                        <span className="rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--ink)]">
                          {VERDICT_LABEL[active.finding.verdict]}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--ink-2)] leading-relaxed">{active.finding.plainExplanation}</p>
                      {active.finding.fixHint && (
                        <p className="rounded-[4px] border border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-3 py-2 text-xs text-[var(--ink)]">
                          {active.finding.fixHint}
                        </p>
                      )}
                      {active.finding.securityFlags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {active.finding.securityFlags.map((flag) => (
                            <span key={flag} className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-2 py-0.5 font-mono text-xs text-[var(--ink)]">
                              <ShieldAlert className="h-3 w-3 text-[var(--signal-crimson)]" />
                              {flag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {active.chunk ? (
                    <div className="space-y-3">
                      {active.chunk.astSummary && (
                        <div className="hw-groove p-2.5 space-y-1.5">
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">AST CALL &amp; TOKEN TAPE</div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            {active.chunk.astSummary.split(',').map((call) => call.trim()).filter(Boolean).map((call, idx) => (
                              <m.code
                                key={call}
                                initial={{ opacity: 0, y: 4 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.14, delay: Math.min(0.24, idx * 0.025) }}
                                className="rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink)]"
                              >
                                {call}
                              </m.code>
                            ))}
                          </div>
                        </div>
                      )}
                      <CodeViewer
                        code={active.chunk.code}
                        file={active.chunk.file}
                        startLine={active.chunk.startLine}
                        highlightLine={active.line}
                        maxHeight="30rem"
                      />
                    </div>
                  ) : (
                    <div className="hw-bay p-4 text-sm text-[var(--ink-2)]">
                      Exact source snippet sits outside the top 40 extracted AST chunks stored for this snapshot. Inspect <code className="font-mono text-[var(--ink)]">{active.file}</code> locally around line {active.line ?? 1}.
                    </div>
                  )}
                </div>
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
