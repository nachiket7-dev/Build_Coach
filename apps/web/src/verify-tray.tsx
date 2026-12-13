import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, m } from 'motion/react';
import { ShieldCheck, Upload, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from './api';
import { UploadCheckForm } from './components';
import { playHardwareTick } from './sound';

const OPEN_VERIFY_EVENT = 'coach:open-verify';

export function openVerifyTray(projectId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ projectId?: string | undefined }>(OPEN_VERIFY_EVENT, { detail: { projectId } }));
}

export function VerifyTray({ currentProjectId }: { currentProjectId: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [targetProjectId, setTargetProjectId] = useState<string | undefined>(currentProjectId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    setTargetProjectId(currentProjectId);
  }, [currentProjectId]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string | undefined }>).detail;
      const id = detail?.projectId ?? currentProjectId;
      if (!id) return;
      setTargetProjectId(id);
      setOpen(true);
      playHardwareTick('tick');
    };
    window.addEventListener(OPEN_VERIFY_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_VERIFY_EVENT, onOpen);
  }, [currentProjectId]);

  const activeId = targetProjectId ?? currentProjectId ?? '';

  const upload = useMutation({
    mutationFn: (file: File) => api.upload(activeId, file),
    onSuccess: ({ attempt, cached }) => {
      playHardwareTick('chime');
      toast.success(cached ? 'Matched cached snapshot telemetry' : 'Snapshot check started');
      void queryClient.invalidateQueries({ queryKey: ['history', activeId] });
      setOpen(false);
      navigate(`/p/${activeId}/attempts/${attempt.id}`, { state: { cached } });
    },
  });

  const uploadGithub = useMutation({
    mutationFn: ({ repoUrl, ref }: { repoUrl: string; ref?: string | undefined }) => api.uploadGithub(activeId, repoUrl, ref),
    onSuccess: ({ attempt, cached }) => {
      playHardwareTick('chime');
      toast.success(cached ? 'Matched cached repository telemetry' : 'Repository check started');
      void queryClient.invalidateQueries({ queryKey: ['history', activeId] });
      setOpen(false);
      navigate(`/p/${activeId}/attempts/${attempt.id}`, { state: { cached } });
    },
  });

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          playHardwareTick('tick');
          upload.reset();
          uploadGithub.reset();
        }
        setOpen(next);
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
                transition={{ duration: 0.16, ease: 'easeOut' }}
                className={`fixed inset-0 z-50 bg-[var(--scrim)] ${open ? '' : 'pointer-events-none'}`}
              />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              aria-describedby="verify-tray-desc"
              className={`fixed left-1/2 top-[10vh] z-50 w-[min(94vw,36rem)] -translate-x-1/2 focus:outline-none ${open ? '' : 'pointer-events-none'}`}
            >
              <m.div
                initial={{ opacity: 0, y: 28, rotateX: 9, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, rotateX: 0, scale: 1 }}
                exit={{ opacity: 0, y: 20, rotateX: -6, scale: 0.96 }}
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                style={{
                  transformPerspective: 1100,
                  transformOrigin: 'center top',
                  boxShadow: '0 6px 0 var(--key-edge), var(--palette-shadow)',
                }}
                className="overflow-hidden rounded-[6px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)] text-[var(--ink)]"
              >
                <div className="flex items-start justify-between gap-4 border-b border-[var(--seam)] bg-[var(--chassis)] px-5 py-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-mono text-[11px] font-semibold text-[var(--ink-muted)]">
                      <Upload className="h-3.5 w-3.5 text-[var(--signal-orange)]" />
                      <span>VERIFICATION INTAKE BAY</span>
                    </div>
                    <Dialog.Title className="text-lg font-bold text-[var(--ink)]">Check your codebase</Dialog.Title>
                    <Dialog.Description id="verify-tray-desc" className="text-xs text-[var(--ink-2)]">
                      Select a folder, upload a .zip, or point to a public GitHub branch. Code is inspected strictly in memory.
                    </Dialog.Description>
                  </div>
                  <Dialog.Close aria-label="Close check drawer" className="hw-key inline-flex h-8 w-8 shrink-0 items-center justify-center">
                    <X className="h-4 w-4" />
                  </Dialog.Close>
                </div>

                <div className="max-h-[75vh] overflow-y-auto p-5">
                  {activeId && (
                    <UploadCheckForm
                      onUploadFile={(file) => upload.mutate(file)}
                      onUploadGithub={(repoUrl, ref) => uploadGithub.mutate({ repoUrl, ref })}
                      isPending={upload.isPending || uploadGithub.isPending}
                      error={(upload.error ?? uploadGithub.error) as Error | null}
                    />
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-[var(--seam)] bg-[var(--chassis)] px-5 py-2.5 font-mono text-[11px] text-[var(--ink-muted)]">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--ink-2)]" />
                    <span>SKIPS node_modules, .git &amp; .env BEFORE UPLOAD</span>
                  </span>
                </div>
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
