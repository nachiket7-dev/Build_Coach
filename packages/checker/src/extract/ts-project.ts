import { Project, ts } from 'ts-morph';
import { posix } from 'node:path';
import type { ProjectFiles } from '../types.js';

/** Creates one in-memory ts-morph Project for all JS/TS source files. */
export function createTsProject(files: ProjectFiles): Project {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
      allowJs: true,
      checkJs: false,
      noEmit: true,
      skipLibCheck: true,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    },
  });

  for (const [path, text] of Object.entries(files)) {
    if (/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i.test(path)) {
      project.createSourceFile('/' + path, text, { overwrite: true });
    }
  }
  return project;
}

export interface PathAliasResolver {
  (fromFile: string, spec: string): string | null;
}

/**
 * Resolves relative imports and tsconfig.json `paths` aliases (e.g. `@/* -> src/*`)
 * against the in-memory ts-morph Project.
 */
export function createModuleResolver(project: Project, files: ProjectFiles): PathAliasResolver {
  const aliases: Array<{ prefix: string; suffix: string; targets: string[] }> = [];
  let baseUrl = '';

  const tsconfigEntry = Object.entries(files).find(([p]) => p === 'tsconfig.json' || p.endsWith('/tsconfig.json'));
  if (tsconfigEntry) {
    try {
      const stripped = tsconfigEntry[1].replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
      const parsed = JSON.parse(stripped) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
      baseUrl = (parsed.compilerOptions?.baseUrl ?? '').replace(/^\.\//, '').replace(/\/+$/, '');
      for (const [pattern, targets] of Object.entries(parsed.compilerOptions?.paths ?? {})) {
        const star = pattern.indexOf('*');
        if (star === -1) aliases.push({ prefix: pattern, suffix: '', targets });
        else aliases.push({ prefix: pattern.slice(0, star), suffix: pattern.slice(star + 1), targets });
      }
    } catch {
      // Ignore malformed tsconfig.json
    }
  }

  const probe = (basePath: string): string | null => {
    const clean = basePath.startsWith('/') ? basePath : '/' + basePath;
    const norm = posix.normalize(clean);
    const stem = norm.replace(/\.(js|mjs|cjs|jsx)$/, '');
    for (const candidate of [norm, `${stem}.ts`, `${stem}.tsx`, `${stem}.js`, `${norm}.ts`, `${norm}.tsx`, `${norm}.js`, `${norm}/index.ts`, `${norm}/index.tsx`, `${norm}/index.js`]) {
      if (project.getSourceFile(candidate)) return candidate;
    }
    return null;
  };

  return (fromFile: string, spec: string): string | null => {
    if (spec.startsWith('.')) {
      return probe(posix.join(posix.dirname(fromFile), spec));
    }
    for (const alias of aliases) {
      if (!spec.startsWith(alias.prefix) || !spec.endsWith(alias.suffix)) continue;
      const wildcard = spec.slice(alias.prefix.length, spec.length - alias.suffix.length);
      for (const target of alias.targets) {
        const mapped = target.replace('*', wildcard).replace(/^\.\//, '');
        const full = baseUrl ? posix.join('/', baseUrl, mapped) : posix.join('/', mapped);
        const hit = probe(full);
        if (hit) return hit;
      }
    }
    return null;
  };
}
