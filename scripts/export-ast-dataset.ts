import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AST_MAX_LEN, AST_VOCAB, linearizeHandlerAst } from '@coach/checker';

type ImplQuality = 'real_implementation' | 'partial_logic' | 'stub_or_mock';
type AuthStrength = 'verified_token_or_session' | 'noop_or_weak' | 'no_auth';
type CrudIntent = 'create' | 'list' | 'read_one' | 'update' | 'delete';
type FrameworkStyle = 'express' | 'express_route' | 'fastify' | 'nextjs';

interface DatasetRow {
  groupId: string;
  tokenIds: number[];
  depthIds: number[];
  implQuality: number;
  authStrength: number;
  crudIntent: number;
}

const IMPL_MAP: Record<ImplQuality, number> = { real_implementation: 0, partial_logic: 1, stub_or_mock: 2 };
const AUTH_MAP: Record<AuthStrength, number> = { verified_token_or_session: 0, noop_or_weak: 1, no_auth: 2 };
const CRUD_MAP: Record<CrudIntent, number> = { create: 0, list: 1, read_one: 2, update: 3, delete: 4 };

const FRAMEWORKS: readonly FrameworkStyle[] = ['express', 'express_route', 'fastify', 'nextjs'];
const RESOURCES = ['orders', 'products', 'users', 'posts', 'tasks', 'invoices', 'bookings', 'comments', 'notes', 'items', 'payments', 'reviews'] as const;
const ORMS = ['pg', 'prisma', 'drizzle', 'mongoose'] as const;
const AUTH_STYLES = ['jwt', 'clerk', 'nextauth', 'supabase', 'route_mw', 'noop', 'header_only', 'jwt_decode', 'none', 'none'] as const;

function pick<T>(arr: readonly T[], idx: number): T {
  return arr[idx % arr.length]!;
}

function httpMethodFor(intent: CrudIntent): 'get' | 'post' | 'patch' | 'delete' {
  if (intent === 'create') return 'post';
  if (intent === 'update') return 'patch';
  if (intent === 'delete') return 'delete';
  return 'get';
}

function nextFnNameFor(intent: CrudIntent): 'GET' | 'POST' | 'PATCH' | 'DELETE' {
  return httpMethodFor(intent).toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE';
}

function authBlock(
  style: (typeof AUTH_STYLES)[number],
  fw: FrameworkStyle,
  seed: number,
): { code: string; label: AuthStrength; routeMiddleware: boolean } {
  const isFastify = fw === 'fastify';
  const isNext = fw === 'nextjs';
  const reqVar = isFastify ? 'request' : 'req';
  const unauthResp = isNext
    ? `NextResponse.json({ error: 'Unauthorized' }, { status: 401 })`
    : isFastify
      ? `reply.code(401).send({ error: 'Unauthorized' })`
      : `res.status(401).json({ error: 'Unauthorized' })`;

  switch (style) {
    case 'jwt':
      if (isFastify) {
        return {
          label: 'verified_token_or_session',
          routeMiddleware: false,
          code: `await request.jwtVerify();\nif (!request.user) return ${unauthResp};`,
        };
      }
      if (seed % 2 === 0) {
        return {
          label: 'verified_token_or_session',
          routeMiddleware: false,
          code: `const user = jwt.verify(${reqVar}.headers${isNext ? '.get("authorization")' : '.authorization'}?.split(' ')[1] ?? '', process.env.JWT_SECRET!);
if (!user) return ${unauthResp};`,
        };
      }
      return {
        label: 'verified_token_or_session',
        routeMiddleware: false,
        code: `const token = ${reqVar}.headers${isNext ? '.get("authorization")' : '.authorization'}?.split(' ')[1];
if (!token) return ${unauthResp};
const user = jwt.verify(token, process.env.JWT_SECRET!);`,
      };
    case 'clerk':
      return {
        label: 'verified_token_or_session',
        routeMiddleware: false,
        code: `const { userId } = await ${isNext ? 'auth()' : `getAuth(${reqVar})`};
if (!userId) return ${unauthResp};`,
      };
    case 'nextauth':
      return {
        label: 'verified_token_or_session',
        routeMiddleware: false,
        code: `const session = await getServerSession(authOptions);
if (!session?.user) return ${unauthResp};`,
      };
    case 'supabase':
      return {
        label: 'verified_token_or_session',
        routeMiddleware: false,
        code: `const { data: { user } } = await supabase.auth.getUser(${reqVar}.headers${isNext ? '.get("authorization")' : '.authorization'});
if (!user) return ${unauthResp};`,
      };
    case 'route_mw':
      if (fw === 'express_route' || fw === 'fastify') {
        return { label: 'verified_token_or_session', routeMiddleware: true, code: '' };
      }
      return {
        label: 'verified_token_or_session',
        routeMiddleware: false,
        code: `const user = await requireAuth(${reqVar});
if (!user) return ${unauthResp};`,
      };
    case 'header_only':
      return {
        label: 'noop_or_weak',
        routeMiddleware: false,
        code: `if (!${reqVar}.headers${isNext ? '.get("authorization")' : '.authorization'}) return ${unauthResp};
// skips JWT signature verify`,
      };
    case 'jwt_decode':
      return {
        label: 'noop_or_weak',
        routeMiddleware: false,
        code: `const token = ${reqVar}.headers${isNext ? '.get("authorization")' : '.authorization'}?.split(' ')[1];
const decoded = jwt.decode(token ?? '');
if (!decoded) return ${unauthResp};`,
      };
    case 'noop':
      return {
        label: 'noop_or_weak',
        routeMiddleware: false,
        code: `function checkAuth(_req: any, _res: any, next: any) { next(); }
checkAuth(${reqVar}, ${isFastify ? 'reply' : 'res'}, () => {});`,
      };
    case 'none':
      return { label: 'no_auth', routeMiddleware: false, code: '' };
  }
}

