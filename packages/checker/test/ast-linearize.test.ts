import { describe, expect, it } from 'vitest';
import { AST_MAX_LEN, AST_VOCAB, linearizeHandlerAst } from '../src/extract/ast-linearize.js';

describe('linearizeHandlerAst', () => {
  it('distinguishes <DbCreate> vs <DbUpdate> across Prisma, Drizzle, and SQL', () => {
    const createAst = linearizeHandlerAst(`
      export async function POST(req: Request) {
        const body = await req.json();
        const item = await prisma.order.create({ data: body });
        return NextResponse.json(item, { status: 201 });
      }
    `);
    const updateAst = linearizeHandlerAst(`
      fastify.patch('/api/orders/:id', { preHandler: [requireAuth] }, async (request, reply) => {
        const updated = await db.update(orders).set(request.body).where(eq(orders.id, request.params.id)).returning();
        return reply.code(200).send(updated);
      });
    `);

    expect(createAst.tokenIds).toHaveLength(AST_MAX_LEN);
    expect(createAst.tokens).toContain('<Route>');
    expect(createAst.tokens).toContain('<ReqBody>');
    expect(createAst.tokens).toContain('<DbCreate>');
    expect(createAst.tokens).toContain('<StatusOk>');
    expect(createAst.tokens).not.toContain('<DbUpdate>');

    expect(updateAst.tokens).toContain('<Route>');
    expect(updateAst.tokens).toContain('<Middleware>');
    expect(updateAst.tokens).toContain('<DbUpdate>');
    expect(updateAst.tokens).toContain('<ReqParams>');
    expect(updateAst.tokens).toContain('<ResSend>');
    expect(updateAst.tokens).not.toContain('<DbCreate>');
  });

  it('flags non-empty hardcoded mock JSON when no DB op is present without flagging DB-backed responses', () => {
    const mockArrayAst = linearizeHandlerAst(`
      async function listOrders(_req: any, res: any) {
        return res.json([{ id: '1', total_cents: 1200 }]);
      }
    `);
    const mockNamedVarAst = linearizeHandlerAst(`
      export async function GET() {
        const mockOrders = [{ id: 'demo-1' }];
        return NextResponse.json(mockOrders);
      }
    `);
    const realDbAst = linearizeHandlerAst(`
      async function deleteInvoice(req: any, res: any) {
        await db.query('DELETE FROM invoices WHERE id = $1', [req.params.id]);
        return res.json({ deleted: true });
      }
    `);

    expect(mockArrayAst.tokens).toContain('<MockLiteral>');
    expect(mockNamedVarAst.tokens).toContain('<MockLiteral>');
    expect(realDbAst.tokens).toContain('<DbDelete>');
    expect(realDbAst.tokens).toContain('<SqlQuery>');
    expect(realDbAst.tokens).not.toContain('<MockLiteral>');
  });

  it('detects silent catch blocks and preserves 256-token budget for multi-step handlers', () => {
    const silentAst = linearizeHandlerAst(`
      async function createItem(req: any, res: any) {
        try {
          await prisma.item.create({ data: req.body });
          return res.status(201).json({ ok: true });
        } catch (err) {
          console.log(err);
        }
      }
    `);
    expect(silentAst.tokens).toContain('<SilentCatch>');
    expect(AST_MAX_LEN).toBe(256);
    expect(AST_VOCAB['<PAD>']).toBe(0);
    expect(AST_VOCAB['<SilentCatch>']).toBeGreaterThan(0);
  });
});
