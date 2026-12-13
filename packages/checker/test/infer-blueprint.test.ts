import { describe, expect, it } from 'vitest';
import { inferBlueprintFromFiles, type ProjectFiles } from '../src/index.js';

describe('inferBlueprintFromFiles', () => {
  it('infers a full blueprint for an Express + PostgreSQL + JWT repository', () => {
    const files: ProjectFiles = {
      'package.json': JSON.stringify({
        name: '@acme/orders-api',
        description: 'Order processing backend service',
        dependencies: {
          express: '^4.19.0',
          pg: '^8.12.0',
          jsonwebtoken: '^9.0.2',
          bcryptjs: '^2.4.3',
        },
      }),
      'migrations/001_init.sql': `
        CREATE TABLE users (
          id UUID PRIMARY KEY,
          email VARCHAR(255) NOT NULL
        );
        CREATE TABLE orders (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL,
          total_cents INTEGER NOT NULL
        );
      `,
      'src/auth.ts': `
        import jwt from 'jsonwebtoken';
        export function requireAuth(req: any, _res: any, next: any) {
          req.user = jwt.verify(req.headers.authorization, 'secret');
          next();
        }
      `,
      'src/routes/orders.ts': `
        import { Router } from 'express';
        import { requireAuth } from '../auth';
        const router = Router();
        router.get('/', (_req, res) => res.json([]));
        router.post('/', requireAuth, (_req, res) => res.status(201).end());
        router.delete('/:orderId', requireAuth, (_req, res) => res.status(204).end());
        export default router;
      `,
      'src/index.ts': `
        import express from 'express';
        import orders from './routes/orders';
        const app = express();
        app.get('/health', (_req, res) => res.json({ ok: true }));
        app.all('/api/webhook', (_req, res) => res.end());
        app.use('/api/orders', orders);
      `,
    };

    const bp = inferBlueprintFromFiles(files);

    expect(bp.appName).toBe('orders-api');
    expect(bp.description).toBe('Order processing backend service');
    expect(bp.stack).toEqual({
      framework: 'express',
      db: 'postgres',
      auth: 'jwt',
    });

    expect(bp.schema).toEqual([
      {
        table: 'users',
        columns: [
          { name: 'id', type: 'uuid' },
          { name: 'email', type: 'varchar' },
        ],
      },
      {
        table: 'orders',
        columns: [
          { name: 'id', type: 'uuid' },
          { name: 'user_id', type: 'uuid' },
          { name: 'total_cents', type: 'integer' },
        ],
      },
    ]);

    expect(bp.endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'GET', path: '/health', auth: false }),
        expect.objectContaining({ method: 'GET', path: '/api/webhook', auth: false }),
        expect.objectContaining({ method: 'GET', path: '/api/orders', auth: false }),
        expect.objectContaining({ method: 'POST', path: '/api/orders', auth: true }),
        expect.objectContaining({ method: 'DELETE', path: '/api/orders/:orderId', auth: true }),
      ]),
    );
    expect(bp.endpoints.every((e) => e.path.startsWith('/'))).toBe(true);
    expect(bp.screens).toEqual([]);
    expect(bp.features.authentication.length).toBeGreaterThan(0);
    expect(bp.features.core.length).toBeGreaterThan(0);
    expect(bp.features.optional).toContain('Service health check endpoint');
    expect(bp.complexity).toBe('Medium');
  });

  it('infers a blueprint for a Next.js + Prisma monorepo while ignoring workspace root noise', () => {
    const files: ProjectFiles = {
      'package.json': JSON.stringify({
        name: 'monorepo',
        private: true,
        workspaces: ['frontend'],
      }),
      'frontend/package.json': JSON.stringify({
        name: 'shop-storefront',
        private: true,
        dependencies: {
          next: '^15.0.0',
          '@prisma/client': '^6.0.0',
          'next-auth': '^4.24.0',
        },
      }),
      'prisma/schema.prisma': `
        datasource db {
          provider = "postgresql"
          url      = env("DATABASE_URL")
        }
        model Order {
          id         String   @id @default(uuid())
          totalCents Int      @map("total_cents")
          createdAt  DateTime @default(now()) @map("created_at")
          @@map("orders")
        }
        model Product {
          id    String @id @default(uuid())
          title String
          @@map("products")
        }
      `,
      'frontend/src/app/api/orders/route.ts': `
        import { getServerSession } from 'next-auth';
        export async function GET() {
          return Response.json([]);
        }
        export async function POST() {
          const session = await getServerSession();
          if (!session) return new Response('Unauthorized', { status: 401 });
          return Response.json({ created: true });
        }
      `,
      'frontend/src/app/orders/page.tsx': `
        export default function OrdersPage() {
          fetch('/api/orders');
          return <main>Orders</main>;
        }
      `,
      'frontend/src/pages/OrdersPage.tsx': `
        export function OrdersPage() {
          return <section>Orders duplicate component</section>;
        }
      `,
      'frontend/src/components/screens/ProductListView.tsx': `
        export function ProductListView() {
          return <section>Products</section>;
        }
      `,
    };

    const bp = inferBlueprintFromFiles(files);

    expect(bp.appName).toBe('shop-storefront');
    expect(bp.description.length).toBeGreaterThan(0);
    expect(bp.stack).toEqual({
      framework: 'next',
      db: 'postgres',
      auth: 'nextauth',
    });

    expect(bp.schema.map((t) => t.table)).toEqual(['orders', 'products']);
    expect(bp.endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'GET', path: '/api/orders', auth: false }),
        expect.objectContaining({ method: 'POST', path: '/api/orders', auth: true }),
      ]),
    );
    // /orders from app/orders/page.tsx and OrdersPage.tsx must be deduped cleanly
    expect(bp.screens.filter((s) => s.path === '/orders')).toHaveLength(1);
    expect(bp.screens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/orders' }),
        expect.objectContaining({ name: 'Product List', path: '/product-list' }),
      ]),
    );
    expect(bp.features.authentication).toContain('Session authentication via NextAuth');
    expect(bp.features.core.length).toBeGreaterThan(0);
  });

  it('handles malformed package.json, options.appName override, Supabase/Mongo detection, and frontend fallback screen', () => {
    const bpInvalid = inferBlueprintFromFiles(
      {
        'package.json': '{ not valid json',
        'frontend/src/App.tsx': 'export function App() { return <div>Hello</div>; }',
      },
      { appName: 'Custom App' },
    );
    expect(bpInvalid.appName).toBe('Custom App');
    expect(bpInvalid.description.length).toBeGreaterThan(0);
    expect(bpInvalid.screens).toEqual([
      { name: 'Overview', path: '/', components: 'Main application view' },
    ]);

    const bpSupabase = inferBlueprintFromFiles({
      'backend/package.json': JSON.stringify({
        name: 'backend',
        private: true,
        dependencies: { fastify: '^5.0.0', '@supabase/supabase-js': '^2.45.0', '@clerk/fastify': '^2.0.0' },
      }),
      'src/app.ts': `
        import Fastify from 'fastify';
        const app = Fastify();
        app.get('/api/items', async () => []);
      `,
    });
    expect(bpSupabase.stack).toEqual({
      framework: 'fastify',
      db: 'supabase',
      auth: 'clerk',
    });
    expect(bpSupabase.appName).toBe('Inferred Application');

    const bpMongo = inferBlueprintFromFiles({
      'package.json': JSON.stringify({
        name: 'catalog-service',
        dependencies: { express: '^4.19.0', mongoose: '^8.0.0' },
      }),
      'src/models/item.ts': `
        import mongoose, { Schema } from 'mongoose';
        const ItemSchema = new Schema({ title: String });
        export const Item = mongoose.model('Item', ItemSchema);
      `,
    });
    expect(bpMongo.stack).toEqual({ framework: 'express', db: 'mongo' });
    expect(bpMongo.schema[0]?.table).toBe('items');
  });
});