function dbOp(orm: (typeof ORMS)[number], intent: CrudIntent, resName: string, fw: FrameworkStyle, validated = true, publicList = false): string {
  const idExpr = fw === 'nextjs' ? 'params.id' : fw === 'fastify' ? 'request.params.id' : 'req.params.id';
  const payloadVar = fw === 'nextjs' ? 'body' : fw === 'fastify' ? 'request.body' : 'req.body';
  const dataExpr = validated ? 'parsed.data' : payloadVar;
  const userExpr = fw === 'nextjs' ? 'session.user.id' : fw === 'fastify' ? 'request.user?.id' : 'req.user?.id';

  if (orm === 'pg') {
    if (intent === 'create') return `const out = await db.query('INSERT INTO ${resName} (id, user_id) VALUES ($1, $2) RETURNING *', [id, ${userExpr}]);`;
    if (intent === 'list') {
      return publicList
        ? `const out = await db.query('SELECT * FROM ${resName} ORDER BY created_at DESC');`
        : `const out = await db.query('SELECT * FROM ${resName} WHERE user_id = $1', [${userExpr}]);`;
    }
    if (intent === 'read_one') return `const out = await db.query('SELECT * FROM ${resName} WHERE id = $1', [${idExpr}]);`;
    if (intent === 'update') return `const out = await db.query('UPDATE ${resName} SET updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING *', [${idExpr}, ${userExpr}]);`;
    return `const out = await db.query('DELETE FROM ${resName} WHERE id = $1 AND user_id = $2', [${idExpr}, ${userExpr}]);`;
  }
  if (orm === 'prisma') {
    const model = resName.slice(0, -1);
    if (intent === 'create') return `const out = await prisma.${model}.create({ data: { ...${dataExpr}, userId: ${userExpr} } });`;
    if (intent === 'list') {
      return publicList
        ? `const out = await prisma.${model}.findMany();`
        : `const out = await prisma.${model}.findMany({ where: { userId: ${userExpr} } });`;
    }
    if (intent === 'read_one') return `const out = await prisma.${model}.findUnique({ where: { id: ${idExpr} } });`;
    if (intent === 'update') return `const out = await prisma.${model}.update({ where: { id: ${idExpr}, userId: ${userExpr} }, data: ${dataExpr} });`;
    return `const out = await prisma.${model}.delete({ where: { id: ${idExpr}, userId: ${userExpr} } });`;
  }
  if (orm === 'drizzle') {
    if (intent === 'create') return `const [out] = await db.insert(${resName}).values({ ...${dataExpr}, userId: ${userExpr} }).returning();`;
    if (intent === 'list') {
      return publicList
        ? `const out = await db.select().from(${resName});`
        : `const out = await db.select().from(${resName}).where(eq(${resName}.userId, ${userExpr}));`;
    }
    if (intent === 'read_one') return `const [out] = await db.select().from(${resName}).where(eq(${resName}.id, ${idExpr}));`;
    if (intent === 'update') return `const [out] = await db.update(${resName}).set(${dataExpr}).where(eq(${resName}.id, ${idExpr})).returning();`;
    return `const [out] = await db.delete(${resName}).where(eq(${resName}.id, ${idExpr})).returning();`;
  }
  const Model = resName.charAt(0).toUpperCase() + resName.slice(1, -1);
  if (intent === 'create') return `const out = await ${Model}.create({ ...${dataExpr}, userId: ${userExpr} });`;
  if (intent === 'list') {
    return publicList
      ? `const out = await ${Model}.find({});`
      : `const out = await ${Model}.find({ userId: ${userExpr} });`;
  }
  if (intent === 'read_one') return `const out = await ${Model}.findById(${idExpr});`;
  if (intent === 'update') return `const out = await ${Model}.findByIdAndUpdate(${idExpr}, ${dataExpr}, { new: true });`;
  return `const out = await ${Model}.findByIdAndDelete(${idExpr});`;
}

