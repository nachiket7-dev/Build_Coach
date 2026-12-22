import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import {
  AlertCircle, ArrowRight, ArrowUpRight, CheckCircle2, FileArchive, FileJson, FolderKanban, Layers, Link2, Plus, Sparkles, Trash2, Upload, Wrench, X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import type { BlueprintImportResponseDTO, Profile, ProjectDTO, SourceBuildxRef } from '@coach/shared';
import { api } from './api';
import { ErrorBox, ProfileKeys, useDocumentTitle } from './components';
import { formatWhen, scoreText } from './format';
import { MachinedPlate, MatrixLedSpinner, MechanicalShutter, OpticalLed, RollingNumber, SmoothCollapse } from './hardware-ui';
import { forget, remember, useRecentProjects, type RecentProject } from './recent';
import { SAMPLE_BLUEPRINT } from './sample';
import { playHardwareTick } from './sound';
import { BLUEPRINT_TEMPLATES } from './templates';

type FrameworkValue = 'express' | 'fastify' | 'next';
type DbValue = 'postgres' | 'supabase' | 'mongo';
type AuthValue = 'jwt' | 'clerk' | 'nextauth';
type StudioTab = 'idea' | 'json' | 'visual';

interface ImportBannerState {
  origin: BlueprintImportResponseDTO['origin'];
  source?: 'llm' | 'template' | undefined;
  sourceBuildx?: SourceBuildxRef | undefined;
  warnings?: string[] | undefined;
}

interface BuilderDraft {
  appName: string;
  description: string;
  framework: FrameworkValue;
  db: DbValue;
  auth: AuthValue;
  tables: Array<{ table: string; columns: Array<{ name: string; type: string; required: boolean }> }>;
  endpoints: Array<{ method: string; path: string; auth: boolean; description: string }>;
  screens: Array<{ name: string; path: string; description: string }>;
}

const DEFAULT_DRAFT: BuilderDraft = {
  appName: 'My App',
  description: 'A clean web application built step by step.',
  framework: 'express',
  db: 'postgres',
  auth: 'jwt',
  tables: [
    {
      table: 'users',
      columns: [
        { name: 'id', type: 'uuid', required: true },
        { name: 'email', type: 'text', required: true },
      ],
    },
  ],
  endpoints: [
    { method: 'GET', path: '/api/items', auth: true, description: 'List items for the signed-in user' },
  ],
  screens: [
    { name: 'Home dashboard', path: '/dashboard', description: 'Main workspace view' },
  ],
};

function normalizeFramework(raw: unknown): FrameworkValue {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'fastify') return 'fastify';
  if (v === 'next' || v === 'nextjs' || v === 'next.js') return 'next';
  return 'express';
}

function normalizeDb(raw: unknown): DbValue {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'supabase') return 'supabase';
  if (v === 'mongo' || v === 'mongodb' || v === 'mongoose') return 'mongo';
  return 'postgres';
}

function normalizeAuth(raw: unknown): AuthValue {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'clerk') return 'clerk';
  if (v === 'nextauth' || v === 'next-auth' || v === 'auth.js' || v === 'session') return 'nextauth';
  return 'jwt';
}

function safeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function draftFromJson(raw: string): BuilderDraft | null {
  try {
    const obj = JSON.parse(raw) as Record<string, any>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const stack = obj.stack ?? {};
    const schema = Array.isArray(obj.schema) ? obj.schema : [];
    const endpoints = Array.isArray(obj.endpoints) ? obj.endpoints : [];
    const screens = Array.isArray(obj.screens) ? obj.screens : [];
    return {
      appName: typeof obj.appName === 'string' ? obj.appName : '',
      description: typeof obj.description === 'string' ? obj.description : '',
      framework: normalizeFramework(stack.framework),
      db: normalizeDb(stack.db),
      auth: normalizeAuth(stack.auth),
      tables: schema.map((t: any) => ({
        table: String(t?.table ?? ''),
        columns: Array.isArray(t?.columns)
          ? t.columns.map((c: any) => ({
              name: String(c?.name ?? ''),
              type: String(c?.type ?? 'text'),
              required: Boolean(c?.required ?? true),
            }))
          : [],
      })),
      endpoints: endpoints.map((e: any) => ({
        method: String(e?.method ?? 'GET').trim().toUpperCase() || 'GET',
        path: String(e?.path ?? '/api/'),
        auth: Boolean(e?.auth),
        description: String(e?.description ?? ''),
      })),
      screens: screens.map((s: any) => ({
        name: String(s?.name ?? ''),
        path: String(s?.path ?? '/'),
        description: String(s?.description ?? s?.components ?? ''),
      })),
    };
  } catch {
    return null;
  }
}

