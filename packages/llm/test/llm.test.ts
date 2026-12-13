import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseBlueprint } from '@coach/blueprint';
import {
  deterministicBlueprintFromIdea,
  deterministicTriage,
  generateBlueprintFromIdea,
  triageBlockedStep,
  verifySemanticLogic,
} from '../src/index.js';

const bpRes = parseBlueprint({
  appName: 'Shop',
  description: 'Online shop',
  schema: [],
  endpoints: [{ method: 'POST', path: '/api/orders', description: 'Place order', auth: true }],
});
if (!bpRes.ok) throw new Error('bad bp');

describe('@coach/llm', () => {
  it('falls back to deterministic triage when provider is none', async () => {
    const out = await triageBlockedStep(
      {
        blueprint: bpRes.blueprint,
        taskTitle: 'Build the orders endpoints',
        criteria: [{ id: 'ep:POST /api/orders', kind: 'endpoint_exists', label: 'POST /api/orders exists', weight: 3, why: 'create', expected: { method: 'POST', path: '/api/orders' } }],
        results: [{ criterionId: 'ep:POST /api/orders', status: 'missing', confidence: 'high', detail: 'Not found' }],
        pastedText: 'TypeError: Cannot read properties of undefined',
        profile: 'editor-agent',
      },
      { provider: 'none' },
    );
    expect(out.source).toBe('template');
    expect(out.diagnosis).toMatch(/error/i);
    expect(out.nextPrompt).toContain('POST /api/orders');
  });

  it('deterministicTriage suggests splitting when multiple criteria fail', () => {
    const out = deterministicTriage({
      blueprint: bpRes.blueprint,
      taskTitle: 'Orders',
      criteria: [],
      results: [
        { criterionId: 'a', status: 'missing', confidence: 'high', detail: 'a' },
        { criterionId: 'b', status: 'mismatch', confidence: 'high', detail: 'b' },
      ],
      pastedText: 'I tried updating the file',
      profile: 'no-code-builder',
    });
    expect(out.suggestSplit).toBe(true);
    expect(out.nextPrompt).toContain('I do not read code');
  });

  it('flags stub handlers via neuro-symbolic semantic judge fallback', async () => {
    const finding = await verifySemanticLogic(
      {
        criterionId: 'ep:POST /api/orders',
        blueprint: bpRes.blueprint,
        endpoint: bpRes.blueprint.endpoints[0]!,
        file: 'src/routes/orders.ts',
        line: 12,
        handlerCode: `router.post('/', (_req, res) => res.json({}));`,
        relatedTables: [],
        onnxSignal: {
          file: 'src/routes/orders.ts',
          line: 12,
          method: 'POST',
          path: '/api/orders',
          implQuality: 'stub_or_mock',
          authStrength: 'no_auth',
          crudIntent: 'create',
          confidence: 0.99,
        },
      },
      { provider: 'none' },
    );
    expect(finding.verdict).toBe('stub_or_mock');
    expect(finding.source).toBe('onnx');
    expect(finding.securityFlags).toContain('stub_or_mock');
  });
});