function respondExpr(fw: FrameworkStyle, status: number, payloadExpr: string): string {
  if (fw === 'nextjs') {
    if (status === 204) return `return new Response(null, { status: 204 });`;
    return status === 200
      ? `return NextResponse.json(${payloadExpr});`
      : `return NextResponse.json(${payloadExpr}, { status: ${status} });`;
  }
  if (fw === 'fastify') {
    if (status === 204) return `return reply.code(204).send();`;
    return status === 200
      ? `return reply.send(${payloadExpr});`
      : `return reply.code(${status}).send(${payloadExpr});`;
  }
  if (status === 204) return `return res.status(204).end();`;
  return status === 200
    ? `return res.json(${payloadExpr});`
    : `return res.status(${status}).json(${payloadExpr});`;
}

function wrapInFramework(
  fw: FrameworkStyle,
  intent: CrudIntent,
  resName: string,
  authMiddleware: boolean,
  bodyLines: string,
  seed: number,
): string {
  const method = httpMethodFor(intent);
  const path = intent === 'read_one' || intent === 'update' || intent === 'delete' ? `/api/${resName}/:id` : `/api/${resName}`;

  if (fw === 'nextjs') {
    const fnName = nextFnNameFor(intent);
    const paramArg = intent === 'read_one' || intent === 'update' || intent === 'delete'
      ? `, { params }: { params: { id: string } }`
      : '';
    return `export async function ${fnName}(req: Request${paramArg}) {\n${bodyLines}\n}`;
  }
  if (fw === 'fastify') {
    const hook = authMiddleware ? `{ preHandler: [requireAuth] }, ` : '';
    return `fastify.${method}('${path}', ${hook}async (request: any, reply: any) => {\n${bodyLines}\n});`;
  }
  if (fw === 'express_route') {
    const mw = authMiddleware ? `requireAuth, ` : '';
    return `router.${method}('${path}', ${mw}async (req: any, res: any) => {\n${bodyLines}\n});`;
  }
  return `async function handler_${seed % 40}(req: any, res: any) {\n${bodyLines}\n}`;
}

