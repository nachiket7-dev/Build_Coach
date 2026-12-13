import type { Blueprint, BlueprintEndpoint, BlueprintTable } from '@coach/blueprint';
import { WEIGHTS, typeFamily, type Criterion } from '@coach/checker';
import type { TaskKind } from '@coach/shared';
import { joinList, lowerFirst, singular, stackLine, stripPeriod } from './text.js';

/**
 * A task is one small build step derived from the blueprint. The task list is
 * built by rules, not by an LLM: the same blueprint always gives the same plan.
 */
export interface PlannedTask {
  key: string;
  order: number;
  kind: TaskKind;
  title: string;
  summary: string;
  /** Keys of tasks that should be done first. */
  dependsOn: string[];
  /** Blueprint items this task covers, in words. */
  refs: string[];
  criteria: Criterion[];
}

const DEPENDENCY_PACKAGES = {
  framework: {
    express: { anyOf: ['express'], role: 'web server' },
    fastify: { anyOf: ['fastify'], role: 'web server' },
    next: { anyOf: ['next'], role: 'web framework' },
  },
  db: {
    postgres: { anyOf: ['pg', 'postgres'], role: 'database connection' },
    supabase: { anyOf: ['@supabase/supabase-js'], role: 'database connection' },
    mongo: { anyOf: ['mongodb', 'mongoose'], role: 'database connection' },
  },
  auth: {
    jwt: { anyOf: ['jsonwebtoken', 'jose'], role: 'sign-in token' },
    clerk: { anyOf: ['@clerk/express', '@clerk/backend', '@clerk/nextjs', '@clerk/clerk-sdk-node'], role: 'sign-in' },
    nextauth: { anyOf: ['next-auth', '@auth/core'], role: 'sign-in' },
  },
} as const;

const AUTH_PATH = /^(login|register|signup|sign-up|signin|sign-in|logout)$/;

function resourceOf(path: string): string {
  const segments = path.split('/').filter(Boolean).filter((s) => s.toLowerCase() !== 'api' && !/^v\d+$/i.test(s));
  const first = segments[0];
  return first && !first.startsWith(':') ? first : 'root';
}

function isAuthEndpoint(e: BlueprintEndpoint): boolean {
  const segments = e.path.split('/').filter(Boolean);
  const last = segments[segments.length - 1]?.toLowerCase() ?? '';
  return resourceOf(e.path).toLowerCase() === 'auth' || AUTH_PATH.test(last);
}

const endpointId = (e: BlueprintEndpoint) => `${e.method} ${e.path}`;

function endpointCriteria(e: BlueprintEndpoint): Criterion[] {
  const what = stripPeriod(e.description);
  const why = what ? `Without it, the app cannot ${lowerFirst(what)}.` : 'Without it, this part of the app will not work.';
  const out: Criterion[] = [
    {
      id: `ep:${endpointId(e)}`,
      kind: 'endpoint_exists',
      label: what ? `${endpointId(e)} exists: ${lowerFirst(what)}` : `${endpointId(e)} exists`,
      weight: WEIGHTS.endpoint_exists,
      why,
      expected: { method: e.method, path: e.path },
    },
  ];
  if (e.auth) {
    out.push({
      id: `guard:${endpointId(e)}`,
      kind: 'auth_guard',
      label: `${endpointId(e)} asks the user to sign in first`,
      weight: WEIGHTS.auth_guard,
      why: 'Without it, anyone could use this endpoint without signing in.',
      expected: { method: e.method, path: e.path },
    });
  }
  return out;
}

function tableCriteria(t: BlueprintTable): Criterion[] {
  const out: Criterion[] = [
    {
      id: `table:${t.table}`,
      kind: 'table_exists',
      label: `A table named ${t.table} exists`,
      weight: WEIGHTS.table_exists,
      why: `Without it, the app has nowhere to store ${t.table}.`,
      expected: { table: t.table },
    },
  ];
  for (const c of t.columns) {
    const family = typeFamily(c.type);
    out.push({
      id: `col:${t.table}.${c.name}`,
      kind: 'column_exists',
      label: `The ${t.table} table has the ${c.name} column`,
      weight: WEIGHTS.column_exists,
      why: `Without it, ${t.table} cannot hold ${c.name.replace(/_/g, ' ')}.`,
      expected: { table: t.table, column: c.name, typeFamily: family === 'other' ? null : family },
    });
  }
  return out;
}

function setupCriteria(bp: Blueprint): Criterion[] {
  const out: Criterion[] = [];
  const stack = bp.stack ?? {};
  const wanted = [
    stack.framework ? DEPENDENCY_PACKAGES.framework[stack.framework] : undefined,
    stack.db ? DEPENDENCY_PACKAGES.db[stack.db] : undefined,
    stack.auth ? DEPENDENCY_PACKAGES.auth[stack.auth] : undefined,
  ];
  for (const dep of wanted) {
    if (!dep) continue;
    out.push({
      id: `dep:${dep.anyOf[0]}`,
      kind: 'dependency_present',
      label: `The ${dep.role} package (${dep.anyOf[0]}) is in package.json`,
      weight: WEIGHTS.dependency_present,
      why: `The project needs a ${dep.role} package to do its job.`,
      expected: { anyOf: [...dep.anyOf], role: dep.role },
    });
  }
  return out;
}

