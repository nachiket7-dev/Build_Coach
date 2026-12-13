import { describe, expect, it } from 'vitest';
import { blueprintFromOpenApi, blueprintFromSchemaText } from '../src/index.js';

describe('blueprintFromOpenApi', () => {
  it('converts a JSON OpenAPI 3.x document into a valid blueprint', () => {
    const spec = {
      openapi: '3.0.3',
      info: {
        title: 'Inventory API',
        description: 'Manage products and customer orders.',
      },
      security: [{ bearerAuth: [] }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
        schemas: {
          Product: {
            type: 'object',
            required: ['id', 'name', 'priceCents'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
              priceCents: { type: 'integer' },
              active: { type: 'boolean' },
              createdAt: { type: 'string', format: 'date-time' },
            },
          },
          Order: {
            allOf: [
              {
                type: 'object',
                required: ['id', 'total'],
                properties: {
                  id: { type: 'string', format: 'uuid' },
                  total: { type: 'number' },
                },
              },
              {
                type: 'object',
                properties: {
                  product: { $ref: '#/components/schemas/Product' },
                  notes: { type: 'string' },
                },
              },
            ],
          },
          CreateOrderRequest: {
            type: 'object',
            properties: {
              total: { type: 'number' },
            },
          },
          ErrorResponse: {
            type: 'object',
            properties: {
              message: { type: 'string' },
            },
          },
        },
      },
      paths: {
        '/api/auth/login': {
          post: {
            summary: 'Sign in with email and password',
            security: [],
          },
        },
        '/api/products': {
          get: {
            summary: 'List products',
            security: [],
          },
          post: {
            summary: 'Create product',
          },
        },
        '/api/products/{productId}': {
          get: {
            summary: 'Get a single product',
            security: [],
          },
          delete: {
            summary: 'Delete a product',
          },
        },
        '/api/orders/{id}': {
          patch: {
            description: 'Update order status',
            security: [{ bearerAuth: [] }],
          },
        },
      },
    };

    const result = blueprintFromOpenApi(JSON.stringify(spec));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.blueprint.appName).toBe('Inventory API');
    expect(result.blueprint.description).toBe('Manage products and customer orders.');
    expect(result.blueprint.stack?.auth).toBe('jwt');

    expect(result.blueprint.endpoints).toEqual([
      { method: 'POST', path: '/api/auth/login', description: 'Sign in with email and password', auth: false },
      { method: 'GET', path: '/api/products', description: 'List products', auth: false },
      { method: 'POST', path: '/api/products', description: 'Create product', auth: true },
      { method: 'GET', path: '/api/products/:productId', description: 'Get a single product', auth: false },
      { method: 'DELETE', path: '/api/products/:productId', description: 'Delete a product', auth: true },
      { method: 'PATCH', path: '/api/orders/:id', description: 'Update order status', auth: true },
    ]);

    expect(result.blueprint.schema.map((t) => t.table)).toEqual(['products', 'orders']);
    expect(result.blueprint.schema[0]?.columns).toEqual([
      { name: 'id', type: 'UUID PRIMARY KEY' },
      { name: 'name', type: 'TEXT NOT NULL' },
      { name: 'price_cents', type: 'INTEGER NOT NULL' },
      { name: 'active', type: 'BOOLEAN' },
      { name: 'created_at', type: 'TIMESTAMPTZ' },
    ]);

    expect(result.blueprint.screens.map((s) => s.path)).toEqual(['/', '/login', '/products', '/orders']);
    expect(JSON.parse(result.blueprintJson).appName).toBe('Inventory API');
  });

  it('falls back to path resource names when components.schemas is empty', () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Notes Service' },
      paths: {
        '/api/notes': {
          get: { summary: 'List notes' },
          post: { summary: 'Create note' },
        },
        '/api/notes/{id}': {
          delete: { summary: 'Delete note', security: [{ bearerAuth: [] }] },
        },
      },
    };

    const result = blueprintFromOpenApi(JSON.stringify(spec));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.blueprint.schema).toEqual([
      {
        table: 'notes',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'name', type: 'TEXT NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMPTZ DEFAULT now()' },
        ],
      },
    ]);
    expect(result.blueprint.endpoints.find((e) => e.method === 'DELETE')?.auth).toBe(true);
    expect(result.blueprint.endpoints.find((e) => e.method === 'GET')?.auth).toBe(false);
    expect(result.blueprint.screens.every((s) => typeof s.path === 'string' && s.path.startsWith('/'))).toBe(true);
  });

  it('rejects non-OpenAPI JSON and malformed inputs clearly', () => {
    const empty = blueprintFromOpenApi('   ');
    expect(empty.ok).toBe(false);

    const invalidJson = blueprintFromOpenApi('{not json');
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) expect(invalidJson.problems[0]).toMatch(/valid JSON/i);

    const plainObject = blueprintFromOpenApi(JSON.stringify({ appName: 'Foo', schema: [], endpoints: [] }));
    expect(plainObject.ok).toBe(false);
    if (!plainObject.ok) expect(plainObject.problems[0]).toMatch(/OpenAPI 3\.x/i);

    const swagger2 = blueprintFromOpenApi(JSON.stringify({ swagger: '2.0', info: { title: 'Old' }, paths: {} }));
    expect(swagger2.ok).toBe(false);
    if (!swagger2.ok) expect(swagger2.problems[0]).toMatch(/OpenAPI 3\.x/i);

    const missingPaths = blueprintFromOpenApi(JSON.stringify({ openapi: '3.0.0', info: { title: 'No Paths' } }));
    expect(missingPaths.ok).toBe(false);
    if (!missingPaths.ok) expect(missingPaths.problems[0]).toMatch(/paths/i);
  });
});