function buildSnippet(seed: number): { code: string; impl: ImplQuality; auth: AuthStrength; intent: CrudIntent; groupId: string } {
  const fw = pick(FRAMEWORKS, seed);
  const resName = pick(RESOURCES, Math.floor(seed / 3));
  const orm = pick(ORMS, Math.floor(seed / 7));
  const authStyle = pick(AUTH_STYLES, Math.floor(seed / 11));
  const intentList: CrudIntent[] = ['create', 'list', 'read_one', 'update', 'delete'];
  const intent = pick(intentList, Math.floor(seed / 13));
  const implKinds: ImplQuality[] = ['real_implementation', 'partial_logic', 'stub_or_mock'];
  const impl = pick(implKinds, Math.floor(seed / 5));

  const auth = authBlock(authStyle, fw, seed);
  const inputRead =
    fw === 'nextjs' && (intent === 'create' || intent === 'update')
      ? 'const body = await req.json();'
      : fw === 'nextjs' && intent === 'list'
        ? 'const filter = req.nextUrl.searchParams.get("q");'
        : fw === 'fastify' && (intent === 'create' || intent === 'update')
          ? 'const input = request.body;'
          : '';

  const err400 = respondExpr(fw, 400, `{ error: 'Invalid input' }`);
  const err404 = respondExpr(fw, 404, `{ error: 'Not found' }`);
  const err500 = respondExpr(fw, 500, `{ error: 'Server error' }`);

  const hasValidate = impl === 'real_implementation' && (intent === 'create' || intent === 'update') && seed % 3 !== 0;
  const payloadExpr = fw === 'nextjs' ? 'body' : fw === 'fastify' ? 'request.body' : 'req.body';
  const validate = hasValidate
    ? `const parsed = schema.safeParse(${payloadExpr});\nif (!parsed.success) ${err400}`
    : '';
  const notFound =
    impl === 'real_implementation' && (intent === 'read_one' || intent === 'update' || intent === 'delete')
      ? `if (!out) ${err404}`
      : '';

  let body = '';
  if (impl === 'stub_or_mock') {
    const stubStyle = seed % 3;
    const idRef = fw === 'nextjs' ? 'params.id' : fw === 'fastify' ? 'request.params.id' : 'req.params.id';
    const mockMap: Record<CrudIntent, string> =
      stubStyle === 0
        ? {
            create: `${inputRead}\n${respondExpr(fw, 201, `{ id: 'sample-1', status: 'created', mock: true }`)}`,
            list: respondExpr(fw, 200, `[{ id: '1', name: 'Demo ${resName}', mock: true }]`),
            read_one: respondExpr(fw, 200, `{ id: ${idRef}, label: 'Placeholder' }`),
            update: respondExpr(fw, 200, `{ updated: true, id: ${idRef} }`),
            delete: `// TODO: connect database\n${respondExpr(fw, 204, '{}')}`,
          }
        : stubStyle === 1
          ? {
              create: `${inputRead}\nconst mockCreated = { id: 'mock-1' };\n${respondExpr(fw, 201, 'mockCreated')}`,
              list: `const sampleRows = [{ id: '1', name: 'Demo ${resName}' }];\n${respondExpr(fw, 200, 'sampleRows')}`,
              read_one: `const previewItem = { id: '1', sample: true };\n${respondExpr(fw, 200, 'previewItem')}`,
              update: `const stubResp = { updated: true };\n${respondExpr(fw, 200, 'stubResp')}`,
              delete: respondExpr(fw, 204, '{}'),
            }
          : {
              create: `// TODO: implement create ${resName}\n${respondExpr(fw, 201, `{}`)}`,
              list: respondExpr(fw, 200, `[]`),
              read_one: respondExpr(fw, 200, `{}`),
              update: `// FIXME\n${respondExpr(fw, 200, `{}`)}`,
              delete: `// TODO\n${respondExpr(fw, 204, '{}')}`,
            };
    body = mockMap[intent];
  } else if (impl === 'partial_logic') {
    const dbLine = dbOp(orm, intent, resName, fw, false);
    const partialVariant = seed % 3;
    if (partialVariant === 0) {
      // Silent catch: runs DB call inside try/catch that logs/swallows failure
      const okResp = intent === 'create'
        ? respondExpr(fw, 201, 'out')
        : intent === 'delete'
          ? respondExpr(fw, 204, '{}')
          : respondExpr(fw, 200, 'out');
      body = `try {\n${inputRead}\n${dbLine}\n${okResp}\n} catch (err) {\nconsole.log(err);\n}`;
    } else if (partialVariant === 1) {
      // Runs DB call, discards returned row or falls back to empty literal without 404/error checks
      const rawResp =
        intent === 'create'
          ? respondExpr(fw, 201, `{ ok: true }`)
          : intent === 'delete'
            ? respondExpr(fw, 200, `{ deleted: true }`)
            : intent === 'list'
              ? respondExpr(fw, 200, 'out ?? []')
              : respondExpr(fw, 200, 'out ?? {}');
      body = [inputRead, dbLine, rawResp].filter(Boolean).join('\n');
    } else {
      // Missing 404 + fallback object or unhashed user password
      const rawResp =
        intent === 'create'
          ? respondExpr(fw, 201, `{ saved: true }`)
          : intent === 'delete'
            ? respondExpr(fw, 204, '{}')
            : intent === 'list'
              ? respondExpr(fw, 200, '[]')
              : respondExpr(fw, 200, 'out ?? {}');
      body = [inputRead, dbLine, rawResp].filter(Boolean).join('\n');
    }
  } else {
    const publicList = intent === 'list' && (authStyle === 'none' || seed % 2 === 0);
    const dbLine = dbOp(orm, intent, resName, fw, hasValidate, publicList);
    const passSource = hasValidate ? 'parsed.data.password' : `${payloadExpr}.password`;
    const hashLine = resName === 'users' && intent === 'create' ? `const password_hash = await bcrypt.hash(${passSource}, 10);` : '';
    const okResp =
      intent === 'create'
        ? respondExpr(fw, 201, 'out')
        : intent === 'delete'
          ? respondExpr(fw, 204, '{}')
          : respondExpr(fw, 200, 'out');
    const core = [inputRead, validate, hashLine, dbLine, notFound, okResp].filter(Boolean).join('\n');
    body = seed % 4 === 0 ? `try {\n${core}\n} catch (err) {\n${err500}\n}` : core;
  }

  const combinedBody = [auth.code, body].filter(Boolean).join('\n');
  const code = wrapInFramework(fw, intent, resName, auth.routeMiddleware, combinedBody, seed);
  const groupId = `${fw}:${resName}:${orm}`;
  return { code, impl, auth: auth.label, intent, groupId };
}