describe('Idea-to-Blueprint generation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('generates valid blueprints across multiple domains and defaults stack', () => {
    const cases = [
      { idea: 'Build an online shop where customers browse products and place orders', expectedTable: 'orders' },
      { idea: 'Create a project and task manager for remote teams', expectedTable: 'tasks' },
      { idea: 'Habit tracker with daily streaks and logs', expectedTable: 'habits' },
      { idea: 'Salon appointment booking system', expectedTable: 'bookings' },
      { idea: 'Markdown notes and document workspace', expectedTable: 'notes' },
      { idea: 'Fitness workout log with exercise sets', expectedTable: 'workouts' },
      { idea: 'Build a pet adoption registry for local shelters', expectedTable: 'pets' },
    ];

    for (const c of cases) {
      const bp = deterministicBlueprintFromIdea({ idea: c.idea });
      const parsed = parseBlueprint(bp);
      expect(parsed.ok, `${c.idea}: ${parsed.ok ? '' : parsed.problems.join('; ')}`).toBe(true);
      expect(bp.stack).toEqual({ framework: 'express', db: 'postgres', auth: 'jwt' });
      expect(bp.schema.some((t) => t.table === 'users')).toBe(true);
      expect(bp.schema.some((t) => t.table === c.expectedTable)).toBe(true);
      expect(bp.schema.length).toBeGreaterThanOrEqual(3);
      expect(bp.endpoints.some((e) => e.path.includes('/auth/'))).toBe(true);
      expect(bp.endpoints.some((e) => e.auth === true && e.method !== 'GET')).toBe(true);
      expect(bp.screens.length).toBeGreaterThanOrEqual(2);
      expect(bp.screens.every((s) => typeof s.path === 'string' && s.path.startsWith('/'))).toBe(true);
    }
  });

  it('preserves requested stack overrides and handles empty/edge-case ideas', () => {
    const bp = deterministicBlueprintFromIdea({
      idea: 'Build a fast recipe catalog with meal collections',
      stack: { framework: 'fastify', db: 'mongo', auth: 'clerk' },
    });
    expect(parseBlueprint(bp).ok).toBe(true);
    expect(bp.stack).toEqual({ framework: 'fastify', db: 'mongo', auth: 'clerk' });
    expect(bp.appName.length).toBeGreaterThan(0);

    const emptyBp = deterministicBlueprintFromIdea({ idea: '   !!!   ' });
    expect(parseBlueprint(emptyBp).ok).toBe(true);
    expect(emptyBp.appName).toBe('My App');
    expect(emptyBp.schema.map((t) => t.table)).toEqual(['users', 'items', 'records']);
  });

  it('returns template source when provider is none or credentials are missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const noneOut = await generateBlueprintFromIdea(
      { idea: 'Habit tracker with streaks', stack: { framework: 'next', db: 'supabase', auth: 'nextauth' } },
      { provider: 'none' },
    );
    expect(noneOut.source).toBe('template');
    expect(noneOut.blueprint.stack).toEqual({ framework: 'next', db: 'supabase', auth: 'nextauth' });
    expect(parseBlueprint(noneOut.blueprint).ok).toBe(true);

    const missingKeyOut = await generateBlueprintFromIdea(
      { idea: 'Todo app' },
      { provider: 'openai' },
    );
    expect(missingKeyOut.source).toBe('template');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('parses valid fenced LLM JSON, enforces stack overrides, and fills screen paths', async () => {
    const llmPayload = {
      appName: 'Habit Pulse',
      description: 'Track daily habits and keep streaks alive.',
      stack: { framework: 'express', db: 'postgres', auth: 'jwt' },
      features: {
        authentication: ['Email sign up and login'],
        core: ['Create habits', 'Log daily check-ins'],
        admin: [],
        optional: [],
      },
      schema: [
        { table: 'users', columns: [{ name: 'id', type: 'UUID PRIMARY KEY' }] },
        { table: 'habits', columns: [{ name: 'id', type: 'UUID PRIMARY KEY' }, { name: 'title', type: 'TEXT' }] },
      ],
      endpoints: [
        { method: 'POST', path: '/api/auth/login', description: 'Sign in', auth: false },
        { method: 'POST', path: '/api/habits', description: 'Create habit', auth: true },
      ],
      screens: [
        { name: 'Home', path: '/', components: 'Habit checklist' },
        { name: 'Analytics Dashboard', components: 'Streak chart' },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(llmPayload)}\n\`\`\`` } }],
        }),
      })),
    );

    const out = await generateBlueprintFromIdea(
      {
        idea: 'Habit tracker with daily streaks',
        stack: { framework: 'fastify', db: 'mongo', auth: 'clerk' },
      },
      { provider: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' },
    );

    expect(out.source).toBe('llm');
    expect(out.blueprint.appName).toBe('Habit Pulse');
    expect(out.blueprint.stack).toEqual({ framework: 'fastify', db: 'mongo', auth: 'clerk' });
    expect(out.blueprint.screens.map((s) => s.path)).toEqual(['/', '/analytics-dashboard']);
    expect(parseBlueprint(out.blueprint).ok).toBe(true);
  });

  it('falls back gracefully to template on malformed JSON, invalid schema, or HTTP error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{ "appName": "Broken", ' } }],
        }),
      })),
    );

    const malformedOut = await generateBlueprintFromIdea(
      { idea: 'Booking app for yoga classes', stack: { framework: 'fastify', db: 'mongo', auth: 'clerk' } },
      { provider: 'openai', apiKey: 'sk-test' },
    );
    expect(malformedOut.source).toBe('template');
    expect(malformedOut.blueprint.stack).toEqual({ framework: 'fastify', db: 'mongo', auth: 'clerk' });
    expect(parseBlueprint(malformedOut.blueprint).ok).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ appName: 'Incomplete' }) } }],
        }),
      })),
    );

    const invalidSchemaOut = await generateBlueprintFromIdea(
      { idea: 'Notes organizer' },
      { provider: 'openai', apiKey: 'sk-test' },
    );
    expect(invalidSchemaOut.source).toBe('template');
    expect(parseBlueprint(invalidSchemaOut.blueprint).ok).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
      })),
    );

    const httpErrorOut = await generateBlueprintFromIdea(
      { idea: 'Workout tracker' },
      { provider: 'openai', apiKey: 'sk-test' },
    );
    expect(httpErrorOut.source).toBe('template');
    expect(parseBlueprint(httpErrorOut.blueprint).ok).toBe(true);
  });
});