describe('blueprintFromSchemaText', () => {
  it('parses SQL CREATE TABLE migrations with constraints, quoted identifiers, and comments', () => {
    const sql = `
      -- Initial migration
      CREATE TABLE IF NOT EXISTS "public"."users" (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) UNIQUE NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      /* Orders table with composite decimal and check constraint */
      CREATE TABLE order_items (
        "id" UUID PRIMARY KEY,
        order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        quantity INTEGER NOT NULL DEFAULT 1,
        unit_price NUMERIC(10, 2) NOT NULL,
        status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
        CONSTRAINT uq_order_item UNIQUE (order_id, id),
        FOREIGN KEY (order_id) REFERENCES orders(id)
      );
    `;

    const result = blueprintFromSchemaText(sql, 'Commerce DB');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.blueprint.appName).toBe('Commerce DB');
    expect(result.blueprint.stack?.db).toBe('postgres');
    expect(result.blueprint.schema).toEqual([
      {
        table: 'users',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY DEFAULT gen_random_uuid()' },
          { name: 'email', type: 'VARCHAR(255) UNIQUE NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMPTZ DEFAULT now()' },
        ],
      },
      {
        table: 'order_items',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'order_id', type: 'UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE' },
          { name: 'quantity', type: 'INTEGER NOT NULL DEFAULT 1' },
          { name: 'unit_price', type: 'NUMERIC(10, 2) NOT NULL' },
          { name: 'status', type: "TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'paid'))" },
        ],
      },
    ]);

    expect(result.blueprint.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET /api/users',
      'GET /api/users/:id',
      'POST /api/users',
      'PATCH /api/users/:id',
      'DELETE /api/users/:id',
      'GET /api/order_items',
      'GET /api/order_items/:id',
      'POST /api/order_items',
      'PATCH /api/order_items/:id',
      'DELETE /api/order_items/:id',
    ]);
    expect(result.blueprint.screens).toEqual([
      { name: 'Users', path: '/users', components: 'Users table, search filter, and create/edit form' },
      { name: 'Order Items', path: '/order-items', components: 'Order Items table, search filter, and create/edit form' },
    ]);
  });

  it('parses Prisma model definitions with @@map, @map, enums, and relations', () => {
    const prisma = `
      datasource db {
        provider = "postgresql"
        url      = env("DATABASE_URL")
      }

      enum Role {
        MEMBER
        ADMIN
      }

      model User {
        id           String   @id @default(uuid())
        email        String   @unique
        passwordHash String   @map("password_hash")
        role         Role     @default(MEMBER)
        orders       Order[]
        createdAt    DateTime @default(now()) @map("created_at")

        @@map("users")
      }

      model Order {
        id        Int      @id @default(autoincrement())
        userId    String   @map("user_id")
        user      User     @relation(fields: [userId], references: [id])
        totalCents Int     @map("total_cents")
        notes     String?

        @@index([userId])
        @@map("orders")
      }
    `;

    const result = blueprintFromSchemaText(prisma, 'Shop Prisma');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.blueprint.appName).toBe('Shop Prisma');
    expect(result.blueprint.stack?.db).toBe('postgres');
    expect(result.blueprint.schema).toEqual([
      {
        table: 'users',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'email', type: 'TEXT UNIQUE NOT NULL' },
          { name: 'password_hash', type: 'TEXT NOT NULL' },
          { name: 'role', type: 'TEXT NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMP NOT NULL' },
        ],
      },
      {
        table: 'orders',
        columns: [
          { name: 'id', type: 'INTEGER PRIMARY KEY' },
          { name: 'user_id', type: 'TEXT NOT NULL' },
          { name: 'total_cents', type: 'INTEGER NOT NULL' },
          { name: 'notes', type: 'TEXT' },
        ],
      },
    ]);

    expect(result.blueprint.screens.map((s) => s.path)).toEqual(['/users', '/orders']);
    expect(result.blueprint.endpoints).toHaveLength(10);

    const noMapPrisma = blueprintFromSchemaText(`
      model Task {
        id Int @id @default(autoincrement())
        title String
      }
    `);
    expect(noMapPrisma.ok).toBe(true);
    if (noMapPrisma.ok) {
      expect(noMapPrisma.blueprint.appName).toBe('Imported Schema App');
      expect(noMapPrisma.blueprint.schema[0]?.table).toBe('task');
      expect(noMapPrisma.blueprint.screens[0]?.path).toBe('/task');
    }
  });

  it('rejects empty or invalid schema text clearly', () => {
    const empty = blueprintFromSchemaText('');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.problems[0]).toMatch(/empty/i);

    const garbage = blueprintFromSchemaText('not sql and not prisma at all');
    expect(garbage.ok).toBe(false);
    if (!garbage.ok) expect(garbage.problems[0]).toMatch(/Prisma|CREATE TABLE/i);

    const commentOnly = blueprintFromSchemaText('-- CREATE TABLE fake (id INT);\n// model Fake { id Int }');
    expect(commentOnly.ok).toBe(false);
  });
});
