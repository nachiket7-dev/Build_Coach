import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { createServer, type Server } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';

export const fixtures = fileURLToPath(new URL('../../../fixtures/', import.meta.url));

export function loadProject(name: string): Record<string, string> {
  const root = join(fixtures, 'projects', name);
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(root, full).split('\\').join('/')] = readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return out;
}

export const blueprint = () => JSON.parse(readFileSync(join(fixtures, 'blueprints', 'shop.blueprint.json'), 'utf8'));

/** A ZIP of a fixture project, inside one top-level folder like a real "compress folder" ZIP. */
export function zipOf(files: Record<string, string>, folder = 'shop'): Buffer {
  const entries: Record<string, Uint8Array> = {};
  for (const [path, text] of Object.entries(files)) entries[`${folder}/${path}`] = strToU8(text);
  return Buffer.from(zipSync(entries));
}

export function multipart(buffer: Buffer, filename = 'project.zip') {
  const boundary = '----coachtest' + Math.random().toString(16).slice(2);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, buffer, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export async function testServer(overrides: Partial<Config> = {}): Promise<Server> {
  const config: Config = { ...loadConfig({}), databaseFile: ':memory:', analysisMode: 'inline', rateLimit: false, ...overrides };
  return createServer({ config });
}

export async function createProject(server: Server, profile?: string) {
  const res = await server.app.inject({ method: 'POST', url: '/api/projects', payload: { blueprint: blueprint(), ...(profile ? { profile } : {}) } });
  return { res, body: res.json() };
}

export async function upload(server: Server, projectId: string, zip: Buffer) {
  const { payload, headers } = multipart(zip);
  const res = await server.app.inject({ method: 'POST', url: `/api/projects/${projectId}/attempts`, payload, headers });
  await server.idle();
  return res;
}

export async function attempt(server: Server, id: string) {
  return (await server.app.inject({ url: `/api/attempts/${id}` })).json();
}
