import type { ProjectFiles } from './types.js';

export const MAX_FILE_BYTES = 1_000_000;

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;
const IGNORED_DIR = /(^|\/)(node_modules|\.git|dist|build|\.next|coverage|\.turbo|out)(\/|$)/;

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** .env files and key material are never read, stored or logged. .env.example is fine. */
export function looksSecret(path: string): boolean {
  const name = baseName(path);
  if (name === '.env') return true;
  if (name.startsWith('.env.') && !/\.(example|sample|template)$/.test(name)) return true;
  return /\.(pem|key|p12|pfx)$/i.test(name) || /^id_(rsa|ed25519|ecdsa)/.test(name);
}

/** What to do with a path before reading it: read it, note it as a secret without reading it, or skip it. */
export function classify(path: string): 'read' | 'secret' | 'skip' {
  const clean = path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (IGNORED_DIR.test(clean)) return 'skip';
  if (looksSecret(clean)) return 'secret';
  return SOURCE.test(clean) || clean.endsWith('.sql') || clean.endsWith('.prisma') || baseName(clean) === 'package.json' || baseName(clean) === 'tsconfig.json' ? 'read' : 'skip';
}

export interface PrepareReport {
  files: ProjectFiles;
  skippedSecrets: string[];
  skippedIgnored: number;
  skippedTooBig: number;
  rootStripped: string | null;
}

/**
 * Cleans an uploaded project before analysis: forward slashes, one shared
 * top-level folder removed, junk folders dropped, secrets skipped.
 */
export function prepareFiles(raw: ProjectFiles): PrepareReport {
  const entries = Object.entries(raw).map(([p, text]) => [p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''), text] as const);

  let rootStripped: string | null = null;
  const firstSegments = new Set(entries.map(([p]) => p.split('/')[0]));
  if (entries.length > 0 && firstSegments.size === 1 && entries.every(([p]) => p.includes('/'))) {
    rootStripped = [...firstSegments][0] ?? null;
  }

  const files: ProjectFiles = {};
  const skippedSecrets: string[] = [];
  let skippedIgnored = 0;
  let skippedTooBig = 0;

  for (const [original, text] of entries) {
    const path = rootStripped ? original.slice(rootStripped.length + 1) : original;
    if (IGNORED_DIR.test(path)) {
      skippedIgnored++;
      continue;
    }
    if (looksSecret(path)) {
      skippedSecrets.push(path);
      continue;
    }
    const keep = SOURCE.test(path) || path.endsWith('.sql') || path.endsWith('.prisma') || baseName(path) === 'package.json' || baseName(path) === 'tsconfig.json';
    if (!keep) continue;
    if (text.length > MAX_FILE_BYTES) {
      skippedTooBig++;
      continue;
    }
    files[path] = text;
  }
  return { files, skippedSecrets, skippedIgnored, skippedTooBig, rootStripped };
}
