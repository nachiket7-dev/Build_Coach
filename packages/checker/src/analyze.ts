import { prepareFiles } from './files.js';
import { extractCodeChunks, type CodeChunk } from './extract/chunks.js';
import { extractEndpoints } from './extract/endpoints.js';
import { extractFastifyEndpoints } from './extract/fastify.js';
import { extractNextEndpoints } from './extract/nextjs.js';
import { extractSchema } from './extract/schema.js';
import { extractDependencies } from './extract/dependencies.js';
import { extractScreens } from './extract/screens.js';
import { createTsProject } from './extract/ts-project.js';
import { computeScore, evaluate } from './evaluate.js';
import { plural } from './normalize.js';
import type { Criterion, CriterionResult, ProjectFiles, Score, StackSpec } from './types.js';

export interface ProjectSummary {
  framework: string | null;
  schemaSources: Array<'sql' | 'prisma' | 'drizzle' | 'mongoose'>;
  routeFiles: string[];
  schemaFiles: string[];
  guardFiles: string[];
  hasFrontend: boolean;
}

export interface AnalysisResult {
  results: CriterionResult[];
  score: Score;
  /** Things the user should know about this run (skipped files, stack mismatch). */
  notes: string[];
  filesRead: number;
  summary: ProjectSummary;
  chunks: CodeChunk[];
}

/** What every report says it cannot see. */
export const LIMITATIONS = [
  'This check reads the code without running it. It shows what is present in the files, not whether the app works.',
  'Routes created in loops, with computed paths, or generated at build time may not be seen.',
  'Tables are read from .sql migrations, Prisma schemas, Drizzle tables, and Mongoose schemas.',
];

const SUPPORTED_FRAMEWORKS = new Set(['express', 'fastify', 'next']);

/**
 * The whole check, as one pure function: files and criteria in, results out.
 * No network, disk or database access, so it is safe to run in a worker thread
 * and easy to test.
 */
export function analyzeProject(raw: ProjectFiles, criteria: Criterion[], options: { stack?: StackSpec | undefined } = {}): AnalysisResult {
  const prepared = prepareFiles(raw);
  const { files } = prepared;
  const tsProject = createTsProject(files);

  const dependencies = extractDependencies(files);
  const framework =
    options.stack?.framework ??
    (dependencies.declared.has('next')
      ? 'next'
      : dependencies.declared.has('fastify')
        ? 'fastify'
        : dependencies.declared.has('express')
          ? 'express'
          : undefined);

  const unsupportedFramework = framework && !SUPPORTED_FRAMEWORKS.has(framework) ? framework : undefined;

  const endpoints =
    framework === 'fastify'
      ? extractFastifyEndpoints(files, tsProject)
      : framework === 'next'
        ? extractNextEndpoints(files, tsProject)
        : extractEndpoints(files, tsProject);

  const schema = extractSchema(files, tsProject);
  const screens = extractScreens(files, tsProject);
  const chunks = extractCodeChunks(files, tsProject);

  const results = evaluate(criteria, { endpoints, schema, dependencies, screens, unsupportedFramework });
  const score = computeScore(criteria, results);

  const notes: string[] = [];
  if (prepared.skippedSecrets.length > 0) {
    notes.push(`${plural(prepared.skippedSecrets.length, 'file')} that may hold secrets (${prepared.skippedSecrets.slice(0, 3).join(', ')}) were skipped and not stored. If a real password or key was in them, change it.`);
  }
  if (unsupportedFramework) {
    notes.push(`The blueprint uses ${unsupportedFramework}. This version only reads Express, Fastify, and Next.js, so route checks are marked "could not determine".`);
  }
  if (!unsupportedFramework && framework === 'express' && !dependencies.declared.has('express') && dependencies.packageJsonFiles > 0) {
    notes.push('The blueprint uses Express, but express is not listed in package.json.');
  }
  if (schema.parseErrors.length > 0) {
    notes.push(`${plural(schema.parseErrors.length, 'SQL statement')} could not be read (${schema.parseErrors[0]?.file}). Tables around them were still checked.`);
  }
  if (Object.keys(files).length === 0) {
    notes.push('No source files were found in the upload. Check that the ZIP contains the project folder.');
  }

  const summary: ProjectSummary = {
    framework: framework ?? null,
    schemaSources: schema.sources,
    routeFiles: [...new Set(endpoints.routes.map((r) => r.file))],
    schemaFiles: [...new Set([...schema.tables.values()].map((t) => t.file))],
    guardFiles: [...new Set(endpoints.routes.filter((r) => r.guard.kind !== 'none').map((r) => r.file))],
    hasFrontend: screens.hasFrontend,
  };

  return { results, score, notes, filesRead: Object.keys(files).length, summary, chunks };
}