export function planTasks(bp: Blueprint): PlannedTask[] {
  const tasks: Omit<PlannedTask, 'order'>[] = [];
  const stackWords = stackLine(bp.stack);

  // 1. Setup
  const setup = setupCriteria(bp);
  tasks.push({
    key: 'setup',
    kind: 'setup',
    title: 'Set up the project',
    summary: stackWords
      ? `Create the project for ${bp.appName} and install what it needs (${stackWords}).`
      : `Create the project for ${bp.appName} and make sure it starts.`,
    dependsOn: [],
    refs: stackWords ? [stackWords] : [],
    criteria: setup,
  });

  // 2. Tables, in blueprint order
  const tableKeys = new Map<string, string>();
  for (const t of bp.schema) {
    const key = `table:${t.table}`;
    tableKeys.set(t.table, key);
    tasks.push({
      key,
      kind: 'table',
      title: `Create the ${t.table} table`,
      summary: `Add a table that stores ${t.table}, with ${t.columns.length} ${t.columns.length === 1 ? 'column' : 'columns'}: ${joinList(t.columns.map((c) => c.name))}.`,
      dependsOn: ['setup'],
      refs: [`table ${t.table}`],
      criteria: tableCriteria(t),
    });
  }

  // 3. Sign-in
  const authEndpoints = bp.endpoints.filter(isAuthEndpoint);
  const rest = bp.endpoints.filter((e) => !isAuthEndpoint(e));
  const usersTable = bp.schema.find((t) => /^users?$/i.test(t.table));
  if (authEndpoints.length > 0) {
    tasks.push({
      key: 'auth',
      kind: 'auth',
      title: 'Add sign-in',
      summary: `Let people register and sign in (${authEndpoints.length} ${authEndpoints.length === 1 ? 'endpoint' : 'endpoints'}).`,
      dependsOn: ['setup', ...(usersTable ? [`table:${usersTable.table}`] : [])],
      refs: authEndpoints.map(endpointId),
      criteria: authEndpoints.flatMap(endpointCriteria),
    });
  }

  // 4. Endpoints grouped by resource, in order of first appearance
  const groups = new Map<string, BlueprintEndpoint[]>();
  for (const e of rest) {
    const r = resourceOf(e.path);
    groups.set(r, [...(groups.get(r) ?? []), e]);
  }
  const resourceKeys: string[] = [];
  for (const [resource, endpoints] of groups) {
    const related = bp.schema
      .filter((t) => singular(t.table) === singular(resource) || singular(t.table).startsWith(singular(resource) + '_'))
      .map((t) => tableKeys.get(t.table)!)
      .filter(Boolean);
    const needsSignIn = endpoints.some((e) => e.auth) && authEndpoints.length > 0;
    const key = `resource:${resource}`;
    resourceKeys.push(key);
    const protectedCount = endpoints.filter((e) => e.auth).length;
    tasks.push({
      key,
      kind: 'resource',
      title: resource === 'root' ? 'Build the main endpoints' : `Build the ${resource} endpoints`,
      summary: `Add ${endpoints.length} ${endpoints.length === 1 ? 'endpoint' : 'endpoints'} so the app can work with ${resource}${protectedCount ? `; ${protectedCount} of them need the user to be signed in` : ''}.`,
      dependsOn: ['setup', ...related, ...(needsSignIn ? ['auth'] : [])],
      refs: endpoints.map(endpointId),
      criteria: endpoints.flatMap(endpointCriteria),
    });
  }

  // 5. Screens (checked automatically when a screen specifies a route path)
  for (const s of bp.screens) {
    const criteria: Criterion[] = s.path
      ? [
          {
            id: `screen:${s.path}`,
            kind: 'screen_route_exists',
            label: `The ${s.name} screen route (${s.path}) exists`,
            weight: WEIGHTS.screen_route_exists,
            why: `Without it, users cannot open the ${s.name} screen.`,
            expected: { path: s.path, name: s.name },
          },
        ]
      : [];
    tasks.push({
      key: `screen:${s.name}`,
      kind: 'screen',
      title: `Build the ${s.name} screen`,
      summary: s.components ? `Show ${lowerFirst(stripPeriod(s.components))}.` : `Build the ${s.name} screen and connect it to the endpoints it needs.`,
      dependsOn: resourceKeys,
      refs: [`screen ${s.name}`],
      criteria,
    });
  }

  return tasks.map((t, i) => ({ ...t, order: i + 1 }));
}