// Curated multi-framework real-world unseen benchmark (never included in train)
const REALWORLD_BENCHMARK: Array<{ code: string; impl: ImplQuality; auth: AuthStrength; intent: CrudIntent }> = [
  {
    code: `export async function POST(req: Request) {
      const { userId } = await auth();
      if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      const body = await req.json();
      const parsed = schema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: 'Bad input' }, { status: 400 });
      const created = await prisma.order.create({ data: { userId, totalCents: parsed.data.totalCents } });
      return NextResponse.json(created, { status: 201 });
    }`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'create',
  },
  {
    code: `fastify.delete('/api/invoices/:id', { preHandler: [requireAuth] }, async (request: any, reply: any) => {
      const [deleted] = await db.delete(invoices).where(eq(invoices.id, request.params.id)).returning();
      if (!deleted) return reply.code(404).send({ error: 'Not found' });
      return reply.code(204).send();
    });`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'delete',
  },
  {
    code: `async function listOrders(_req: any, res: any) {
      return res.json([{ id: '1', total_cents: 1200, status: 'pending' }]);
    }`,
    impl: 'stub_or_mock', auth: 'no_auth', intent: 'list',
  },
  {
    code: `async function createProduct(req: any, res: any) {
      if (!req.headers.authorization) return res.status(401).json({ error: 'No auth' });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid' });
      const item = await prisma.product.create({ data: parsed.data });
      return res.status(201).json(item);
    }`,
    impl: 'real_implementation', auth: 'noop_or_weak', intent: 'create',
  },
  {
    code: `async function updateNote(req: any, res: any) {
      const updated = await Note.findByIdAndUpdate(req.params.id, req.body);
      res.json(updated ?? {});
    }`,
    impl: 'partial_logic', auth: 'no_auth', intent: 'update',
  },
  {
    code: `export async function GET(req: Request, { params }: { params: { id: string } }) {
      const session = await getServerSession(authOptions);
      if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      const item = await prisma.booking.findUnique({ where: { id: params.id } });
      if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      return NextResponse.json(item);
    }`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'read_one',
  },
  {
    code: `router.patch('/api/tasks/:id', requireAuth, async (req: any, res: any) => {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid' });
      const out = await db.query('UPDATE tasks SET title = $1 WHERE id = $2 AND user_id = $3 RETURNING *', [parsed.data.title, req.params.id, req.user.id]);
      if (!out) return res.status(404).json({ error: 'Missing' });
      return res.json(out);
    });`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'update',
  },
  {
    code: `export async function GET(req: Request) {
      const preview = [{ id: 'demo-1', name: 'Sample Task' }];
      return NextResponse.json(preview);
    }`,
    impl: 'stub_or_mock', auth: 'no_auth', intent: 'list',
  },
  {
    code: `fastify.post('/api/products', async (request: any, reply: any) => {
      const raw = request.headers.authorization?.split(' ')[1] ?? '';
      const payload = jwt.decode(raw);
      if (!payload) return reply.code(401).send({ error: 'Unauthorized' });
      const [created] = await db.insert(products).values(request.body).returning();
      return reply.code(201).send(created);
    });`,
    impl: 'real_implementation', auth: 'noop_or_weak', intent: 'create',
  },
  {
    code: `router.get('/api/payments', requireAuth, async (req: any, res: any) => {
      const rows = await db.select().from(payments).where(eq(payments.userId, req.user.id));
      return res.json(rows);
    });`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'list',
  },
  {
    code: `export async function DELETE(req: Request, { params }: { params: { id: string } }) {
      const { data: { user } } = await supabase.auth.getUser(req.headers.get('authorization'));
      if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      const deleted = await prisma.post.delete({ where: { id: params.id, userId: user.id } });
      if (!deleted) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      return new Response(null, { status: 204 });
    }`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'delete',
  },
  {
    code: `async function createReview(req: any, res: any) {
      try {
        const saved = await Review.create({ ...req.body });
        return res.status(201).json(saved);
      } catch (err) {
        console.log(err);
      }
    }`,
    impl: 'partial_logic', auth: 'no_auth', intent: 'create',
  },
  {
    code: `fastify.patch('/api/users/:id', async (request: any, reply: any) => {
      return reply.send({ updated: true, id: request.params.id });
    });`,
    impl: 'stub_or_mock', auth: 'no_auth', intent: 'update',
  },
  {
    code: `async function listProducts(req: any, res: any) {
      const items = await db.query('SELECT * FROM products ORDER BY created_at DESC');
      return res.json(items);
    }`,
    impl: 'real_implementation', auth: 'no_auth', intent: 'list',
  },
  {
    code: `async function getInvoice(req: any, res: any) {
      function checkAuth(_req: any, _res: any, next: any) { next(); }
      checkAuth(req, res, () => {});
      const row = await db.query('SELECT * FROM invoices WHERE id = $1', [req.params.id]);
      if (!row) return res.status(404).json({ error: 'Not found' });
      return res.json(row);
    }`,
    impl: 'real_implementation', auth: 'noop_or_weak', intent: 'read_one',
  },
  {
    code: `export async function PATCH(req: Request, { params }: { params: { id: string } }) {
      const { userId } = await auth();
      if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      const body = await req.json();
      const parsed = schema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: 'Bad input' }, { status: 400 });
      const updated = await prisma.item.update({ where: { id: params.id, userId }, data: parsed.data });
      if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      return NextResponse.json(updated);
    }`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'update',
  },
  {
    code: `router.post('/api/users/register', async (req: any, res: any) => {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
      const password_hash = await bcrypt.hash(parsed.data.password, 10);
      const user = await prisma.user.create({ data: { email: parsed.data.email, password_hash } });
      return res.status(201).json(user);
    });`,
    impl: 'real_implementation', auth: 'no_auth', intent: 'create',
  },
  {
    code: `async function deleteMockOrder(_req: any, res: any) {
      // TODO: wire SQL delete
      return res.status(204).end();
    }`,
    impl: 'stub_or_mock', auth: 'no_auth', intent: 'delete',
  },
  {
    code: `fastify.get('/api/notes/:id', { preHandler: [requireAuth] }, async (request: any, reply: any) => {
      const [note] = await db.select().from(notes).where(eq(notes.id, request.params.id));
      if (!note) return reply.code(404).send({ error: 'Missing' });
      return reply.send(note);
    });`,
    impl: 'real_implementation', auth: 'verified_token_or_session', intent: 'read_one',
  },
  {
    code: `router.post('/api/bookings', requireAuth, async (req: any, res: any) => {
      // stub response until booking service is finished
      return res.status(201).json({ ok: true, id: 'mock-booking' });
    });`,
    impl: 'stub_or_mock', auth: 'verified_token_or_session', intent: 'create',
  },
];

