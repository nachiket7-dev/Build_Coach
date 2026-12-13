import { plural, normalizePath, typeFamily } from './normalize.js';
import type { EndpointFacts, RouteFact } from './extract/endpoints.js';
import type { SchemaFacts } from './extract/schema.js';
import type { DependencyFacts } from './extract/dependencies.js';
import type { ScreenFact, ScreenFacts } from './extract/screens.js';
import { normalizeScreenName, stripScreenSuffix } from './extract/screens.js';
import type { Criterion, CriterionResult, Score, Status } from './types.js';

export interface Facts {
  endpoints: EndpointFacts;
  schema: SchemaFacts;
  dependencies: DependencyFacts;
  screens?: ScreenFacts | undefined;
  /** The blueprint asks for a framework this version cannot read yet. */
  unsupportedFramework?: string | undefined;
}

const loc = (r: RouteFact) => `${r.file} (line ${r.line})`;

function findRoute(facts: EndpointFacts, method: string, path: string): RouteFact | undefined {
  const wanted = normalizePath(path);
  // Prefer a mounted route over one from a router that was never mounted.
  const matches = facts.routes.filter((r) => r.method === method && r.path === wanted);
  return matches.find((r) => r.mounted) ?? matches[0];
}

function findComponentScreenMatch(screens: ScreenFacts, wantedPath: string, expectedName: string): ScreenFact | undefined {
  const names = screens.componentNames;
  if (!names || names.size === 0) return undefined;

  const candidates: string[] = [];
  const push = (key: string) => {
    if (key && !candidates.includes(key)) candidates.push(key);
  };

  push(normalizeScreenName(expectedName));
  push(normalizeScreenName(stripScreenSuffix(expectedName)));

  const pathSeg = wantedPath.replace(/^\/+/, '');
  if (pathSeg && !pathSeg.includes('/:param')) {
    push(normalizeScreenName(pathSeg));
  }

  for (const key of candidates) {
    const hit = names.get(key);
    if (hit) return hit;
  }

  if (wantedPath === '/') {
    return names.get('home') ?? names.get('index');
  }
  return undefined;
}

