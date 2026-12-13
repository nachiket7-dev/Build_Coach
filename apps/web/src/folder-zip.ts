import { strToU8, zipSync } from 'fflate';

const SOURCE_OR_CONFIG = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|sql|prisma)$/i;
const IGNORED_DIR = /(^|\/)(node_modules|\.git|dist|build|\.next|coverage|\.turbo|out)(\/|$)/;
const MAX_FILE_BYTES = 1_000_000;

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function looksSecret(path: string): boolean {
  const name = baseName(path);
  if (name === '.env') return true;
  if (name.startsWith('.env.') && !/\.(example|sample|template)$/.test(name)) return true;
  return /\.(pem|key|p12|pfx)$/i.test(name) || /^id_(rsa|ed25519|ecdsa)/.test(name);
}

function isRootOrDocsSpec(path: string): boolean {
  const clean = path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const parts = clean.split('/').filter(Boolean);
  const base = parts[parts.length - 1];
  if (base !== 'blueprint.json' && base !== 'openapi.json') return false;
  if (parts.length <= 2) return true;
  return parts.length === 3 && parts[1] === 'docs';
}

function shouldKeep(path: string): boolean {
  if (IGNORED_DIR.test(path)) return false;
  if (looksSecret(path)) return false;
  const base = baseName(path);
  return SOURCE_OR_CONFIG.test(path) || base === 'package.json' || base === 'tsconfig.json' || isRootOrDocsSpec(path);
}

export interface PackedFolder {
  file: File;
  included: number;
  skippedSecrets: number;
  skippedIgnored: number;
}

/**
 * Filters a user-selected directory in the browser before uploading:
 * skips node_modules, .git, build outputs, and secret files (.env, keys),
 * then packs only readable source/schema/config files into an in-memory ZIP.
 */
export async function packFolderAsZip(fileList: FileList): Promise<PackedFolder> {
  const entries: Record<string, Uint8Array> = {};
  let included = 0;
  let skippedSecrets = 0;
  let skippedIgnored = 0;

  for (const file of Array.from(fileList)) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!rel) continue;
    if (IGNORED_DIR.test(rel)) {
      skippedIgnored++;
      continue;
    }
    if (looksSecret(rel)) {
      skippedSecrets++;
      continue;
    }
    if (!shouldKeep(rel) || file.size > MAX_FILE_BYTES) {
      skippedIgnored++;
      continue;
    }
    const text = await file.text();
    entries[rel] = strToU8(text);
    included++;
  }

  if (included === 0) {
    throw new Error('No source, SQL, or package.json files were found in that folder.');
  }

  const zipped = zipSync(entries);
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  const zipFile = new File([copy], 'project.zip', { type: 'application/zip' });
  return { file: zipFile, included, skippedSecrets, skippedIgnored };
}
