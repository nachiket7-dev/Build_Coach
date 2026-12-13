#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, watch as fsWatch } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { parseBlueprint } from '@coach/blueprint';
import { analyzeProject, classify, MAX_FILE_BYTES, type ProjectFiles } from '@coach/checker';
import { buildFollowUp, buildReport, planTasks } from '@coach/prompts';
import type { AttemptDetailDTO, Profile } from '@coach/shared';

/** Walks dir safely, skipping ignored folders and secret files before reading bytes. */
export function collectProjectFiles(rootDir: string): ProjectFiles {
  const root = resolve(rootDir);
  const files: ProjectFiles = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === '.git' || entry === 'dist' || entry === 'build' || entry === '.next') continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      const rel = relative(root, full).split('\\').join('/');
      const kind = classify(rel);
      if (kind !== 'read' || stat.size > MAX_FILE_BYTES) continue;
      files[rel] = readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return files;
}

/** Resolves an explicit blueprint path or auto-detects `./blueprint.json` inside `dir`. */
export function resolveBlueprintPath(dir: string, blueprintPath?: string): string | null {
  if (blueprintPath) return resolve(blueprintPath);
  const candidate = join(resolve(dir), 'blueprint.json');
  return existsSync(candidate) ? candidate : null;
}

export function runOfflineCheck(input: { dir: string; blueprintPath?: string; profile?: Profile }) {
  const resolvedPath = resolveBlueprintPath(input.dir, input.blueprintPath);
  if (!resolvedPath) {
    throw new Error(`No blueprint specified and no blueprint.json found in ${resolve(input.dir)}.`);
  }
  const rawBp = readFileSync(resolvedPath, 'utf8');
  const parsed = parseBlueprint(rawBp);
  if (!parsed.ok) {
    throw new Error(`Invalid blueprint:\n- ${parsed.problems.join('\n- ')}`);
  }
  const files = collectProjectFiles(input.dir);
  const tasks = planTasks(parsed.blueprint);
  const analysis = analyzeProject(files, tasks.flatMap((t) => t.criteria), { stack: parsed.blueprint.stack });
  const report = buildReport({
    tasks: tasks.map((t) => ({ id: t.key, title: t.title, criteria: t.criteria })),
    results: analysis.results,
    score: analysis.score,
    notes: analysis.notes,
    failureCounts: {},
  });
  const byId = new Map(analysis.results.map((r) => [r.criterionId, r]));
  const followUps = tasks
    .map((t) => ({
      task: t,
      followUp: buildFollowUp({
        blueprint: parsed.blueprint,
        task: t,
        results: t.criteria.flatMap((c) => {
          const r = byId.get(c.id);
          return r ? [r] : [];
        }),
        failureCounts: {},
        profile: input.profile ?? 'editor-agent',
      }),
    }))
    .filter((x): x is { task: (typeof tasks)[number]; followUp: NonNullable<ReturnType<typeof buildFollowUp>> } => x.followUp !== null);

  return { report, followUps, filesRead: analysis.filesRead };
}

export async function runOnlineCheck(input: { dir: string; projectId: string; apiBase: string }): Promise<AttemptDetailDTO> {
  const files = collectProjectFiles(input.dir);
  const entries = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]));
  const zipped = zipSync(entries);
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);

  const form = new FormData();
  form.append('file', new File([copy], 'project.zip', { type: 'application/zip' }));

  const base = input.apiBase.replace(/\/+$/, '');
  const postRes = await fetch(`${base}/api/projects/${input.projectId}/attempts`, { method: 'POST', body: form });
  if (!postRes.ok) {
    const err = (await postRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Upload failed (${postRes.status})`);
  }
  const { attempt } = (await postRes.json()) as { attempt: { id: string } };

  while (true) {
    const res = await fetch(`${base}/api/attempts/${attempt.id}`);
    const detail = (await res.json()) as AttemptDetailDTO;
    if (detail.status !== 'running') return detail;
    await new Promise((r) => setTimeout(r, 750));
  }
}

export function parseArgs(argv: string[], envApiUrl = process.env.BUILD_COACH_API_URL) {
  const [command = 'check', ...rest] = argv;
  let dir = '.';
  let blueprintPath = '';
  let project = '';
  let apiBase = envApiUrl ?? 'http://127.0.0.1:8787';
  let explicitApi = Boolean(envApiUrl);
  let profile: Profile = 'editor-agent';

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--blueprint' || arg === '-b') blueprintPath = rest[++i] ?? '';
    else if (arg === '--project' || arg === '-p') project = rest[++i] ?? '';
    else if (arg === '--api') {
      apiBase = rest[++i] ?? apiBase;
      explicitApi = true;
    } else if (arg === '--profile') profile = (rest[++i] as Profile) ?? 'editor-agent';
    else if (!arg.startsWith('-')) dir = arg;
  }

  // Allow passing full project URL like https://coach.example.com/p/<id> or http://localhost:5173/p/<id>
  if (!explicitApi && /^https?:\/\//i.test(project)) {
    try {
      const parsedUrl = new URL(project);
      if (parsedUrl.port === '5173' && (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1')) {
        apiBase = 'http://127.0.0.1:8787';
      } else {
        apiBase = parsedUrl.origin;
      }
    } catch {
      // Ignore malformed URL and fall back cleanly.
    }
  }

  const match = project.match(/([a-f0-9]{32})$/i);
  const projectId = match?.[1] ?? project;
  return { command, dir, blueprintPath, projectId, apiBase, profile };
}

export async function runOnce(opts: ReturnType<typeof parseArgs>): Promise<number> {
  if (opts.projectId) {
    const detail = await runOnlineCheck({ dir: opts.dir, projectId: opts.projectId, apiBase: opts.apiBase });
    if (detail.status === 'failed' || !detail.report) {
      console.error(`Check failed: ${detail.error ?? 'Unknown error'}`);
      return 1;
    }
    console.log(detail.report.headline);
    for (const f of detail.followUps) {
      console.log(`\n--- Next prompt for: ${f.taskTitle} ---\n${f.prompt.text}`);
    }
    return detail.report.score.missing + detail.report.score.mismatch > 0 ? 1 : 0;
  }

  const blueprintPath = resolveBlueprintPath(opts.dir, opts.blueprintPath);
  if (!blueprintPath) {
    console.error(
      'Usage: build-coach <check|watch> [dir] [--blueprint <file.json> | --project <id-or-url>]\n' +
        '       When neither flag is given, ./blueprint.json inside [dir] is detected automatically.',
    );
    return 2;
  }
  const { report, followUps } = runOfflineCheck({ dir: opts.dir, blueprintPath, profile: opts.profile });
  console.log(report.headline);
  for (const f of followUps) {
    console.log(`\n--- Next prompt for: ${f.task.title} ---\n${f.followUp.text}`);
  }
  return report.score.missing + report.score.mismatch > 0 ? 1 : 0;
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (isExecutedDirectly()) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'watch') {
    let timer: NodeJS.Timeout | undefined;
    console.log(`Watching ${resolve(opts.dir)}...`);
    void runOnce(opts);
    fsWatch(resolve(opts.dir), { recursive: true }, (_event, filename) => {
      if (!filename || /node_modules|\.git|dist/.test(filename)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        console.log(`\nChange detected (${filename}), re-checking...`);
        void runOnce(opts);
      }, 600);
    });
  } else {
    runOnce(opts)
      .then((code) => process.exit(code))
      .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      });
  }
}
