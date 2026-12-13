import { describe, expect, it } from 'vitest';
import {
  inferStackFromArchitecture,
  normalizeBlueprintInput,
  parseBlueprint,
  slugScreenPath,
} from '../src/index.js';
import sample from '../../../fixtures/blueprints/shop.blueprint.json';

describe('parseBlueprint', () => {
  it('accepts the sample blueprint', () => {
    const result = parseBlueprint(sample);
    expect(result.ok).toBe(true);
  });

  it('accepts the JSON as text', () => {
    expect(parseBlueprint(JSON.stringify(sample)).ok).toBe(true);
  });

  it('keeps extra fields that BuildX adds', () => {
    const withExtras = { ...sample, code: { frontend: '', backend: '', sql: '' }, effort: { time: '2 weeks' } };
    const result = parseBlueprint(withExtras);
    expect(result.ok).toBe(true);
    if (result.ok) expect((result.blueprint as Record<string, unknown>).effort).toEqual({ time: '2 weeks' });
  });

  it('explains broken JSON in plain words', () => {
    const result = parseBlueprint('{ nope');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatch(/not valid JSON/);
  });

  it('names the missing part', () => {
    const { endpoints: _drop, ...rest } = sample;
    const result = parseBlueprint(rest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.join(' ')).toMatch(/API endpoints/);
  });

  it('points at the exact endpoint that is wrong', () => {
    const broken = structuredClone(sample);
    broken.endpoints[1]!.path = 'orders';
    const result = parseBlueprint(broken);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatch(/Item 2 of the API endpoints/);
  });

  it('keeps screen path omitted and sourceBuildx absent on shop.blueprint.json for backwards compatibility', () => {
    const result = parseBlueprint(sample);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.blueprint.sourceBuildx).toBeUndefined();
      expect(result.blueprint.screens.every((s) => s.path === undefined)).toBe(true);
    }
  });

  it('normalizes legacy BuildX payload stack, sourceBuildx, endpoint methods, and derived screen paths', () => {
    const legacyBuildx = {
      id: 'bx_proj_42',
      url: 'https://buildx.example.com/projects/42',
      apiUrl: 'https://api.buildx.example.com/projects/42',
      githubUrl: 'https://github.com/acme/task-tracker',
      appName: 'Task Tracker',
      description: 'Track team tasks and deadlines.',
      architecture: {
        frontend: 'Next.js 14 with Tailwind CSS',
        backend: 'Node.js / Express API',
        database: 'Supabase (PostgreSQL)',
        auth: 'Clerk Auth',
      },
      schema: [
        { table: 'tasks', columns: [{ name: 'id', type: 'UUID PRIMARY KEY' }] },
      ],
      endpoints: [
        { method: 'get', path: '/api/tasks', description: 'List tasks', auth: true },
        { method: 'post', path: '/api/tasks', description: 'Create task', auth: true },
      ],
      screens: [
        { name: 'Home' },
        { name: 'Sign In' },
        { name: 'Order History' },
        { name: 'Custom Settings', path: '/settings/account' },
      ],
    };

    const originalSnapshot = structuredClone(legacyBuildx);
    const result = parseBlueprint(legacyBuildx);

    expect(legacyBuildx).toEqual(originalSnapshot);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.blueprint.stack).toEqual({
        framework: 'express',
        db: 'supabase',
        auth: 'clerk',
      });
      expect(result.blueprint.sourceBuildx).toEqual({
        id: 'bx_proj_42',
        url: 'https://buildx.example.com/projects/42',
        apiUrl: 'https://api.buildx.example.com/projects/42',
        githubUrl: 'https://github.com/acme/task-tracker',
      });
      expect(result.blueprint.endpoints.map((e) => e.method)).toEqual(['GET', 'POST']);
      expect(result.blueprint.screens).toEqual([
        { name: 'Home', path: '/' },
        { name: 'Sign In', path: '/login' },
        { name: 'Order History', path: '/order-history' },
        { name: 'Custom Settings', path: '/settings/account' },
      ]);
    }
  });
});