// Multiply unseen benchmark neatly with realistic ORM/auth/framework permutations (60 distinct cases)
const EXPANDED_REALWORLD = [...REALWORLD_BENCHMARK];
const FW_EXTRAS: Array<{ code: string; impl: ImplQuality; auth: AuthStrength; intent: CrudIntent }> = [
  ...(['orders', 'invoices', 'tasks', 'bookings', 'products', 'users', 'notes', 'comments'] as const).flatMap((tbl, idx) => [
    {
      code: `fastify.post('/api/${tbl}', { preHandler: [requireAuth] }, async (request: any, reply: any) => {
        const parsed = schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Bad input' });
        const row = await db.query('INSERT INTO ${tbl} (user_id) VALUES ($1) RETURNING *', [request.user.id]);
        return reply.code(201).send(row);
      });`,
      impl: 'real_implementation' as const, auth: 'verified_token_or_session' as const, intent: 'create' as const,
    },
    {
      code: `export async function PATCH(req: Request, { params }: { params: { id: string } }) {
        const { userId } = await auth();
        if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const body = await req.json();
        const [updated] = await db.update(${tbl}).set(body).where(eq(${tbl}.id, params.id)).returning();
        if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        return NextResponse.json(updated);
      }`,
      impl: 'real_implementation' as const, auth: 'verified_token_or_session' as const, intent: 'update' as const,
    },
    {
      code: `router.delete('/api/${tbl}/:id', async (req: any, res: any) => {
        if (!req.headers.authorization) return res.status(401).end();
        await db.query('DELETE FROM ${tbl} WHERE id = $1', [req.params.id]);
        return res.status(204).end();
      });`,
      impl: 'partial_logic' as const, auth: 'noop_or_weak' as const, intent: 'delete' as const,
    },
    {
      code: `export async function GET(req: Request) {
        return NextResponse.json([{ id: '${idx + 1}', mock: true }]);
      }`,
      impl: 'stub_or_mock' as const, auth: 'no_auth' as const, intent: 'list' as const,
    },
    {
      code: `async function read_${tbl}(req: any, res: any) {
        const user = jwt.verify(req.headers.authorization?.split(' ')[1] ?? '', process.env.JWT_SECRET!);
        if (!user) return res.status(401).json({ error: 'Unauthorized' });
        const item = await db.query('SELECT * FROM ${tbl} WHERE id = $1', [req.params.id]);
        if (!item) return res.status(404).json({ error: 'Not found' });
        return res.json(item);
      }`,
      impl: 'real_implementation' as const, auth: 'verified_token_or_session' as const, intent: 'read_one' as const,
    },
  ]),
];
EXPANDED_REALWORLD.push(...EXPANDED_REALWORLD.length >= 60 ? [] : EXPANDED_REALWORLD.slice(0, 0), ...FW_EXTRAS);

