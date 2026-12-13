import type { Project } from 'ts-morph';
import { prepareFiles } from './files.js';
import { extractDependencies } from './extract/dependencies.js';
import { extractEndpoints, type EndpointFacts, type RouteFact } from './extract/endpoints.js';
import { extractFastifyEndpoints } from './extract/fastify.js';
import { hasPasswordHashing } from './extract/guards.js';
import { extractNextEndpoints } from './extract/nextjs.js';
import { extractSchema, type SchemaFacts } from './extract/schema.js';
import { extractScreens, type ScreenFact, type ScreenFacts } from './extract/screens.js';
import { createTsProject } from './extract/ts-project.js';
import { normalizePath } from './normalize.js';
import type { ProjectFiles } from './types.js';

export interface InferredBlueprint {
  appName: string;
  description: string;
  targetUsers: string;
  complexity: 'Low' | 'Medium' | 'High';
  stack: {
    framework?: 'next' | 'express' | 'fastify';
    db?: 'postgres' | 'supabase' | 'mongo';
    auth?: 'jwt' | 'clerk' | 'nextauth';
  };
  features: {
    authentication: string[];
    core: string[];
    admin: string[];
    optional: string[];
  };
  schema: Array<{
    table: string;
    columns: Array<{ name: string; type: string; note?: string }>;
  }>;
  endpoints: Array<{
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    description: string;
    auth?: boolean;
  }>;
  screens: Array<{
    name: string;
    path: string;
    icon?: string;
    components?: string;
  }>;
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const VALID_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const NOISE_PKG_NAMES = new Set([
  'app',
  'api',
  'backend',
  'client',
  'frontend',
  'monorepo',
  'package',
  'project',
  'root',
  'server',
  'src',
  'starter',
  'template',
  'unnamed',
  'web',
  'website',
  'workspace',
]);

const PREFERRED_PKG_PATHS = ['package.json', 'backend/package.json', 'frontend/package.json'];

function hasDepMatching(declared: Map<string, string>, patterns: RegExp[]): boolean {
  for (const pkg of declared.keys()) {
    if (patterns.some((re) => re.test(pkg))) return true;
  }
  return false;
}

function readPackageMetadata(files: ProjectFiles, rootStripped: string | null): { appName: string; description: string | null } {
  const seen = new Set<string>();
  const orderedPaths: string[] = [];

  for (const p of PREFERRED_PKG_PATHS) {
    if (p in files) {
      orderedPaths.push(p);
      seen.add(p);
    }
  }
  const rest = Object.keys(files)
    .filter((p) => !seen.has(p) && p.endsWith('/package.json'))
    .sort();
  orderedPaths.push(...rest);

  let foundName: string | null = null;
  let foundDescription: string | null = null;

  for (const path of orderedPaths) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(files[path] ?? '');
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const json = parsed as Record<string, unknown>;

    if (typeof json.description === 'string' && json.description.trim().length > 0 && !foundDescription) {
      foundDescription = json.description.trim();
    }

    if (!foundName && typeof json.name === 'string') {
      const rawName = json.name.trim();
      const unscoped = rawName.replace(/^@[^/]+\//, '').trim();
      const isPrivateWorkspaceNoise =
        json.private === true &&
        !rawName.startsWith('@') &&
        ('workspaces' in json || NOISE_PKG_NAMES.has(unscoped.toLowerCase()));

      if (unscoped && !NOISE_PKG_NAMES.has(unscoped.toLowerCase()) && !isPrivateWorkspaceNoise) {
        foundName = unscoped;
      }
    }
  }

  if (!foundName && rootStripped && !NOISE_PKG_NAMES.has(rootStripped.toLowerCase())) {
    foundName = rootStripped;
  }

  return {
    appName: foundName ?? 'Inferred Application',
    description: foundDescription,
  };
}

function detectPrismaProvider(files: ProjectFiles): string | null {
  for (const [path, text] of Object.entries(files)) {
    if (!path.toLowerCase().endsWith('.prisma')) continue;
    const dsBlock = text.match(/datasource\s+\w+\s*\{([\s\S]*?)\}/);
    if (!dsBlock) continue;
    const providerMatch = dsBlock[1]!.match(/provider\s*=\s*["']([^"']+)["']/);
    if (providerMatch) return providerMatch[1]!.toLowerCase();
  }
  return null;
}

function looksLikeNextProject(files: ProjectFiles): boolean {
  for (const [path, text] of Object.entries(files)) {
    if (
      /(?:^|\/)next\.config\./i.test(path) ||
      /^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?app(?:\/.+)?\/(?:page|route)\.(ts|tsx|js|jsx|mjs)$/i.test(path) ||
      /^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?pages\/api\/.+\.(ts|tsx|js|jsx|mjs)$/i.test(path) ||
      /from\s+['"]next(?:\/|['"])/.test(text)
    ) {
      return true;
    }
  }
  return false;
}

function extractEndpointsForProject(
  files: ProjectFiles,
  tsProject: Project,
  declared: Map<string, string>,
): { framework: 'next' | 'express' | 'fastify' | undefined; endpoints: EndpointFacts } {
  let framework: 'next' | 'express' | 'fastify' | undefined = declared.has('next')
    ? 'next'
    : declared.has('fastify')
      ? 'fastify'
      : declared.has('express')
        ? 'express'
        : undefined;

  if (framework === 'next' || (!framework && looksLikeNextProject(files))) {
    framework = 'next';
    const nextFacts = extractNextEndpoints(files, tsProject);
    const routes = [...nextFacts.routes];
    // Hybrid monorepo: combine Next.js API routes with Express/Fastify backend routes when declared.
    if (declared.has('express')) {
      routes.push(...extractEndpoints(files, tsProject).routes);
    }
    if (declared.has('fastify')) {
      routes.push(...extractFastifyEndpoints(files, tsProject).routes);
    }
    return { framework, endpoints: { ...nextFacts, routes } };
  }

  if (framework === 'fastify') {
    return { framework, endpoints: extractFastifyEndpoints(files, tsProject) };
  }

  if (framework === 'express') {
    return { framework, endpoints: extractEndpoints(files, tsProject) };
  }

  const expressFacts = extractEndpoints(files, tsProject);
  if (expressFacts.sawApp || expressFacts.routes.length > 0) {
    return { framework: 'express', endpoints: expressFacts };
  }

  const fastifyFacts = extractFastifyEndpoints(files, tsProject);
  if (fastifyFacts.sawApp || fastifyFacts.routes.length > 0) {
    return { framework: 'fastify', endpoints: fastifyFacts };
  }

  const nextFacts = extractNextEndpoints(files, tsProject);
  if (nextFacts.sawApp || nextFacts.routes.length > 0) {
    return { framework: 'next', endpoints: nextFacts };
  }

  return { framework: undefined, endpoints: expressFacts };
}

function detectDb(
  declared: Map<string, string>,
  schema: SchemaFacts,
  files: ProjectFiles,
): 'postgres' | 'supabase' | 'mongo' | undefined {
  if (hasDepMatching(declared, [/^@supabase\//, /^supabase$/])) {
    return 'supabase';
  }
  const prismaProvider = detectPrismaProvider(files);
  if (
    hasDepMatching(declared, [/^mongoose$/, /^mongodb$/, /^@typegoose\//]) ||
    schema.sources.includes('mongoose') ||
    prismaProvider === 'mongodb'
  ) {
    return 'mongo';
  }
  if (
    hasDepMatching(declared, [
      /^pg$/,
      /^postgres$/,
      /^pg-promise$/,
      /^@vercel\/postgres$/,
      /^@neondatabase\/serverless$/,
      /^drizzle-orm$/,
      /^@prisma\/client$/,
      /^prisma$/,
      /^knex$/,
      /^typeorm$/,
      /^sequelize$/,
      /^slonik$/,
    ]) ||
    schema.sources.includes('sql') ||
    schema.sources.includes('prisma') ||
    schema.sources.includes('drizzle') ||
    prismaProvider === 'postgresql' ||
    prismaProvider === 'postgres'
  ) {
    return 'postgres';
  }
  return undefined;
}

function detectAuth(declared: Map<string, string>): 'jwt' | 'clerk' | 'nextauth' | undefined {
  if (hasDepMatching(declared, [/^@clerk\//])) {
    return 'clerk';
  }
  if (hasDepMatching(declared, [/^next-auth$/, /^@auth\/nextjs$/, /^@auth\/core$/, /^@auth\/prisma-adapter$/, /^@next-auth\//])) {
    return 'nextauth';
  }
  if (hasDepMatching(declared, [/^jsonwebtoken$/, /^jose$/, /^express-jwt$/, /^@fastify\/jwt$/, /^passport-jwt$/, /^jwt-simple$/, /^njwt$/])) {
    return 'jwt';
  }
  return undefined;
}

function titleCase(slug: string): string {
  const words = slug
    .split(/[-_\s/]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (words.length === 0) return 'Overview';
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

function endpointResource(path: string): string | null {
  const segs = path
    .split('/')
    .filter((s) => s && !s.startsWith(':') && !/^v\d+$/i.test(s) && s.toLowerCase() !== 'api');
  if (segs.length === 0) return null;
  return segs[segs.length - 1]!.replace(/[-_]/g, ' ');
}

function describeEndpoint(method: HttpMethod, path: string): string {
  if (/\/healthz?$|\/ping$|\/status$/i.test(path)) return 'Service health check';
  if (/\/(login|signin)$/i.test(path)) return 'Authenticate user session';
  if (/\/(register|signup)$/i.test(path)) return 'Register a new user account';
  if (/\/logout$/i.test(path)) return 'Sign out current session';

  const resource = endpointResource(path);
  const hasParam = /\/:[^/]+$/.test(path);
  if (!resource) {
    return `${method} ${path}`;
  }
  switch (method) {
    case 'GET':
      return hasParam ? `Get ${resource} details` : `List ${resource}`;
    case 'POST':
      return `Create ${resource}`;
    case 'PUT':
    case 'PATCH':
      return `Update ${resource}`;
    case 'DELETE':
      return `Delete ${resource}`;
  }
}

function mapEndpoints(routes: RouteFact[]): InferredBlueprint['endpoints'] {
  const prioritized = [...routes].sort((a, b) => {
    if (a.mounted !== b.mounted) return a.mounted ? -1 : 1;
    const aGuarded = a.guard.kind !== 'none';
    const bGuarded = b.guard.kind !== 'none';
    if (aGuarded !== bGuarded) return aGuarded ? -1 : 1;
    return 0;
  });

  const seen = new Set<string>();
  const out: InferredBlueprint['endpoints'] = [];

  for (const r of prioritized) {
    const rawMethod = r.method.toUpperCase();
    const mappedMethod = (rawMethod === 'ALL' ? 'GET' : rawMethod) as HttpMethod;
    if (!VALID_METHODS.has(mappedMethod)) continue;

    const dedupeKey = `${mappedMethod} ${r.path}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const displayPath = (r.display.startsWith('/') ? r.display : r.path).replace(/\/{2,}/g, '/');
    const cleanPath = displayPath.length > 1 ? displayPath.replace(/\/+$/, '') : displayPath;

    out.push({
      method: mappedMethod,
      path: cleanPath,
      description: describeEndpoint(mappedMethod, cleanPath),
      auth: r.guard.kind !== 'none',
    });
  }

  return out;
}

function screenNameFromPath(path: string): string {
  if (path === '/') return 'Home';
  const segs = path.split('/').filter(Boolean);
  const nonParam = segs.filter((s) => !s.startsWith(':'));
  if (nonParam.length === 0) return 'Detail';
  const endsWithParam = segs[segs.length - 1]?.startsWith(':') ?? false;
  if (endsWithParam) {
    return `${titleCase(nonParam[nonParam.length - 1]!)} Detail`;
  }
  return titleCase(nonParam.join(' '));
}

function describeScreenComponents(fact: ScreenFact): string {
  const fileName = fact.file.slice(fact.file.lastIndexOf('/') + 1);
  if (fact.apiCalls.length > 0) {
    return `${fileName} calling ${fact.apiCalls.join(', ')}`;
  }
  return `Screen implemented in ${fact.file}`;
}

function mapScreens(screens: ScreenFacts): InferredBlueprint['screens'] {
  const out: InferredBlueprint['screens'] = [];
  const seenPaths = new Set<string>();

  for (const r of screens.routes) {
    const normPath = normalizePath(r.path);
    if (seenPaths.has(normPath)) continue;
    seenPaths.add(normPath);
    out.push({
      name: screenNameFromPath(normPath),
      path: normPath,
      components: describeScreenComponents(r),
    });
  }

  for (const [key, fact] of screens.componentNames.entries()) {
    const normPath = normalizePath(fact.path);
    if (seenPaths.has(normPath)) continue;
    seenPaths.add(normPath);
    out.push({
      name: titleCase(key),
      path: normPath,
      components: describeScreenComponents(fact),
    });
  }

  if (out.length === 0 && screens.hasFrontend) {
    out.push({
      name: 'Overview',
      path: '/',
      components: 'Main application view',
    });
  }

  return out;
}

function deriveFeatures(
  stack: InferredBlueprint['stack'],
  schema: InferredBlueprint['schema'],
  endpoints: InferredBlueprint['endpoints'],
  screens: InferredBlueprint['screens'],
  files: ProjectFiles,
): InferredBlueprint['features'] {
  const pushUnique = (list: string[], item: string) => {
    if (item && !list.includes(item)) list.push(item);
  };

  const authentication: string[] = [];
  const core: string[] = [];
  const admin: string[] = [];
  const optional: string[] = [];

  if (stack.auth === 'clerk') pushUnique(authentication, 'User authentication via Clerk');
  else if (stack.auth === 'nextauth') pushUnique(authentication, 'Session authentication via NextAuth');
  else if (stack.auth === 'jwt') pushUnique(authentication, 'JWT token authentication');

  if (hasPasswordHashing(files)) {
    pushUnique(authentication, 'Password hashing for user credentials');
  }

  const resourceGroups = new Map<string, { methods: Set<string>; basePath: string }>();

  for (const ep of endpoints) {
    if (ep.auth) {
      pushUnique(authentication, 'Protected API routes requiring authentication');
    }
    if (/\/(auth|login|logout|register|signup|session|token)(?:\/|$)/i.test(ep.path)) {
      pushUnique(authentication, 'Authentication and session endpoints');
      continue;
    }
    if (/\/(admin|audit|moderation|metrics)(?:\/|$)/i.test(ep.path)) {
      pushUnique(admin, `Admin endpoint ${ep.method} ${ep.path}`);
      continue;
    }
    if (/\/(healthz?|ping|status)(?:\/|$)/i.test(ep.path)) {
      pushUnique(optional, 'Service health check endpoint');
      continue;
    }
    if (/\/(webhooks?|notifications?|analytics|export)(?:\/|$)/i.test(ep.path)) {
      const seg = endpointResource(ep.path) ?? 'integration';
      pushUnique(optional, `${titleCase(seg)} support (${ep.method} ${ep.path})`);
      continue;
    }

    const res = endpointResource(ep.path);
    if (res) {
      const key = res.toLowerCase();
      const basePath = ep.path.replace(/\/:[^/]+$/, '');
      const existing = resourceGroups.get(key);
      if (existing) {
        existing.methods.add(ep.method);
      } else {
        resourceGroups.set(key, { methods: new Set([ep.method]), basePath });
      }
    }
  }

  for (const [resource, info] of resourceGroups.entries()) {
    const methods = [...info.methods].join(', ');
    pushUnique(core, `${titleCase(resource)} API (${methods} ${info.basePath})`);
  }

  for (const tbl of schema) {
    if (/(?:^|_)(?:admin|audit_logs?)(?:$|_)/i.test(tbl.table)) {
      pushUnique(admin, `Admin data model (${tbl.table})`);
      continue;
    }
    if (/^(?:users|sessions|accounts|verification_tokens)$/i.test(tbl.table) && authentication.length > 0) {
      continue;
    }
    const normalizedTable = tbl.table.replace(/[-_]/g, ' ').toLowerCase();
    if (!resourceGroups.has(normalizedTable)) {
      pushUnique(core, `${titleCase(tbl.table)} data persistence`);
    }
  }

  for (const sc of screens) {
    if (/\/admin(?:\/|$)/i.test(sc.path)) {
      pushUnique(admin, `${sc.name} admin screen (${sc.path})`);
    } else if (core.length < 8) {
      pushUnique(core, `${sc.name} UI screen (${sc.path})`);
    }
  }

  return { authentication, core, admin, optional };
}

function synthesizeDescription(
  appName: string,
  stack: InferredBlueprint['stack'],
  schemaCount: number,
  endpointCount: number,
  screenCount: number,
): string {
  const parts: string[] = [];
  if (stack.framework) parts.push(stack.framework);
  if (stack.db) parts.push(stack.db);
  if (stack.auth) parts.push(`${stack.auth} auth`);
  const stackLabel = parts.length > 0 ? `${parts.join(' / ')} application` : 'Application';

  const stats: string[] = [];
  if (schemaCount > 0) stats.push(`${schemaCount} ${schemaCount === 1 ? 'table' : 'tables'}`);
  if (endpointCount > 0) stats.push(`${endpointCount} ${endpointCount === 1 ? 'endpoint' : 'endpoints'}`);
  if (screenCount > 0) stats.push(`${screenCount} ${screenCount === 1 ? 'screen' : 'screens'}`);

  if (stats.length === 0) {
    return `${stackLabel} inferred from repository source files for ${appName}.`;
  }
  return `${stackLabel} with ${stats.join(', ')}.`;
}

/**
 * Infers a structured BuildX/Build Coach blueprint directly from repository files
 * using static AST, ORM, SQL, and dependency extraction.
 */
export function inferBlueprintFromFiles(raw: ProjectFiles, options: { appName?: string } = {}): InferredBlueprint {
  const prepared = prepareFiles(raw);
  const { files } = prepared;
  const tsProject = createTsProject(files);
  const dependencies = extractDependencies(files);

  const meta = readPackageMetadata(files, prepared.rootStripped);
  const appName = options.appName?.trim() || meta.appName;

  const { framework, endpoints: endpointFacts } = extractEndpointsForProject(files, tsProject, dependencies.declared);
  const schemaFacts = extractSchema(files, tsProject);
  const screenFacts = extractScreens(files, tsProject);

  const db = detectDb(dependencies.declared, schemaFacts, files);
  const auth = detectAuth(dependencies.declared);

  const stack: InferredBlueprint['stack'] = {};
  if (framework) stack.framework = framework;
  if (db) stack.db = db;
  if (auth) stack.auth = auth;

  const schema: InferredBlueprint['schema'] = [...schemaFacts.tables.values()].map((t) => ({
    table: t.name,
    columns: [...t.columns.entries()].map(([name, type]) => ({ name, type })),
  }));

  const endpoints = mapEndpoints(endpointFacts.routes);
  const screens = mapScreens(screenFacts);
  const features = deriveFeatures(stack, schema, endpoints, screens, files);

  const totalItems = schema.length + endpoints.length + screens.length;
  const complexity: InferredBlueprint['complexity'] =
    totalItems >= 15 || schema.length >= 6 || endpoints.length >= 12
      ? 'High'
      : totalItems >= 5 || schema.length >= 2 || endpoints.length >= 4
        ? 'Medium'
        : 'Low';

  const targetUsers =
    features.admin.length > 0
      ? 'End users and administrators'
      : screens.length > 0 || screenFacts.hasFrontend
        ? 'Application end users'
        : endpoints.length > 0
          ? 'API consumers and client applications'
          : 'Application users and developers';

  const description = meta.description ?? synthesizeDescription(appName, stack, schema.length, endpoints.length, screens.length);

  return {
    appName,
    description,
    targetUsers,
    complexity,
    stack,
    features,
    schema,
    endpoints,
    screens,
  };
}
