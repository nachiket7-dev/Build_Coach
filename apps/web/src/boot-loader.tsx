import { m, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MatrixLedSpinner, OpticalLed, SignalOscilloscope } from './hardware-ui';

const BOOT_STORAGE_KEY = 'coach_booted';
const BOOT_STAGES = [
  {
    code: '01',
    label: 'AST',
    pct: 25,
    channel: 1 as const,
    status: '01/04 // PARSING ROUTE AST',
    carrier: 'AST PARSER // ROUTE SCHEMA',
  },
  {
    code: '02',
    label: 'ONNX 10.8M',
    pct: 55,
    channel: 2 as const,
    status: '02/04 // ONNX 10.8M PROBES',
    carrier: 'ONNX 10.8M // HANDLER PROBE',
  },
  {
    code: '03',
    label: 'BANDIT',
    pct: 85,
    channel: 3 as const,
    status: '03/04 // WARMING BANDIT PRIORS',
    carrier: 'LINUCB // REPAIR PRIORS',
  },
  {
    code: '04',
    label: 'READY',
    pct: 100,
    channel: 2 as const,
    status: '04/04 // SIGNAL LOCKED READY',
    carrier: 'SYS.VERIFIER // LOCKED',
  },
] as const;

const BOOT_CALIBRATION_SEGMENTS = 12;

type HandoffPiece = { x: number; y: number; scale: number };
type BrandHandoff = { mark: HandoffPiece; name: HandoffPiece };

function computeHandoff(from: DOMRect, to: DOMRect): HandoffPiece {
  return {
    x: to.left + to.width / 2 - from.left - from.width / 2,
    y: to.top + to.height / 2 - from.top - from.height / 2,
    scale: to.height / from.height,
  };
}

export function hasCoachBooted(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(BOOT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markCoachBooted(): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(BOOT_STORAGE_KEY, '1');
  } catch {
    // Ignore storage restrictions in sandboxed environments.
  }
}

/**
 * Returns true only once per browser session on the main analyzer home (`/`),
 * skipping deep links and incoming BuildX blueprint handoffs.
 */
export function shouldShowCoachBoot(
  pathname: string,
  search = '',
  booted: boolean = hasCoachBooted(),
): boolean {
  if (booted || pathname !== '/') return false;
  const params = new URLSearchParams(search);
  if (params.has('buildxId') || params.has('buildxUrl') || params.get('skipBoot') === '1') {
    return false;
  }
  return true;
}

/**
 * Once-per-session hardware self-test splash mirroring BuildX's brand entrance
 * through Build Coach's Field Instrument aesthetic, handing off cleanly to the header lockup.
 */
