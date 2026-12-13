import type { ProjectFiles } from '../types.js';

export interface DependencyFacts {
  /** package name -> file that declares it */
  declared: Map<string, string>;
  packageJsonFiles: number;
}

export function extractDependencies(files: ProjectFiles): DependencyFacts {
  const declared = new Map<string, string>();
  let packageJsonFiles = 0;
  for (const [path, text] of Object.entries(files)) {
    if (path !== 'package.json' && !path.endsWith('/package.json')) continue;
    packageJsonFiles++;
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      for (const section of ['dependencies', 'devDependencies']) {
        const block = json[section];
        if (block && typeof block === 'object') {
          for (const name of Object.keys(block)) if (!declared.has(name)) declared.set(name, path);
        }
      }
    } catch {
      // A package.json that does not parse is reported as "could not determine" below.
    }
  }
  return { declared, packageJsonFiles };
}
