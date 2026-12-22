import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { AnimatePresence, m } from 'motion/react';
import type { TaskDTO } from '@coach/shared';
import {
  ArrowRight, CheckCircle2, Compass, FileCode2, FolderKanban, History, Layers, ListChecks, Moon, Play, Search, Settings, ShieldCheck, Sun, Terminal, Upload, Volume2, VolumeX, Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from './api';
import { remember, useRecentProjects } from './recent';
import { MatrixLedSpinner } from './hardware-ui';
import { playHardwareTick, useSoundEnabled } from './sound';
import { useTheme } from './theme';
import { openVerifyTray } from './verify-tray';

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [recent] = useRecentProjects();
  const [theme, , toggleTheme] = useTheme();
  const [sfxEnabled, , toggleSfx] = useSoundEnabled();
  const [query, setQuery] = useState('');

  const match = pathname.match(/^\/p\/([^/]+)(?:\/attempts\/([^/]+))?/);
  const projectId = match?.[1];
  const attemptId = match?.[2];
  const projectTasks = projectId ? queryClient.getQueryData<TaskDTO[]>(['tasks', projectId]) : undefined;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  const demoRun = useMutation({
    mutationFn: (variant: 'shop-partial' | 'shop-complete') => api.demo(variant),
    onSuccess: ({ project, attempt }) => {
      remember(project);
      onOpenChange(false);
      navigate(`/p/${project.id}/attempts/${attempt.id}`);
    },
  });

  function go(to: string) {
    playHardwareTick('tick');
    setQuery('');
    onOpenChange(false);
    navigate(to);
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) playHardwareTick('tick');
        onOpenChange(next);
      }}
    >
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14, ease: 'easeOut' }}
                className={`fixed inset-0 z-50 bg-[var(--scrim)] ${open ? '' : 'pointer-events-none'}`}
              />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              className={`fixed left-1/2 top-[14vh] z-50 w-[min(92vw,38rem)] -translate-x-1/2 focus:outline-none ${open ? '' : 'pointer-events-none'}`}
            >
              <m.div
                initial={{ opacity: 0, clipPath: 'inset(0% 0% 100% 0%)', y: -12 }}
                animate={{ opacity: 1, clipPath: 'inset(0% 0% 0% 0%)', y: 0 }}
                exit={{ opacity: 0, clipPath: 'inset(0% 0% 100% 0%)', y: -8 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                style={{ boxShadow: '0 6px 0 var(--key-edge), var(--palette-shadow)' }}
                className="overflow-hidden rounded-[6px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)]"
              >
          <Dialog.Title className="sr-only">Instrument command index</Dialog.Title>
          <Dialog.Description className="sr-only">Jump across routes, workspace steps, live sample cartridges, and stored workspaces.</Dialog.Description>
          <Command label="Command index" className="flex flex-col text-[var(--ink)]">
            <div className="flex items-center gap-3 border-b border-[var(--seam)] bg-[var(--chassis)] px-4">
              <Search className="h-4 w-4 text-[var(--ink-muted)] shrink-0" />
              <Command.Input
                value={query}
                onValueChange={setQuery}
                placeholder="Jump to route, step, workspace, or trigger sample check…"
                className="h-12 w-full bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none"
              />
              <kbd className="hw-key px-2 py-0.5 font-mono text-[11px] text-[var(--ink-2)]">ESC</kbd>
            </div>

            <Command.List className="max-h-[min(60vh,420px)] overflow-y-auto p-2 text-sm">
              <Command.Empty className="py-8 text-center font-mono text-xs text-[var(--ink-muted)]">No matching instrument action.</Command.Empty>

              {projectId && projectTasks && projectTasks.length > 0 && (
                <Command.Group heading="Workspace Steps" className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                  {projectTasks.map((t) => (
                    <Command.Item
                      key={t.id}
                      value={`${t.order} ${t.title} ${t.summary}`}
                      onSelect={() => go(`/p/${projectId}/tasks/${t.id}`)}
                      className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <FileCode2 className="h-3.5 w-3.5 text-[var(--signal-cobalt)] shrink-0" />
                        <span className="font-mono text-[var(--ink-muted)]">{String(t.order).padStart(2, '0')}</span>
                        <span className="truncate font-medium">{t.title}</span>
                      </span>
                      <span className="ml-2 shrink-0 rounded-[3px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-2)]">
                        {t.status}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              <Command.Group heading="Console Destinations" className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                <Command.Item
                  value="overview home analyzer landing"
                  onSelect={() => go('/')}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Compass className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                    Field Analyzer (Overview)
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                </Command.Item>
                <Command.Item
                  value="studio create new blueprint project patchbay"
                  onSelect={() => go('/new')}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Layers className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                    Patchbay Studio (New Blueprint)
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">/new</span>
                </Command.Item>
                <Command.Item
                  value="quick check grade audit"
                  onSelect={() => go('/grade')}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Zap className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                    Stateless Quick Check
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">/grade</span>
                </Command.Item>
                <Command.Item
                  value="privacy data policy specification"
                  onSelect={() => go('/privacy')}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                    Privacy &amp; Memory Guarantees
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">/privacy</span>
                </Command.Item>
              </Command.Group>

              <Command.Group heading="Test Cartridges" className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                <Command.Item
                  value="demo partial sample audit corner shop 82"
                  onSelect={() => demoRun.mutate('shop-partial')}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    {demoRun.isPending ? (
                      <MatrixLedSpinner size="sm" tone="orange" decorative />
                    ) : (
                      <Play className="h-3.5 w-3.5 text-[var(--signal-amber)]" />
                    )}
                    {demoRun.isPending ? 'Loading cartridge…' : 'Load shop-partial.zip (82% gaps)'}
                  </span>
                  <span className="rounded-[3px] border border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink)]">CARTRIDGE</span>
                </Command.Item>
                <Command.Item
                  value="demo complete passing audit corner shop 100"
                  onSelect={() => demoRun.mutate('shop-complete')}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    {demoRun.isPending ? (
                      <MatrixLedSpinner size="sm" tone="mint" decorative />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[var(--signal-mint)]" />
                    )}
                    {demoRun.isPending ? 'Loading cartridge…' : 'Load shop-complete.zip (100% pass)'}
                  </span>
                  <span className="rounded-[3px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink)]">CARTRIDGE</span>
                </Command.Item>
              </Command.Group>

              {projectId && (
                <Command.Group heading="Workspace Channels" className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                  <Command.Item
                    value="verify check code upload folder zip github"
                    onSelect={() => {
                      setQuery('');
                      onOpenChange(false);
                      openVerifyTray(projectId);
                    }}
                    className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                  >
                    <span className="flex items-center gap-2.5 font-medium">
                      <Upload className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                      Check Codebase (Open Verify Tray)
                    </span>
                    <span className="rounded-[3px] border border-[var(--signal-orange)] bg-[var(--signal-orange-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink)]">VERIFY</span>
                  </Command.Item>
                  <Command.Item
                    value="workspace tab build plan steps dag"
                    onSelect={() => go(`/p/${projectId}?tab=plan`)}
                    className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                  >
                    <span className="flex items-center gap-2.5 font-medium">
                      <ListChecks className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                      Build Plan
                    </span>
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=plan</span>
                  </Command.Item>
                  <Command.Item
                    value="workspace tab check history runs sparkline"
                    onSelect={() => go(`/p/${projectId}?tab=history`)}
                    className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                  >
                    <span className="flex items-center gap-2.5 font-medium">
                      <History className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                      Check History
                    </span>
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=history</span>
                  </Command.Item>
                  <Command.Item
                    value="workspace tab cli watch ci github actions smoke tests"
                    onSelect={() => go(`/p/${projectId}?tab=cli`)}
                    className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                  >
                    <span className="flex items-center gap-2.5 font-medium">
                      <Terminal className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                      CLI &amp; CI Tools
                    </span>
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=cli</span>
                  </Command.Item>
                  <Command.Item
                    value="workspace tab settings profile editor no-code delete"
                    onSelect={() => go(`/p/${projectId}?tab=settings`)}
                    className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                  >
                    <span className="flex items-center gap-2.5 font-medium">
                      <Settings className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                      Project Settings
                    </span>
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=settings</span>
                  </Command.Item>
                  {attemptId && (
                    <>
                      <Command.Item
                        value="report fix next repair prompts"
                        onSelect={() => go(`/p/${projectId}/attempts/${attemptId}?tab=fix`)}
                        className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                      >
                        <span className="flex items-center gap-2.5 font-medium">
                          <Zap className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                          Report: Fix Next
                        </span>
                        <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=fix</span>
                      </Command.Item>
                      <Command.Item
                        value="report checklist step criteria"
                        onSelect={() => go(`/p/${projectId}/attempts/${attemptId}?tab=checklist`)}
                        className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                      >
                        <span className="flex items-center gap-2.5 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--signal-mint)]" />
                          Report: Full Checklist
                        </span>
                        <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=checklist</span>
                      </Command.Item>
                      <Command.Item
                        value="report onnx features topology neural probes"
                        onSelect={() => go(`/p/${projectId}/attempts/${attemptId}?tab=onnx`)}
                        className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                      >
                        <span className="flex items-center gap-2.5 font-medium">
                          <FileCode2 className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                          Report: ONNX &amp; Features
                        </span>
                        <span className="font-mono text-[10px] text-[var(--ink-muted)]">?tab=onnx</span>
                      </Command.Item>
                    </>
                  )}
                </Command.Group>
              )}

              <Command.Group heading="Hardware Controls" className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                <Command.Item
                  value="theme mode day night dark light gunmetal daylight aluminum chassis"
                  onSelect={() => {
                    playHardwareTick('tick');
                    toggleTheme();
                    setQuery('');
                    onOpenChange(false);
                  }}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    {theme === 'night' ? (
                      <Sun className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                    ) : (
                      <Moon className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                    )}
                    {theme === 'night' ? 'Switch to Daylight Aluminum Chassis' : 'Switch to Night Gunmetal Chassis'}
                  </span>
                  <span className="rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                    {theme === 'night' ? 'NIGHT -> DAY' : 'DAY -> NIGHT'}
                  </span>
                </Command.Item>
                <Command.Item
                  value="sound audio sfx clicks mute hardware feedback"
                  onSelect={() => {
                    toggleSfx();
                    setQuery('');
                    onOpenChange(false);
                  }}
                  className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    {sfxEnabled ? (
                      <Volume2 className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                    ) : (
                      <VolumeX className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                    )}
                    {sfxEnabled ? 'Mute Hardware Micro-Switch Sound (SFX)' : 'Enable Hardware Micro-Switch Sound (SFX)'}
                  </span>
                  <span className="rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                    {sfxEnabled ? 'ON' : 'OFF'}
                  </span>
                </Command.Item>
              </Command.Group>

              {recent.length > 0 && (
                <Command.Group heading="Stored Projects" className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                  {recent.map((p) => (
                    <Command.Item
                      key={p.id}
                      value={`workspace ${p.name} ${p.id}`}
                      onSelect={() => go(`/p/${p.id}`)}
                      className="mt-1 flex cursor-pointer items-center justify-between rounded-[4px] border border-transparent px-2.5 py-2 text-xs text-[var(--ink)] aria-selected:border-[var(--signal-orange)] aria-selected:bg-[var(--signal-orange-soft)]"
                    >
                      <span className="flex items-center gap-2.5 truncate font-medium">
                        <FolderKanban className="h-3.5 w-3.5 text-[var(--ink-2)] shrink-0" />
                        <span className="truncate">{p.name}</span>
                      </span>
                      <span className="font-mono text-[10px] text-[var(--ink-muted)]">{p.id.slice(0, 8)}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>

            <div className="flex items-center justify-between border-t border-[var(--seam)] bg-[var(--chassis)] px-4 py-2 font-mono text-[11px] text-[var(--ink-muted)]">
              <span>AST VERIFIER + LOCAL ONNX</span>
              <span className="inline-flex items-center gap-1.5">
                <Terminal className="h-3 w-3" />
                <span>↑↓ MOVE · ↵ EXECUTE</span>
              </span>
            </div>
          </Command>
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