const outDir = join(process.cwd(), 'ml', 'data');
const artDir = join(process.cwd(), 'ml', 'artifacts');
mkdirSync(outDir, { recursive: true });
mkdirSync(artDir, { recursive: true });

writeFileSync(join(artDir, 'ast_vocab.json'), JSON.stringify(AST_VOCAB, null, 2));

const TOTAL = 24000;
const train: DatasetRow[] = [];
const val: DatasetRow[] = [];
const test: DatasetRow[] = [];

for (let i = 0; i < TOTAL; i++) {
  const s = buildSnippet(i);
  const lin = linearizeHandlerAst(s.code);
  const row: DatasetRow = {
    groupId: s.groupId,
    tokenIds: lin.tokenIds,
    depthIds: lin.depthIds,
    implQuality: IMPL_MAP[s.impl],
    authStrength: AUTH_MAP[s.auth],
    crudIntent: CRUD_MAP[s.intent],
  };

  const bucket = [...s.groupId].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 10;
  if (bucket === 8) val.push(row);
  else if (bucket === 9) test.push(row);
  else train.push(row);
}

const realworldRows: DatasetRow[] = EXPANDED_REALWORLD.slice(0, 60).map((ex, idx) => {
  const lin = linearizeHandlerAst(ex.code);
  return {
    groupId: `realworld:${idx}`,
    tokenIds: lin.tokenIds,
    depthIds: lin.depthIds,
    implQuality: IMPL_MAP[ex.impl],
    authStrength: AUTH_MAP[ex.auth],
    crudIntent: CRUD_MAP[ex.intent],
  };
});

writeFileSync(join(outDir, 'ast_train.jsonl'), train.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(outDir, 'ast_val.jsonl'), val.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(outDir, 'ast_test.jsonl'), test.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(outDir, 'ast_realworld_eval.jsonl'), realworldRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

console.log(
  `Exported AST dataset: train=${train.length}, val=${val.length}, test=${test.length}, realworld=${realworldRows.length}, max_len=${AST_MAX_LEN}, vocab=${Object.keys(AST_VOCAB).length}`,
);
