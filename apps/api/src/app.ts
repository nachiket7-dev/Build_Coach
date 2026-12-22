import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  blueprintFromOpenApi,
  blueprintFromSchemaText,
  normalizeBlueprintInput,
  parseBlueprint,
  type Blueprint,
} from '@coach/blueprint';
import { inferBlueprintFromFiles } from '@coach/checker';
import { generateBlueprintFromIdea, hasLlmCredentials, probeLlmEndpoint, triageBlockedStep } from '@coach/llm';
import { buildReport, buildSmokeTests, planTasks, type PlannedTask } from '@coach/prompts';
import type {
  ApiError,
  BlueprintImportResponseDTO,
  BlueprintPreviewDTO,
  GradeResultDTO,
  HealthDTO,
  ProjectDTO,
  SourceBuildxRef,
} from '@coach/shared';
import { runAnalysis, AnalysisTimeout } from './analysis.js';
import { type Config } from './config.js';
import { openDb, type Db } from './db.js';
import { fetchGitHubZip } from './github.js';
import { processAttempt } from './process-attempt.js';
import { Store, type TaskRow } from './store.js';
import type { ProjectStore } from './store-interface.js';
import { LibsqlStore } from './store-libsql.js';
import {
  attemptDetailDTO,
  attemptSummaryDTO,
  cleanSourceBuildx,
  followUpsFor,
  loadView,
  projectDTO,
  projectExportDTO,
  taskDTO,
  taskDetailDTO,
  taskPrompts,
} from './view.js';
import { readZipBundle, UploadRejected } from './zip.js';

