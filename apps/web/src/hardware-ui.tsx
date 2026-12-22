import NumberFlow, { type Format, useCanAnimate } from '@number-flow/react';
import * as Tabs from '@radix-ui/react-tabs';
import {
  AnimatePresence, m, useMotionTemplate, useMotionValue, useReducedMotion, useSpring, useTransform,
} from 'motion/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { playHardwareTick } from './sound';
import { useTheme } from './theme';

export type HardwareTone = 'mint' | 'amber' | 'orange' | 'crimson' | 'cobalt' | 'neutral';

const LED_BG: Record<HardwareTone, string> = {
  mint: 'bg-[var(--signal-mint)] hw-led-glow-mint',
  amber: 'bg-[var(--signal-amber)]',
  orange: 'bg-[var(--signal-orange)] hw-led-glow',
  crimson: 'bg-[var(--signal-crimson)]',
  cobalt: 'bg-[var(--signal-cobalt)]',
  neutral: 'bg-[var(--seam-strong)]',
};

export function OpticalLed({
  tone = 'neutral',
  pulse = false,
  size = 'sm',
  className = '',
}: {
  tone?: HardwareTone | undefined;
  pulse?: boolean | undefined;
  size?: 'xs' | 'sm' | 'md' | undefined;
  className?: string | undefined;
}) {
  const dim = size === 'xs' ? 'h-1.5 w-1.5' : size === 'md' ? 'h-3 w-3' : 'h-2 w-2';
  return (
    <span
      aria-hidden="true"
      className={`hw-led shrink-0 ${dim} ${LED_BG[tone]} ${pulse ? 'hw-led-scan' : ''} ${className}`}
    />
  );
}

export function MachinedPlate({
  children,
  className = '',
  tiltDeg = 3.2,
  interactive = true,
  borderRadius = 'var(--r-bay)',
}: {
  children: ReactNode;
  className?: string | undefined;
  tiltDeg?: number | undefined;
  interactive?: boolean | undefined;
  borderRadius?: string | undefined;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const reducedMotion = useReducedMotion();
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const hoverAlpha = useMotionValue(0);

  const springCfg = { stiffness: 260, damping: 24, mass: 0.7 };
  const sx = useSpring(px, springCfg);
  const sy = useSpring(py, springCfg);
  const sAlpha = useSpring(hoverAlpha, { stiffness: 300, damping: 28 });

  const rotateX = useTransform(sy, [-0.5, 0.5], [tiltDeg, -tiltDeg]);
  const rotateY = useTransform(sx, [-0.5, 0.5], [-tiltDeg, tiltDeg]);
  const glareX = useTransform(sx, [-0.5, 0.5], [0, 100]);
  const glareY = useTransform(sy, [-0.5, 0.5], [0, 100]);
  const glareBg = useMotionTemplate`radial-gradient(320px circle at ${glareX}% ${glareY}%, var(--chassis-specular) 0%, var(--chassis-edge-glint) 34%, transparent 72%)`;

  const enabled = interactive && !reducedMotion;

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!enabled || e.pointerType === 'touch' || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    px.set(Math.max(-0.5, Math.min(0.5, (e.clientX - rect.left) / rect.width - 0.5)));
    py.set(Math.max(-0.5, Math.min(0.5, (e.clientY - rect.top) / rect.height - 0.5)));
  }

  function onPointerEnter(e: PointerEvent<HTMLDivElement>) {
    if (!enabled || e.pointerType === 'touch') return;
    hoverAlpha.set(1);
  }

  function onPointerLeave() {
    px.set(0);
    py.set(0);
    hoverAlpha.set(0);
  }

  return (
    <m.div
      ref={ref}
      onPointerMove={onPointerMove}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      style={{
        borderRadius,
        ...(enabled
          ? {
              rotateX,
              rotateY,
              transformPerspective: 1000,
              transformStyle: 'preserve-3d' as const,
            }
          : {}),
      }}
      className={`relative overflow-hidden ${className}`}
    >
      {children}
      {enabled && (
        <m.div
          aria-hidden="true"
          style={{ opacity: sAlpha, backgroundImage: glareBg }}
          className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
        />
      )}
    </m.div>
  );
}

