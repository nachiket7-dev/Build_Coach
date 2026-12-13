import { describe, expect, it } from 'vitest';
import {
  analyzeProject,
  extractDrizzleSchema,
  extractEndpoints,
  extractFastifyEndpoints,
  extractMongooseSchema,
  extractNextEndpoints,
  extractPrismaSchema,
  extractScreens,
  type Criterion,
} from '../src/index.js';

describe('Phase 2 Express AST improvements', () => {
  it('detects chained router.route("/orders").get(...).post(...)', () => {
    const facts = extractEndpoints({
      'src/app.ts': `
        import express from 'express';
        const app = express();
        app.route('/api/orders')
          .get((_req, res) => res.json([]))
          .post((_req, res) => res.status(201).end());
      `,
    });
    expect(facts.routes.some((r) => r.method === 'GET' && r.path === '/api/orders')).toBe(true);
    expect(facts.routes.some((r) => r.method === 'POST' && r.path === '/api/orders')).toBe(true);
  });

  it('resolves tsconfig.json path aliases like @/routes/orders', () => {
    const facts = extractEndpoints({
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      'src/index.ts': `
        import express from 'express';
        import orders from '@/routes/orders';
        const app = express();
        app.use('/api/orders', orders);
      `,
      'src/routes/orders.ts': `
        import { Router } from 'express';
        const router = Router();
        router.get('/', (_q, r) => r.json([]));
        export default router;
      `,
    });
    const route = facts.routes.find((r) => r.method === 'GET' && r.path === '/api/orders');
    expect(route?.mounted).toBe(true);
  });

  it('flags unmounted routes as mismatch instead of found', () => {
    const criteria: Criterion[] = [
      { id: 'ep:GET /orphan', kind: 'endpoint_exists', label: 'GET /orphan', weight: 3, why: 'test', expected: { method: 'GET', path: '/orphan' } },
    ];
    const analysis = analyzeProject(
      {
        'src/orphan.ts': `import { Router } from 'express'; const r = Router(); r.get('/orphan', (_q, s) => s.end()); export default r;`,
      },
      criteria,
      { stack: { framework: 'express' } },
    );
    expect(analysis.results[0]?.status).toBe('mismatch');
    expect(analysis.score.percent).toBe(0);
  });
});

describe('Phase 2 Fastify & Next.js extractors', () => {
  it('extracts Fastify routes, prefixes, and preHandler guards', () => {
    const facts = extractFastifyEndpoints({
      'src/auth.ts': `
        export async function verifyUser(req: any) {
          await req.jwtVerify();
        }
      `,
      'src/orders.ts': `
        import { verifyUser } from './auth';
        export default async function ordersPlugin(fastify: any) {
          fastify.get('/', async () => []);
          fastify.post('/', { preHandler: [verifyUser] }, async () => ({ ok: true }));
        }
      `,
      'src/index.ts': `
        import Fastify from 'fastify';
        import ordersPlugin from './orders';
        const app = Fastify();
        app.register(ordersPlugin, { prefix: '/api/orders' });
      `,
    });
    expect(facts.routes.find((r) => r.method === 'GET' && r.path === '/api/orders')?.guard.kind).toBe('none');
    expect(facts.routes.find((r) => r.method === 'POST' && r.path === '/api/orders')?.guard.kind).toBe('verified');
  });

  it('extracts Next.js App Router and Pages Router routes with Clerk/NextAuth guards', () => {
    const facts = extractNextEndpoints({
      'src/app/api/orders/route.ts': `
        import { auth } from '@clerk/nextjs/server';
        export async function GET() { return Response.json([]); }
        export async function POST() {
          const { userId } = await auth();
          if (!userId) return new Response('Unauthorized', { status: 401 });
          return Response.json({ ok: true });
        }
      `,
      'src/pages/api/products/[id].ts': `
        export default function handler(req: any, res: any) {
          if (req.method === 'GET') return res.json({});
        }
      `,
    });
    expect(facts.routes.find((r) => r.method === 'GET' && r.path === '/api/orders')?.guard.kind).toBe('none');
    expect(facts.routes.find((r) => r.method === 'POST' && r.path === '/api/orders')?.guard.kind).toBe('verified');
    expect(facts.routes.find((r) => r.method === 'GET' && r.path === '/api/products/:param')).toBeDefined();
  });
});