export interface Server {
  app: FastifyInstance;
  store: ProjectStore;
  /** Resolves when every check that is running has finished. For tests and graceful shutdown. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

const ProfileSchema = z.enum(['editor-agent', 'no-code-builder']);
const CreateProjectBody = z.object({ blueprint: z.unknown(), profile: ProfileSchema.default('editor-agent') });
const ProfileBody = z.object({ profile: ProfileSchema });
const TaskPatchBody = z.object({
  done: z.boolean().optional(),
  title: z.string().trim().min(1).max(160).optional(),
  summary: z.string().trim().min(1).max(500).optional(),
});
const GithubImportBody = z.object({
  repoUrl: z.string().trim().min(1),
  ref: z.string().trim().optional(),
});
const TriageBody = z.object({
  pastedText: z.string().trim().min(1).max(10_000),
});
const ImportBuildxBody = z.object({
  urlOrId: z.string().trim().min(1),
});
const GenerateBlueprintBody = z.object({
  idea: z.string().trim().min(3).max(5000),
  stack: z
    .object({
      framework: z.enum(['next', 'express', 'fastify']).optional(),
      db: z.enum(['postgres', 'supabase', 'mongo']).optional(),
      auth: z.enum(['jwt', 'clerk', 'nextauth']).optional(),
    })
    .optional(),
});
const ImportSpecBody = z.object({
  rawText: z.string().trim().min(1).max(2_000_000),
  filename: z.string().trim().max(160).optional(),
});

const PROJECT_ID = /^[a-f0-9]{32}$/;
const UUID = /^[0-9a-f-]{36}$/;
const DEMO_VARIANTS = new Set(['shop-partial', 'shop-complete']);
const BUILDX_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const BUILDX_PRIVATE_MSG =
  'That BuildX blueprint could not be loaded (it may be private or removed). In BuildX, open Project actions → Copy Blueprint JSON or Download blueprint.json, then paste it here.';

function isPlainObj(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Compiles blueprint tasks and stats into the shared preview DTO used across preview and import endpoints. */
export function buildPreviewDTO(bp: Blueprint): Extract<BlueprintPreviewDTO, { valid: true }> {
  const planned = planTasks(bp);
  const stack: ProjectDTO['stack'] = {};
  if (bp.stack?.framework) stack.framework = bp.stack.framework;
  if (bp.stack?.db) stack.db = bp.stack.db;
  if (bp.stack?.auth) stack.auth = bp.stack.auth;
  return {
    valid: true,
    appName: bp.appName,
    description: bp.description,
    stack,
    tasks: planned.map((t) => ({
      key: t.key,
      order: t.order,
      kind: t.kind,
      title: t.title,
      summary: t.summary,
      criteriaCount: t.criteria.length,
      dependsOn: t.dependsOn,
      refs: t.refs,
    })),
    stats: {
      tables: bp.schema.length,
      endpoints: bp.endpoints.length,
      screens: bp.screens.length,
      checkableCriteria: planned.reduce((n, t) => n + t.criteria.length, 0),
    },
  };
}

function stripLargeBuildxFields(bp: Blueprint): Blueprint {
  const { code: _code, diagrams: _diagrams, ...slim } = bp as Record<string, unknown>;
  return slim as Blueprint;
}

function makeImportResponse(params: {
  origin: BlueprintImportResponseDTO['origin'];
  blueprint: Blueprint;
  source?: 'llm' | 'template';
  sourceBuildx?: SourceBuildxRef;
  warnings?: string[];
}): BlueprintImportResponseDTO {
  const slim = stripLargeBuildxFields(params.blueprint);
  return {
    origin: params.origin,
    ...(params.source ? { source: params.source } : {}),
    blueprintJson: JSON.stringify(slim, null, 2),
    preview: buildPreviewDTO(slim),
    ...(params.sourceBuildx ? { sourceBuildx: params.sourceBuildx } : {}),
    ...(params.warnings && params.warnings.length > 0 ? { warnings: params.warnings } : {}),
  };
}

function allowedBuildxHosts(config: Config): Set<string> {
  const hosts = new Set<string>();
  for (const h of config.buildxAllowedHosts) {
    const trimmed = h.trim().toLowerCase();
    if (trimmed) hosts.add(trimmed);
  }
  for (const u of [config.buildxAppUrl, config.buildxApiUrl]) {
    try {
      hosts.add(new URL(u).hostname.toLowerCase());
    } catch {
      // Ignore malformed configured URLs.
    }
  }
  return hosts;
}

function parseBuildxTarget(
  urlOrId: string,
  config: Config,
): { ok: true; id: string; apiOrigin: string } | { ok: false; error: string } {
  const trimmed = urlOrId.trim();
  const defaultApiOrigin = config.buildxApiUrl.replace(/\/+$/, '');

  if (BUILDX_ID_RE.test(trimmed)) {
    return { ok: true, id: trimmed, apiOrigin: defaultApiOrigin };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid BuildX blueprint URL or ID.' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTP(S) BuildX URLs are allowed.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'BuildX URLs cannot include embedded credentials.' };
  }

  const host = url.hostname.toLowerCase();
  if (!allowedBuildxHosts(config).has(host)) {
    return { ok: false, error: `Host "${url.hostname}" is not an allowed BuildX host.` };
  }

  const cleanPath = url.pathname.replace(/\/+$/, '');
  const match = cleanPath.match(/^\/(?:blueprint|agent|api\/blueprint)\/([A-Za-z0-9_-]{4,64})$/);
  if (!match) {
    return {
      ok: false,
      error: 'Could not find a BuildX blueprint ID in that URL. Expected /blueprint/<id>, /agent/<id>, or /api/blueprint/<id>.',
    };
  }

  const id = match[1]!;
  let apiOrigin = defaultApiOrigin;
  try {
    const configuredApi = new URL(defaultApiOrigin);
    if (url.origin === configuredApi.origin) {
      apiOrigin = url.origin;
    } else if (cleanPath.startsWith('/api/blueprint/')) {
      const configuredAppHost = new URL(config.buildxAppUrl).hostname.toLowerCase();
      if (host !== configuredAppHost) {
        apiOrigin = url.origin;
      }
    }
  } catch {
    // Fall back to defaultApiOrigin if configured URLs cannot be parsed.
  }

  return { ok: true, id, apiOrigin };
}

function appNameHintFromFilename(filename?: string): string | undefined {
  if (!filename) return undefined;
  const base = filename.replace(/^.*[\\/]/, '').replace(/\.(sql|prisma|json)$/i, '').trim();
  if (!base || /^(schema|init|migration|migrations|db|database)$/i.test(base)) return undefined;
  return base.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function resolveFixture(relPath: string): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), 'fixtures', relPath),
    resolve(process.cwd(), '../../fixtures', relPath),
    resolve(here, '../../../fixtures', relPath),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function hasOnnxVerifierModel(): boolean {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), 'ml/artifacts/ast-verifier.int8.onnx'),
    resolve(process.cwd(), '../../ml/artifacts/ast-verifier.int8.onnx'),
    resolve(here, '../../../ml/artifacts/ast-verifier.int8.onnx'),
  ];
  return candidates.some((p) => existsSync(p));
}

