import { describe, expect, it } from 'vitest';
import { parseBlueprint } from '@coach/blueprint';
import { planTasks } from '../src/index.js';
import { loadBlueprint } from './helpers.js';

function plan() {
  const parsed = parseBlueprint(loadBlueprint());
  if (!parsed.ok) throw new Error(parsed.problems.join('; '));
  return { blueprint: parsed.blueprint, tasks: planTasks(parsed.blueprint) };
}

describe('planTasks', () => {
  it('orders tasks: setup, tables, sign-in, endpoints, screens', () => {
    const { tasks } = plan();
    expect(tasks.map((t) => t.key)).toEqual([
      'setup',
      'table:users',
      'table:products',
      'table:orders',
      'auth',
      'resource:products',
      'resource:orders',
      'screen:Product list',
      'screen:Checkout',
      'screen:My orders',
    ]);
    expect(tasks.map((t) => t.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(plan().tasks)).toBe(JSON.stringify(plan().tasks));
  });

  it('only depends on tasks that come earlier', () => {
    const { tasks } = plan();
    const seen = new Set<string>();
    for (const t of tasks) {
      for (const d of t.dependsOn) expect(seen.has(d), `${t.key} depends on ${d}`).toBe(true);
      seen.add(t.key);
    }
  });

  it('links endpoints to their tables and to sign-in', () => {
    const { tasks } = plan();
    const orders = tasks.find((t) => t.key === 'resource:orders')!;
    expect(orders.dependsOn).toEqual(expect.arrayContaining(['setup', 'table:orders', 'auth']));
  });

  it('adds a sign-in check for endpoints marked as protected', () => {
    const { tasks } = plan();
    const orders = tasks.find((t) => t.key === 'resource:orders')!;
    expect(orders.criteria.map((c) => c.id)).toContain('guard:POST /api/orders');
    const products = tasks.find((t) => t.key === 'resource:products')!;
    expect(products.criteria.map((c) => c.id)).not.toContain('guard:GET /api/products');
  });

  it('gives each table a table check and a check per column, with a type family', () => {
    const { tasks } = plan();
    const t = tasks.find((t) => t.key === 'table:orders')!;
    expect(t.criteria.map((c) => c.id)).toEqual(['table:orders', 'col:orders.id', 'col:orders.user_id', 'col:orders.total_cents', 'col:orders.created_at']);
    const total = t.criteria.find((c) => c.id === 'col:orders.total_cents');
    expect(total && total.kind === 'column_exists' && total.expected.typeFamily).toBe('integer');
  });

  it('writes plain-language labels and reasons', () => {
    const { tasks } = plan();
    const c = tasks.find((t) => t.key === 'resource:orders')!.criteria.find((c) => c.id === 'ep:POST /api/orders')!;
    expect(c.label).toBe('POST /api/orders exists: place an order');
    expect(c.why).toBe('Without it, the app cannot place an order.');
  });

  it('leaves screens without automatic checks for now', () => {
    const { tasks } = plan();
    expect(tasks.filter((t) => t.kind === 'screen').every((t) => t.criteria.length === 0)).toBe(true);
  });

  it('creates unique criterion ids', () => {
    const ids = plan().tasks.flatMap((t) => t.criteria.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