function draftToJson(d: BuilderDraft, existingRaw: string): string {
  let base: Record<string, any> = {};
  try {
    const parsed = JSON.parse(existingRaw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed;
  } catch {
    base = {};
  }
  const features = base.features && typeof base.features === 'object'
    ? base.features
    : {
        authentication: d.auth ? [`${d.auth} user authentication`] : [],
        core: d.endpoints.map((e) => e.description || `${e.method} ${e.path}`).filter(Boolean),
        screens: d.screens.map((s) => `${s.name}: ${s.description || s.path}`).filter(Boolean),
      };

  return JSON.stringify(
    {
      ...base,
      appName: d.appName || 'Untitled App',
      description: d.description || 'Built with Build Coach.',
      stack: { framework: d.framework, db: d.db, auth: d.auth },
      schema: d.tables,
      endpoints: d.endpoints,
      screens: d.screens.map((s) => ({
        name: s.name,
        path: s.path,
        ...(s.description ? { components: s.description } : {}),
      })),
      features,
    },
    null,
    2,
  );
}

function isOpenApiObject(obj: Record<string, unknown>): boolean {
  if (typeof obj.openapi === 'string' || typeof obj.swagger === 'string') return true;
  if (obj.paths && typeof obj.paths === 'object' && !Array.isArray(obj.paths) && !('appName' in obj) && !Array.isArray(obj.endpoints)) {
    return true;
  }
  return false;
}

function importBannerMeta(status: ImportBannerState): { badge: string; detail: string; tone: 'mint' | 'cobalt' | 'orange' } {
  switch (status.origin) {
    case 'buildx':
      return {
        badge: 'LOADED FROM BUILDX',
        detail: status.sourceBuildx?.id ? `Imported project ${status.sourceBuildx.id} from BuildX.` : 'Imported blueprint from BuildX.',
        tone: 'mint',
      };
    case 'generated':
      return {
        badge: status.source === 'llm' ? 'COMPILED VIA LLM' : 'COMPILED VIA OFFLINE TEMPLATE',
        detail:
          status.source === 'llm'
            ? 'Synthesized by your configured LLM provider. Inspect or refine below before creating.'
            : 'Compiled deterministically via offline domain templates (no LLM required).',
        tone: 'orange',
      };
    case 'openapi':
      return {
        badge: 'IMPORTED OPENAPI SPEC',
        detail: 'Converted OpenAPI endpoints and schemas into a Build Coach blueprint.',
        tone: 'cobalt',
      };
    case 'schema':
      return {
        badge: 'IMPORTED SQL / PRISMA SCHEMA',
        detail: 'Converted database tables and models into starter blueprint steps.',
        tone: 'cobalt',
      };
    case 'ast-inferred':
      return {
        badge: 'INFERRED FROM CODE ZIP',
        detail: 'Reverse-engineered stack, tables, routes, and screens directly from repository AST.',
        tone: 'cobalt',
      };
    case 'zip-embedded':
      return {
        badge: 'LOADED EMBEDDED ZIP SPEC',
        detail: 'Extracted blueprint/spec directly from the uploaded ZIP archive.',
        tone: 'mint',
      };
  }
}

function RecentWorkspaceCard({
  item,
  data,
  isError,
  onRemove,
}: {
  item: RecentProject;
  data: ProjectDTO | undefined;
  isError?: boolean | undefined;
  onRemove: () => void;
}) {
  const pct = data && data.progress.total > 0 ? Math.round((data.progress.complete / data.progress.total) * 100) : null;

  return (
    <m.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.12 } }}
      transition={{ duration: 0.16, ease: 'easeOut' }}
    >
      <MachinedPlate tiltDeg={3.5} className="hw-panel group flex items-start justify-between gap-2 p-3">
      <Link to={`/p/${item.id}`} className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-semibold text-[var(--ink)] group-hover:text-[var(--signal-cobalt)]">{data?.name ?? item.name}</span>
          {data?.latestScore?.percent !== null && data?.latestScore?.percent !== undefined ? (
            <span className="shrink-0 rounded-[3px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)] tabular-nums">
              {scoreText(data.latestScore)}
            </span>
          ) : isError ? (
            <span className="shrink-0 rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
              MISSING
            </span>
          ) : null}
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[var(--ink-2)]">
            {data.stack.framework && <span className="rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5">{data.stack.framework}</span>}
            {data.stack.db && <span className="rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5">{data.stack.db}</span>}
            {pct !== null && (
              <span className="text-[var(--ink-muted)] tabular-nums">{data.progress.complete}/{data.progress.total} ({pct}%)</span>
            )}
          </div>
        )}
        <div className="font-mono text-[11px] text-[var(--ink-muted)]">opened {formatWhen(item.openedAt)}</div>
      </Link>
      <button
        type="button"
        aria-label={`Remove ${item.name} from recent list`}
        onClick={onRemove}
        className="relative z-20 rounded p-1 text-[var(--ink-muted)] opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 hover:text-[var(--signal-crimson)] transition"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
      </MachinedPlate>
    </m.div>
  );
}