export async function createServer(options: {
  config: Config;
  db?: Db;
  store?: ProjectStore;
  logger?: boolean;
  buildxFetch?: typeof fetch | undefined;
}): Promise<Server> {
  const { config } = options;
  const buildxFetch = options.buildxFetch ?? config.buildxFetchImpl ?? fetch;
  const store: ProjectStore = options.store
    ? options.store
    : options.db
      ? new Store(options.db)
      : config.databaseUrl
        ? await LibsqlStore.open(config.databaseUrl, config.databaseAuthToken)
        : new Store(openDb(config.databaseFile));
  const pending = new Set<Promise<void>>();

  const app = Fastify({ logger: options.logger ?? false, trustProxy: config.trustProxy, bodyLimit: 5 * 1024 * 1024 });

  await app.register(cors, { origin: config.corsOrigin, methods: ['GET', 'POST', 'PATCH', 'DELETE'] });
  if (config.rateLimit) await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 5 } });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    if (req.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
      reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    const status = typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (status >= 500) req.log.error(error);
    const mb = Math.round(config.maxUploadBytes / 1024 / 1024);
    const message =
      status === 413 ? `That file is too large. The limit is ${mb} MB. Leave out folders like node_modules and try again.`
      : status === 429 ? 'Too many requests. Wait a little and try again.'
      : status < 500 ? error.message
      : 'Something went wrong on our side. Try again.';
    const body: ApiError = { error: message };
    void reply.code(status).send(body);
  });
  if (config.staticDir && existsSync(config.staticDir)) {
    await app.register(fastifyStatic, { root: resolve(config.staticDir), prefix: '/', wildcard: false, index: ['index.html'] });
  }

  app.setNotFoundHandler((req, reply) => {
    if (!req.url.startsWith('/api/') && config.staticDir && existsSync(resolve(config.staticDir, 'index.html'))) {
      return reply.sendFile('index.html');
    }
    const body: ApiError = { error: 'That page does not exist.' };
    void reply.code(404).send(body);
  });

  const notFound = (what: string): ApiError => ({ error: `${what} was not found. It may have been deleted.` });

  // ---- health & optional GPU readiness warm-up
  app.get('/api/health', async (): Promise<HealthDTO> => {
    const hasLlm = config.llm.provider !== 'none' || Boolean(config.llm.baseUrl);
    const llmProvider =
      config.llm.provider !== 'none'
        ? config.llm.provider
        : config.llm.baseUrl
          ? 'custom-vllm'
          : 'none';
    return {
      ok: true,
      engines: {
        llmProvider,
        ...(config.llm.model ? { llmModel: config.llm.model } : {}),
        hasLlm,
        onnxAstVerifier: hasOnnxVerifierModel(),
      },
    };
  });

  app.post(
    '/api/llm/warm',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async () => {
      const configured = hasLlmCredentials(config.llm);
      const reachable = configured ? await probeLlmEndpoint(config.llm, 12_000) : false;
      return {
        ok: true as const,
        configured,
        reachable,
        ...(config.llm.model ? { model: config.llm.model } : {}),
      };
    },
  );

  // ---- live blueprint validation & planned steps preview
  app.post('/api/blueprint/preview', async (req): Promise<BlueprintPreviewDTO> => {
    const raw = (req.body as { blueprint?: unknown } | null)?.blueprint ?? req.body;
    const parsed = parseBlueprint(raw);
    if (!parsed.ok) return { valid: false, problems: parsed.problems };
    return buildPreviewDTO(parsed.blueprint);
  });

  // ---- import blueprint from a public BuildX URL or ID
  app.post(
    '/api/blueprint/import-buildx',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const body = ImportBuildxBody.safeParse(req.body ?? {});
      if (!body.success) {
        return reply.code(400).send({ error: 'Enter a BuildX project URL or blueprint ID.' } satisfies ApiError);
      }

      const target = parseBuildxTarget(body.data.urlOrId, config);
      if (!target.ok) {
        return reply.code(400).send({ error: target.error } satisfies ApiError);
      }

      const targetUrl = `${target.apiOrigin}/api/blueprint/${encodeURIComponent(target.id)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      let res: Response;
      try {
        res = await buildxFetch(targetUrl, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
          redirect: 'follow',
        });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return reply.code(504).send({
            error: `Timed out waiting for BuildX. ${BUILDX_PRIVATE_MSG}`,
          } satisfies ApiError);
        }
        return reply.code(502).send({
          error: `Could not reach BuildX right now. ${BUILDX_PRIVATE_MSG}`,
        } satisfies ApiError);
      } finally {
        clearTimeout(timer);
      }

      if (res.url) {
        try {
          const finalHost = new URL(res.url).hostname.toLowerCase();
          if (!allowedBuildxHosts(config).has(finalHost)) {
            return reply.code(400).send({ error: `Host "${finalHost}" is not an allowed BuildX host.` } satisfies ApiError);
          }
        } catch {
          return reply.code(400).send({ error: 'BuildX returned an invalid redirect URL.' } satisfies ApiError);
        }
      }

      if (res.status === 401 || res.status === 403 || res.status === 404) {
        return reply.code(res.status === 404 ? 404 : 400).send({ error: BUILDX_PRIVATE_MSG } satisfies ApiError);
      }
      if (!res.ok) {
        return reply.code(502).send({
          error: `BuildX returned status ${res.status}. ${BUILDX_PRIVATE_MSG}`,
        } satisfies ApiError);
      }

      let rawJson: unknown;
      try {
        rawJson = await res.json();
      } catch {
        return reply.code(502).send({
          error: 'BuildX returned invalid JSON. Copy the Blueprint JSON from BuildX and paste it here.',
        } satisfies ApiError);
      }

      if (!isPlainObj(rawJson)) {
        return reply.code(400).send({ error: 'The imported BuildX response was not a JSON object.' } satisfies ApiError);
      }
      if (rawJson.success === false) {
        return reply.code(404).send({ error: BUILDX_PRIVATE_MSG } satisfies ApiError);
      }

      const unwrapped = rawJson.success === true && isPlainObj(rawJson.data) ? { ...rawJson.data } : { ...rawJson };
      const payload: Record<string, unknown> =
        !('appName' in unwrapped) && isPlainObj(unwrapped.blueprint)
          ? {
              ...unwrapped.blueprint,
              ...(typeof unwrapped.githubUrl === 'string' && !unwrapped.blueprint.githubUrl
                ? { githubUrl: unwrapped.githubUrl }
                : {}),
            }
          : unwrapped;

      delete payload.code;
      delete payload.diagrams;

      const sourceBuildx: SourceBuildxRef = {
        id: target.id,
        url: `${config.buildxAppUrl}/blueprint/${target.id}`,
        apiUrl: target.apiOrigin,
        ...(typeof payload.githubUrl === 'string' && payload.githubUrl.trim() ? { githubUrl: payload.githubUrl.trim() } : {}),
      };
      payload.sourceBuildx = sourceBuildx;

      const normalized = normalizeBlueprintInput(payload, { deriveScreenPaths: true });
      const parsed = parseBlueprint(normalized);
      if (!parsed.ok) {
        return reply.code(400).send({
          error: 'The imported BuildX blueprint could not be read.',
          problems: parsed.problems,
        } satisfies ApiError);
      }

      return makeImportResponse({
        origin: 'buildx',
        blueprint: parsed.blueprint,
        sourceBuildx,
      });
    },
  );

  // ---- generate blueprint from plain-English idea (LLM with deterministic template fallback)
  app.post(
    '/api/blueprint/generate',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const body = GenerateBlueprintBody.safeParse(req.body ?? {});
      if (!body.success) {
        return reply.code(400).send({
          error: 'Describe your app idea in at least 3 characters.',
          problems: ['Describe your app idea in at least 3 characters.'],
        } satisfies ApiError);
      }

      const generated = await generateBlueprintFromIdea(
        { idea: body.data.idea, stack: body.data.stack },
        config.llm,
      );
      const parsed = parseBlueprint(generated.blueprint);
      if (!parsed.ok) {
        return reply.code(400).send({
          error: 'The generated blueprint could not be validated.',
          problems: parsed.problems,
        } satisfies ApiError);
      }

      return makeImportResponse({
        origin: 'generated',
        source: generated.source,
        blueprint: parsed.blueprint,
      });
    },
  );

  // ---- infer blueprint from uploaded project ZIP (embedded blueprint.json -> openapi.json -> AST inference)
  app.post(
    '/api/blueprint/infer-zip',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const part = await req.file();
      if (!part) return reply.code(400).send({ error: 'Choose a ZIP file to upload.' } satisfies ApiError);
      const fileBuffer = await part.toBuffer();

      try {
        const bundle = await readZipBundle(fileBuffer);

        if (bundle.embeddedBlueprintRaw !== undefined) {
          const parsed = parseBlueprint(bundle.embeddedBlueprintRaw);
          if (parsed.ok) {
            const sourceBuildx = cleanSourceBuildx(parsed.blueprint.sourceBuildx);
            return makeImportResponse({
              origin: 'zip-embedded',
              blueprint: parsed.blueprint,
              ...(sourceBuildx ? { sourceBuildx } : {}),
            });
          }
        }

        if (bundle.embeddedOpenApiRaw !== undefined) {
          const imported = blueprintFromOpenApi(bundle.embeddedOpenApiRaw);
          if (imported.ok) {
            return makeImportResponse({
              origin: 'openapi',
              blueprint: imported.blueprint,
              warnings: imported.warnings,
            });
          }
        }

        const hasReadableCode = Object.values(bundle.files).some((text) => text.length > 0);
        if (!hasReadableCode) {
          if (bundle.embeddedBlueprintRaw !== undefined) {
            const parsed = parseBlueprint(bundle.embeddedBlueprintRaw);
            if (!parsed.ok) {
              return reply.code(400).send({
                error: 'The embedded blueprint.json could not be read.',
                problems: parsed.problems,
              } satisfies ApiError);
            }
          }
          if (bundle.embeddedOpenApiRaw !== undefined) {
            const imported = blueprintFromOpenApi(bundle.embeddedOpenApiRaw);
            if (!imported.ok) {
              return reply.code(400).send({
                error: 'The embedded openapi.json could not be read.',
                problems: imported.problems,
              } satisfies ApiError);
            }
          }
          return reply.code(400).send({
            error: 'No blueprint.json, openapi.json, or readable source files were found in that ZIP.',
          } satisfies ApiError);
        }

        const inferred = inferBlueprintFromFiles(bundle.files);
        const parsed = parseBlueprint(inferred);
        if (!parsed.ok) {
          return reply.code(400).send({
            error: 'Could not infer a valid blueprint from that project ZIP.',
            problems: parsed.problems,
          } satisfies ApiError);
        }

        const warnings: string[] = [
          'Blueprint was inferred automatically from repository source files; review detected tables, endpoints, and screens.',
        ];
        if (bundle.embeddedBlueprintRaw !== undefined) {
          warnings.unshift('Found blueprint.json in the ZIP, but it was not valid; inferred from source code instead.');
        } else if (bundle.embeddedOpenApiRaw !== undefined) {
          warnings.unshift('Found openapi.json in the ZIP, but it could not be imported; inferred from source code instead.');
        }
        if (parsed.blueprint.schema.length === 0) {
          warnings.push('No database tables were detected in SQL, Prisma, Drizzle, or Mongoose files.');
        }
        if (parsed.blueprint.endpoints.length === 0) {
          warnings.push('No Express, Fastify, or Next.js route endpoints were detected.');
        }

        return makeImportResponse({
          origin: 'ast-inferred',
          blueprint: parsed.blueprint,
          warnings,
        });
      } catch (err) {
        if (err instanceof UploadRejected) {
          return reply.code(400).send({ error: err.message } satisfies ApiError);
        }
        throw err;
      }
    },
  );

  // ---- import blueprint from OpenAPI JSON, Blueprint JSON, Prisma schema, or SQL DDL
  app.post(
    '/api/blueprint/import-spec',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const body = ImportSpecBody.safeParse(req.body ?? {});
      if (!body.success) {
        return reply.code(400).send({
          error: 'Paste an OpenAPI JSON, Prisma schema, SQL schema, or Blueprint JSON.',
          problems: ['The specification input is empty.'],
        } satisfies ApiError);
      }

      const rawText = body.data.rawText;
      const trimmed = rawText.trim();
      const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[') || /\.json$/i.test(body.data.filename ?? '');

      if (looksJson) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(trimmed);
        } catch {
          return reply.code(400).send({
            error: 'That JSON specification could not be parsed.',
            problems: ['That is not valid JSON. Check for missing quotes, commas, or braces.'],
          } satisfies ApiError);
        }

        if (
          isPlainObj(parsedJson) &&
          ('openapi' in parsedJson || 'paths' in parsedJson || 'swagger' in parsedJson) &&
          !('appName' in parsedJson)
        ) {
          const imported = blueprintFromOpenApi(trimmed);
          if (!imported.ok) {
            return reply.code(400).send({
              error: 'The OpenAPI specification could not be imported.',
              problems: imported.problems,
            } satisfies ApiError);
          }
          return makeImportResponse({
            origin: 'openapi',
            blueprint: imported.blueprint,
            warnings: imported.warnings,
          });
        }

        const parsedBp = parseBlueprint(parsedJson);
        if (!parsedBp.ok) {
          return reply.code(400).send({
            error: 'The JSON specification could not be imported.',
            problems: parsedBp.problems,
          } satisfies ApiError);
        }
        const sourceBuildx = cleanSourceBuildx(parsedBp.blueprint.sourceBuildx);
        return makeImportResponse({
          origin: sourceBuildx ? 'buildx' : 'schema',
          blueprint: parsedBp.blueprint,
          ...(sourceBuildx ? { sourceBuildx } : {}),
        });
      }

      const schemaImported = blueprintFromSchemaText(rawText, appNameHintFromFilename(body.data.filename));
      if (!schemaImported.ok) {
        return reply.code(400).send({
          error: 'The schema could not be imported.',
          problems: schemaImported.problems,
        } satisfies ApiError);
      }

      return makeImportResponse({
        origin: 'schema',
        blueprint: schemaImported.blueprint,
        warnings: schemaImported.warnings,
      });
    },
  );

  // ---- projects
  app.post('/api/projects', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    const body = CreateProjectBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Send a JSON body with a "blueprint" and, optionally, a "profile".' } satisfies ApiError);
    const parsed = parseBlueprint(body.data.blueprint);
    if (!parsed.ok) return reply.code(400).send({ error: 'The blueprint could not be read.', problems: parsed.problems } satisfies ApiError);

    // The starter code and diagrams BuildX adds are not needed for coaching, so they are not stored.
    const { code: _code, diagrams: _diagrams, ...blueprint } = parsed.blueprint as Record<string, unknown>;
    const slim = blueprint as typeof parsed.blueprint;
    const id = await store.createProject({
      name: slim.appName,
      description: slim.description,
      profile: body.data.profile,
      blueprint: slim,
      tasks: planTasks(slim),
    });
    const view = (await loadView(store, id))!;
    return reply.code(201).send({ project: projectDTO(view), tasks: view.tasks.map((t) => taskDTO(view, t)) });
  });

  const projectView = async (id: string) => (PROJECT_ID.test(id) ? loadView(store, id) : null);

  app.get<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    await store.touch(view.project.id);
    return projectDTO(view);
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    const body = ProfileBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Choose "editor-agent" or "no-code-builder".' } satisfies ApiError);
    await store.setProfile(view.project.id, body.data.profile);
    const updated = (await loadView(store, view.project.id))!;
    if (updated.latest && updated.latest.status === 'done') {
      await store.setFollowUps(updated.latest.id, followUpsFor(updated, updated.results, updated.counts));
    }
    return projectDTO(updated);
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/export', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    return projectExportDTO(view);
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/blueprint', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    return view.blueprint;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/smoke-tests', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    return { filename: 'coach.smoke.test.ts', content: buildSmokeTests(view.blueprint) };
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    if (!PROJECT_ID.test(req.params.id) || !(await store.deleteProject(req.params.id))) return reply.code(404).send(notFound('That project'));
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/tasks', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    return view.tasks.map((t) => taskDTO(view, t));
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/history', async (req, reply) => {
    const view = await projectView(req.params.id);
    if (!view) return reply.code(404).send(notFound('That project'));
    return (await store.listAttempts(view.project.id)).map(attemptSummaryDTO);
  });

  // ---- tasks
  const taskView = async (id: string) => {
    if (!UUID.test(id)) return null;
    const task = await store.getTask(id);
    const view = task ? await loadView(store, task.projectId) : null;
    return task && view ? { task, view } : null;
  };

  app.get<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
    const found = await taskView(req.params.id);
    if (!found) return reply.code(404).send(notFound('That step'));
    return taskDetailDTO(found.view, found.task);
  });

  app.get<{ Params: { id: string } }>('/api/tasks/:id/prompt', async (req, reply) => {
    const found = await taskView(req.params.id);
    if (!found) return reply.code(404).send(notFound('That step'));
    return taskPrompts(found.view, found.task);
  });

  app.patch<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
    const found = await taskView(req.params.id);
    if (!found) return reply.code(404).send(notFound('That step'));
    const body = TaskPatchBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Send valid step updates.' } satisfies ApiError);
    if (body.data.done !== undefined) {
      if (found.task.criteria.length > 0) return reply.code(400).send({ error: 'This step is checked automatically. Upload your project to update it.' } satisfies ApiError);
      await store.setTaskDone(found.task.id, body.data.done);
    }
    if (body.data.title !== undefined || body.data.summary !== undefined) {
      await store.updateTaskDetails(found.task.id, { title: body.data.title, summary: body.data.summary });
    }
    const view = (await loadView(store, found.task.projectId))!;
    return taskDetailDTO(view, view.tasks.find((t) => t.id === found.task.id)!);
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/split', async (req, reply) => {
    const found = await taskView(req.params.id);
    if (!found) return reply.code(404).send(notFound('That step'));
    const parts = splitTaskParts(found.task);
    if (!parts) {
      return reply.code(400).send({ error: 'This step is already as small as it can be.' } satisfies ApiError);
    }
    await store.splitTask(found.task.projectId, found.task.id, parts);
    const view = (await loadView(store, found.task.projectId))!;
    return view.tasks.map((t) => taskDTO(view, t));
  });

  app.post<{ Params: { id: string } }>(
    '/api/tasks/:id/triage',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
    const found = await taskView(req.params.id);
    if (!found) return reply.code(404).send(notFound('That step'));
    const body = TriageBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Paste the explanation or error from your AI tool.' } satisfies ApiError);
    const taskResults = found.task.criteria
      .map((c) => found.view.results.get(c.id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    return triageBlockedStep(
      {
        blueprint: found.view.blueprint,
        taskTitle: found.task.title,
        criteria: found.task.criteria,
        results: taskResults,
        pastedText: body.data.pastedText,
        profile: found.view.project.profile,
      },
      config.llm,
    );
  });

  const enqueueBufferAttempt = async (projectId: string, buffer: Buffer, log: typeof app.log) => {
    const hash = createHash('sha256').update(buffer).digest('hex');
    const newest = (await store.listAttempts(projectId))[0];
    if (newest && newest.status === 'done' && newest.uploadHash === hash) {
      return { status: 200 as const, body: { attempt: attemptSummaryDTO(newest), cached: true } };
    }
    const attemptId = await store.createAttempt(projectId, hash);
    const job: Promise<void> = processAttempt(
      { store, config, log },
      { attemptId, projectId, buffer },
    ).finally(() => pending.delete(job));
    pending.add(job);
    await store.touch(projectId);
    const created = (await store.getAttempt(attemptId))!;
    return { status: 202 as const, body: { attempt: attemptSummaryDTO(created), cached: false } };
  };

  // ---- attempts (uploading a project to check)
  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/attempts',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const view = await projectView(req.params.id);
      if (!view) return reply.code(404).send(notFound('That project'));
      const part = await req.file();
      if (!part) return reply.code(400).send({ error: 'Choose a ZIP file to upload.' } satisfies ApiError);
      const buffer = await part.toBuffer();
      const out = await enqueueBufferAttempt(view.project.id, buffer, req.log);
      return reply.code(out.status).send(out.body);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/attempts/github',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const view = await projectView(req.params.id);
      if (!view) return reply.code(404).send(notFound('That project'));
      const body = GithubImportBody.safeParse(req.body ?? {});
      if (!body.success) return reply.code(400).send({ error: 'Enter a GitHub repository URL.' } satisfies ApiError);
      try {
        const buffer = await fetchGitHubZip(body.data.repoUrl, {
          ref: body.data.ref,
          maxBytes: config.maxUploadBytes,
          token: config.githubToken,
        });
        const out = await enqueueBufferAttempt(view.project.id, buffer, req.log);
        return reply.code(out.status).send(out.body);
      } catch (err) {
        if (err instanceof UploadRejected) return reply.code(400).send({ error: err.message } satisfies ApiError);
        throw err;
      }
    },
  );

  // ---- standalone grading mode (one-off check without creating a coached project)
  app.post('/api/grade', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    let blueprintRaw: unknown;
    let fileBuffer: Buffer | undefined;
    for await (const part of req.parts()) {
      if (part.type === 'field' && part.fieldname === 'blueprint') {
        blueprintRaw = part.value;
      } else if (part.type === 'file') {
        fileBuffer = await part.toBuffer();
      }
    }
    if (!fileBuffer) return reply.code(400).send({ error: 'Choose a ZIP file or project folder to check.' } satisfies ApiError);

    const hasExplicitBlueprint =
      blueprintRaw !== undefined && (typeof blueprintRaw !== 'string' || blueprintRaw.trim().length > 0);

    let resolvedBlueprint: Blueprint | undefined;
    if (hasExplicitBlueprint) {
      const parsed = parseBlueprint(blueprintRaw);
      if (!parsed.ok) return reply.code(400).send({ error: 'The blueprint could not be read.', problems: parsed.problems } satisfies ApiError);
      resolvedBlueprint = parsed.blueprint;
    }

    try {
      const bundle = await readZipBundle(fileBuffer);
      if (!resolvedBlueprint) {
        if (bundle.embeddedBlueprintRaw !== undefined) {
          const parsed = parseBlueprint(bundle.embeddedBlueprintRaw);
          if (!parsed.ok) {
            return reply.code(400).send({
              error: 'The blueprint.json inside the ZIP could not be read.',
              problems: parsed.problems,
            } satisfies ApiError);
          }
          resolvedBlueprint = parsed.blueprint;
        } else if (bundle.embeddedOpenApiRaw !== undefined) {
          const imported = blueprintFromOpenApi(bundle.embeddedOpenApiRaw);
          if (!imported.ok) {
            return reply.code(400).send({
              error: 'The openapi.json inside the ZIP could not be read.',
              problems: imported.problems,
            } satisfies ApiError);
          }
          resolvedBlueprint = imported.blueprint;
        } else {
          return reply.code(400).send({
            error: 'Include blueprint JSON on the left, or upload a ZIP containing blueprint.json or openapi.json.',
          } satisfies ApiError);
        }
      }

      const tasks = planTasks(resolvedBlueprint);
      const analysis = await runAnalysis(
        { files: bundle.files, criteria: tasks.flatMap((t) => t.criteria), stack: resolvedBlueprint.stack },
        config.analysisMode,
        config.analysisTimeoutMs,
      );
      const report = buildReport({
        tasks: tasks.map((t) => ({ id: t.key, title: t.title, criteria: t.criteria })),
        results: analysis.results,
        score: analysis.score,
        notes: analysis.notes,
        failureCounts: {},
      });
      const result: GradeResultDTO = {
        appName: resolvedBlueprint.appName,
        checkedAt: new Date().toISOString(),
        report,
        followUps: [],
      };
      return result;
    } catch (err) {
      if (err instanceof UploadRejected || err instanceof AnalysisTimeout) {
        return reply.code(400).send({ error: err.message } satisfies ApiError);
      }
      throw err;
    }
  });

  // ---- interactive sample demo runner (creates Corner Shop project + triggers bundled fixture check)
  app.post<{ Params: { variant: string } }>(
    '/api/demo/:variant',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { variant } = req.params;
      if (!DEMO_VARIANTS.has(variant)) {
        return reply.code(404).send({ error: 'Unknown sample demo preset.' } satisfies ApiError);
      }
      const bpPath = resolveFixture('blueprints/shop.blueprint.json');
      const zipPath = resolveFixture(`zips/${variant}.zip`);
      if (!bpPath || !zipPath) {
        return reply.code(503).send({ error: 'Sample fixtures are not available on this host.' } satisfies ApiError);
      }
      const rawBp = readFileSync(bpPath, 'utf8');
      const parsed = parseBlueprint(rawBp);
      if (!parsed.ok) {
        return reply.code(500).send({ error: 'Sample blueprint is invalid.' } satisfies ApiError);
      }
      const { code: _code, diagrams: _diagrams, ...slim } = parsed.blueprint as Record<string, unknown>;
      const blueprint = slim as typeof parsed.blueprint;
      const projectId = await store.createProject({
        name: blueprint.appName,
        description: blueprint.description,
        profile: 'editor-agent',
        blueprint,
        tasks: planTasks(blueprint),
      });
      const buffer = readFileSync(zipPath);
      const out = await enqueueBufferAttempt(projectId, buffer, req.log);
      const view = (await loadView(store, projectId))!;
      return reply.code(out.status).send({ project: projectDTO(view), attempt: out.body.attempt });
    },
  );

  app.get<{ Params: { id: string } }>('/api/attempts/:id', async (req, reply) => {
    const attempt = UUID.test(req.params.id) ? await store.getAttempt(req.params.id) : null;
    if (!attempt) return reply.code(404).send(notFound('That check'));
    await store.touch(attempt.projectId);
    const history = await store.listAttempts(attempt.projectId);
    const idx = history.findIndex((h) => h.id === attempt.id);
    const prev = idx >= 0 ? history.slice(idx + 1).find((h) => h.status === 'done') : undefined;
    return attemptDetailDTO(attempt, prev?.id ?? null);
  });

  app.post<{ Params: { id: string } }>('/api/attempts/:id/followups', async (req, reply) => {
    const attempt = UUID.test(req.params.id) ? await store.getAttempt(req.params.id) : null;
    if (!attempt) return reply.code(404).send(notFound('That check'));
    if (attempt.status !== 'done' || !attempt.results) return reply.code(409).send({ error: 'That check has not finished yet.' } satisfies ApiError);
    const view = await loadView(store, attempt.projectId);
    if (!view) return reply.code(404).send(notFound('That project'));
    const results = new Map(attempt.results.map((r) => [r.criterionId, r]));
    const followUps = followUpsFor(view, results, view.counts);
    await store.setFollowUps(attempt.id, followUps);
    return followUps;
  });

  // ---- housekeeping
  const purge = () => void store.purgeInactive(config.retentionDays);
  purge();
  const timer = setInterval(purge, 6 * 60 * 60 * 1000);
  timer.unref();

  return {
    app,
    store,
    idle: async () => {
      await Promise.allSettled([...pending]);
    },
    close: async () => {
      clearInterval(timer);
      await app.close();
      await store.close();
    },
  };
}

/**
 * Splits a task with multiple independent checks into smaller sequential steps.
 * Keeps endpoint_exists + its auth_guard together so each endpoint stays coherent.
 */
function splitTaskParts(task: TaskRow): Omit<PlannedTask, 'order'>[] | null {
  if (task.criteria.length < 2) return null;

  // Group endpoint + guard criteria by endpoint signature.
  if (task.kind === 'resource' || task.kind === 'auth') {
    const groups = new Map<string, typeof task.criteria>();
    for (const c of task.criteria) {
      const key =
        c.kind === 'endpoint_exists' || c.kind === 'auth_guard'
          ? `${c.expected.method} ${c.expected.path}`
          : c.id;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    if (groups.size < 2) return null;
    const entries = [...groups.entries()];
    return entries.map(([ref, criteria], idx) => ({
      key: `${task.key}:part${idx + 1}`,
      kind: task.kind,
      title: `${task.title} (${idx + 1}/${entries.length}): ${ref}`,
      summary: `Focus only on ${ref}.`,
      dependsOn: idx === 0 ? task.dependsOn : [`${task.key}:part${idx}`],
      refs: [ref],
      criteria,
    }));
  }

  // Generic split into two halves for setup/table tasks.
  const mid = Math.ceil(task.criteria.length / 2);
  const first = task.criteria.slice(0, mid);
  const second = task.criteria.slice(mid);
  if (first.length === 0 || second.length === 0) return null;
  return [
    {
      key: `${task.key}:part1`,
      kind: task.kind,
      title: `${task.title} (1/2)`,
      summary: `First part of ${task.title.toLowerCase()}.`,
      dependsOn: task.dependsOn,
      refs: task.refs,
      criteria: first,
    },
    {
      key: `${task.key}:part2`,
      kind: task.kind,
      title: `${task.title} (2/2)`,
      summary: `Second part of ${task.title.toLowerCase()}.`,
      dependsOn: [`${task.key}:part1`],
      refs: task.refs,
      criteria: second,
    },
  ];
}