export function evaluate(criteria: Criterion[], facts: Facts): CriterionResult[] {
  return criteria.map((criterion): CriterionResult => {
    const result = (status: Status, detail: string, extra: Partial<CriterionResult> = {}): CriterionResult => ({
      criterionId: criterion.id,
      status,
      confidence: 'high',
      detail,
      ...extra,
    });

    switch (criterion.kind) {
      case 'dependency_present': {
        const { declared, packageJsonFiles } = facts.dependencies;
        if (packageJsonFiles === 0) return result('undetermined', 'No package.json was found, so the installed packages could not be checked.');
        const hit = criterion.expected.anyOf.find((name) => declared.has(name));
        if (hit) return result('found', `${hit} is listed in ${declared.get(hit)}.`, { evidence: { file: declared.get(hit)! } });
        return result('missing', `None of ${criterion.expected.anyOf.join(', ')} is listed in package.json.`);
      }

      case 'endpoint_exists':
      case 'auth_guard': {
        const { method, path } = criterion.expected;
        const { endpoints } = facts;
        if (facts.unsupportedFramework) {
          return result('undetermined', `This version can only read Express projects, and the blueprint asks for ${facts.unsupportedFramework}.`, { confidence: 'low' });
        }
        const route = findRoute(endpoints, method, path);
        if (!route) {
          if (!endpoints.sawApp && !endpoints.sawRouter) {
            return result('undetermined', 'No Express app was found in the code, so routes could not be checked.', { confidence: 'low' });
          }
          if (endpoints.unresolved > 0) {
            return result('undetermined', `${plural(endpoints.unresolved, 'route')} in the code use computed paths, so ${method} ${path} could not be ruled out.`, { confidence: 'low' });
          }
          return result('missing', criterion.kind === 'endpoint_exists' ? `No route for ${method} ${path} was found in the code.` : `${method} ${path} was not found, so it has no login check yet.`);
        }
        const evidence = { file: route.file, line: route.line };
        if (criterion.kind === 'endpoint_exists') {
          if (!route.mounted) {
            return result('mismatch', `Found ${method} ${route.display} in ${loc(route)}, but its router is never mounted to the app.`, {
              evidence,
              confidence: route.confidence,
            });
          }
          return result('found', `Found ${method} ${route.display} in ${loc(route)}.`, { evidence, confidence: route.confidence });
        }
        if (route.guard.kind === 'verified') {
          return result('found', `${method} ${route.display} runs a login check (${route.guard.via ?? 'middleware'}) before it responds.`, { evidence });
        }
        if (route.guard.kind === 'name') {
          return result('found', `${method} ${route.display} runs ${route.guard.via ?? 'a middleware'}, which looks like a login check by its name. Confirm it really checks the token.`, { evidence, confidence: 'medium' });
        }
        return result('missing', `${method} ${route.display} can be reached without a login check.`, { evidence });
      }

      case 'table_exists': {
        const { schema } = facts;
        const { table } = criterion.expected;
        const found = schema.tables.get(table.toLowerCase());
        if (found) return result('found', `Table ${table} is defined in ${found.file} (line ${found.line}).`, { evidence: { file: found.file, line: found.line } });
        if (schema.schemaFiles === 0) return result('undetermined', 'No .sql, Prisma, Drizzle, or Mongoose schema files were found.', { confidence: 'low' });
        if (schema.parseErrors.length > 0 && schema.tables.size === 0) return result('undetermined', 'The SQL files could not be read, so tables could not be checked.', { confidence: 'low' });
        return result('missing', `No table named ${table} is defined in the schema files.`);
      }

      case 'column_exists': {
        const { schema } = facts;
        const { table, column, typeFamily: wanted } = criterion.expected;
        const found = schema.tables.get(table.toLowerCase());
        if (!found) {
          if (schema.schemaFiles === 0) return result('undetermined', 'No .sql, Prisma, Drizzle, or Mongoose schema files were found.', { confidence: 'low' });
          return result('missing', `Table ${table} does not exist, so it has no ${column} column.`);
        }
        const actual = found.columns.get(column.toLowerCase());
        if (actual === undefined) return result('missing', `Table ${table} has no ${column} column.`, { evidence: { file: found.file, line: found.line } });
        const family = typeFamily(actual);
        if (wanted && wanted !== 'other' && family !== 'other' && family !== wanted) {
          return result('mismatch', `${table}.${column} is ${actual} but the blueprint expects ${wanted === 'integer' ? 'an' : 'a'} ${wanted} column.`, { evidence: { file: found.file, line: found.line } });
        }
        return result('found', `${table}.${column} exists in ${found.file}.`, { evidence: { file: found.file, line: found.line } });
      }

      case 'screen_route_exists': {
        const screens = facts.screens;
        if (!screens || !screens.hasFrontend) {
          return result('undetermined', 'No React or Next.js frontend files were found, so screens could not be checked.', { confidence: 'low' });
        }
        const wanted = normalizePath(criterion.expected.path);
        const hit = screens.routes.find((r) => r.path === wanted);
        if (hit) {
          return result('found', `Screen route ${criterion.expected.path} is defined in ${hit.file} (line ${hit.line}).`, {
            evidence: { file: hit.file, line: hit.line },
          });
        }
        const componentHit = findComponentScreenMatch(screens, wanted, criterion.expected.name);
        if (componentHit) {
          return result('found', `Screen component matching ${criterion.expected.name} (${criterion.expected.path}) was found in ${componentHit.file} (line ${componentHit.line}).`, {
            evidence: { file: componentHit.file, line: componentHit.line },
            confidence: 'medium',
          });
        }
        return result('missing', `No screen route for ${criterion.expected.path} (${criterion.expected.name}) was found.`);
      }

      case 'screen_api_wired': {
        const screens = facts.screens;
        if (!screens || !screens.hasFrontend) {
          return result('undetermined', 'No React or Next.js frontend files were found, so frontend API calls could not be checked.', { confidence: 'low' });
        }
        const wanted = normalizePath(criterion.expected.path);
        if (screens.allApiCalls.has(wanted)) {
          return result('found', `Frontend code calls ${criterion.expected.path}.`);
        }
        return result('undetermined', `No direct fetch or axios call to ${criterion.expected.path} was seen (it may use a helper or client SDK).`, { confidence: 'low' });
      }
    }
  });
}

/**
 * Score = weight of what was found / weight of what could be checked.
 * Undetermined items are left out of the main figure and shown as a range.
 */
export function computeScore(criteria: Criterion[], results: CriterionResult[]): Score {
  const byId = new Map(results.map((r) => [r.criterionId, r]));
  let found = 0, missing = 0, mismatch = 0, undetermined = 0;
  let wFound = 0, wUndetermined = 0, wAll = 0;

  for (const c of criteria) {
    const r = byId.get(c.id);
    if (!r) continue;
    wAll += c.weight;
    if (r.status === 'found') { found++; wFound += c.weight; }
    else if (r.status === 'missing') missing++;
    else if (r.status === 'mismatch') mismatch++;
    else { undetermined++; wUndetermined += c.weight; }
  }

  const checkable = wAll - wUndetermined;
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : null);
  return {
    percent: pct(wFound, checkable),
    low: pct(wFound, wAll),
    high: pct(wFound + wUndetermined, wAll),
    found, missing, mismatch, undetermined,
  };
}