export function MechanicalShutter({
  children,
  direction = 'vertical',
  className = '',
  duration = 0.24,
}: {
  children: ReactNode;
  direction?: 'vertical' | 'horizontal' | undefined;
  className?: string | undefined;
  duration?: number | undefined;
}) {
  const reducedMotion = useReducedMotion();
  if (reducedMotion) {
    return <div className={className}>{children}</div>;
  }
  const hiddenClip = direction === 'horizontal' ? 'inset(0% 100% 0% 0%)' : 'inset(0% 0% 100% 0%)';
  return (
    <m.div
      initial={{
        clipPath: hiddenClip,
        opacity: 0.72,
        x: direction === 'horizontal' ? -8 : 0,
        y: direction === 'vertical' ? -6 : 0,
      }}
      animate={{
        clipPath: 'inset(0% 0% 0% 0%)',
        opacity: 1,
        x: 0,
        y: 0,
      }}
      transition={{ duration, ease: [0.22, 1, 0.36, 1] }}
      className={className}
    >
      {children}
    </m.div>
  );
}

const DECODE_GLYPHS = '0123456789ABCDEF#/%+';

export function MechanicalDecode({
  text,
  triggerKey,
  className = '',
}: {
  text: string;
  triggerKey?: string | number | undefined;
  className?: string | undefined;
}) {
  const reducedMotion = useReducedMotion();
  const [rendered, setRendered] = useState(text);

  useEffect(() => {
    if (reducedMotion) {
      setRendered(text);
      return;
    }
    let frame = 0;
    const totalFrames = 7;
    const id = window.setInterval(() => {
      frame++;
      if (frame >= totalFrames) {
        setRendered(text);
        window.clearInterval(id);
        return;
      }
      const locked = Math.floor((frame / totalFrames) * text.length);
      const out = text
        .split('')
        .map((ch, idx) => {
          if (idx < locked || ch === ' ' || ch === '.' || ch === '%') return ch;
          return DECODE_GLYPHS[(idx * 7 + frame * 3) % DECODE_GLYPHS.length] ?? ch;
        })
        .join('');
      setRendered(out);
    }, 34);
    return () => window.clearInterval(id);
  }, [text, triggerKey, reducedMotion]);

  return <span className={`font-mono tabular-nums ${className}`}>{rendered}</span>;
}

