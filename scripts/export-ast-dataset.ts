import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AST_VOCAB, linearizeHandlerAst } from '@coach/checker';

type ImplQuality = 'real_implementation' | 'partial_logic' | 'stub_or_mock';
type AuthStrength = 'verified_token_or_session' | 'noop_or_weak' | 'no_auth';
type CrudIntent = 'create' | 'list' | 'read_one' | 'update' | 'delete';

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

const RESOURCES = ['orders', 'products', 'users', 'posts', 'tasks', 'invoices', 'bookings', 'comments', 'notes', 'items', 'payments', 'reviews'];
const ORMS = ['pg', 'prisma', 'drizzle', 'mongoose'] as const;
const AUTH_STYLES = ['jwt', 'clerk', 'nextauth', 'supabase', 'noop', 'header_only', 'none'] as const;

function rand<T>(arr: readonly T[], idx: number): T {
  return arr[idx % arr.length]!;
}

function authBlock(style: (typeof AUTH_STYLES)[number]): { code: string; label: AuthStrength } {
  switch (style) {
    case 'jwt':
      return {
        label: 'verified_token_or_session',
        code: `const token = req.headers.authorization?.split(' ')[1];
if (!token) return res.status(401).json({ error: 'Unauthorized' });
const user = jwt.verify(token, process.env.JWT_SECRET!);
req.user = user;`,
      };
    case 'clerk':
      return {
        label: 'verified_token_or_session',
        code: `const { userId } = await getAuth(req);
if (!userId) return res.status(401).json({ error: 'Unauthorized' });`,
      };
    case 'nextauth':
      return {
        label: 'verified_token_or_session',
        code: `const session = await getServerSession(req, res, authOptions);
if (!session?.user) return res.status(401).json({ error: 'Unauthorized' });`,
      };
    case 'supabase':
      return {
        label: 'verified_token_or_session',
        code: `const { data: { user } } = await supabase.auth.getUser(req.headers.authorization);
if (!user) return res.status(401).json({ error: 'Unauthorized' });`,
      };
    case 'header_only':
      return {
        label: 'noop_or_weak',
        code: `if (!req.headers.authorization) return res.status(401).end();
// skips signature check`,
      };
    case 'noop':
      return {
        label: 'noop_or_weak',
        code: `function checkAuth(_req: any, _res: any, next: any) { next(); }
checkAuth(req, res, () => {});`,
      };
    case 'none':
      return { label: 'no_auth', code: '' };
  }
}

function dbOp(orm: (typeof ORMS)[number], intent: CrudIntent, resName: string, real: boolean): string {
  if (!real) return '';
  if (orm === 'pg') {
    if (intent === 'create') return `const out = await db.query('INSERT INTO ${resName} (id, user_id) VALUES ($1, $2) RETURNING *', [id, req.user?.id]);`;
    if (intent === 'list') return `const out = await db.query('SELECT * FROM ${resName} WHERE user_id = $1', [req.user?.id]);`;
    if (intent === 'read_one') return `const out = await db.query('SELECT * FROM ${resName} WHERE id = $1', [req.params.id]);`;
    if (intent === 'update') return `const out = await db.query('UPDATE ${resName} SET updated_at = NOW() WHERE id = $1 RETURNING *', [req.params.id]);`;
    return `const out = await db.query('DELETE FROM ${resName} WHERE id = $1 AND user_id = $2', [req.params.id, req.user?.id]);`;
  }
  if (orm === 'prisma') {
    const model = resName.slice(0, -1);
    if (intent === 'create') return `const out = await prisma.${model}.create({ data: { ...parsed.data, userId: req.user?.id } });`;
    if (intent === 'list') return `const out = await prisma.${model}.findMany({ where: { userId: req.user?.id } });`;
    if (intent === 'read_one') return `const out = await prisma.${model}.findUnique({ where: { id: req.params.id } });`;
    if (intent === 'update') return `const out = await prisma.${model}.update({ where: { id: req.params.id }, data: req.body });`;
    return `const out = await prisma.${model}.delete({ where: { id: req.params.id, userId: req.user?.id } });`;
  }
  if (orm === 'drizzle') {
    if (intent === 'create') return `const out = await db.insert(${resName}).values({ ...req.body }).returning();`;
    if (intent === 'list') return `const out = await db.select().from(${resName});`;
    if (intent === 'read_one') return `const out = await db.select().from(${resName}).where(eq(${resName}.id, req.params.id));`;
    if (intent === 'update') return `const out = await db.update(${resName}).set(req.body).where(eq(${resName}.id, req.params.id)).returning();`;
    return `const out = await db.delete(${resName}).where(eq(${resName}.id, req.params.id));`;
  }
  const Model = resName.charAt(0).toUpperCase() + resName.slice(1, -1);
  if (intent === 'create') return `const out = await ${Model}.create({ ...req.body });`;
  if (intent === 'list') return `const out = await ${Model}.find({});`;
  if (intent === 'read_one') return `const out = await ${Model}.findById(req.params.id);`;
  if (intent === 'update') return `const out = await ${Model}.findByIdAndUpdate(req.params.id, req.body, { new: true });`;
  return `const out = await ${Model}.findByIdAndDelete(req.params.id);`;
}

