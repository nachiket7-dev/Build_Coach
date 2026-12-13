import { describe, expect, it } from 'vitest';
import { parseBlueprint } from '@coach/blueprint';
import { buildFollowUp, buildPrompt, planTasks, PROMPT_LENGTH_BUDGET } from '../src/index.js';
import type { CriterionResult } from '@coach/checker';
import { loadBlueprint } from './helpers.js';

const parsed = parseBlueprint(loadBlueprint());
if (!parsed.ok) throw new Error('fixture blueprint is invalid');
const blueprint = parsed.blueprint;
const tasks = planTasks(blueprint);
const task = (key: string) => tasks.find((t) => t.key === key)!;

describe('buildPrompt', () => {
  it('uses the seven sections in order', () => {
    const { text } = buildPrompt({ blueprint, task: task('resource:orders'), profile: 'editor-agent' });
    const order = ['Role:', 'Context:', 'Task:', 'Constraints:', 'Steps:', 'Definition of done:', 'When finished:'].map((h) => text.indexOf(h));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('puts only the relevant endpoints in the context', () => {
    const { sections } = buildPrompt({ blueprint, task: task('resource:orders'), profile: 'editor-agent' });
    expect(sections.context).toContain('POST /api/orders');
    expect(sections.context).not.toContain('/api/products');
  });

  it('copies the checker criteria into the definition of done', () => {
    const t = task('resource:orders');
    const { sections } = buildPrompt({ blueprint, task: t, profile: 'editor-agent' });
    expect(sections.done).toEqual(t.criteria.map((c) => c.label));
  });

  it('writes the table columns into a table prompt', () => {
    const { text } = buildPrompt({ blueprint, task: task('table:orders'), profile: 'editor-agent' });
    expect(text).toContain('- user_id: UUID REFERENCES users(id)');
  });

  it('keeps file and command talk out of the no-code builder profile', () => {
    const { text } = buildPrompt({ blueprint, task: task('table:orders'), profile: 'no-code-builder' });
    expect(text).not.toMatch(/migration|\.sql|run the tests|files you changed/i);
    expect(text).toContain('I do not read code');
  });

  it('keeps every prompt within the length budget for the sample blueprint', () => {
    for (const profile of ['editor-agent', 'no-code-builder'] as const) {
      for (const t of tasks) expect(buildPrompt({ blueprint, task: t, profile }).text.length).toBeLessThan(PROMPT_LENGTH_BUDGET);
    }
  });
});

describe('buildFollowUp', () => {
  const t = task('resource:orders');
  const miss = (id: string): CriterionResult => ({ criterionId: id, status: 'missing', confidence: 'high', detail: 'No route for POST /api/orders was found in the code.' });
  const ok = (id: string): CriterionResult => ({ criterionId: id, status: 'found', confidence: 'high', detail: 'Found.' });

  it('returns nothing when nothing is missing', () => {
    const results = t.criteria.map((c) => ok(c.id));
    expect(buildFollowUp({ blueprint, task: t, results, failureCounts: {}, profile: 'editor-agent' })).toBeNull();
  });

  it('asks only about what failed', () => {
    const results = [miss('ep:POST /api/orders'), ok('ep:GET /api/orders')];
    const f = buildFollowUp({ blueprint, task: t, results, failureCounts: { 'ep:POST /api/orders': 1 }, profile: 'editor-agent' })!;
    expect(f.kind).toBe('targeted');
    expect(f.failing).toEqual(['ep:POST /api/orders']);
    expect(f.text).toContain('Fix only these thing');
    expect(f.text).not.toContain('GET /api/orders exists');
  });

  it('changes approach after two failures in a row', () => {
    const results = [miss('ep:POST /api/orders')];
    const f = buildFollowUp({ blueprint, task: t, results, failureCounts: { 'ep:POST /api/orders': 2 }, profile: 'editor-agent' })!;
    expect(f.kind).toBe('explain-first');
    expect(f.text).toContain('Before changing anything');
    expect(f.advice).toMatch(/split this step/);
  });

  it('ignores items that could not be determined', () => {
    const results: CriterionResult[] = [{ criterionId: 'ep:POST /api/orders', status: 'undetermined', confidence: 'low', detail: 'unclear' }];
    expect(buildFollowUp({ blueprint, task: t, results, failureCounts: {}, profile: 'editor-agent' })).toBeNull();
  });

  it('includes screen route expectation when a screen_route_exists check fails', () => {
    const bpWithScreenPath = parseBlueprint({
      ...blueprint,
      screens: [{ name: 'Dashboard', path: '/dashboard', components: 'Summary cards, recent orders' }],
    });
    if (!bpWithScreenPath.ok) throw new Error('bad bp');
    const screenTask = planTasks(bpWithScreenPath.blueprint).find((item) => item.key === 'screen:Dashboard')!;
    const f = buildFollowUp({
      blueprint: bpWithScreenPath.blueprint,
      task: screenTask,
      results: [{ criterionId: 'screen:/dashboard', status: 'missing', confidence: 'high', detail: 'Route /dashboard was not found.' }],
      failureCounts: { 'screen:/dashboard': 1 },
      profile: 'editor-agent',
    })!;
    expect(f.kind).toBe('targeted');
    expect(f.text).toContain('Expected screen route: /dashboard (Summary cards, recent orders).');
  });
});
