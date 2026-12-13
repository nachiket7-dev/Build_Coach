import { describe, expect, it } from 'vitest';
import { analyzeProject, type Criterion, type ProjectFiles, type StackSpec } from '../src/index.js';

const expressRef: { files: ProjectFiles; criteria: Criterion[]; stack: StackSpec } = {
  stack: { framework: 'express', db: 'postgres', auth: 'jwt' },
  files: {
    'package.json': JSON.stringify({ dependencies: { express: '^4.19.0', pg: '^8.12.0', jsonwebtoken: '^9.0.2' } }),
    'migrations/001.sql': 'CREATE TABLE orders (id UUID PRIMARY KEY, total_cents INTEGER NOT NULL);',
    'src/auth.ts': `
      import jwt from 'jsonwebtoken';
      export function requireAuth(req: any, res: any, next: any) {
        req.user = jwt.verify(req.headers.authorization, 'secret');
        next();
      }
    `,
    'src/orders.ts': `
      import { Router } from 'express';
      import { requireAuth } from './auth';
      const r = Router();
      r.get('/', (_q, res) => res.json([]));
      r.post('/', requireAuth, (_q, res) => res.status(201).end());
      r.delete('/:id', requireAuth, (_q, res) => res.status(204).end());
      export default r;
    `,
    'src/index.ts': `
      import express from 'express';
      import orders from './orders';
      const app = express();
      app.use('/api/orders', orders);
    `,
  },
  criteria: [
    { id: 'table:orders', kind: 'table_exists', label: 'orders table', weight: 3, why: 'store orders', expected: { table: 'orders' } },
    { id: 'col:orders.total_cents', kind: 'column_exists', label: 'total_cents', weight: 2, why: 'store total', expected: { table: 'orders', column: 'total_cents', typeFamily: 'integer' } },
    { id: 'ep:GET /api/orders', kind: 'endpoint_exists', label: 'GET /api/orders', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/orders' } },
    { id: 'ep:POST /api/orders', kind: 'endpoint_exists', label: 'POST /api/orders', weight: 3, why: 'create', expected: { method: 'POST', path: '/api/orders' } },
    { id: 'guard:POST /api/orders', kind: 'auth_guard', label: 'POST guard', weight: 3, why: 'auth', expected: { method: 'POST', path: '/api/orders' } },
    { id: 'ep:DELETE /api/orders/:id', kind: 'endpoint_exists', label: 'DELETE /api/orders/:id', weight: 3, why: 'delete', expected: { method: 'DELETE', path: '/api/orders/:id' } },
  ],
};

const statusMap = (res: ReturnType<typeof analyzeProject>) => new Map(res.results.map((r) => [r.criterionId, r]));

describe('Mutation-test harness for checker invariants', () => {
  it('baseline reference passes at 100%', () => {
    const res = analyzeProject(expressRef.files, expressRef.criteria, { stack: expressRef.stack });
    expect(res.score.percent).toBe(100);
  });

  it('route deletion mutates status to missing', () => {
    const mutated = {
      ...expressRef.files,
      'src/orders.ts': expressRef.files['src/orders.ts']!.replace("r.post('/', requireAuth, (_q, res) => res.status(201).end());", ''),
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('ep:POST /api/orders')?.status).toBe('missing');
    expect(m.get('ep:GET /api/orders')?.status).toBe('found');
  });

  it('guard stripping mutates auth_guard to missing while endpoint stays found', () => {
    const mutated = {
      ...expressRef.files,
      'src/orders.ts': expressRef.files['src/orders.ts']!.replace('r.post(\'/\', requireAuth,', 'r.post(\'/\','),
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('ep:POST /api/orders')?.status).toBe('found');
    expect(m.get('guard:POST /api/orders')?.status).toBe('missing');
  });

  it('renaming param :id to :orderId preserves found', () => {
    const mutated = {
      ...expressRef.files,
      'src/orders.ts': expressRef.files['src/orders.ts']!.replace('/:id', '/:orderId'),
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('ep:DELETE /api/orders/:id')?.status).toBe('found');
  });

  it('renaming middleware to checkBanana while keeping jwt.verify stays high-confidence found', () => {
    const mutated = {
      ...expressRef.files,
      'src/auth.ts': expressRef.files['src/auth.ts']!.replace('requireAuth', 'checkBanana'),
      'src/orders.ts': expressRef.files['src/orders.ts']!.replaceAll('requireAuth', 'checkBanana'),
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('guard:POST /api/orders')?.status).toBe('found');
    expect(m.get('guard:POST /api/orders')?.confidence).toBe('high');
  });

  it('removing jwt.verify from requireAuth downgrades confidence to medium', () => {
    const mutated = {
      ...expressRef.files,
      'src/auth.ts': 'export function requireAuth(_req: any, _res: any, next: any) { next(); }',
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('guard:POST /api/orders')?.status).toBe('found');
    expect(m.get('guard:POST /api/orders')?.confidence).toBe('medium');
  });

  it('changing column type INTEGER -> TEXT mutates column_exists to mismatch', () => {
    const mutated = {
      ...expressRef.files,
      'migrations/001.sql': 'CREATE TABLE orders (id UUID PRIMARY KEY, total_cents TEXT NOT NULL);',
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('col:orders.total_cents')?.status).toBe('mismatch');
  });

  it('dynamic/computed route paths produce undetermined instead of false missing', () => {
    const mutated = {
      ...expressRef.files,
      'src/orders.ts': `
        import { Router } from 'express';
        const r = Router();
        const ver = 1;
        r.post('/' + ver, (_q, res) => res.end());
        export default r;
      `,
    };
    const m = statusMap(analyzeProject(mutated, expressRef.criteria, { stack: expressRef.stack }));
    expect(m.get('ep:POST /api/orders')?.status).toBe('undetermined');
  });
});