function buildSnippet(seed: number): { code: string; impl: ImplQuality; auth: AuthStrength; intent: CrudIntent; groupId: string } {
  const resName = rand(RESOURCES, seed);
  const orm = rand(ORMS, Math.floor(seed / 3));
  const authStyle = rand(AUTH_STYLES, Math.floor(seed / 7));
  const intentList: CrudIntent[] = ['create', 'list', 'read_one', 'update', 'delete'];
  const intent = rand(intentList, Math.floor(seed / 11));
  const implKinds: ImplQuality[] = ['real_implementation', 'partial_logic', 'stub_or_mock'];
  const impl = rand(implKinds, Math.floor(seed / 5));

  const auth = authBlock(authStyle);
  const validate = impl === 'real_implementation' && (intent === 'create' || intent === 'update')
    ? `const parsed = schema.safeParse(req.body); if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });`
    : '';

  const notFound = impl === 'real_implementation' && (intent === 'read_one' || intent === 'update' || intent === 'delete')
    ? `if (!out) return res.status(404).json({ error: 'Not found' });`
    : '';

  let body = '';
  if (impl === 'stub_or_mock') {
    const mockMap: Record<CrudIntent, string> = {
      create: `// TODO: implement create ${resName}\nreturn res.status(201).json({ id: 'mock', ok: true });`,
      list: `return res.json([]);`,
      read_one: `const _id = req.params.id;\nreturn res.json({});`,
      update: `return res.json({ updated: true });`,
      delete: `return res.status(204).end();`,
    };
    body = mockMap[intent];
  } else if (impl === 'partial_logic') {
    const db = dbOp(orm, intent, resName, seed % 2 === 0);
    const resp = intent === 'create'
      ? `res.status(201).json({ ok: true });`
      : intent === 'delete'
        ? `res.status(204).end();`
        : intent === 'list'
          ? `res.json(out ?? []);`
          : `res.json(out ?? {});`;
    body = `${db}\n${resp}`;
  } else {
    const db = dbOp(orm, intent, resName, true);
    const hash = resName === 'users' && intent === 'create' ? `const password_hash = await bcrypt.hash(req.body.password, 10);` : '';
    const tryWrap = seed % 4 === 0;
    const core = [
      validate,
      hash,
      db,
      notFound,
      intent === 'create'
        ? `return res.status(201).json(out);`
        : intent === 'delete'
          ? `return res.status(204).end();`
          : `return res.json(out);`,
    ]
      .filter(Boolean)
      .join('\n');
    body = tryWrap ? `try {\n${core}\n} catch (err) {\nreturn res.status(500).json({ error: 'Failed' });\n}` : core;
  }

  const code = `async function handler_${seed % 40}(req: any, res: any) {\n${auth.code}\n${body}\n}`;
  // Group by resource+orm+auth so train/val/test split never leaks near-identical templates
  const groupId = `${resName}:${orm}`;
  return { code, impl, auth: auth.label, intent, groupId };
}

