import { describe, expect, it } from 'vitest';
import { extractEndpoints } from '../src/index.js';

const find = (facts: ReturnType<typeof extractEndpoints>, method: string, path: string) =>
  facts.routes.find((r) => r.method === method && r.path === path);

describe('extractEndpoints', () => {
  it('reads routes written straight on the app', () => {
    const facts = extractEndpoints({
      'src/app.ts': `
        import express from 'express';
        const app = express();
        app.get('/health', (_req, res) => res.send('ok'));
        app.post('/api/items', (req, res) => res.json(req.body));
      `,
    });
    expect(facts.sawApp).toBe(true);
    expect(find(facts, 'GET', '/health')).toBeDefined();
    expect(find(facts, 'POST', '/api/items')?.line).toBe(5);
  });

  it('does not mistake app.get("setting") for a route', () => {
    const facts = extractEndpoints({
      'a.ts': `import express from 'express'; const app = express(); app.get('port'); app.set('x', 1);`,
    });
    expect(facts.routes).toHaveLength(0);
    expect(facts.unresolved).toBe(0);
  });

  it('joins mount prefixes across files (ES imports)', () => {
    const facts = extractEndpoints({
      'src/index.ts': `
        import express from 'express';
        import orders from './routes/orders';
        const app = express();
        app.use('/api/orders', orders);
      `,
      'src/routes/orders.ts': `
        import { Router } from 'express';
        const router = Router();
        router.get('/', (_q, r) => r.json([]));
        router.delete('/:orderId', (_q, r) => r.end());
        export default router;
      `,
    });
    expect(find(facts, 'GET', '/api/orders')?.mounted).toBe(true);
    // :orderId and :id compare equal after normalising
    expect(find(facts, 'DELETE', '/api/orders/:param')?.display).toBe('/api/orders/:orderId');
  });

  it('follows nested mounts', () => {
    const facts = extractEndpoints({
      'src/index.ts': `
        import express from 'express';
        import api from './api';
        const app = express();
        app.use('/api', api);
      `,
      'src/api.ts': `
        import { Router } from 'express';
        import users from './users';
        const api = Router();
        api.use('/users', users);
        export default api;
      `,
      'src/users.ts': `
        import { Router } from 'express';
        const users = Router();
        users.get('/me', (_q, r) => r.end());
        export default users;
      `,
    });
    expect(find(facts, 'GET', '/api/users/me')).toBeDefined();
  });

  it('follows CommonJS require and module.exports', () => {
    const facts = extractEndpoints({
      'index.js': `
        const express = require('express');
        const items = require('./items');
        const app = express();
        app.use('/items', items);
      `,
      'items.js': `
        const router = require('express').Router();
        router.get('/', (req, res) => res.json([]));
        module.exports = router;
      `,
    });
    expect(find(facts, 'GET', '/items')?.mounted).toBe(true);
  });

  it('flags routes from a router that no app mounts', () => {
    const facts = extractEndpoints({
      'lonely.ts': `
        import { Router } from 'express';
        const r = Router();
        r.get('/x', (_q, s) => s.end());
      `,
    });
    const route = find(facts, 'GET', '/x');
    expect(route?.mounted).toBe(false);
    expect(route?.confidence).toBe('low');
  });

  it('counts computed paths as unresolved instead of guessing', () => {
    const facts = extractEndpoints({
      'a.ts': `
        import express from 'express';
        const app = express();
        const base = '/v' + 1;
        app.get(base + '/things', (_q, r) => r.end());
        app.get('/fine', (_q, r) => r.end());
      `,
    });
    expect(facts.unresolved).toBe(1);
    expect(find(facts, 'GET', '/fine')).toBeDefined();
  });

  it('reads a path held in a const string with medium confidence', () => {
    const facts = extractEndpoints({
      'a.ts': `
        import express from 'express';
        const app = express();
        const PATH = '/things';
        app.get(PATH, (_q, r) => r.end());
      `,
    });
    expect(find(facts, 'GET', '/things')?.confidence).toBe('medium');
  });
});

describe('login guards', () => {
  const auth = `
    import jwt from 'jsonwebtoken';
    export function requireAuth(req, res, next) {
      req.user = jwt.verify(req.headers.authorization, process.env.JWT_SECRET);
      next();
    }
  `;

  it('sees a guard passed to the route, and verifies it checks a token', () => {
    const facts = extractEndpoints({
      'auth.ts': auth,
      'app.ts': `
        import express from 'express';
        import { requireAuth } from './auth';
        const app = express();
        app.get('/private', requireAuth, (_q, r) => r.end());
        app.get('/public', (_q, r) => r.end());
      `,
    });
    expect(find(facts, 'GET', '/private')?.guard.kind).toBe('verified');
    expect(find(facts, 'GET', '/public')?.guard.kind).toBe('none');
  });

  it('sees a guard applied with router.use before the routes', () => {
    const facts = extractEndpoints({
      'auth.ts': auth,
      'app.ts': `
        import express, { Router } from 'express';
        import { requireAuth } from './auth';
        const app = express();
        const r = Router();
        r.get('/before', (_q, s) => s.end());
        r.use(requireAuth);
        r.get('/after', (_q, s) => s.end());
        app.use('/r', r);
      `,
    });
    // use() only protects routes registered after it, as in Express
    expect(find(facts, 'GET', '/r/before')?.guard.kind).toBe('none');
    expect(find(facts, 'GET', '/r/after')?.guard.kind).toBe('verified');
  });

  it('sees a guard applied where the router is mounted', () => {
    const facts = extractEndpoints({
      'auth.ts': auth,
      'app.ts': `
        import express, { Router } from 'express';
        import { requireAuth } from './auth';
        const app = express();
        const r = Router();
        r.get('/x', (_q, s) => s.end());
        app.use('/secure', requireAuth, r);
      `,
    });
    expect(find(facts, 'GET', '/secure/x')?.guard.kind).toBe('verified');
  });

  it('trusts a name that looks like a login check, with lower certainty', () => {
    const facts = extractEndpoints({
      'app.ts': `
        import express from 'express';
        import { authenticate } from 'some-package';
        const app = express();
        app.get('/x', authenticate, (_q, r) => r.end());
      `,
    });
    expect(find(facts, 'GET', '/x')?.guard.kind).toBe('name');
  });

  it('does not treat unrelated middleware as a login check', () => {
    const facts = extractEndpoints({
      'app.ts': `
        import express from 'express';
        import cors from 'cors';
        const app = express();
        app.use(cors());
        app.use(express.json());
        app.get('/x', (_q, r) => r.end());
      `,
    });
    expect(find(facts, 'GET', '/x')?.guard.kind).toBe('none');
  });

  it('sees an inline token check in the handler itself', () => {
    const facts = extractEndpoints({
      'app.ts': `
        import express from 'express';
        import jwt from 'jsonwebtoken';
        const app = express();
        app.get('/x', (req, res) => { jwt.verify(req.headers.authorization, 's'); res.end(); });
      `,
    });
    expect(find(facts, 'GET', '/x')?.guard.kind).toBe('verified');
  });
});
