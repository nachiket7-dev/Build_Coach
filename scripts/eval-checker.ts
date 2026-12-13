import { analyzeProject, type Criterion, type ProjectFiles, type StackSpec, type Status } from '@coach/checker';

interface EvalCase {
  name: string;
  stack: StackSpec;
  files: ProjectFiles;
  criteria: Criterion[];
  expected: Record<string, Status>;
}

const EVAL_CASES: EvalCase[] = [
  {
    name: '1-nextjs-prisma-clerk-complete',
    stack: { framework: 'next', db: 'postgres', auth: 'clerk' },
    files: {
      'package.json': JSON.stringify({ dependencies: { next: '^15.0.0', '@clerk/nextjs': '^6.0.0', prisma: '^6.0.0' } }),
      'prisma/schema.prisma': `
        model Appointment {
          id        String   @id @default(uuid())
          patientId String   @map("patient_id")
          startsAt  DateTime @map("starts_at")
          @@map("appointments")
        }
      `,
      'src/app/api/appointments/route.ts': `
        import { auth } from '@clerk/nextjs/server';
        export async function GET() { return Response.json([]); }
        export async function POST() {
          const { userId } = await auth();
          if (!userId) return new Response('Unauthorized', { status: 401 });
          return Response.json({ ok: true });
        }
      `,
      'src/app/appointments/page.tsx': `
        export default function Page() { fetch('/api/appointments'); return null; }
      `,
    },
    criteria: [
      { id: 'table:appointments', kind: 'table_exists', label: 'appointments', weight: 3, why: 'store', expected: { table: 'appointments' } },
      { id: 'col:appointments.starts_at', kind: 'column_exists', label: 'starts_at', weight: 2, why: 'time', expected: { table: 'appointments', column: 'starts_at', typeFamily: 'timestamp' } },
      { id: 'ep:GET /api/appointments', kind: 'endpoint_exists', label: 'GET', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/appointments' } },
      { id: 'ep:POST /api/appointments', kind: 'endpoint_exists', label: 'POST', weight: 3, why: 'create', expected: { method: 'POST', path: '/api/appointments' } },
      { id: 'guard:POST /api/appointments', kind: 'auth_guard', label: 'POST guard', weight: 3, why: 'auth', expected: { method: 'POST', path: '/api/appointments' } },
      { id: 'screen:/appointments', kind: 'screen_route_exists', label: 'screen', weight: 2, why: 'ui', expected: { path: '/appointments', name: 'Appointments' } },
    ],
    expected: {
      'table:appointments': 'found',
      'col:appointments.starts_at': 'found',
      'ep:GET /api/appointments': 'found',
      'ep:POST /api/appointments': 'found',
      'guard:POST /api/appointments': 'found',
      'screen:/appointments': 'found',
    },
  },
  {
    name: '2-fastify-drizzle-partial',
    stack: { framework: 'fastify', db: 'postgres', auth: 'jwt' },
    files: {
      'package.json': JSON.stringify({ dependencies: { fastify: '^5.0.0', 'drizzle-orm': '^0.36.0', jsonwebtoken: '^9.0.0' } }),
      'src/schema.ts': `
        import { pgTable, uuid, text } from 'drizzle-orm/pg-core';
        export const tasks = pgTable('tasks', {
          id: uuid('id').primaryKey(),
          priority: text('priority'),
        });
      `,
      'src/index.ts': `
        import Fastify from 'fastify';
        const app = Fastify();
        app.get('/api/tasks', async () => []);
      `,
    },
    criteria: [
      { id: 'table:tasks', kind: 'table_exists', label: 'tasks', weight: 3, why: 'store', expected: { table: 'tasks' } },
      { id: 'col:tasks.priority', kind: 'column_exists', label: 'priority', weight: 2, why: 'rank', expected: { table: 'tasks', column: 'priority', typeFamily: 'integer' } },
      { id: 'ep:GET /api/tasks', kind: 'endpoint_exists', label: 'GET', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/tasks' } },
      { id: 'ep:POST /api/tasks', kind: 'endpoint_exists', label: 'POST', weight: 3, why: 'create', expected: { method: 'POST', path: '/api/tasks' } },
    ],
    expected: {
      'table:tasks': 'found',
      'col:tasks.priority': 'mismatch',
      'ep:GET /api/tasks': 'found',
      'ep:POST /api/tasks': 'missing',
    },
  },
  {
    name: '3-express-mongo-notes',
    stack: { framework: 'express', db: 'mongo', auth: 'jwt' },
    files: {
      'package.json': JSON.stringify({ dependencies: { express: '^4.19.0', mongoose: '^8.0.0', jsonwebtoken: '^9.0.0' } }),
      'src/models/note.ts': `
        import mongoose, { Schema } from 'mongoose';
        const NoteSchema = new Schema({ title: String, archived: Boolean });
        export const Note = mongoose.model('Note', NoteSchema);
      `,
      'src/index.ts': `
        import express from 'express';
        const app = express();
        app.get('/api/notes', (_req, res) => res.json([]));
      `,
    },
    criteria: [
      { id: 'table:notes', kind: 'table_exists', label: 'notes', weight: 3, why: 'store', expected: { table: 'notes' } },
      { id: 'col:notes.archived', kind: 'column_exists', label: 'archived', weight: 2, why: 'flag', expected: { table: 'notes', column: 'archived', typeFamily: 'boolean' } },
      { id: 'ep:GET /api/notes', kind: 'endpoint_exists', label: 'GET', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/notes' } },
    ],
    expected: {
      'table:notes': 'found',
      'col:notes.archived': 'found',
      'ep:GET /api/notes': 'found',
    },
  },
  {
    name: '4-express-alias-chained-routes',
    stack: { framework: 'express', db: 'postgres', auth: 'jwt' },
    files: {
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      'package.json': JSON.stringify({ dependencies: { express: '^4.19.0', pg: '^8.12.0', jsonwebtoken: '^9.0.0' } }),
      'src/routes/invoices.ts': `
        import { Router } from 'express';
        const router = Router();
        router.route('/').get((_q, r) => r.json([])).post((_q, r) => r.status(201).end());
        export default router;
      `,
      'src/index.ts': `
        import express from 'express';
        import invoices from '@/routes/invoices';
        const app = express();
        app.use('/api/invoices', invoices);
      `,
    },
    criteria: [
      { id: 'ep:GET /api/invoices', kind: 'endpoint_exists', label: 'GET', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/invoices' } },
      { id: 'ep:POST /api/invoices', kind: 'endpoint_exists', label: 'POST', weight: 3, why: 'create', expected: { method: 'POST', path: '/api/invoices' } },
    ],
    expected: {
      'ep:GET /api/invoices': 'found',
      'ep:POST /api/invoices': 'found',
    },
  },
  {
    name: '5-express-unmounted-router',
    stack: { framework: 'express', db: 'postgres', auth: 'jwt' },
    files: {
      'package.json': JSON.stringify({ dependencies: { express: '^4.19.0' } }),
      'src/index.ts': `import express from 'express'; const app = express(); app.get('/health', (_q, r) => r.end());`,
      'src/routes/billing.ts': `import { Router } from 'express'; const r = Router(); r.post('/api/billing/checkout', (_q, s) => s.end()); export default r;`,
    },
    criteria: [
      { id: 'ep:GET /health', kind: 'endpoint_exists', label: 'health', weight: 3, why: 'ok', expected: { method: 'GET', path: '/health' } },
      { id: 'ep:POST /api/billing/checkout', kind: 'endpoint_exists', label: 'checkout', weight: 3, why: 'pay', expected: { method: 'POST', path: '/api/billing/checkout' } },
    ],
    expected: {
      'ep:GET /health': 'found',
      'ep:POST /api/billing/checkout': 'mismatch',
    },
  },
  {
    name: '6-nextjs-pages-nextauth-sql',
    stack: { framework: 'next', db: 'postgres', auth: 'nextauth' },
    files: {
      'package.json': JSON.stringify({ dependencies: { next: '^14.2.0', 'next-auth': '^4.24.0', pg: '^8.12.0' } }),
      'migrations/001.sql': 'CREATE TABLE posts (id UUID PRIMARY KEY, title TEXT NOT NULL);',
      'pages/api/posts/index.ts': `
        import { getServerSession } from 'next-auth';
        export default async function handler(req: any, res: any) {
          if (req.method === 'GET') return res.json([]);
          if (req.method === 'POST') {
            const session = await getServerSession(req, res, {});
            if (!session) return res.status(401).end();
            return res.status(201).end();
          }
        }
      `,
    },
    criteria: [
      { id: 'table:posts', kind: 'table_exists', label: 'posts', weight: 3, why: 'store', expected: { table: 'posts' } },
      { id: 'ep:GET /api/posts', kind: 'endpoint_exists', label: 'GET', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/posts' } },
      { id: 'ep:POST /api/posts', kind: 'endpoint_exists', label: 'POST', weight: 3, why: 'create', expected: { method: 'POST', path: '/api/posts' } },
      { id: 'guard:POST /api/posts', kind: 'auth_guard', label: 'guard', weight: 3, why: 'auth', expected: { method: 'POST', path: '/api/posts' } },
    ],
    expected: {
      'table:posts': 'found',
      'ep:GET /api/posts': 'found',
      'ep:POST /api/posts': 'found',
      'guard:POST /api/posts': 'found',
    },
  },
  {
    name: '7-fastify-route-object-and-hooks',
    stack: { framework: 'fastify', db: 'postgres', auth: 'jwt' },
    files: {
      'package.json': JSON.stringify({ dependencies: { fastify: '^5.0.0', jsonwebtoken: '^9.0.0' } }),
      'src/index.ts': `
        import Fastify from 'fastify';
        const app = Fastify();
        async function verifyToken(req: any) { await req.jwtVerify(); }
        app.route({ method: 'DELETE', url: '/api/items/:id', preHandler: [verifyToken], handler: async () => ({ ok: true }) });
      `,
    },
    criteria: [
      { id: 'ep:DELETE /api/items/:id', kind: 'endpoint_exists', label: 'delete', weight: 3, why: 'del', expected: { method: 'DELETE', path: '/api/items/:id' } },
      { id: 'guard:DELETE /api/items/:id', kind: 'auth_guard', label: 'guard', weight: 3, why: 'auth', expected: { method: 'DELETE', path: '/api/items/:id' } },
    ],
    expected: {
      'ep:DELETE /api/items/:id': 'found',
      'guard:DELETE /api/items/:id': 'found',
    },
  },
  {
    name: '8-express-computed-path-undetermined',
    stack: { framework: 'express' },
    files: {
      'package.json': JSON.stringify({ dependencies: { express: '^4.19.0' } }),
      'src/index.ts': `
        import express from 'express';
        const app = express();
        const ver = 'v1';
        app.get('/api/' + ver + '/status', (_q, r) => r.end());
      `,
    },
    criteria: [
      { id: 'ep:GET /api/v1/status', kind: 'endpoint_exists', label: 'status', weight: 3, why: 'health', expected: { method: 'GET', path: '/api/v1/status' } },
    ],
    expected: {
      'ep:GET /api/v1/status': 'undetermined',
    },
  },
  {
    name: '9-react-router-spa-screens',
    stack: { framework: 'express', db: 'postgres' },
    files: {
      'package.json': JSON.stringify({ dependencies: { express: '^4.19.0', react: '^18.3.0', 'react-router-dom': '^7.0.0' } }),
      'server/index.ts': `import express from 'express'; const app = express(); app.get('/api/orders', (_q, r) => r.json([]));`,
      'client/App.tsx': `
        import { Route } from 'react-router-dom';
        export function App() { fetch('/api/orders'); return <Route path="/checkout" element={<div />} />; }
      `,
    },
    criteria: [
      { id: 'ep:GET /api/orders', kind: 'endpoint_exists', label: 'orders', weight: 3, why: 'api', expected: { method: 'GET', path: '/api/orders' } },
      { id: 'screen:/checkout', kind: 'screen_route_exists', label: 'checkout', weight: 2, why: 'ui', expected: { path: '/checkout', name: 'Checkout' } },
      { id: 'wire:/api/orders', kind: 'screen_api_wired', label: 'wired', weight: 1, why: 'wire', expected: { path: '/api/orders' } },
    ],
    expected: {
      'ep:GET /api/orders': 'found',
      'screen:/checkout': 'found',
      'wire:/api/orders': 'found',
    },
  },
  {
    name: '10-unsupported-django-undetermined',
    stack: { framework: 'django' },
    files: {
      'manage.py': 'print("django")',
    },
    criteria: [
      { id: 'ep:GET /api/users', kind: 'endpoint_exists', label: 'users', weight: 3, why: 'list', expected: { method: 'GET', path: '/api/users' } },
    ],
    expected: {
      'ep:GET /api/users': 'undetermined',
    },
  },
];

let total = 0;
let exact = 0;
let undeterminedCount = 0;
let tpGap = 0;
let fpGap = 0;
let fnGap = 0;

for (const c of EVAL_CASES) {
  const res = analyzeProject(c.files, c.criteria, { stack: c.stack });
  const actual = new Map(res.results.map((r) => [r.criterionId, r.status]));
  for (const [id, exp] of Object.entries(c.expected)) {
    total++;
    const got = actual.get(id);
    if (got === exp) exact++;
    if (got === 'undetermined') undeterminedCount++;
    const expGap = exp === 'missing' || exp === 'mismatch';
    const gotGap = got === 'missing' || got === 'mismatch';
    if (expGap && gotGap) tpGap++;
    else if (!expGap && gotGap) fpGap++;
    else if (expGap && !gotGap) fnGap++;
    if (got !== exp) {
      console.error(`[MISMATCH] ${c.name} :: ${id} expected=${exp} got=${got}`);
    }
  }
}

const accuracy = ((exact / total) * 100).toFixed(1);
const precision = tpGap + fpGap > 0 ? ((tpGap / (tpGap + fpGap)) * 100).toFixed(1) : '100.0';
const recall = tpGap + fnGap > 0 ? ((tpGap / (tpGap + fnGap)) * 100).toFixed(1) : '100.0';
const undetRate = ((undeterminedCount / total) * 100).toFixed(1);

console.log(`Checker Eval Summary (${EVAL_CASES.length} projects, ${total} criteria):`);
console.log(`  Accuracy:          ${accuracy}% (${exact}/${total})`);
console.log(`  Gap Precision:     ${precision}%`);
console.log(`  Gap Recall:        ${recall}%`);
console.log(`  Undetermined Rate: ${undetRate}%`);

if (exact !== total) process.exit(1);
