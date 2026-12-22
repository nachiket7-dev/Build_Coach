import { describe, expect, it } from 'vitest';
import { parseBlueprint } from '@coach/blueprint';
import { extractCodeChunks } from '@coach/checker';
import { CodeEmbedder, classifyHandlerAst, retrieveTaskContext, traceBlueprintFeatures } from '../src/index.js';

const parsed = parseBlueprint({
  appName: 'Shop',
  description: 'Online shop',
  features: {
    authentication: ['Customers register and sign in with email and password'],
    core: ['Browse products', 'Place an order'],
    admin: ['Add and edit products'],
    optional: [],
  },
  schema: [],
  endpoints: [],
});
if (!parsed.ok) throw new Error('bad bp');

describe('@coach/ml cAST chunker + traceability', () => {
  it('traces blueprint features to matching AST chunks and retrieves task context', async () => {
    const files = {
      'src/routes/auth.ts': `
        import { Router } from 'express';
        const router = Router();
        router.post('/register', async (req, res) => {
          // hash password and create customer user with email
          res.status(201).json({ token: 'abc' });
        });
        export default router;
      `,
      'src/routes/products.ts': `
        import { Router } from 'express';
        const router = Router();
        router.get('/', async (_req, res) => res.json([{ name: 'Apple' }]));
        export default router;
      `,
      'src/routes/orders.ts': `
        import { Router } from 'express';
        const router = Router();
        router.post('/', async (req, res) => {
          // place an order in database
          res.status(201).json({ id: 1 });
        });
        export default router;
      `,
    };

    const chunks = extractCodeChunks(files);
    expect(chunks.length).toBeGreaterThanOrEqual(3);

    const embedder = new CodeEmbedder({ mode: 'lexical' });
    const traces = await traceBlueprintFeatures(parsed.blueprint, chunks, embedder);
    const authTrace = traces.find((t) => t.featureGroup === 'authentication')!;
    const orderTrace = traces.find((t) => t.featureText === 'Place an order')!;

    expect(authTrace.status).not.toBe('untraced');
    expect(authTrace.evidenceChunks[0]?.file).toBe('src/routes/auth.ts');
    expect(orderTrace.evidenceChunks[0]?.file).toBe('src/routes/orders.ts');

    const ctx = await retrieveTaskContext('Build the orders endpoints to place an order', chunks, 2, embedder);
    expect(ctx[0]?.file).toBe('src/routes/orders.ts');
  });

  it('marks all features untraced when project has zero chunks', async () => {
    const traces = await traceBlueprintFeatures(parsed.blueprint, [], new CodeEmbedder({ mode: 'lexical' }));
    expect(traces.every((t) => t.status === 'untraced')).toBe(true);
  });

  it('distinguishes real handlers with auth from mock stubs', async () => {
    const real = await classifyHandlerAst(`
      async function createOrder(req: any, res: any) {
        const user = jwt.verify(req.headers.authorization, process.env.JWT_SECRET!);
        if (!user) return res.status(401).json({ error: 'Unauthorized' });
        const out = await db.query('INSERT INTO orders (user_id) VALUES ($1) RETURNING *', [user.id]);
        return res.status(201).json(out);
      }
    `);
    const stub = await classifyHandlerAst(`
      async function stubOrder(req: any, res: any) {
        // TODO: implement
        return res.json([]);
      }
    `);
    expect(real.backend).toBe('onnx');
    expect(real.implQuality).toBe('real_implementation');
    expect(real.authStrength).toBe('verified_token_or_session');
    expect(real.crudIntent).toBe('create');
    expect(stub.backend).toBe('onnx');
    expect(stub.implQuality).toBe('stub_or_mock');
    expect(stub.authStrength).toBe('no_auth');
  });

  it('classifies Next.js, Fastify, realistic mock arrays, weak guards, and update intents via ONNX', async () => {
    const nextCreate = await classifyHandlerAst(`
      export async function POST(req: Request) {
        const { userId } = await auth();
        if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const body = await req.json();
        const parsed = schema.safeParse(body);
        if (!parsed.success) return NextResponse.json({ error: 'Invalid' }, { status: 400 });
        const created = await prisma.order.create({ data: { userId, totalCents: parsed.data.totalCents } });
        return NextResponse.json(created, { status: 201 });
      }
    `);
    const fastifyDelete = await classifyHandlerAst(`
      fastify.delete('/api/invoices/:id', { preHandler: [requireAuth] }, async (request: any, reply: any) => {
        const [deleted] = await db.delete(invoices).where(eq(invoices.id, request.params.id)).returning();
        if (!deleted) return reply.code(404).send({ error: 'Not found' });
        return reply.code(204).send();
      });
    `);
    const realisticStub = await classifyHandlerAst(`
      async function listOrders(_req: any, res: any) {
        return res.json([{ id: '1', total_cents: 1200 }]);
      }
    `);
    const weakGuard = await classifyHandlerAst(`
      async function updateNote(req: any, res: any) {
        if (!req.headers.authorization) return res.status(401).json({ error: 'No auth' });
        const updated = await prisma.note.update({ where: { id: req.params.id }, data: req.body });
        return res.json(updated);
      }
    `);

    expect(nextCreate.backend).toBe('onnx');
    expect(nextCreate.implQuality).toBe('real_implementation');
    expect(nextCreate.authStrength).toBe('verified_token_or_session');
    expect(nextCreate.crudIntent).toBe('create');

    expect(fastifyDelete.backend).toBe('onnx');
    expect(fastifyDelete.implQuality).toBe('real_implementation');
    expect(fastifyDelete.authStrength).toBe('verified_token_or_session');
    expect(fastifyDelete.crudIntent).toBe('delete');

    expect(realisticStub.backend).toBe('onnx');
    expect(realisticStub.implQuality).toBe('stub_or_mock');

    expect(weakGuard.backend).toBe('onnx');
    expect(weakGuard.authStrength).toBe('noop_or_weak');
    expect(weakGuard.crudIntent).toBe('update');
  });
});