export function NewProjectPage() {
  useDocumentTitle('Start a project');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const buildxTarget = (searchParams.get('buildxUrl') || searchParams.get('buildxId') || '').trim();
  const hasInitialSpecParam = Boolean(searchParams.get('template') || buildxTarget);

  const [text, setText] = useState('');
  const [debouncedText, setDebouncedText] = useState('');
  const [editorMode, setEditorMode] = useState<StudioTab>(hasInitialSpecParam ? 'json' : 'idea');
  const [visualError, setVisualError] = useState('');
  const [draft, setDraft] = useState<BuilderDraft>(DEFAULT_DRAFT);
  const [profile, setProfile] = useState<Profile>('editor-agent');
  const [recent, refreshRecent] = useRecentProjects();
  const [savedLink, setSavedLink] = useState('');
  const [linkError, setLinkError] = useState('');

  // Describe Idea state
  const [ideaText, setIdeaText] = useState('');
  const [ideaFramework, setIdeaFramework] = useState<'' | FrameworkValue>('');
  const [ideaDb, setIdeaDb] = useState<'' | DbValue>('');
  const [ideaAuth, setIdeaAuth] = useState<'' | AuthValue>('');

  // Import tools / BuildX companion state
  const [showBuildx, setShowBuildx] = useState(false);
  const [buildxInput, setBuildxInput] = useState(buildxTarget);
  const [buildxAutoLoading, setBuildxAutoLoading] = useState(false);
  const [buildxFetchError, setBuildxFetchError] = useState<Error | null>(null);
  const [importError, setImportError] = useState<Error | null>(null);
  const [importStatus, setImportStatus] = useState<ImportBannerState | null>(null);
  const autoFetchedBuildxRef = useRef<string | null>(null);

  const applyImportedBlueprint = useCallback(
    (res: BlueprintImportResponseDTO, nextTab: StudioTab = 'json') => {
      playHardwareTick('chime');
      setVisualError('');
      setImportError(null);
      setBuildxFetchError(null);
      setText(res.blueprintJson);
      const parsed = draftFromJson(res.blueprintJson);
      if (parsed) setDraft(parsed);
      setImportStatus({
        origin: res.origin,
        source: res.source,
        sourceBuildx: res.sourceBuildx,
        warnings: res.warnings,
      });
      setEditorMode(nextTab);
    },
    [],
  );

  useEffect(() => {
    const tplId = searchParams.get('template');
    if (!tplId) return;
    const match = BLUEPRINT_TEMPLATES.find((t) => t.id === tplId);
    if (match) {
      setVisualError('');
      setImportStatus(null);
      setText(match.json);
      const parsed = draftFromJson(match.json);
      if (parsed) setDraft(parsed);
      setEditorMode('json');
    }
  }, [searchParams]);

  useEffect(() => {
    if (!buildxTarget) return;
    if (autoFetchedBuildxRef.current === buildxTarget) return;
    autoFetchedBuildxRef.current = buildxTarget;
    setBuildxInput(buildxTarget);
    setEditorMode('json');
    setBuildxFetchError(null);
    setImportError(null);
    setBuildxAutoLoading(true);
    api
      .importBuildx(buildxTarget)
      .then((res) => {
        applyImportedBlueprint(res, 'json');
        toast.success('Loaded blueprint from BuildX');
      })
      .catch((err) => {
        setBuildxFetchError(err instanceof Error ? err : new Error('Could not reach BuildX.'));
        setShowBuildx(true);
      })
      .finally(() => {
        setBuildxAutoLoading(false);
      });
  }, [buildxTarget, applyImportedBlueprint]);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedText(text.trim()), 320);
    return () => window.clearTimeout(id);
  }, [text]);

  const preview = useQuery({
    queryKey: ['bp-preview', debouncedText],
    queryFn: () => api.previewBlueprint(debouncedText),
    enabled: debouncedText.length > 10,
    retry: false,
  });

  const visibleRecent = recent.slice(0, 8);
  const liveRecent = useQueries({
    queries: visibleRecent.map((r) => ({
      queryKey: ['project', r.id],
      queryFn: () => api.project(r.id),
      retry: false,
      staleTime: 30_000,
    })),
  });

  function switchTab(next: string) {
    playHardwareTick('tick');
    if (next === 'visual') {
      if (text.trim() === '') {
        setVisualError('');
        setDraft(DEFAULT_DRAFT);
        setText(draftToJson(DEFAULT_DRAFT, ''));
        setEditorMode('visual');
        return;
      }
      const parsed = draftFromJson(text);
      if (!parsed) {
        setVisualError('Fix JSON syntax first before opening Visual Builder, or click Reset to blank draft.');
        return;
      }
      setVisualError('');
      setDraft(parsed);
      setEditorMode('visual');
    } else if (next === 'idea') {
      setVisualError('');
      setEditorMode('idea');
    } else {
      setVisualError('');
      setEditorMode('json');
    }
  }

  function updateDraft(updater: (prev: BuilderDraft) => BuilderDraft) {
    setDraft((prev) => {
      const next = updater(prev);
      setText(draftToJson(next, text));
      return next;
    });
  }

  function openSavedLink(e: React.FormEvent) {
    e.preventDefault();
    const match = savedLink.trim().match(/([a-f0-9]{32})/i);
    if (!match) {
      setLinkError('Paste a valid Build Coach project link or 32-character project ID.');
      return;
    }
    setLinkError('');
    navigate(`/p/${match[1]!.toLowerCase()}`);
  }

  const generateBp = useMutation({
    mutationFn: () => {
      const stack: { framework?: string; db?: string; auth?: string } = {};
      if (ideaFramework) stack.framework = ideaFramework;
      if (ideaDb) stack.db = ideaDb;
      if (ideaAuth) stack.auth = ideaAuth;
      return api.generateBlueprint(ideaText.trim(), Object.keys(stack).length > 0 ? stack : undefined);
    },
    onSuccess: (res) => {
      applyImportedBlueprint(res, 'json');
      toast.success(
        res.source === 'llm' ? 'Blueprint compiled via LLM' : 'Blueprint compiled via offline template',
      );
    },
  });

  const importSpecMut = useMutation({
    mutationFn: ({ rawText, filename }: { rawText: string; filename?: string }) =>
      api.importSpec(rawText, filename),
    onSuccess: (res) => {
      applyImportedBlueprint(res, 'json');
      toast.success(res.origin === 'openapi' ? 'Imported OpenAPI spec' : 'Imported schema into blueprint');
    },
    onError: (err) => {
      setImportError(err instanceof Error ? err : new Error('Could not import that specification file.'));
    },
  });

  const inferZipMut = useMutation({
    mutationFn: (file: File) => api.inferBlueprintFromZip(file),
    onSuccess: (res) => {
      applyImportedBlueprint(res, 'json');
      toast.success(
        res.origin === 'zip-embedded'
          ? 'Loaded embedded blueprint from ZIP'
          : 'Inferred blueprint from repository AST',
      );
    },
    onError: (err) => {
      setImportError(err instanceof Error ? err : new Error('Could not infer a blueprint from that ZIP.'));
    },
  });

  const importBuildxMut = useMutation({
    mutationFn: (urlOrId: string) => api.importBuildx(urlOrId),
    onSuccess: (res) => {
      applyImportedBlueprint(res, 'json');
      toast.success('Loaded blueprint from BuildX');
    },
    onError: (err) => {
      setBuildxFetchError(err instanceof Error ? err : new Error('Could not load blueprint from BuildX.'));
    },
  });

  const create = useMutation({
    mutationFn: () => api.createProject(text, profile),
    onSuccess: ({ project }) => {
      playHardwareTick('chime');
      remember(project);
      toast.success(`Created workspace "${project.name}"`);
      navigate(`/p/${project.id}`);
    },
  });

  async function onSpecFile(file: File | undefined) {
    if (!file) return;
    setVisualError('');
    setImportError(null);
    const rawText = await file.text();
    const lower = file.name.toLowerCase();

    if (lower.endsWith('.sql') || lower.endsWith('.prisma')) {
      importSpecMut.mutate({ rawText, filename: file.name });
      return;
    }

    try {
      const parsedJson = JSON.parse(rawText) as unknown;
      if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        if (isOpenApiObject(parsedJson as Record<string, unknown>)) {
          importSpecMut.mutate({ rawText, filename: file.name });
          return;
        }
        setText(rawText);
        const nextDraft = draftFromJson(rawText);
        if (nextDraft) setDraft(nextDraft);
        setImportStatus(null);
        setEditorMode('json');
        playHardwareTick('tick');
        return;
      }
    } catch {
      if (!lower.endsWith('.json')) {
        importSpecMut.mutate({ rawText, filename: file.name });
        return;
      }
    }

    setText(rawText);
    setImportStatus(null);
    setEditorMode('json');
  }

  function onInferZipFile(file: File | undefined) {
    if (!file) return;
    setVisualError('');
    setImportError(null);
    inferZipMut.mutate(file);
  }

  function triggerBuildxFetch() {
    const target = buildxInput.trim();
    if (!target || importBuildxMut.isPending) return;
    setBuildxFetchError(null);
    importBuildxMut.mutate(target);
  }

  const bannerInfo = importStatus ? importBannerMeta(importStatus) : null;
  const buildxSourceLink = safeHttpUrl(importStatus?.sourceBuildx?.url);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--seam)] pb-6">
        <div className="space-y-1.5">
          <div className="font-mono text-[11px] font-semibold text-[var(--ink-muted)]">PATCHBAY STUDIO // SPEC COMPILER</div>
          <h1 id="start-title" className="text-3xl font-bold tracking-tight text-[var(--ink)]">Start a project</h1>
          <p className="text-sm text-[var(--ink-2)] max-w-2xl">
            Describe your app, build specs visually, infer from an existing repo ZIP, import OpenAPI/SQL/Prisma, or pull optionally from BuildX.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {BLUEPRINT_TEMPLATES.filter((tpl) => tpl.id !== 'shop').map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => {
                playHardwareTick('tick');
                setVisualError('');
                setImportError(null);
                setImportStatus(null);
                setText(tpl.json);
                const parsed = draftFromJson(tpl.json);
                if (parsed) setDraft(parsed);
                if (editorMode === 'idea') setEditorMode('json');
              }}
              className="hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
            >
              <Layers className="h-3 w-3 text-[var(--signal-orange)]" />
              <span>{tpl.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-12 items-start">
        <section aria-labelledby="start-title" className="min-w-0 lg:col-span-7 space-y-6">
          <form
            className="hw-panel p-5 sm:p-6 space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
            noValidate
          >
            <Tabs.Root value={editorMode} onValueChange={switchTab}>
              <div className="space-y-3 border-b border-[var(--seam)] pb-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Tabs.List className="hw-groove inline-flex max-w-full flex-wrap p-1 text-xs gap-1">
                    {(
                      [
                        {
                          id: 'idea' as const,
                          label: 'Describe Idea',
                          icon: <Sparkles className="relative z-10 h-3.5 w-3.5 text-[var(--signal-orange)]" />,
                        },
                        {
                          id: 'json' as const,
                          label: 'Raw JSON',
                          icon: <FileJson className="relative z-10 h-3.5 w-3.5 text-[var(--signal-cobalt)]" />,
                        },
                        {
                          id: 'visual' as const,
                          label: 'Visual Builder',
                          icon: <Wrench className="relative z-10 h-3.5 w-3.5" />,
                        },
                      ] as const
                    ).map((tab) => {
                      const active = editorMode === tab.id;
                      return (
                        <Tabs.Trigger
                          key={tab.id}
                          value={tab.id}
                          className={`relative inline-flex items-center gap-1.5 rounded-[3px] px-3 py-1 font-mono text-[11px] font-medium transition-colors cursor-pointer ${
                            active ? 'text-[var(--ink)] font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {active && (
                            <m.span
                              layoutId="studio-mode-pill"
                              transition={{ type: 'spring', stiffness: 680, damping: 42 }}
                              className="hw-key pointer-events-none absolute inset-0"
                            />
                          )}
                          {tab.icon}
                          <span className="relative z-10">{tab.label}</span>
                        </Tabs.Trigger>
                      );
                    })}
                  </Tabs.List>

                  <button
                    type="button"
                    onClick={() => {
                      playHardwareTick('tick');
                      setVisualError('');
                      setImportError(null);
                      setImportStatus(null);
                      setText(SAMPLE_BLUEPRINT);
                      const parsed = draftFromJson(SAMPLE_BLUEPRINT);
                      if (parsed) setDraft(parsed);
                      if (editorMode === 'idea') setEditorMode('json');
                    }}
                    className="hw-key inline-flex h-8 items-center gap-1.5 border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-2.5 font-mono text-xs font-semibold text-[var(--ink)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                    <span>Use the sample shop blueprint</span>
                  </button>
                </div>

                {/* Import from Repo / Spec / BuildX tools row */}
                <div className="hw-bay p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold text-[var(--ink-muted)]">
                      IMPORT FROM REPO / SPEC / BUILDX
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        htmlFor="blueprint-file"
                        className="hw-key inline-flex h-8 cursor-pointer items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
                      >
                        {importSpecMut.isPending ? (
                          <MatrixLedSpinner size="sm" tone="cobalt" decorative />
                        ) : (
                          <Upload className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        )}
                        <span>{importSpecMut.isPending ? 'Importing spec…' : 'Choose Spec (.json / .sql / .prisma)'}</span>
                      </label>
                      <input
                        id="blueprint-file"
                        className="sr-only"
                        type="file"
                        accept=".json,.sql,.prisma,application/json,text/plain"
                        onChange={(e) => {
                          void onSpecFile(e.target.files?.[0]);
                          e.currentTarget.value = '';
                        }}
                      />

                      <label
                        htmlFor="infer-zip-file"
                        className="hw-key inline-flex h-8 cursor-pointer items-center gap-1.5 px-2.5 font-mono text-xs font-medium"
                      >
                        {inferZipMut.isPending ? (
                          <MatrixLedSpinner size="sm" tone="cobalt" decorative />
                        ) : (
                          <FileArchive className="h-3.5 w-3.5 text-[var(--signal-cobalt)]" />
                        )}
                        <span>{inferZipMut.isPending ? 'Inferring ZIP…' : 'Infer from Code ZIP'}</span>
                      </label>
                      <input
                        id="infer-zip-file"
                        className="sr-only"
                        type="file"
                        accept=".zip,application/zip"
                        onChange={(e) => {
                          onInferZipFile(e.target.files?.[0]);
                          e.currentTarget.value = '';
                        }}
                      />

                      <button
                        type="button"
                        aria-expanded={showBuildx}
                        onClick={() => {
                          playHardwareTick('tick');
                          setShowBuildx((v) => !v);
                        }}
                        className={`hw-key inline-flex h-8 items-center gap-1.5 px-2.5 font-mono text-xs font-medium ${
                          showBuildx ? 'border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)]' : ''
                        }`}
                      >
                        <Link2 className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        <span>Import from BuildX</span>
                      </button>
                    </div>
                  </div>

                  {importError && <ErrorBox error={importError} />}

                  {buildxAutoLoading && (
                    <div className="flex items-center gap-2.5 rounded-[4px] border border-[var(--signal-cobalt)] bg-[var(--signal-cobalt-soft)] px-3 py-2 font-mono text-xs text-[var(--ink)]">
                      <MatrixLedSpinner size="sm" tone="cobalt" decorative />
                      <span>FETCHING BLUEPRINT FROM BUILDX…</span>
                    </div>
                  )}

                  <SmoothCollapse open={showBuildx}>
                    <div className="border-t border-[var(--seam)] pt-2.5 space-y-2.5">
                      <label htmlFor="buildx-url-or-id" className="block font-mono text-[10px] font-semibold text-[var(--ink-2)]">
                        OPTIONAL // BUILDX URL OR PROJECT ID
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <input
                          id="buildx-url-or-id"
                          type="text"
                          value={buildxInput}
                          onChange={(e) => setBuildxInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              triggerBuildxFetch();
                            }
                          }}
                          placeholder="https://buildx.example/projects/abc123 or project-id"
                          className="hw-input min-w-[14rem] flex-1 px-3 py-1.5 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={triggerBuildxFetch}
                          disabled={buildxInput.trim() === '' || importBuildxMut.isPending}
                          className="hw-key inline-flex h-8 items-center gap-1.5 px-3 font-mono text-xs font-semibold"
                        >
                          {importBuildxMut.isPending && <MatrixLedSpinner size="sm" tone="cobalt" decorative />}
                          <span>{importBuildxMut.isPending ? 'Fetching…' : 'Fetch'}</span>
                        </button>
                      </div>
                      {buildxFetchError && (
                        <div className="space-y-2">
                          <ErrorBox error={buildxFetchError} />
                          <div className="rounded-[4px] border border-[var(--signal-amber)] bg-[var(--signal-amber-soft)] p-3 text-xs text-[var(--ink)] space-y-1">
                            <p className="font-semibold">BuildX blueprint private or unreachable? Recover in one click:</p>
                            <ul className="list-disc pl-4 space-y-0.5 text-[var(--ink-2)]">
                              <li>In BuildX, export or copy the Blueprint JSON and paste it into <strong>Raw JSON</strong> (or load via <strong>Choose Spec</strong>).</li>
                              <li>Or continue standalone using <strong>Describe Idea</strong> or <strong>Infer from Code ZIP</strong> above.</li>
                            </ul>
                          </div>
                        </div>
                      )}
                    </div>
                  </SmoothCollapse>
                </div>
              </div>

              {bannerInfo && (
                <div className="mt-3 rounded-[4px] border border-[var(--seam-strong)] bg-[var(--chassis)] p-3 text-xs text-[var(--ink)] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--ink)]">
                        <OpticalLed tone={bannerInfo.tone} size="xs" />
                        <span>{bannerInfo.badge}</span>
                      </span>
                      <span className="text-[var(--ink-2)]">{bannerInfo.detail}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {buildxSourceLink && (
                        <a
                          href={buildxSourceLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hw-key inline-flex h-6 items-center gap-1 px-2 font-mono text-[10px] font-semibold"
                        >
                          <span>Open in BuildX</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </a>
                      )}
                      {editorMode !== 'visual' && (
                        <button
                          type="button"
                          onClick={() => switchTab('visual')}
                          className="hw-key inline-flex h-6 items-center gap-1 px-2 font-mono text-[10px] font-semibold"
                        >
                          <Wrench className="h-3 w-3" />
                          <span>Visual Builder</span>
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Dismiss status notice"
                        onClick={() => setImportStatus(null)}
                        className="p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {importStatus?.warnings && importStatus.warnings.length > 0 && (
                    <ul className="list-disc pl-5 text-[11px] text-[var(--signal-amber-ink)] space-y-0.5">
                      {importStatus.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {visualError && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] px-3 py-2 text-xs text-[var(--ink)]">
                  <span>{visualError}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setVisualError('');
                      setDraft(DEFAULT_DRAFT);
                      setText(draftToJson(DEFAULT_DRAFT, ''));
                      setEditorMode('visual');
                    }}
                    className="hw-key px-2 py-0.5 font-mono text-[11px] font-semibold"
                  >
                    Reset to blank draft
                  </button>
                </div>
              )}

              <Tabs.Content value="idea" className="pt-4 space-y-4 focus:outline-none">
                <MechanicalShutter key="editor-idea" direction="horizontal" duration={0.2} className="space-y-4">
                  <div className="flex items-center justify-between font-mono text-xs">
                    <label htmlFor="idea-prompt" className="font-semibold text-[var(--ink)]">DESCRIBE YOUR APP IDEA</label>
                    <span className="text-[var(--ink-muted)] tabular-nums">
                      {ideaText.trim().length > 0 ? `${ideaText.trim().length.toLocaleString()} chars` : 'PLAIN ENGLISH'}
                    </span>
                  </div>
                  <textarea
                    id="idea-prompt"
                    rows={6}
                    value={ideaText}
                    onChange={(e) => setIdeaText(e.target.value)}
                    placeholder="Example: A multi-tenant team task board with projects, comments, file attachments, JWT login, and an admin audit feed."
                    className="hw-input w-full px-3.5 py-3 text-sm leading-relaxed"
                  />

                  <div className="space-y-1.5">
                    <span className="block font-mono text-[11px] font-medium text-[var(--ink-2)]">OPTIONAL STACK PREFERENCES</span>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <select
                        aria-label="Preferred Framework"
                        value={ideaFramework}
                        onChange={(e) => setIdeaFramework(e.target.value as '' | FrameworkValue)}
                        className="hw-input px-2.5 py-2 font-mono text-xs"
                      >
                        <option value="">Framework: Auto</option>
                        <option value="express">express</option>
                        <option value="fastify">fastify</option>
                        <option value="next">next</option>
                      </select>
                      <select
                        aria-label="Preferred Database"
                        value={ideaDb}
                        onChange={(e) => setIdeaDb(e.target.value as '' | DbValue)}
                        className="hw-input px-2.5 py-2 font-mono text-xs"
                      >
                        <option value="">Database: Auto</option>
                        <option value="postgres">postgres</option>
                        <option value="supabase">supabase</option>
                        <option value="mongo">mongo</option>
                      </select>
                      <select
                        aria-label="Preferred Auth"
                        value={ideaAuth}
                        onChange={(e) => setIdeaAuth(e.target.value as '' | AuthValue)}
                        className="hw-input px-2.5 py-2 font-mono text-xs"
                      >
                        <option value="">Auth: Auto</option>
                        <option value="jwt">jwt</option>
                        <option value="clerk">clerk</option>
                        <option value="nextauth">nextauth</option>
                      </select>
                    </div>
                  </div>

                  {generateBp.isError && <ErrorBox error={generateBp.error} />}

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      disabled={ideaText.trim().length < 3 || generateBp.isPending}
                      aria-busy={generateBp.isPending}
                      onClick={() => generateBp.mutate()}
                      className="hw-key-primary inline-flex h-9 items-center gap-1.5 px-4 font-mono text-xs font-semibold"
                    >
                      {generateBp.isPending ? (
                        <MatrixLedSpinner size="sm" tone="orange" decorative />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      <span>{generateBp.isPending ? 'Compiling Blueprint…' : 'Compile Blueprint'}</span>
                    </button>
                    <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                      Uses configured LLM or offline templates automatically
                    </span>
                  </div>
                </MechanicalShutter>
              </Tabs.Content>

              <Tabs.Content value="json" className="pt-4 space-y-2 focus:outline-none">
                <MechanicalShutter key="editor-json" direction="horizontal" duration={0.2} className="space-y-2">
                <div className="flex items-center justify-between font-mono text-xs">
                  <label htmlFor="blueprint" className="font-semibold text-[var(--ink)]">BLUEPRINT JSON</label>
                  <span className="text-[var(--ink-muted)] tabular-nums">
                    {text.length > 0 ? `${text.length.toLocaleString()} chars` : 'EMPTY SPEC'}
                  </span>
                </div>
                <textarea
                  id="blueprint"
                  name="blueprint"
                  rows={11}
                  value={text}
                  onChange={(e) => {
                    setVisualError('');
                    setText(e.target.value);
                  }}
                  spellCheck={false}
                  autoComplete="off"
                  aria-describedby="blueprint-help"
                  placeholder='{ "appName": "Corner Shop" }'
                  className="hw-lcd w-full p-3.5 font-mono text-xs leading-relaxed text-[var(--lcd-ink)] placeholder:text-[var(--lcd-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--signal-cobalt)]"
                />
                <p id="blueprint-help" className="text-xs text-[var(--ink-muted)]">
                  Starts with {'{'} and ends with {'}'}. Starter code and diagrams in the file are ignored and not kept.
                </p>
                </MechanicalShutter>
              </Tabs.Content>

              <Tabs.Content value="visual" className="pt-4 space-y-5 focus:outline-none">
                <MechanicalShutter key="editor-visual" direction="horizontal" duration={0.2} className="space-y-5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="font-mono text-[11px] font-medium text-[var(--ink-2)]">APP NAME</label>
                    <input
                      type="text"
                      value={draft.appName}
                      onChange={(e) => updateDraft((d) => ({ ...d, appName: e.target.value }))}
                      className="hw-input w-full px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-mono text-[11px] font-medium text-[var(--ink-2)]">STACK PATCHBAY</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      <select
                        aria-label="Framework"
                        value={draft.framework}
                        onChange={(e) => updateDraft((d) => ({ ...d, framework: normalizeFramework(e.target.value) }))}
                        className="hw-input px-2 py-2 font-mono text-xs"
                      >
                        <option value="express">express</option>
                        <option value="fastify">fastify</option>
                        <option value="next">next</option>
                      </select>
                      <select
                        aria-label="Database"
                        value={draft.db}
                        onChange={(e) => updateDraft((d) => ({ ...d, db: normalizeDb(e.target.value) }))}
                        className="hw-input px-2 py-2 font-mono text-xs"
                      >
                        <option value="postgres">postgres</option>
                        <option value="supabase">supabase</option>
                        <option value="mongo">mongo</option>
                      </select>
                      <select
                        aria-label="Auth"
                        value={draft.auth}
                        onChange={(e) => updateDraft((d) => ({ ...d, auth: normalizeAuth(e.target.value) }))}
                        className="hw-input px-2 py-2 font-mono text-xs"
                      >
                        <option value="jwt">jwt</option>
                        <option value="clerk">clerk</option>
                        <option value="nextauth">nextauth</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-mono text-[11px] font-medium text-[var(--ink-2)]">DESCRIPTION</label>
                  <input
                    type="text"
                    value={draft.description}
                    onChange={(e) => updateDraft((d) => ({ ...d, description: e.target.value }))}
                    className="hw-input w-full px-3 py-2 text-xs"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-2)]">DATABASE TABLES ({draft.tables.length})</span>
                    <button
                      type="button"
                      onClick={() => updateDraft((d) => ({
                        ...d,
                        tables: [...d.tables, { table: 'records', columns: [{ name: 'id', type: 'uuid', required: true }] }],
                      }))}
                      className="hw-key inline-flex items-center gap-1 px-2 py-1 font-mono text-[11px]"
                    >
                      <Plus className="h-3 w-3" /> Add table
                    </button>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                    {draft.tables.map((t, ti) => (
                      <div key={ti} className="hw-bay p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={t.table}
                            aria-label={`Table ${ti + 1} name`}
                            onChange={(e) => updateDraft((d) => ({
                              ...d,
                              tables: d.tables.map((x, idx) => idx === ti ? { ...x, table: e.target.value } : x),
                            }))}
                            className="hw-input flex-1 px-2 py-1 font-mono text-xs"
                            placeholder="table_name"
                          />
                          <button
                            type="button"
                            onClick={() => updateDraft((d) => ({
                              ...d,
                              tables: d.tables.map((x, idx) => idx === ti ? { ...x, columns: [...x.columns, { name: 'name', type: 'text', required: true }] } : x),
                            }))}
                            className="hw-key px-2 py-1 font-mono text-[11px]"
                          >
                            + Col
                          </button>
                          <button
                            type="button"
                            aria-label="Remove table"
                            onClick={() => updateDraft((d) => ({ ...d, tables: d.tables.filter((_, idx) => idx !== ti) }))}
                            className="p-1 text-[var(--ink-muted)] hover:text-[var(--signal-crimson)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {t.columns.map((c, ci) => (
                            <div key={ci} className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--seam-strong)] bg-[var(--chassis-raised)] p-1">
                              <input
                                type="text"
                                aria-label={`Table ${ti + 1} column ${ci + 1} name`}
                                value={c.name}
                                onChange={(e) => updateDraft((d) => ({
                                  ...d,
                                  tables: d.tables.map((x, idx) => idx === ti ? {
                                    ...x,
                                    columns: x.columns.map((col, cIdx) => cIdx === ci ? { ...col, name: e.target.value } : col),
                                  } : x),
                                }))}
                                className="w-20 bg-transparent px-1 font-mono text-[11px] text-[var(--ink)] focus:outline-none"
                              />
                              <select
                                aria-label={`Table ${ti + 1} column ${ci + 1} type`}
                                value={c.type}
                                onChange={(e) => updateDraft((d) => ({
                                  ...d,
                                  tables: d.tables.map((x, idx) => idx === ti ? {
                                    ...x,
                                    columns: x.columns.map((col, cIdx) => cIdx === ci ? { ...col, type: e.target.value } : col),
                                  } : x),
                                }))}
                                className="bg-transparent font-mono text-[11px] text-[var(--signal-cobalt)] focus:outline-none"
                              >
                                <option value="uuid">uuid</option>
                                <option value="text">text</option>
                                <option value="integer">integer</option>
                                <option value="boolean">boolean</option>
                                <option value="timestamp">timestamp</option>
                              </select>
                              <button
                                type="button"
                                aria-label={`Remove column ${c.name}`}
                                onClick={() => updateDraft((d) => ({
                                  ...d,
                                  tables: d.tables.map((x, idx) => idx === ti ? {
                                    ...x,
                                    columns: x.columns.filter((_, cIdx) => cIdx !== ci),
                                  } : x),
                                }))}
                                className="px-0.5 font-mono text-[10px] text-[var(--ink-muted)] hover:text-[var(--signal-crimson)]"
                              >
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-2)]">API ENDPOINTS ({draft.endpoints.length})</span>
                    <button
                      type="button"
                      onClick={() => updateDraft((d) => ({
                        ...d,
                        endpoints: [...d.endpoints, { method: 'GET', path: '/api/records', auth: true, description: 'List records' }],
                      }))}
                      className="hw-key inline-flex items-center gap-1 px-2 py-1 font-mono text-[11px]"
                    >
                      <Plus className="h-3 w-3" /> Add endpoint
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {draft.endpoints.map((ep, ei) => (
                      <div key={ei} className="hw-bay space-y-2 p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Endpoint ${ei + 1} method`}
                            value={ep.method}
                            onChange={(e) => updateDraft((d) => ({
                              ...d,
                              endpoints: d.endpoints.map((x, idx) => idx === ei ? { ...x, method: e.target.value } : x),
                            }))}
                            className="hw-input px-2 py-1 font-mono text-xs font-semibold text-[var(--signal-cobalt)]"
                          >
                            <option value="GET">GET</option>
                            <option value="POST">POST</option>
                            <option value="PUT">PUT</option>
                            <option value="PATCH">PATCH</option>
                            <option value="DELETE">DELETE</option>
                          </select>
                          <input
                            type="text"
                            value={ep.path}
                            aria-label={`Endpoint ${ei + 1} path`}
                            onChange={(e) => updateDraft((d) => ({
                              ...d,
                              endpoints: d.endpoints.map((x, idx) => idx === ei ? { ...x, path: e.target.value } : x),
                            }))}
                            className="hw-input min-w-[8rem] flex-1 px-2 py-1 font-mono text-xs"
                          />
                          <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--ink-2)] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={ep.auth}
                              onChange={(e) => updateDraft((d) => ({
                                ...d,
                                endpoints: d.endpoints.map((x, idx) => idx === ei ? { ...x, auth: e.target.checked } : x),
                              }))}
                              className="accent-[var(--signal-orange)]"
                            />
                            AUTH
                          </label>
                          <button
                            type="button"
                            aria-label="Remove endpoint"
                            onClick={() => updateDraft((d) => ({ ...d, endpoints: d.endpoints.filter((_, idx) => idx !== ei) }))}
                            className="p-1 text-[var(--ink-muted)] hover:text-[var(--signal-crimson)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={ep.description}
                          aria-label={`Endpoint ${ei + 1} description`}
                          placeholder="What this route does"
                          onChange={(e) => updateDraft((d) => ({
                            ...d,
                            endpoints: d.endpoints.map((x, idx) => idx === ei ? { ...x, description: e.target.value } : x),
                          }))}
                          className="hw-input w-full px-2 py-1 text-xs"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-2)]">UI SCREENS ({draft.screens.length})</span>
                    <button
                      type="button"
                      onClick={() => updateDraft((d) => ({
                        ...d,
                        screens: [...d.screens, { name: 'Detail view', path: '/items/:id', description: 'Show record details' }],
                      }))}
                      className="hw-key inline-flex items-center gap-1 px-2 py-1 font-mono text-[11px]"
                    >
                      <Plus className="h-3 w-3" /> Add screen
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {draft.screens.map((sc, si) => (
                      <div key={si} className="hw-bay space-y-2 p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={sc.name}
                            aria-label={`Screen ${si + 1} name`}
                            placeholder="Screen name"
                            onChange={(e) => updateDraft((d) => ({
                              ...d,
                              screens: d.screens.map((x, idx) => idx === si ? { ...x, name: e.target.value } : x),
                            }))}
                            className="hw-input min-w-[7rem] flex-1 px-2 py-1 text-xs font-medium"
                          />
                          <input
                            type="text"
                            value={sc.path}
                            aria-label={`Screen ${si + 1} path`}
                            placeholder="/route"
                            onChange={(e) => updateDraft((d) => ({
                              ...d,
                              screens: d.screens.map((x, idx) => idx === si ? { ...x, path: e.target.value } : x),
                            }))}
                            className="hw-input w-28 px-2 py-1 font-mono text-xs"
                          />
                          <button
                            type="button"
                            aria-label="Remove screen"
                            onClick={() => updateDraft((d) => ({ ...d, screens: d.screens.filter((_, idx) => idx !== si) }))}
                            className="p-1 text-[var(--ink-muted)] hover:text-[var(--signal-crimson)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={sc.description}
                          aria-label={`Screen ${si + 1} description`}
                          placeholder="What this screen displays"
                          onChange={(e) => updateDraft((d) => ({
                            ...d,
                            screens: d.screens.map((x, idx) => idx === si ? { ...x, description: e.target.value } : x),
                          }))}
                          className="hw-input w-full px-2 py-1 text-xs"
                        />
                      </div>
                    ))}
                  </div>
                </div>
                </MechanicalShutter>
              </Tabs.Content>
            </Tabs.Root>

            <ProfileKeys name="profile" value={profile} onChange={setProfile} />

            {/* Compact Mobile Compiler Strip (< lg) */}
            {debouncedText.length > 10 && (
              <div className="lg:hidden hw-bay flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs">
                {preview.isFetching ? (
                  <span className="text-[var(--ink-muted)]">COMPILING…</span>
                ) : preview.data?.valid ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--signal-mint-ink)]">
                      <CheckCircle2 className="h-3.5 w-3.5" /> SPEC READY
                    </span>
                    <span className="text-[var(--ink-2)] tabular-nums">
                      {preview.data.tasks.length} STEPS · {preview.data.stats.checkableCriteria} CHECKS
                    </span>
                  </>
                ) : preview.data && !preview.data.valid ? (
                  <span className="text-[var(--signal-crimson)]">
                    {preview.data.problems.length} schema issue{preview.data.problems.length === 1 ? '' : 's'}
                  </span>
                ) : null}
              </div>
            )}

            {create.isError && <ErrorBox error={create.error} />}

            <button
              type="submit"
              disabled={create.isPending || text.trim() === ''}
              aria-busy={create.isPending}
              className="hw-key-primary inline-flex h-10 w-full items-center justify-center gap-2 px-4 text-sm font-semibold"
            >
              {create.isPending && <MatrixLedSpinner size="sm" tone="orange" decorative />}
              <span>{create.isPending ? 'Creating workspace…' : 'Create project'}</span>
              {!create.isPending && <ArrowRight className="h-4 w-4" />}
            </button>
          </form>
        </section>

        <aside className="min-w-0 lg:col-span-5 space-y-6">
          {/* Bounded LCD Live Compiler Preview */}
          <MachinedPlate tiltDeg={2.2} className="hw-panel p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-mono text-xs font-semibold text-[var(--ink)]">LIVE COMPILER METER</h2>
              {preview.data?.valid && (
                <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--signal-mint)] bg-[var(--signal-mint-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                  <CheckCircle2 className="h-3 w-3 text-[var(--signal-mint)]" /> Valid spec
                </span>
              )}
            </div>

            {preview.isError ? (
              <ErrorBox error={preview.error} />
            ) : debouncedText.length <= 10 ? (
              <p className="text-xs text-[var(--ink-2)] leading-relaxed">
                Describe an app idea, import OpenAPI/SQL/Prisma, infer from a code ZIP, load a template, or paste blueprint JSON to compile steps, dependency edges, and AST check criteria.
              </p>
            ) : preview.isFetching ? (
              <div className="flex items-center gap-2 font-mono text-xs text-[var(--ink-muted)]">
                <OpticalLed tone="orange" size="xs" pulse />
                <span>COMPILING SCHEDULE…</span>
              </div>
            ) : preview.data && !preview.data.valid ? (
              <div className="rounded-[4px] border border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)] p-3 space-y-1.5 text-xs text-[var(--ink)]">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertCircle className="h-3.5 w-3.5 text-[var(--signal-crimson)]" />
                  Schema issues found
                </div>
                <ul className="list-disc pl-4 space-y-1 text-[var(--ink-2)]">
                  {preview.data.problems.map((prob) => <li key={prob}>{prob}</li>)}
                </ul>
              </div>
            ) : preview.data?.valid ? (
              <div className="space-y-3">
                <div className="hw-lcd hw-lcd-grid grid grid-cols-3 gap-2 p-3 text-center">
                  <div>
                    <div className="font-mono text-base font-bold text-[var(--lcd-ink)] tabular-nums">
                      <RollingNumber value={preview.data.tasks.length} />
                    </div>
                    <div className="font-mono text-[10px] text-[var(--lcd-muted)]">STEPS</div>
                  </div>
                  <div>
                    <div className="font-mono text-base font-bold text-[var(--lcd-orange)] tabular-nums">
                      <RollingNumber value={preview.data.stats.checkableCriteria} />
                    </div>
                    <div className="font-mono text-[10px] text-[var(--lcd-muted)]">CHECKS</div>
                  </div>
                  <div>
                    <div className="font-mono text-base font-bold text-[var(--lcd-mint)] tabular-nums">
                      {preview.data.stats.tables}/{preview.data.stats.endpoints}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--lcd-muted)]">TBL / EP</div>
                  </div>
                </div>
                <ul className="max-h-60 space-y-1.5 overflow-y-auto pr-1 text-xs">
                  {preview.data.tasks.map((t, idx) => (
                    <m.li
                      key={t.key}
                      initial={{ opacity: 0, x: -4 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.14, delay: Math.min(0.18, idx * 0.02) }}
                      className="hw-bay flex items-center justify-between gap-2 px-2.5 py-1.5"
                    >
                      <span className="truncate font-medium text-[var(--ink)]">
                        <span className="mr-2 font-mono text-[var(--ink-muted)]">{String(t.order).padStart(2, '0')}</span>
                        {t.title}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">
                        {t.criteriaCount === 0 ? 'MANUAL' : `${t.criteriaCount}x`}
                      </span>
                    </m.li>
                  ))}
                </ul>
              </div>
            ) : null}
          </MachinedPlate>

          {/* Stored Workspaces */}
          <div className="hw-bay p-5 space-y-4">
            <h2 className="flex items-center gap-2 font-mono text-xs font-semibold text-[var(--ink)]">
              <FolderKanban className="h-4 w-4 text-[var(--signal-orange)]" />
              <span>YOUR PROJECTS ({recent.length})</span>
            </h2>
            {recent.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">Workspaces you create appear here. Stored locally in your browser.</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                <AnimatePresence mode="popLayout" initial={false}>
                  {visibleRecent.map((p, idx) => (
                    <RecentWorkspaceCard
                      key={p.id}
                      item={p}
                      data={liveRecent[idx]?.data}
                      isError={liveRecent[idx]?.isError}
                      onRemove={() => {
                        playHardwareTick('thud');
                        forget(p.id);
                        refreshRecent();
                      }}
                    />
                  ))}
                </AnimatePresence>
              </div>
            )}

            <form className="border-t border-[var(--seam)] pt-3 space-y-2" onSubmit={openSavedLink}>
              <label htmlFor="open-link" className="block font-mono text-[11px] font-medium text-[var(--ink-2)]">OPEN SAVED LINK OR ID</label>
              <div className="flex gap-2">
                <input
                  id="open-link"
                  type="text"
                  className="hw-input flex-1 px-3 py-1.5 font-mono text-xs"
                  value={savedLink}
                  onChange={(e) => setSavedLink(e.target.value)}
                  placeholder="Paste URL or 32-char ID"
                />
                <button
                  type="submit"
                  disabled={savedLink.trim() === ''}
                  className="hw-key px-3 font-mono text-xs font-semibold"
                >
                  Open
                </button>
              </div>
              {linkError && <p className="text-xs text-[var(--signal-crimson)]">{linkError}</p>}
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
}