describe('normalize helpers', () => {
  it('infers stack fields from architecture strings without inventing unmatched keys', () => {
    expect(
      inferStackFromArchitecture({
        frontend: 'Next.js App Router',
        backend: 'Next.js API Routes',
        database: 'PostgreSQL',
        auth: 'NextAuth.js',
      }),
    ).toEqual({ framework: 'next', db: 'postgres', auth: 'nextauth' });

    expect(
      inferStackFromArchitecture({
        frontend: 'React',
        backend: 'Fastify',
        database: 'MongoDB Atlas',
        auth: 'JWT',
      }),
    ).toEqual({ framework: 'fastify', db: 'mongo', auth: 'jwt' });

    expect(
      inferStackFromArchitecture({
        frontend: 'React',
        backend: 'Node.js HTTP',
        database: 'pg',
        auth: 'Auth.js',
      }),
    ).toEqual({ framework: 'express', db: 'postgres', auth: 'nextauth' });

    expect(
      inferStackFromArchitecture({
        frontend: 'Vue 3',
        backend: 'Python FastAPI',
        database: 'SQLite',
        auth: 'Magic links',
      }),
    ).toEqual({});

    expect(inferStackFromArchitecture(null)).toEqual({});
  });

  it('normalizes screen names into route paths', () => {
    expect(slugScreenPath('Home')).toBe('/');
    expect(slugScreenPath('Landing Page')).toBe('/');
    expect(slugScreenPath('Login')).toBe('/login');
    expect(slugScreenPath('Sign In')).toBe('/login');
    expect(slugScreenPath('Dashboard')).toBe('/dashboard');
    expect(slugScreenPath('Order History')).toBe('/order-history');
    expect(slugScreenPath('Users & Roles (Admin)')).toBe('/users-roles-admin');
  });

  it('lets explicit stack win, does not fabricate sourceBuildx, and respects deriveScreenPaths option', () => {
    const raw = {
      id: 'non_buildx_id',
      githubUrl: 'https://github.com/acme/repo',
      appName: 'App',
      description: 'Desc',
      schema: [],
      endpoints: [{ method: 'patch', path: '/api/items/:id', description: 'Update' }],
      screens: [{ name: 'Dashboard' }],
    };

    const plainNormalized = normalizeBlueprintInput(raw);
    expect(plainNormalized.sourceBuildx).toBeUndefined();
    expect((plainNormalized.screens as Array<{ path?: string }>)[0]?.path).toBeUndefined();
    expect((plainNormalized.endpoints as Array<{ method: string }>)[0]?.method).toBe('PATCH');

    const withPaths = normalizeBlueprintInput(raw, { deriveScreenPaths: true });
    expect((withPaths.screens as Array<{ path?: string }>)[0]?.path).toBe('/dashboard');
    expect(withPaths.sourceBuildx).toBeUndefined();

    const withPartialStack = normalizeBlueprintInput({
      appName: 'App',
      description: 'Desc',
      architecture: { backend: 'Express', database: 'Postgres', auth: 'JWT' },
      stack: { framework: 'fastify', auth: 'clerk' },
      schema: [],
      endpoints: [],
      screens: [],
    });
    expect(withPartialStack.stack).toEqual({
      framework: 'fastify',
      db: 'postgres',
      auth: 'clerk',
    });
    expect(withPartialStack.sourceBuildx).toBeUndefined();

    const preservedBuildx = normalizeBlueprintInput({
      appName: 'App',
      description: 'Desc',
      sourceBuildx: { id: 'bx_explicit', url: 'https://buildx.test/1' },
      schema: [],
      endpoints: [],
      screens: [],
    });
    expect(preservedBuildx.sourceBuildx).toEqual({ id: 'bx_explicit', url: 'https://buildx.test/1' });
  });
});