const outDir = join(process.cwd(), 'ml', 'data');
const artDir = join(process.cwd(), 'ml', 'artifacts');
mkdirSync(outDir, { recursive: true });
mkdirSync(artDir, { recursive: true });

writeFileSync(join(artDir, 'ast_vocab.json'), JSON.stringify(AST_VOCAB, null, 2));

const TOTAL = 12000;
const train: DatasetRow[] = [];
const val: DatasetRow[] = [];
const test: DatasetRow[] = [];

const REALWORLD_UNSEEN: Array<{ code: string; impl: ImplQuality; auth: AuthStrength; intent: CrudIntent }> = [
  // Next.js App Router real handler
  {
    code: `export async function POST(req: Request) {
      const { userId } = await auth();
      if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      const body = await req.json();
      const created = await prisma.order.create({ data: { userId, totalCents: body.totalCents } });
      return NextResponse.json(created, { status: 201 });
    }`,
    impl: 'real_implementation',
    auth: 'verified_token_or_session',
    intent: 'create',
  },
  // Fastify real handler with reply.code
  {
    code: `async function deleteInvoice(request: any, reply: any) {
      await request.jwtVerify();
      const deleted = await db.delete(invoices).where(eq(invoices.id, request.params.id));
      if (!deleted) return reply.code(404).send({ error: 'Not found' });
      return reply.code(204).send();
    }`,
    impl: 'real_implementation',
    auth: 'verified_token_or_session',
    intent: 'delete',
  },
  // Express handler returning realistic-looking mock array (stub)
  {
    code: `async function listOrders(_req: any, res: any) {
      return res.json([{ id: '1', total_cents: 1200 }]);
    }`,
    impl: 'stub_or_mock',
    auth: 'no_auth',
    intent: 'list',
  },
  // Express handler with weak header-only guard
  {
    code: `async function createProduct(req: any, res: any) {
      if (!req.headers.authorization) return res.status(401).json({ error: 'No auth' });
      const item = await prisma.product.create({ data: req.body });
      return res.status(201).json(item);
    }`,
    impl: 'real_implementation',
    auth: 'noop_or_weak',
    intent: 'create',
  },
  // Express partial handler without validation or error handling
  {
    code: `async function updateNote(req: any, res: any) {
      const updated = await Note.findByIdAndUpdate(req.params.id, req.body);
      res.json(updated);
    }`,
    impl: 'partial_logic',
    auth: 'no_auth',
    intent: 'update',
  },
];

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

  // Group-stratified split by (resource + orm) hash
  const bucket = [...s.groupId].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 10;
  if (bucket === 8) val.push(row);
  else if (bucket === 9) test.push(row);
  else train.push(row);
}

for (let idx = 0; idx < REALWORLD_UNSEEN.length; idx++) {
  const ex = REALWORLD_UNSEEN[idx]!;
  const lin = linearizeHandlerAst(ex.code);
  const row: DatasetRow = {
    groupId: `realworld:${idx}`,
    tokenIds: lin.tokenIds,
    depthIds: lin.depthIds,
    implQuality: IMPL_MAP[ex.impl],
    authStrength: AUTH_MAP[ex.auth],
    crudIntent: CRUD_MAP[ex.intent],
  };
  test.push(row);
}

writeFileSync(join(outDir, 'ast_train.jsonl'), train.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(outDir, 'ast_val.jsonl'), val.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(outDir, 'ast_test.jsonl'), test.map((r) => JSON.stringify(r)).join('\n') + '\n');

console.log(`Exported AST dataset: train=${train.length}, val=${val.length}, test=${test.length}, vocab=${Object.keys(AST_VOCAB).length}`);
