/**
 * Zips each sample project in fixtures/projects into fixtures/zips, so you can try
 * uploads without building a project first.   npm run fixtures:zip
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zipSync } from 'fflate';

const root = new URL('../fixtures/', import.meta.url).pathname;
const projects = join(root, 'projects');
const out = join(root, 'zips');
mkdirSync(out, { recursive: true });

function walk(dir: string, base: string, into: Record<string, Uint8Array>) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, base, into);
    else into[relative(base, full).split('\\').join('/')] = new Uint8Array(readFileSync(full));
  }
}

for (const name of readdirSync(projects)) {
  const files: Record<string, Uint8Array> = {};
  walk(join(projects, name), join(projects, name), files);
  // Wrap in one top-level folder, the way "compress this folder" does.
  const wrapped = Object.fromEntries(Object.entries(files).map(([p, data]) => [`${name}/${p}`, data]));
  writeFileSync(join(out, `${name}.zip`), zipSync(wrapped));
  console.log(`fixtures/zips/${name}.zip  (${Object.keys(files).length} files)`);
}