export function InstrumentBootPreloader({ onComplete }: { onComplete: () => void }) {
  const reducedMotion = useReducedMotion();
  const [stage, setStage] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [handoff, setHandoff] = useState<BrandHandoff | null>(null);

  const markRef = useRef<HTMLSpanElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const finishedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const complete = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    markCoachBooted();
    onCompleteRef.current();
  }, []);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') complete();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [complete]);

  useEffect(() => {
    if (reducedMotion) {
      setStage(3);
      const t1 = window.setTimeout(() => setLeaving(true), 220);
      const t2 = window.setTimeout(complete, 360);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }

    const s1 = window.setTimeout(() => setStage(1), 620);
    const s2 = window.setTimeout(() => setStage(2), 1260);
    const s3 = window.setTimeout(() => setStage(3), 1900);
    const leaveTimer = window.setTimeout(() => {
      if (markRef.current && nameRef.current) {
        const targetMark = document.querySelector<HTMLElement>('[data-coach-brand="mark"]');
        const targetName = document.querySelector<HTMLElement>('[data-coach-brand="wordmark"]');
        if (targetMark && targetName) {
          const fromM = markRef.current.getBoundingClientRect();
          const fromN = nameRef.current.getBoundingClientRect();
          const toM = targetMark.getBoundingClientRect();
          const toN = targetName.getBoundingClientRect();
          if (fromM.height > 0 && fromN.height > 0 && toM.height > 0 && toN.height > 0) {
            setHandoff({
              mark: computeHandoff(fromM, toM),
              name: computeHandoff(fromN, toN),
            });
          }
        }
      }
      setLeaving(true);
    }, 2550);
    const doneTimer = window.setTimeout(complete, 3020);

    return () => {
      window.clearTimeout(s1);
      window.clearTimeout(s2);
      window.clearTimeout(s3);
      window.clearTimeout(leaveTimer);
      window.clearTimeout(doneTimer);
    };
  }, [reducedMotion, complete]);

  const currentStage = BOOT_STAGES[Math.min(stage, BOOT_STAGES.length - 1)]!;
  const litSegments = Math.round((currentStage.pct / 100) * BOOT_CALIBRATION_SEGMENTS);

  return (
    <m.div
      initial={{ opacity: 1 }}
      animate={{ opacity: leaving ? 0 : 1 }}
      transition={{ duration: reducedMotion ? 0.12 : 0.42, delay: leaving && !reducedMotion ? 0.08 : 0 }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--chassis)] hw-crosshair-grid px-4"
      role="status"
      aria-live="polite"
      aria-label="Calibrating Build Coach instrument"
    >
      <div
        className="hw-panel relative w-full max-w-md p-5 sm:p-6 space-y-4"
        style={{ boxShadow: '0 8px 0 var(--key-edge), var(--palette-shadow)' }}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--seam)] pb-3">
          <div className="flex min-w-0 items-center gap-2 font-mono text-[10px] font-semibold text-[var(--ink-muted)]">
            <OpticalLed tone={stage >= 3 ? 'mint' : 'orange'} pulse={stage < 3} size="sm" />
            <span className="truncate">
              SYS.VERIFIER<span className="hidden sm:inline"> // CALIBRATION</span>
            </span>
            <span className="shrink-0 text-[var(--ink-2)] tabular-nums">{currentStage.pct}%</span>
          </div>
          <button
            type="button"
            onClick={complete}
            className="hw-key inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 px-2.5 font-mono text-[10px] font-semibold text-[var(--ink)]"
          >
            <span>ENTER BENCH</span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 py-1">
          <div className="flex items-center gap-3">
            <m.span
              ref={markRef}
              initial={false}
              animate={
                leaving
                  ? {
                      x: handoff?.mark.x ?? 0,
                      y: handoff?.mark.y ?? -16,
                      scale: handoff?.mark.scale ?? 0.8,
                      opacity: handoff ? 1 : 0,
                    }
                  : { x: 0, y: 0, scale: 1, opacity: 1 }
              }
              transition={{ duration: reducedMotion ? 0.12 : 0.42, ease: [0.22, 1, 0.36, 1] }}
              className="hw-key pointer-events-none inline-flex h-8 w-8 items-center justify-center"
            >
              <OpticalLed tone="orange" size="sm" />
            </m.span>
            <m.span
              ref={nameRef}
              initial={false}
              animate={
                leaving
                  ? {
                      x: handoff?.name.x ?? 0,
                      y: handoff?.name.y ?? -16,
                      scale: handoff?.name.scale ?? 0.85,
                      opacity: handoff ? 1 : 0,
                    }
                  : { x: 0, y: 0, scale: 1, opacity: 1 }
              }
              transition={{ duration: reducedMotion ? 0.12 : 0.42, ease: [0.22, 1, 0.36, 1] }}
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-xl font-bold tracking-tight text-[var(--ink)]"
            >
              Build Coach
            </m.span>
          </div>
          <MatrixLedSpinner size="lg" tone={stage >= 3 ? 'mint' : 'orange'} decorative />
        </div>

        <SignalOscilloscope
          activeChannel={currentStage.channel}
          scanning={stage < 3}
          height={48}
          label={currentStage.carrier}
        />

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {BOOT_STAGES.map((item, idx) => {
            const done = idx < stage || stage >= 3;
            const active = idx === stage && stage < 3;
            return (
              <div
                key={item.code}
                className={`flex items-center gap-1.5 rounded-[3px] border px-2 py-1.5 font-mono text-[10px] font-semibold transition-colors duration-100 ${
                  done
                    ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                    : active
                      ? 'border-[var(--signal-orange)] bg-[var(--signal-orange-soft)] text-[var(--ink)]'
                      : 'border-[var(--seam)] bg-[var(--chassis)] text-[var(--ink-muted)]'
                }`}
              >
                <OpticalLed tone={done ? 'mint' : active ? 'orange' : 'neutral'} pulse={active} size="xs" />
                <span className="truncate">{item.label}</span>
              </div>
            );
          })}
        </div>

        <div className="hw-groove grid grid-cols-12 gap-1 p-1.5" aria-hidden="true">
          {Array.from({ length: BOOT_CALIBRATION_SEGMENTS }, (_, idx) => {
            const isDone = stage >= 3 || idx < litSegments - 1;
            const isLead = stage < 3 && idx === litSegments - 1;
            return (
              <div
                key={idx}
                className={`h-2 rounded-[2px] transition-colors duration-100 ${
                  isDone
                    ? 'bg-[var(--signal-mint)]'
                    : isLead
                      ? 'bg-[var(--signal-orange)] animate-pulse'
                      : 'border border-[var(--seam)] bg-[var(--chassis-raised)]'
                }`}
              />
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-[var(--ink-2)]">
          <m.span
            key={stage}
            initial={reducedMotion ? false : { opacity: 0.4, y: 2 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14 }}
            className="truncate font-mono tabular-nums"
          >
            {currentStage.status}
          </m.span>
          <span className="shrink-0 text-[var(--ink-muted)] tabular-nums">ESC SKIP</span>
        </div>
      </div>
    </m.div>
  );
}