export const HomePage = NewProjectPage;

export function PrivacyPage() {
  useDocumentTitle('Privacy');
  return (
    <article className="hw-panel mx-auto max-w-3xl space-y-6 p-6 sm:p-10">
      <div className="space-y-2 border-b border-[var(--seam)] pb-5">
        <div className="font-mono text-[11px] text-[var(--ink-muted)]">SPECIFICATION // DATA HANDLING</div>
        <h1 className="text-3xl font-bold text-[var(--ink)]">Privacy</h1>
        <p className="text-sm text-[var(--ink-2)]">What Build Coach keeps, what it drops, and how to remove everything.</p>
      </div>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-[var(--ink)]">What is kept</h2>
        <ul className="list-disc pl-5 space-y-1.5 text-sm text-[var(--ink-2)]">
          <li>Your blueprint, without any starter code or diagrams in it.</li>
          <li>The list of steps, bounded AST metadata snippets, and the results of each check you run.</li>
          <li>Which AI tool you chose, so prompts match your workflow.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-[var(--ink)]">What is dropped</h2>
        <ul className="list-disc pl-5 space-y-1.5 text-sm text-[var(--ink-2)]">
          <li>The uploaded ZIP archive itself. Files are scanned in memory and discarded immediately.</li>
          <li>Files named .env and key files are skipped before reading.</li>
          <li>Your code is never executed, and source bundles are never saved to disk.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-[var(--ink)]">Removing things</h2>
        <p className="text-sm text-[var(--ink-2)]">
          Each workspace has a Delete button that removes the project, steps, and all attempt records immediately.
        </p>
      </section>
    </article>
  );
}

export function NotFoundPage() {
  useDocumentTitle('Not found');
  return (
    <div className="hw-panel mx-auto max-w-lg p-8 text-center space-y-4">
      <h1 className="text-3xl font-bold text-[var(--ink)]">That page does not exist</h1>
      <p className="text-sm text-[var(--ink-2)]">The link may be wrong, or the project may have been deleted.</p>
      <div className="pt-2 flex justify-center gap-3">
        <Link to="/" className="hw-key-primary px-4 py-2 font-mono text-xs font-semibold">Go to analyzer</Link>
        <Link to="/new" className="hw-key px-4 py-2 font-mono text-xs font-semibold">Open Studio</Link>
      </div>
    </div>
  );
}
