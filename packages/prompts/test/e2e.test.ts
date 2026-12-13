import { describe, expect, it } from 'vitest';
import { parseBlueprint } from '@coach/blueprint';
import { analyzeProject } from '@coach/checker';
import { buildReport, planTasks } from '../src/index.js';
import { loadBlueprint, loadProject } from './helpers.js';

const parsed = parseBlueprint(loadBlueprint());
if (!parsed.ok) throw new Error('fixture blueprint is invalid');
const blueprint = parsed.blueprint;
const tasks = planTasks(blueprint);
const criteria = tasks.flatMap((t) => t.criteria);

function run(project: string) {
  const analysis = analyzeProject(loadProject(project), criteria, { stack: blueprint.stack });
  const status = new Map(analysis.results.map((r) => [r.criterionId, r.status]));
  return { analysis, status };
}

describe('blueprint -> plan -> check, on the sample projects', () => {
  it('finds everything in the complete project', () => {
    const { analysis } = run('shop-complete');
    const notFound = analysis.results.filter((r) => r.status !== 'found');
    expect(notFound, notFound.map((r) => `${r.criterionId}: ${r.detail}`).join('\n')).toEqual([]);
    expect(analysis.score.percent).toBe(100);
  });

  it('finds exactly the planted gaps in the partial project', () => {
    const { analysis, status } = run('shop-partial');
    const failing = analysis.results.filter((r) => r.status !== 'found').map((r) => `${r.criterionId}=${r.status}`).sort();
    expect(failing).toEqual(
      [
        'ep:POST /api/orders=missing', // the endpoint was never written
        'guard:POST /api/orders=missing', // so it cannot be protected either
        'guard:DELETE /api/orders/:id=missing', // exists, but anyone can call it
        'col:orders.user_id=missing', // column left out of the migration
        'col:orders.total_cents=mismatch', // TEXT instead of an integer
      ].sort(),
    );
    expect(status.get('ep:DELETE /api/orders/:id')).toBe('found');
    expect(analysis.score.percent).toBeLessThan(100);
  });

  it('puts the evidence on the right file and line', () => {
    const { analysis } = run('shop-partial');
    const del = analysis.results.find((r) => r.criterionId === 'guard:DELETE /api/orders/:id')!;
    expect(del.evidence?.file).toBe('src/routes/orders.ts');
  });

  it('builds a plain-English report with task statuses', () => {
    const { analysis } = run('shop-partial');
    const report = buildReport({
      tasks: tasks.map((t) => ({ id: t.key, title: t.title, criteria: t.criteria })),
      results: analysis.results,
      score: analysis.score,
      notes: analysis.notes,
      failureCounts: {},
    });
    const statusOf = (key: string) => report.tasks.find((t) => t.taskId === key)?.status;
    expect(statusOf('setup')).toBe('complete');
    expect(statusOf('table:orders')).toBe('needs_work');
    expect(statusOf('resource:products')).toBe('complete');
    expect(statusOf('resource:orders')).toBe('needs_work');
    expect(statusOf('screen:Checkout')).toBe('manual');
    expect(report.headline).toMatch(/checked items were found in the code/);
  });

  it('marks a task blocked after two failures in a row on the same item', () => {
    const { analysis } = run('shop-partial');
    const report = buildReport({
      tasks: tasks.map((t) => ({ id: t.key, title: t.title, criteria: t.criteria })),
      results: analysis.results,
      score: analysis.score,
      notes: [],
      failureCounts: { 'ep:POST /api/orders': 2 },
    });
    expect(report.tasks.find((t) => t.taskId === 'resource:orders')?.status).toBe('blocked');
  });

  it('says "could not determine" for routes when the blueprint wants a framework it cannot read', () => {
    const analysis = analyzeProject(loadProject('shop-complete'), criteria, { stack: { framework: 'django' } });
    const ep = analysis.results.find((r) => r.criterionId === 'ep:POST /api/orders')!;
    expect(ep.status).toBe('undetermined');
    expect(analysis.notes.join(' ')).toMatch(/only reads Express, Fastify, and Next\.js/);
  });

  it('says "could not determine" for tables when there are no .sql files', () => {
    const files = Object.fromEntries(Object.entries(loadProject('shop-complete')).filter(([p]) => !p.endsWith('.sql')));
    const analysis = analyzeProject(files, criteria, { stack: blueprint.stack });
    expect(analysis.results.find((r) => r.criterionId === 'table:orders')?.status).toBe('undetermined');
    // the score leaves undetermined items out of the main figure and shows them as a range
    expect(analysis.score.percent).toBe(100);
    expect(analysis.score.low).toBeLessThan(100);
  });

  it('survives a project with no files at all', () => {
    const analysis = analyzeProject({}, criteria, { stack: blueprint.stack });
    expect(analysis.notes.join(' ')).toMatch(/No source files/);
    expect(analysis.results.length).toBe(criteria.length);
  });
});
