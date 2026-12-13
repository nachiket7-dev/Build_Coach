import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function loadBlueprint(): unknown {
  return JSON.parse(readFileSync(join(fixtures, 'blueprints', 'shop.blueprint.json'), 'utf8'));
}