describe('Phase 2 ORM & Screen extractors', () => {
  it('extracts Prisma models, @map/@map, and column types', () => {
    const { tables } = extractPrismaSchema({
      'prisma/schema.prisma': `
        model Order {
          id         String   @id @default(uuid())
          totalCents Int      @map("total_cents")
          createdAt  DateTime @default(now()) @map("created_at")
          @@map("orders")
        }
      `,
    });
    const orders = tables.get('orders');
    expect(orders).toBeDefined();
    expect(orders?.columns.get('id')).toBe('uuid');
    expect(orders?.columns.get('total_cents')).toBe('integer');
    expect(orders?.columns.get('created_at')).toBe('timestamp');
  });

  it('extracts Drizzle pgTable schemas', () => {
    const { tables } = extractDrizzleSchema({
      'src/db/schema.ts': `
        import { pgTable, uuid, integer, text } from 'drizzle-orm/pg-core';
        export const products = pgTable('products', {
          id: uuid('id').primaryKey(),
          name: text('name').notNull(),
          priceCents: integer('price_cents').notNull(),
        });
      `,
    });
    const products = tables.get('products');
    expect(products?.columns.get('id')).toBe('uuid');
    expect(products?.columns.get('price_cents')).toBe('integer');
  });

  it('extracts Mongoose models and schemas', () => {
    const { tables } = extractMongooseSchema({
      'src/models/order.ts': `
        import mongoose, { Schema } from 'mongoose';
        const OrderSchema = new Schema({
          total_cents: { type: Number, required: true },
          status: String,
        });
        export const Order = mongoose.model('Order', OrderSchema);
      `,
    });
    expect(tables.get('orders')?.columns.get('total_cents')).toBe('number');
    expect(tables.get('orders')?.columns.get('status')).toBe('text');
  });

  it('extracts React Router and Next.js screen routes + API calls', () => {
    const screens = extractScreens({
      'src/App.tsx': `
        import { Route } from 'react-router-dom';
        export function App() {
          return <Route path="/checkout" element={<div />} />;
        }
      `,
      'src/app/orders/page.tsx': `
        export default function OrdersPage() {
          fetch('/api/orders');
          return <div />;
        }
      `,
    });
    expect(screens.hasFrontend).toBe(true);
    expect(screens.routes.some((r) => r.path === '/checkout')).toBe(true);
    expect(screens.routes.some((r) => r.path === '/orders')).toBe(true);
    expect(screens.allApiCalls.has('/api/orders')).toBe(true);
  });

  it('extracts Next.js monorepo API routes and pages across sub-roots', () => {
    const endpoints = extractNextEndpoints({
      'frontend/src/app/api/orders/route.ts': `
        import { auth } from '@clerk/nextjs/server';
        export async function GET() { return Response.json([]); }
        export async function POST() {
          const { userId } = await auth();
          if (!userId) return new Response('Unauthorized', { status: 401 });
          return Response.json({ ok: true });
        }
      `,
      'apps/web/src/pages/api/products/[id].ts': `
        export default function handler(req: any, res: any) {
          if (req.method === 'DELETE') return res.status(204).end();
        }
      `,
      'web/pages/api/health/index.ts': `
        export default function handler(_req: any, res: any) {
          return res.json({ ok: true });
        }
      `,
    });
    expect(endpoints.routes.find((r) => r.method === 'GET' && r.path === '/api/orders')?.file).toBe('frontend/src/app/api/orders/route.ts');
    expect(endpoints.routes.find((r) => r.method === 'POST' && r.path === '/api/orders')?.guard.kind).toBe('verified');
    expect(endpoints.routes.find((r) => r.method === 'DELETE' && r.path === '/api/products/:param')).toBeDefined();
    expect(endpoints.routes.find((r) => r.method === 'GET' && r.path === '/api/health')).toBeDefined();

    const screens = extractScreens({
      'frontend/src/app/orders/page.tsx': 'export default function OrdersPage() { return <div />; }',
      'apps/web/app/page.tsx': 'export default function HomePage() { return <div />; }',
      'web/src/app/(shop)/checkout/page.tsx': 'export default function CheckoutPage() { return <div />; }',
      'frontend/src/pages/catalog.tsx': 'export default function Catalog() { return <div />; }',
      'frontend/src/pages/api/orders.ts': 'export default function handler() {}',
      'frontend/src/pages/_app.tsx': 'export default function App() { return null; }',
      'frontend/src/pages/_document.tsx': 'export default function Doc() { return null; }',
      'frontend/src/pages/_error.tsx': 'export default function Err() { return null; }',
    });
    expect(screens.routes.map((r) => r.path).sort()).toEqual(['/', '/catalog', '/checkout', '/orders']);
    expect(screens.componentNames.has('_app')).toBe(false);
    expect(screens.componentNames.has('_document')).toBe(false);
    expect(screens.componentNames.has('_error')).toBe(false);
  });

  it('evaluates BuildX screen modules on screen_route_exists with medium confidence', () => {
    const files = {
      'frontend/src/pages/OrdersPage.tsx': 'export function OrdersPage() { return <div>Orders</div>; }',
      'components/screens/DashboardView.tsx': 'export function DashboardView() { return <div>Dashboard</div>; }',
      'src/components/screens/ProductListView.tsx': 'export function ProductListView() { return <div>Products</div>; }',
      'src/pages/HomeScreen.tsx': 'export function HomeScreen() { return <div>Home</div>; }',
      'src/app/checkout/page.tsx': 'export default function CheckoutPage() { return <div>Checkout</div>; }',
    };
    const screens = extractScreens(files);
    expect(screens.componentNames.get('orders')?.path).toBe('/orders');
    expect(screens.componentNames.get('dashboard')?.path).toBe('/dashboard');
    expect(screens.componentNames.get('product-list')?.path).toBe('/product-list');
    expect(screens.componentNames.get('home')?.path).toBe('/');
    // BuildX component modules should not masquerade as file-based routes
    expect(screens.routes.map((r) => r.path)).toEqual(['/checkout']);

    const criteria: Criterion[] = [
      { id: 'sc:checkout', kind: 'screen_route_exists', label: 'Checkout', weight: 2, why: 'checkout', expected: { path: '/checkout', name: 'Checkout' } },
      { id: 'sc:orders', kind: 'screen_route_exists', label: 'Orders', weight: 2, why: 'orders', expected: { path: '/orders', name: 'Orders' } },
      { id: 'sc:dash', kind: 'screen_route_exists', label: 'Dashboard', weight: 2, why: 'dashboard', expected: { path: '/dashboard', name: 'Overview' } },
      { id: 'sc:plist', kind: 'screen_route_exists', label: 'Product list', weight: 2, why: 'products', expected: { path: '/catalog', name: 'Product list' } },
      { id: 'sc:home', kind: 'screen_route_exists', label: 'Home', weight: 2, why: 'home', expected: { path: '/', name: 'Home' } },
      { id: 'sc:missing', kind: 'screen_route_exists', label: 'Billing', weight: 2, why: 'billing', expected: { path: '/billing', name: 'Billing' } },
    ];
    const analysis = analyzeProject(files, criteria);
    const byId = new Map(analysis.results.map((r) => [r.criterionId, r]));

    expect(byId.get('sc:checkout')).toMatchObject({ status: 'found', confidence: 'high', evidence: { file: 'src/app/checkout/page.tsx' } });
    expect(byId.get('sc:orders')).toMatchObject({ status: 'found', confidence: 'medium', evidence: { file: 'frontend/src/pages/OrdersPage.tsx' } });
    expect(byId.get('sc:dash')).toMatchObject({ status: 'found', confidence: 'medium', evidence: { file: 'components/screens/DashboardView.tsx' } });
    expect(byId.get('sc:plist')).toMatchObject({ status: 'found', confidence: 'medium', evidence: { file: 'src/components/screens/ProductListView.tsx' } });
    expect(byId.get('sc:home')).toMatchObject({ status: 'found', confidence: 'medium', evidence: { file: 'src/pages/HomeScreen.tsx' } });
    expect(byId.get('sc:missing')?.status).toBe('missing');
  });
});
