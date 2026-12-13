import type { Stack } from './schema.js';

export interface NormalizeBlueprintOptions {
  deriveScreenPaths?: boolean;
}

/** Type guard for non-null, non-array plain JSON objects. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v : '';
}

function nonEmptyStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Infers normalized Build Coach `stack` fields from free-text BuildX
 * `architecture: { frontend, backend, database, auth }` descriptions.
 * Only sets keys that match a supported runtime, database, or auth provider.
 */
export function inferStackFromArchitecture(arch: unknown): Stack {
  if (!isPlainObject(arch)) return {};

  const frontend = readStr(arch, 'frontend');
  const backend = readStr(arch, 'backend');
  const database = readStr(arch, 'database') || readStr(arch, 'db');
  const auth = readStr(arch, 'auth');

  const stack: Stack = {};

  if (/\bfastify\b/i.test(backend)) {
    stack.framework = 'fastify';
  } else if (/\bexpress\b/i.test(backend)) {
    stack.framework = 'express';
  } else if (/\bnext(?:\.?js)?\b/i.test(backend) || /\bnext(?:\.?js)?\b/i.test(frontend)) {
    stack.framework = 'next';
  } else if (/\bnode(?:\.?js)?\b/i.test(backend)) {
    stack.framework = 'express';
  }

  if (/\bsupabase\b/i.test(database)) {
    stack.db = 'supabase';
  } else if (/\bmongo(?:db)?\b|\bmongoose\b/i.test(database)) {
    stack.db = 'mongo';
  } else if (/\b(?:postgresql|postgres|pg)\b/i.test(database)) {
    stack.db = 'postgres';
  }

  if (/\bclerk\b/i.test(auth)) {
    stack.auth = 'clerk';
  } else if (/\bnext-?auth\b|\bauth\.js\b/i.test(auth)) {
    stack.auth = 'nextauth';
  } else if (/\bjwt\b|json\s*web\s*token/i.test(auth)) {
    stack.auth = 'jwt';
  }

  return stack;
}

const HOME_SLUGS = new Set(['home', 'home-page', 'landing', 'landing-page', 'index']);
const LOGIN_SLUGS = new Set(['login', 'log-in', 'login-page', 'sign-in', 'signin', 'sign-in-page']);

/** Normalizes a UI screen name into a clean URL route path starting with `/`. */
export function slugScreenPath(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!slug || HOME_SLUGS.has(slug)) return '/';
  if (LOGIN_SLUGS.has(slug)) return '/login';
  return `/${slug}`;
}

function extractTopLevelBuildxMeta(raw: Record<string, unknown>): Record<string, string> | null {
  const id = nonEmptyStr(raw.id);
  const githubUrl = nonEmptyStr(raw.githubUrl);
  if (!id && !githubUrl) return null;

  const meta: Record<string, string> = {};
  if (id) meta.id = id;
  const url = nonEmptyStr(raw.url);
  if (url) meta.url = url;
  const apiUrl = nonEmptyStr(raw.apiUrl);
  if (apiUrl) meta.apiUrl = apiUrl;
  if (githubUrl) meta.githubUrl = githubUrl;
  return meta;
}

/**
 * Normalizes raw blueprint JSON without mutating `raw` in place:
 * - Uppercases `endpoints[].method` when present as a string.
 * - Infers missing `stack` fields from `architecture` (explicit `stack` fields always win).
 * - Preserves `sourceBuildx`, or attaches it from BuildX top-level metadata when `architecture` is present.
 * - Derives missing `screens[].path` only when `options.deriveScreenPaths` is true or `raw.architecture` is present.
 */
export function normalizeBlueprintInput(
  raw: Record<string, unknown>,
  options?: NormalizeBlueprintOptions,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };

  if (Array.isArray(raw.endpoints)) {
    out.endpoints = raw.endpoints.map((ep) => {
      if (!isPlainObject(ep)) return ep;
      if (typeof ep.method !== 'string') return { ...ep };
      return { ...ep, method: ep.method.trim().toUpperCase() };
    });
  }

  const hasArchitecture = isPlainObject(raw.architecture);

  if (hasArchitecture && (raw.stack === undefined || isPlainObject(raw.stack))) {
    const inferred = inferStackFromArchitecture(raw.architecture);
    const existing = isPlainObject(raw.stack) ? raw.stack : {};
    const merged: Record<string, unknown> = { ...inferred };
    for (const [key, val] of Object.entries(existing)) {
      if (val !== undefined) merged[key] = val;
    }
    if (raw.stack !== undefined || Object.keys(merged).length > 0) {
      out.stack = merged;
    }
  }

  if (isPlainObject(raw.sourceBuildx)) {
    const sb: Record<string, unknown> = { ...raw.sourceBuildx };
    if (hasArchitecture) {
      const topMeta = extractTopLevelBuildxMeta(raw);
      if (topMeta) {
        for (const [key, val] of Object.entries(topMeta)) {
          if (sb[key] === undefined) sb[key] = val;
        }
      }
    }
    out.sourceBuildx = sb;
  } else if (raw.sourceBuildx === undefined && hasArchitecture) {
    const topMeta = extractTopLevelBuildxMeta(raw);
    if (topMeta) {
      out.sourceBuildx = topMeta;
    }
  }

  // Only populate missing screen paths for BuildX payloads (which include `architecture`)
  // or when explicitly requested, so plain Build Coach blueprints keep manual screen tasks.
  const shouldDerivePaths =
    options?.deriveScreenPaths === true || (options?.deriveScreenPaths !== false && hasArchitecture);

  if (shouldDerivePaths && Array.isArray(raw.screens)) {
    out.screens = raw.screens.map((screen) => {
      if (!isPlainObject(screen)) return screen;
      const hasPath = typeof screen.path === 'string' && screen.path.trim().length > 0;
      const name = typeof screen.name === 'string' ? screen.name.trim() : '';
      if (hasPath || !name) return { ...screen };
      return { ...screen, path: slugScreenPath(name) };
    });
  }

  return out;
}