export function SignalOscilloscope({
  activeChannel = 1,
  scanning = false,
  height = 54,
  label,
  className = '',
}: {
  activeChannel?: 1 | 2 | 3 | undefined;
  scanning?: boolean | undefined;
  height?: number | undefined;
  label?: string | undefined;
  className?: string | undefined;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [theme] = useTheme();
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let phase = 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      const w = canvas.clientWidth || 320;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    const colors =
      theme === 'night'
        ? {
            orange: '#f16529',
            mint: '#48c78e',
            cobalt: '#6798ff',
            bar: 'rgba(255,255,255,0.09)',
            grid: 'rgba(255,255,255,0.06)',
          }
        : {
            orange: '#f26522',
            mint: '#3ec786',
            cobalt: '#5b8cff',
            bar: 'rgba(255,255,255,0.10)',
            grid: 'rgba(255,255,255,0.07)',
          };

    const draw = () => {
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Baseline reticle
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      // Background spectrum equalizer bars (subtle quantized analyzer ticks)
      const bars = 28;
      const barW = w / bars;
      ctx.fillStyle = colors.bar;
      for (let i = 0; i < bars; i++) {
        const amp =
          0.25 +
          0.55 *
            Math.abs(
              Math.sin(i * 0.42 + phase * (scanning ? 1.8 : 0.85) + activeChannel * 1.1),
            );
        const bh = Math.max(2, amp * (h * 0.55));
        ctx.fillRect(i * barW + 1, h - bh - 3, Math.max(2, barW - 3), bh);
      }

      // Secondary reference trace (AST tokens / Bandit curve)
      ctx.strokeStyle = activeChannel === 1 ? colors.cobalt : colors.mint;
      ctx.globalAlpha = 0.62;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      const refFreq = activeChannel === 1 ? 0.055 : activeChannel === 2 ? 0.032 : 0.042;
      for (let x = 0; x <= w; x += 3) {
        const env = 0.4 + 0.6 * Math.sin((x / w) * Math.PI);
        const y = h / 2 + Math.sin(x * refFreq - phase * 1.15) * (h * 0.22) * env;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Primary active carrier wave
      ctx.globalAlpha = 0.96;
      ctx.strokeStyle = scanning ? colors.orange : activeChannel === 2 ? colors.mint : activeChannel === 3 ? colors.orange : colors.cobalt;
      ctx.lineWidth = 2;
      ctx.beginPath();
      const freq = activeChannel === 1 ? 0.045 : activeChannel === 2 ? 0.068 : 0.028;
      const mod = scanning ? 0.34 : 0.27;
      for (let x = 0; x <= w; x += 2) {
        const harmonic =
          Math.sin(x * freq + phase * (scanning ? 2.4 : 1.4)) *
          Math.cos(x * 0.015 - phase * 0.6);
        const y = h / 2 + harmonic * (h * mod);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Leading optical reticle dot
      const dotX = ((phase * 38) % Math.max(40, w - 12)) + 6;
      const dotY =
        h / 2 +
        Math.sin(dotX * freq + phase * (scanning ? 2.4 : 1.4)) *
          Math.cos(dotX * 0.015 - phase * 0.6) *
          (h * mod);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(dotX, dotY, 2.3, 0, Math.PI * 2);
      ctx.fill();
    };

    draw();
    if (reducedMotion) return;

    const tick = () => {
      if (!document.hidden) {
        phase += scanning ? 0.08 : 0.045;
        draw();
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    const onResize = () => {
      resize();
      draw();
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [activeChannel, scanning, height, theme, reducedMotion]);

  return (
    <div className={`hw-lcd hw-lcd-grid overflow-hidden px-3 py-2 ${className}`}>
      {label && (
        <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-[var(--lcd-muted)]">
          <span>{label}</span>
          <span className="inline-flex items-center gap-1.5 text-[var(--lcd-orange)]">
            <OpticalLed tone={scanning ? 'orange' : 'mint'} size="xs" pulse={scanning} />
            <span>CH-0{activeChannel} LIVE</span>
          </span>
        </div>
      )}
      <canvas ref={canvasRef} style={{ height: `${height}px` }} className="block w-full" aria-hidden="true" />
    </div>
  );
}

export function SmoothCollapse({
  open,
  children,
  className = '',
}: {
  open: boolean;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <m.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={`overflow-hidden ${className}`}
        >
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  mobileLabel?: string | undefined;
  icon?: ReactNode | undefined;
  ariaLabel?: string | undefined;
  title?: string | undefined;
}

export function SegmentedGroove<T extends string>({
  options,
  value,
  onChange,
  layoutGroupId,
  ariaLabel,
  disabled = false,
  compact = false,
  className = '',
  buttonClassName = '',
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  layoutGroupId: string;
  ariaLabel: string;
  disabled?: boolean | undefined;
  compact?: boolean | undefined;
  className?: string | undefined;
  buttonClassName?: string | undefined;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`hw-groove inline-flex max-w-full items-center gap-0.5 p-0.5 ${className}`}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            aria-label={opt.ariaLabel}
            title={opt.title}
            onClick={() => {
              if (opt.id !== value) playHardwareTick('tick');
              onChange(opt.id);
            }}
            className={`relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[3px] font-mono font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[var(--signal-cobalt)] disabled:cursor-not-allowed disabled:opacity-50 ${
              compact ? 'h-6 px-2 text-[10px]' : 'h-7 px-2.5 text-[11px]'
            } ${active ? 'text-[var(--ink)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'} ${buttonClassName}`}
          >
            {active && (
              <m.span
                layoutId={layoutGroupId}
                transition={{ type: 'spring', stiffness: 680, damping: 42 }}
                className="hw-key pointer-events-none absolute inset-0"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {opt.icon}
              {opt.mobileLabel ? (
                <>
                  <span aria-hidden="true" className="sm:hidden">{opt.mobileLabel}</span>
                  <span className="hidden sm:inline">{opt.label}</span>
                </>
              ) : (
                <span>{opt.label}</span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const VU_COLOR: Record<Exclude<HardwareTone, 'neutral'>, string> = {
  mint: 'bg-[var(--signal-mint)]',
  amber: 'bg-[var(--signal-amber)]',
  orange: 'bg-[var(--signal-orange)]',
  cobalt: 'bg-[var(--signal-cobalt)]',
  crimson: 'bg-[var(--signal-crimson)]',
};

export function ConfidenceVuMeter({
  value,
  label,
  tone = 'cobalt',
  segments = 16,
  className = '',
}: {
  value: number;
  label?: string | undefined;
  tone?: Exclude<HardwareTone, 'neutral'> | undefined;
  segments?: number | undefined;
  className?: string | undefined;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const lit = Math.round((clamped / 100) * segments);
  const fillClass = VU_COLOR[tone];

  return (
    <div className={`hw-groove px-2.5 py-2 space-y-1.5 ${className}`}>
      {label && (
        <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
          <span className="text-[var(--ink-muted)]">{label}</span>
          <RollingNumber value={clamped} suffix="%" className="font-bold text-[var(--ink)]" />
        </div>
      )}
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${segments}, minmax(0, 1fr))` }}
        aria-hidden="true"
      >
        {Array.from({ length: segments }, (_, i) => {
          const active = i < lit;
          return (
            <m.span
              key={i}
              initial={{ opacity: active ? 0.35 : 0.75, scaleY: active ? 0.55 : 1 }}
              animate={{ opacity: 1, scaleY: 1 }}
              transition={{ duration: 0.16, delay: active ? i * 0.014 : 0 }}
              className={`h-2 origin-bottom rounded-[1px] ${
                active ? fillClass : 'border border-[var(--seam)] bg-[var(--chassis-raised)]'
              }`}
            />
          );
        })}
      </div>
    </div>
  );
}

export function useCopyFeedback(defaultToast = 'Copied to clipboard') {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const copy = useCallback(async (text: string, customToast?: string) => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } finally {
        document.body.removeChild(ta);
      }
    }
    if (ok) {
      playHardwareTick('tick');
      setCopied(true);
      toast.success(customToast ?? defaultToast);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      toast.error('Clipboard access unavailable');
    }
    return ok;
  }, [defaultToast]);

  return { copied, copy };
}

export interface HardwareTabDef {
  id: string;
  label: string;
  count?: number | undefined;
  icon?: ReactNode | undefined;
}

export function HardwareTabs({
  tabs,
  value,
  onValueChange,
  layoutGroupId,
  ariaLabel,
  listClassName = '',
  children,
}: {
  tabs: ReadonlyArray<HardwareTabDef>;
  value: string;
  onValueChange: (next: string) => void;
  layoutGroupId: string;
  ariaLabel?: string | undefined;
  listClassName?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Tabs.Root
      value={value}
      onValueChange={(next) => {
        playHardwareTick('tick');
        onValueChange(next);
      }}
      className="space-y-5"
    >
      <Tabs.List
        aria-label={ariaLabel}
        className={`hw-groove inline-flex max-w-full flex-wrap items-center gap-1 p-1 ${listClassName}`}
      >
        {tabs.map((tab) => {
          const active = value === tab.id;
          return (
            <Tabs.Trigger
              key={tab.id}
              value={tab.id}
              className={`relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[4px] px-3 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--signal-cobalt)] ${
                active ? 'text-[var(--ink)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              {active && (
                <m.span
                  layoutId={layoutGroupId}
                  transition={{ type: 'spring', stiffness: 680, damping: 42 }}
                  className="hw-key pointer-events-none absolute inset-0"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {tab.icon}
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.2 text-[10px] tabular-nums ${
                      active
                        ? 'border-[var(--seam-strong)] bg-[var(--chassis)] text-[var(--ink)]'
                        : 'border-[var(--seam)] bg-[var(--chassis-recess)] text-[var(--ink-muted)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </span>
            </Tabs.Trigger>
          );
        })}
      </Tabs.List>
      {children}
    </Tabs.Root>
  );
}

export function RollingNumber({
  value,
  prefix,
  suffix,
  format,
  className = '',
}: {
  value: number;
  prefix?: string | undefined;
  suffix?: string | undefined;
  format?: Format | undefined;
  className?: string | undefined;
}) {
  const canAnimate = useCanAnimate({ respectMotionPreference: true });
  return (
    <NumberFlow
      value={value}
      prefix={prefix}
      suffix={suffix}
      format={format}
      willChange={canAnimate}
      className={`tabular-nums ${className}`}
    />
  );
}

function allocateSegments(
  counts: ReadonlyArray<number>,
  totalItems: number,
  segments = 24,
): number[] {
  if (totalItems <= 0) return counts.map(() => 0);
  const raw = counts.map((c) => (Math.max(0, c) / totalItems) * segments);
  const floored = raw.map((x) => Math.floor(x));
  let remainder = Math.max(0, Math.min(segments, segments - floored.reduce((a, b) => a + b, 0)));
  const ranked = raw
    .map((x, i) => ({ idx: i, frac: x - (floored[i] ?? 0) }))
    .sort((a, b) => b.frac - a.frac);
  for (const item of ranked) {
    if (remainder <= 0) break;
    floored[item.idx] = (floored[item.idx] ?? 0) + 1;
    remainder--;
  }
  return floored;
}

export function LedBankMeter({
  label,
  summaryNode,
  found,
  mismatch = 0,
  unclear = 0,
  total,
  scanning = false,
  showLegend = false,
}: {
  label: string;
  summaryNode?: ReactNode | undefined;
  found: number;
  mismatch?: number | undefined;
  unclear?: number | undefined;
  total: number;
  scanning?: boolean | undefined;
  showLegend?: boolean | undefined;
}) {
  const segCount = 24;
  const missing = Math.max(0, total - found - mismatch - unclear);
  const [litFound, litMismatch, litUnclear] = useMemo(() => {
    const alloc = allocateSegments([found, mismatch, unclear, missing], Math.max(1, total), segCount);
    return [alloc[0] ?? 0, alloc[1] ?? 0, alloc[2] ?? 0];
  }, [found, mismatch, unclear, missing, total]);

  return (
    <div className="hw-groove p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-[var(--ink-2)] tabular-nums">
        <span>{label}</span>
        {summaryNode && <span className="font-semibold text-[var(--ink)]">{summaryNode}</span>}
      </div>
      <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-1" aria-hidden="true">
        {Array.from({ length: segCount }, (_, idx) => {
          if (scanning) {
            return (
              <div
                key={idx}
                style={{ animationDelay: `${(idx % 8) * 90}ms` }}
                className="hw-led-scan h-2.5 bg-[var(--signal-orange)]"
              />
            );
          }
          const color =
            idx < litFound
              ? 'bg-[var(--signal-mint)]'
              : idx < litFound + litMismatch
                ? 'bg-[var(--signal-amber)]'
                : idx < litFound + litMismatch + litUnclear
                  ? 'bg-[var(--signal-cobalt)]'
                  : 'border border-[var(--seam)] bg-[var(--chassis-raised)]';
          return (
            <m.div
              key={idx}
              initial={{ opacity: 0.45, scaleY: 0.75 }}
              animate={{ opacity: 1, scaleY: 1 }}
              transition={{ duration: 0.16, delay: idx * 0.012 }}
              className={`h-2.5 origin-bottom ${color}`}
            />
          );
        })}
      </div>
      {showLegend && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 bg-[var(--signal-mint)]" /> FOUND ({found})
          </span>
          {mismatch > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 bg-[var(--signal-amber)]" /> DIFFERENT ({mismatch})
            </span>
          )}
          {unclear > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 bg-[var(--signal-cobalt)]" /> COULD NOT TELL ({unclear})
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 border border-[var(--seam-strong)] bg-[var(--chassis-raised)]" /> NOT FOUND ({missing})
          </span>
        </div>
      )}
    </div>
  );
}

export interface SparkPoint {
  id: string;
  label: string;
  percent: number | null;
  when: string;
}

export function ScoreSparkline({
  points,
  onSelect,
}: {
  points: ReadonlyArray<SparkPoint>;
  onSelect?: ((id: string) => void) | undefined;
}) {
  const scored = useMemo(
    () => points.filter((p): p is SparkPoint & { percent: number } => p.percent !== null),
    [points],
  );
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const reducedMotion = useReducedMotion();
  const fillGradId = useId();

  if (scored.length === 0) {
    return (
      <div className="hw-lcd hw-lcd-grid p-3.5 flex items-center justify-between font-mono text-[11px] text-[var(--lcd-muted)]">
        <span>SCORE WAVEFORM</span>
        <span>AWAITING COMPLETED RUN</span>
      </div>
    );
  }

  const W = 480;
  const H = 68;
  const padX = 14;
  const padY = 10;
  const plotW = W - padX * 2;
  const plotH = H - padY * 2;

  const coords = scored.map((pt, i) => {
    const x = scored.length === 1 ? padX + plotW / 2 : padX + (i / (scored.length - 1)) * plotW;
    const clamped = Math.max(0, Math.min(100, pt.percent));
    const y = padY + (1 - clamped / 100) * plotH;
    return { ...pt, x, y };
  });

  const activeIdx = hoverIdx !== null && hoverIdx < coords.length ? hoverIdx : coords.length - 1;
  const activePt = coords[activeIdx];
  const prevPt = activeIdx > 0 ? coords[activeIdx - 1] : undefined;
  const delta = activePt && prevPt ? activePt.percent - prevPt.percent : null;
  const lineD = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const firstX = coords[0]?.x.toFixed(1) ?? String(padX);
  const lastX = coords[coords.length - 1]?.x.toFixed(1) ?? String(padX);
  const areaD = `${lineD} L ${lastX} ${(padY + plotH).toFixed(1)} L ${firstX} ${(padY + plotH).toFixed(1)} Z`;

  return (
    <div className="hw-lcd hw-lcd-grid p-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
        <span className="text-[var(--lcd-muted)]">SCORE WAVEFORM ({coords.length} RUNS)</span>
        {activePt && (
          <span className="inline-flex items-center gap-2 text-[var(--lcd-ink)] tabular-nums">
            <span className="text-[var(--lcd-muted)]">{activePt.when}</span>
            <RollingNumber value={activePt.percent} suffix="%" className="font-bold text-[var(--lcd-mint)]" />
            {delta !== null && (
              <span className={delta >= 0 ? 'text-[var(--lcd-mint)]' : 'text-[var(--lcd-amber)]'}>
                ({delta > 0 ? `+${delta}%` : delta === 0 ? '0%' : `${delta}%`})
              </span>
            )}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-16 w-full overflow-visible"
        role="img"
        aria-label="Score progression across check runs"
      >
        <defs>
          <linearGradient id={fillGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--lcd-mint)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--lcd-mint)" stopOpacity="0" />
          </linearGradient>
        </defs>

        <line x1={padX} y1={padY} x2={W - padX} y2={padY} stroke="var(--lcd-border)" strokeDasharray="3 3" strokeWidth="1" />
        <line x1={padX} y1={padY + plotH / 2} x2={W - padX} y2={padY + plotH / 2} stroke="var(--lcd-border)" strokeDasharray="3 3" strokeWidth="1" />
        <line x1={padX} y1={padY + plotH} x2={W - padX} y2={padY + plotH} stroke="var(--lcd-border)" strokeWidth="1" />

        {coords.length > 1 && (
          <>
            <m.path
              d={areaD}
              fill={`url(#${fillGradId})`}
              initial={reducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.4, delay: 0.15 }}
            />
            <m.path
              fill="none"
              stroke="var(--lcd-mint)"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              d={lineD}
              initial={reducedMotion ? false : { pathLength: 0, opacity: 0.35 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
            />
          </>
        )}

        {activePt && (
          <m.g
            initial={false}
            animate={{ x: activePt.x }}
            transition={{ type: 'spring', stiffness: 520, damping: 38 }}
            pointerEvents="none"
          >
            <line
              x1={0}
              x2={0}
              y1={padY}
              y2={padY + plotH}
              stroke="var(--lcd-orange)"
              strokeOpacity="0.45"
              strokeDasharray="2 2"
              strokeWidth="1"
            />
          </m.g>
        )}

        {coords.map((c, idx) => {
          const isCurrent = idx === activeIdx;
          return (
            <g key={c.id}>
              {isCurrent && (
                <m.circle
                  cx={c.x}
                  cy={c.y}
                  r={7.5}
                  fill="none"
                  stroke="var(--lcd-orange)"
                  strokeOpacity="0.45"
                  strokeWidth="1.2"
                  initial={reducedMotion ? false : { scale: 0.6, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 480, damping: 30 }}
                />
              )}
              <circle
                cx={c.x}
                cy={c.y}
                r={isCurrent ? 4.5 : 3}
                fill={isCurrent ? 'var(--lcd-orange)' : 'var(--lcd-mint)'}
                stroke="var(--lcd)"
                strokeWidth="1.5"
              />
              <circle
                cx={c.x}
                cy={c.y}
                r={12}
                fill="transparent"
                className={onSelect ? 'cursor-pointer' : ''}
                tabIndex={onSelect ? 0 : undefined}
                role={onSelect ? 'button' : undefined}
                aria-label={`${c.label}: ${c.percent}% on ${c.when}`}
                onMouseEnter={() => setHoverIdx(idx)}
                onFocus={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                onClick={() => onSelect?.(c.id)}
                onKeyDown={(e) => {
                  if (onSelect && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onSelect(c.id);
                  }
                }}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const MATRIX_FRAMES: readonly number[][] = [
  [0, 3, 6, 2, 5, 8], // AST braces { }
  [3, 4, 5, 1, 7],    // Signal wave cross
  [0, 2, 4, 6, 8],    // Diagnostic X lock
  [1, 3, 4, 5, 7],    // Calibration diamond
];

const MATRIX_LISTENERS = new Set<() => void>();
let matrixFrame = 0;
let matrixTimer: number | null = null;

function subscribeMatrixTick(cb: () => void): () => void {
  MATRIX_LISTENERS.add(cb);
  if (typeof window !== 'undefined' && matrixTimer === null) {
    matrixTimer = window.setInterval(() => {
      matrixFrame = (matrixFrame + 1) % MATRIX_FRAMES.length;
      for (const listener of MATRIX_LISTENERS) listener();
    }, 170);
  }
  return () => {
    MATRIX_LISTENERS.delete(cb);
    if (MATRIX_LISTENERS.size === 0 && matrixTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(matrixTimer);
      matrixTimer = null;
    }
  };
}

const MATRIX_TONE_BG: Record<'orange' | 'mint' | 'cobalt', string> = {
  orange: 'bg-[var(--signal-orange)]',
  mint: 'bg-[var(--signal-mint)]',
  cobalt: 'bg-[var(--signal-cobalt)]',
};

/**
 * 3x3 recessed OLED diode matrix loader — Build Coach's signature hardware
 * loading motif across inline buttons, route bays, and calibration screens.
 */
export function MatrixLedSpinner({
  size = 'sm',
  tone = 'orange',
  label = 'Loading',
  decorative = false,
  className = '',
}: {
  size?: 'sm' | 'md' | 'lg' | undefined;
  tone?: 'orange' | 'mint' | 'cobalt' | undefined;
  label?: string | undefined;
  decorative?: boolean | undefined;
  className?: string | undefined;
}) {
  const reducedMotion = useReducedMotion();
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (reducedMotion) return;
    setFrame(matrixFrame);
    return subscribeMatrixTick(() => setFrame(matrixFrame));
  }, [reducedMotion]);

  const activeCells = new Set(MATRIX_FRAMES[reducedMotion ? 3 : frame]!);
  const housing =
    size === 'lg'
      ? 'h-8 w-8 p-1 gap-[2px] rounded-[3px]'
      : size === 'md'
        ? 'h-6 w-6 p-[3px] gap-[1.5px] rounded-[2px]'
        : 'h-4 w-4 p-[2px] gap-[1px] rounded-[2px]';
  const litClass = MATRIX_TONE_BG[tone];

  return (
    <span
      {...(decorative ? { 'aria-hidden': true as const } : { role: 'status' as const, 'aria-label': label })}
      className={`inline-grid shrink-0 grid-cols-3 border border-[var(--lcd-border)] bg-[var(--lcd)] shadow-[inset_0_1px_0_oklch(100%_0_0_/_0.06)] ${housing} ${className}`}
    >
      {Array.from({ length: 9 }, (_, i) => (
        <span
          key={i}
          className={`block h-full w-full rounded-[0.5px] transition-opacity duration-75 ${
            activeCells.has(i) ? `${litClass} opacity-100` : 'bg-[var(--lcd-muted)] opacity-25'
          }`}
        />
      ))}
    </span>
  );
}

const SCAN_STAGES = [
  { code: '01', label: 'Unpack archive & strip secret files' },
  { code: '02', label: 'Parse schemas, mounts & AST routes' },
  { code: '03', label: 'Score handlers with ONNX 10.8M verifier' },
  { code: '04', label: 'Select targeted follow-up prompts' },
];

export function ScanProgressStage({ backTo }: { backTo?: string | undefined }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  const activeStage = Math.min(SCAN_STAGES.length - 1, Math.floor(seconds / 2));
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');

  return (
    <m.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      className="hw-panel p-6 space-y-5"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <OpticalLed tone="orange" size="md" pulse />
          <h1 className="text-2xl font-bold text-[var(--ink)]">Inspecting your codebase</h1>
        </div>
        <div className="flex items-center gap-2">
          <span className="hw-lcd px-2.5 py-1 font-mono text-xs text-[var(--lcd-orange)] tabular-nums">
            {mm}:{ss} ELAPSED
          </span>
          {backTo && (
            <Link to={backTo} className="hw-key px-2.5 py-1 font-mono text-xs font-medium">
              Back to steps
            </Link>
          )}
        </div>
      </div>

      <SignalOscilloscope
        activeChannel={activeStage >= 2 ? 2 : 1}
        scanning
        height={44}
        label="AST + ONNX VERIFICATION TELEMETRY"
      />

      <LedBankMeter label="VERIFIER PIPELINE BUS" found={0} total={24} scanning />

      <div className="grid gap-2 sm:grid-cols-2">
        {SCAN_STAGES.map((st, idx) => {
          const done = idx < activeStage;
          const active = idx === activeStage;
          return (
            <div
              key={st.code}
              className={`relative flex items-center gap-2.5 rounded-[4px] border px-3 py-2.5 font-mono text-xs transition-colors ${
                active
                  ? 'border-[var(--signal-orange)] bg-[var(--signal-orange-soft)] text-[var(--ink)]'
                  : done
                    ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] text-[var(--ink)]'
                    : 'border-[var(--seam)] bg-[var(--chassis)] text-[var(--ink-muted)]'
              }`}
            >
              {active && (
                <m.span
                  layoutId="scan-stage-bracket"
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  className="pointer-events-none absolute inset-0 rounded-[4px] border border-[var(--signal-orange)]"
                />
              )}
              <OpticalLed
                tone={done ? 'mint' : active ? 'orange' : 'neutral'}
                pulse={active}
                size="sm"
              />
              <span className="relative z-10 font-semibold">{st.code}</span>
              <span className="relative z-10 truncate">{st.label}</span>
            </div>
          );
        })}
      </div>
    </m.div>
  );
}
