import {
  parseBlueprint,
  slugScreenPath,
  type Blueprint,
  type BlueprintEndpoint,
  type BlueprintScreen,
  type BlueprintTable,
  type Stack,
} from '@coach/blueprint';

export type BlueprintStackInput = Partial<{
  framework: 'next' | 'express' | 'fastify';
  db: 'postgres' | 'supabase' | 'mongo';
  auth: 'jwt' | 'clerk' | 'nextauth';
}>;

interface DomainTemplate {
  id: string;
  patterns: Array<[RegExp, number]>;
  defaultDescription: string;
  targetUsers: string;
  complexity: 'Low' | 'Medium' | 'High';
  coreFeatures: string[];
  adminFeatures: string[];
  optionalFeatures: string[];
  tables: BlueprintTable[];
  endpoints: BlueprintEndpoint[];
  screens: BlueprintScreen[];
}

const DEFAULT_STACK: Required<Stack> = {
  framework: 'express',
  db: 'postgres',
  auth: 'jwt',
};

const USERS_TABLE: BlueprintTable = {
  table: 'users',
  columns: [
    { name: 'id', type: 'UUID PRIMARY KEY' },
    { name: 'email', type: 'VARCHAR(255) UNIQUE NOT NULL' },
    { name: 'name', type: 'VARCHAR(120) NOT NULL' },
    { name: 'password_hash', type: 'TEXT NOT NULL' },
    { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
  ],
};

const AUTH_ENDPOINTS: BlueprintEndpoint[] = [
  { method: 'POST', path: '/api/auth/register', description: 'Create a user account', auth: false },
  { method: 'POST', path: '/api/auth/login', description: 'Sign in and receive an auth token', auth: false },
];

const AUTH_FEATURE: Record<Required<Stack>['auth'], string> = {
  jwt: 'Users register and sign in with email, password, and JWT tokens',
  clerk: 'Users sign up and sign in with Clerk authentication',
  nextauth: 'Users sign up and sign in with NextAuth session authentication',
};

const DOMAIN_TEMPLATES: DomainTemplate[] = [
  {
    id: 'ecommerce',
    patterns: [
      [/\b(e-?commerce|storefront|marketplace)\b/i, 4],
      [/\b(shop|store|cart|checkout|catalog|merch|retail)\b/i, 3],
      [/\b(products?|orders?|items?\s+to\s+buy|inventory)\b/i, 2],
    ],
    defaultDescription: 'An online storefront where customers browse products, manage a cart, and place orders.',
    targetUsers: 'Shoppers and store administrators',
    complexity: 'Medium',
    coreFeatures: ['Browse and search product catalog', 'Place orders and view order history', 'Track order fulfillment status'],
    adminFeatures: ['Create, update, and manage product inventory', 'Review and update customer order statuses'],
    optionalFeatures: ['Order confirmation email notifications', 'Product category filters'],
    tables: [
      {
        table: 'products',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'name', type: 'VARCHAR(200) NOT NULL' },
          { name: 'description', type: 'TEXT' },
          { name: 'price_cents', type: 'INTEGER NOT NULL' },
          { name: 'stock', type: 'INTEGER DEFAULT 0' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'orders',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'status', type: "VARCHAR(40) DEFAULT 'pending'" },
          { name: 'total_cents', type: 'INTEGER NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'order_items',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'order_id', type: 'UUID REFERENCES orders(id)' },
          { name: 'product_id', type: 'UUID REFERENCES products(id)' },
          { name: 'quantity', type: 'INTEGER NOT NULL' },
          { name: 'unit_price_cents', type: 'INTEGER NOT NULL' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/products', description: 'List all available products', auth: false },
      { method: 'GET', path: '/api/products/:id', description: 'Get details for one product', auth: false },
      { method: 'POST', path: '/api/products', description: 'Create a new product', auth: true },
      { method: 'PATCH', path: '/api/products/:id', description: 'Update product details or stock', auth: true },
      { method: 'GET', path: '/api/orders', description: 'List orders for the signed-in user', auth: true },
      { method: 'POST', path: '/api/orders', description: 'Place a new order', auth: true },
      { method: 'PATCH', path: '/api/orders/:id', description: 'Update order status', auth: true },
      { method: 'DELETE', path: '/api/orders/:id', description: 'Cancel an order', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'store', components: 'Product grid, search bar, add-to-cart buttons' },
      { name: 'Dashboard', path: '/dashboard', icon: 'layout-dashboard', components: 'Sales metrics, recent orders, stock alerts' },
      { name: 'Checkout', path: '/checkout', icon: 'shopping-cart', components: 'Cart summary, shipping fields, place order button' },
      { name: 'Orders', path: '/orders', icon: 'receipt', components: 'Customer order history table and cancel action' },
    ],
  },
  {
    id: 'bookings',
    patterns: [
      [/\b(bookings?|appointments?|reservations?)\b/i, 4],
      [/\b(schedul(?:e|ing)|time\s*slots?|calendars?|salons?|clinics?|consultations?)\b/i, 3],
    ],
    defaultDescription: 'A scheduling and booking application for reserving appointments and managing availability.',
    targetUsers: 'Clients and service providers',
    complexity: 'Medium',
    coreFeatures: ['Browse bookable services and durations', 'Reserve available appointment slots', 'Reschedule or cancel upcoming bookings'],
    adminFeatures: ['Manage offered services and pricing', 'View daily appointment schedule'],
    optionalFeatures: ['Calendar invite export', 'Automated booking reminders'],
    tables: [
      {
        table: 'services',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'name', type: 'VARCHAR(160) NOT NULL' },
          { name: 'duration_minutes', type: 'INTEGER NOT NULL' },
          { name: 'price_cents', type: 'INTEGER NOT NULL' },
          { name: 'active', type: 'BOOLEAN DEFAULT true' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'bookings',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'service_id', type: 'UUID REFERENCES services(id)' },
          { name: 'starts_at', type: 'TIMESTAMP NOT NULL' },
          { name: 'status', type: "VARCHAR(40) DEFAULT 'confirmed'" },
          { name: 'notes', type: 'TEXT' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/services', description: 'List bookable services', auth: false },
      { method: 'POST', path: '/api/services', description: 'Create a bookable service', auth: true },
      { method: 'GET', path: '/api/bookings', description: 'List bookings for the signed-in user', auth: true },
      { method: 'POST', path: '/api/bookings', description: 'Create a new appointment booking', auth: true },
      { method: 'PATCH', path: '/api/bookings/:id', description: 'Update booking time or status', auth: true },
      { method: 'DELETE', path: '/api/bookings/:id', description: 'Cancel an appointment booking', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'calendar', components: 'Service directory, time slot picker, quick booking form' },
      { name: 'Dashboard', path: '/dashboard', icon: 'layout-dashboard', components: 'Upcoming schedule summary, availability overview' },
      { name: 'Bookings', path: '/bookings', icon: 'clock', components: 'User bookings list with status badges and cancel action' },
    ],
  },
  {
    id: 'fitness',
    patterns: [
      [/\b(fitness|workouts?|exercises?|gym)\b/i, 4],
      [/\b(training|lifting|cardio|running|nutrition|meals?|calories)\b/i, 3],
    ],
    defaultDescription: 'A fitness and workout logging app for recording training sessions, sets, and progress.',
    targetUsers: 'Athletes and fitness enthusiasts',
    complexity: 'Medium',
    coreFeatures: ['Log workouts with duration and category', 'Record exercise sets, reps, and weights', 'Review past training sessions'],
    adminFeatures: ['Manage workout templates and metrics'],
    optionalFeatures: ['Weekly volume summary charts', 'Personal record highlights'],
    tables: [
      {
        table: 'workouts',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'title', type: 'VARCHAR(160) NOT NULL' },
          { name: 'workout_type', type: "VARCHAR(60) DEFAULT 'strength'" },
          { name: 'duration_minutes', type: 'INTEGER DEFAULT 0' },
          { name: 'performed_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'workout_sets',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'workout_id', type: 'UUID REFERENCES workouts(id)' },
          { name: 'exercise_name', type: 'VARCHAR(160) NOT NULL' },
          { name: 'sets', type: 'INTEGER NOT NULL' },
          { name: 'reps', type: 'INTEGER NOT NULL' },
          { name: 'weight_kg', type: 'NUMERIC(6, 2) DEFAULT 0' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/workouts', description: 'List logged workouts for the user', auth: true },
      { method: 'GET', path: '/api/workouts/:id', description: 'Get one workout with exercise sets', auth: true },
      { method: 'POST', path: '/api/workouts', description: 'Log a new workout session', auth: true },
      { method: 'PATCH', path: '/api/workouts/:id', description: 'Update a logged workout', auth: true },
      { method: 'DELETE', path: '/api/workouts/:id', description: 'Delete a logged workout', auth: true },
      { method: 'POST', path: '/api/workouts/:id/sets', description: 'Add an exercise set to a workout', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'dumbbell', components: 'Quick start workout card and recent session summary' },
      { name: 'Dashboard', path: '/dashboard', icon: 'activity', components: 'Weekly training volume, active streak, personal bests' },
      { name: 'Workouts', path: '/workouts', icon: 'list', components: 'Workout log feed, exercise set editor, delete controls' },
    ],
  },
  {
    id: 'habits',
    patterns: [
      [/\b(habits?|streaks?|check-?ins?)\b/i, 4],
      [/\b(routines?|dailies|mood|journal(?:ing)?|goals?)\b/i, 3],
    ],
    defaultDescription: 'A habit tracker for building daily routines, logging check-ins, and maintaining streaks.',
    targetUsers: 'Individuals building daily routines',
    complexity: 'Low',
    coreFeatures: ['Create and configure recurring habits', 'Check in daily and log completion notes', 'Track active and longest streaks'],
    adminFeatures: ['Manage habit categories and defaults'],
    optionalFeatures: ['Daily reminder notifications', 'Weekly consistency heatmap'],
    tables: [
      {
        table: 'habits',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'title', type: 'VARCHAR(160) NOT NULL' },
          { name: 'frequency', type: "VARCHAR(30) DEFAULT 'daily'" },
          { name: 'current_streak', type: 'INTEGER DEFAULT 0' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'habit_logs',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'habit_id', type: 'UUID REFERENCES habits(id)' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'completed_on', type: 'DATE NOT NULL' },
          { name: 'notes', type: 'TEXT' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/habits', description: 'List habits for the signed-in user', auth: true },
      { method: 'POST', path: '/api/habits', description: 'Create a new habit', auth: true },
      { method: 'PATCH', path: '/api/habits/:id', description: 'Update habit title or frequency', auth: true },
      { method: 'DELETE', path: '/api/habits/:id', description: 'Delete a habit', auth: true },
      { method: 'GET', path: '/api/habits/:id/logs', description: 'List check-in logs for a habit', auth: true },
      { method: 'POST', path: '/api/habits/:id/logs', description: 'Record a habit completion check-in', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'flame', components: 'Today habit checklist, streak counters, check-in button' },
      { name: 'Dashboard', path: '/dashboard', icon: 'bar-chart-2', components: 'Weekly consistency grid and streak summary cards' },
      { name: 'Habits', path: '/habits', icon: 'calendar-check', components: 'Habit manager table, add habit modal, log history' },
    ],
  },
  {
    id: 'tasks',
    patterns: [
      [/\b(tasks?|todos?|to-dos?|kanban|sprints?)\b/i, 4],
      [/\b(projects?|issues?|tickets?|checklist|boards?|backlog)\b/i, 3],
    ],
    defaultDescription: 'A project and task management workspace for organizing work, priorities, and completion.',
    targetUsers: 'Individuals and small product teams',
    complexity: 'Medium',
    coreFeatures: ['Organize tasks inside projects', 'Create, prioritize, and complete tasks', 'Filter tasks by status and due date'],
    adminFeatures: ['Manage project workspaces and defaults'],
    optionalFeatures: ['Kanban status board view', 'Due date summary alerts'],
    tables: [
      {
        table: 'projects',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'name', type: 'VARCHAR(160) NOT NULL' },
          { name: 'description', type: 'TEXT' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'tasks',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'project_id', type: 'UUID REFERENCES projects(id)' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'title', type: 'VARCHAR(200) NOT NULL' },
          { name: 'status', type: "VARCHAR(30) DEFAULT 'todo'" },
          { name: 'priority', type: "VARCHAR(20) DEFAULT 'medium'" },
          { name: 'due_date', type: 'TIMESTAMP' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/projects', description: 'List projects for the signed-in user', auth: true },
      { method: 'POST', path: '/api/projects', description: 'Create a new project', auth: true },
      { method: 'DELETE', path: '/api/projects/:id', description: 'Delete a project', auth: true },
      { method: 'GET', path: '/api/tasks', description: 'List tasks filtered by project or status', auth: true },
      { method: 'POST', path: '/api/tasks', description: 'Create a new task', auth: true },
      { method: 'PATCH', path: '/api/tasks/:id', description: 'Update task status, title, or priority', auth: true },
      { method: 'DELETE', path: '/api/tasks/:id', description: 'Delete a task', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'check-square', components: 'Quick task composer, today focus list, project links' },
      { name: 'Dashboard', path: '/dashboard', icon: 'layout-dashboard', components: 'Project cards, open task counts, completion summary' },
      { name: 'Tasks', path: '/tasks', icon: 'list-todo', components: 'Filterable task list, status toggles, edit task drawer' },
    ],
  },
  {
    id: 'notes',
    patterns: [
      [/\b(notes?|documents?|wiki|notebook|markdown)\b/i, 4],
      [/\b(docs|knowledge|articles?|posts?|blogs?|memos?)\b/i, 3],
    ],
    defaultDescription: 'A structured notes and documents workspace for writing, organizing, and searching content.',
    targetUsers: 'Writers, students, and knowledge workers',
    complexity: 'Low',
    coreFeatures: ['Organize notes inside folders', 'Create, edit, pin, and search notes', 'Read full document contents cleanly'],
    adminFeatures: ['Manage shared folders and archive cleanup'],
    optionalFeatures: ['Markdown preview toggle', 'Export notes to plain text'],
    tables: [
      {
        table: 'folders',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'name', type: 'VARCHAR(120) NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'notes',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'folder_id', type: 'UUID REFERENCES folders(id)' },
          { name: 'title', type: 'VARCHAR(200) NOT NULL' },
          { name: 'content', type: 'TEXT NOT NULL' },
          { name: 'is_pinned', type: 'BOOLEAN DEFAULT false' },
          { name: 'updated_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/folders', description: 'List note folders', auth: true },
      { method: 'POST', path: '/api/folders', description: 'Create a folder', auth: true },
      { method: 'DELETE', path: '/api/folders/:id', description: 'Delete a folder', auth: true },
      { method: 'GET', path: '/api/notes', description: 'List and search notes', auth: true },
      { method: 'GET', path: '/api/notes/:id', description: 'Read a single note', auth: true },
      { method: 'POST', path: '/api/notes', description: 'Create a new note', auth: true },
      { method: 'PATCH', path: '/api/notes/:id', description: 'Update note title, body, or pin state', auth: true },
      { method: 'DELETE', path: '/api/notes/:id', description: 'Delete a note', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'file-text', components: 'Recent notes list, search bar, new note button' },
      { name: 'Dashboard', path: '/dashboard', icon: 'folder', components: 'Folder tree, pinned notes grid, activity counts' },
      { name: 'Notes', path: '/notes', icon: 'edit', components: 'Document editor with title, folder picker, save button' },
    ],
  },
  {
    id: 'finance',
    patterns: [
      [/\b(expenses?|budgets?|invoices?|transactions?)\b/i, 4],
      [/\b(billing|payments?|ledger|spending|finance)\b/i, 3],
    ],
    defaultDescription: 'A personal or team expense and budget app for tracking spending by category.',
    targetUsers: 'Individuals and small business owners',
    complexity: 'Medium',
    coreFeatures: ['Group expenses into categories', 'Record and edit transactions with amounts', 'Review monthly category totals'],
    adminFeatures: ['Manage default spending categories'],
    optionalFeatures: ['CSV transaction export', 'Monthly budget threshold alerts'],
    tables: [
      {
        table: 'categories',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'name', type: 'VARCHAR(100) NOT NULL' },
          { name: 'monthly_limit_cents', type: 'INTEGER DEFAULT 0' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
      {
        table: 'expenses',
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'user_id', type: 'UUID REFERENCES users(id)' },
          { name: 'category_id', type: 'UUID REFERENCES categories(id)' },
          { name: 'description', type: 'VARCHAR(200) NOT NULL' },
          { name: 'amount_cents', type: 'INTEGER NOT NULL' },
          { name: 'spent_on', type: 'DATE NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
        ],
      },
    ],
    endpoints: [
      { method: 'GET', path: '/api/categories', description: 'List spending categories', auth: true },
      { method: 'POST', path: '/api/categories', description: 'Create a spending category', auth: true },
      { method: 'DELETE', path: '/api/categories/:id', description: 'Delete a category', auth: true },
      { method: 'GET', path: '/api/expenses', description: 'List recorded expenses', auth: true },
      { method: 'POST', path: '/api/expenses', description: 'Record a new expense', auth: true },
      { method: 'PATCH', path: '/api/expenses/:id', description: 'Update an expense entry', auth: true },
      { method: 'DELETE', path: '/api/expenses/:id', description: 'Delete an expense entry', auth: true },
    ],
    screens: [
      { name: 'Home', path: '/', icon: 'wallet', components: 'Quick add expense form and latest transactions' },
      { name: 'Dashboard', path: '/dashboard', icon: 'pie-chart', components: 'Category budget progress bars and monthly total' },
      { name: 'Expenses', path: '/expenses', icon: 'receipt', components: 'Filterable expense ledger with edit and delete actions' },
    ],
  },
];

const TITLE_STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'by', 'from', 'to', 'for', 'with',
  'where', 'that', 'which', 'who', 'when', 'how', 'why', 'what', 'so', 'because', 'as', 'into',
  'is', 'are', 'was', 'were', 'be', 'can', 'will', 'would', 'should', 'could',
  'i', 'we', 'you', 'they', 'me', 'my', 'our', 'your', 'their', 'this', 'these', 'those',
  'want', 'need', 'like', 'please', 'build', 'create', 'make', 'develop', 'design', 'generate', 'write',
  'app', 'apps', 'application', 'web', 'webapp', 'website', 'platform', 'system', 'tool', 'software',
  'service', 'portal', 'site', 'fullstack', 'helps', 'lets', 'allows', 'customers', 'users', 'people',
]);

const CLAUSE_BREAK_WORDS = new Set(['where', 'that', 'which', 'so', 'because', 'with', 'for']);

const NOUN_SKIP_WORDS = new Set([
  ...TITLE_STOP_WORDS,
  'manage', 'managing', 'management', 'track', 'tracking', 'tracker', 'organize', 'organizing', 'organizer',
  'share', 'sharing', 'store', 'storing', 'view', 'viewing', 'search', 'searching', 'browse', 'browsing',
  'place', 'placing', 'create', 'creating', 'update', 'updating', 'delete', 'deleting', 'collect', 'collecting',
  'collector', 'manager', 'builder', 'helper', 'finder', 'viewer', 'editor', 'workspace', 'dashboard',
  'simple', 'clean', 'modern', 'easy', 'fast', 'smart', 'online', 'digital', 'personal', 'small', 'large',
  'new', 'custom', 'daily', 'weekly', 'monthly', 'team', 'teams', 'home', 'crm', 'erp', 'cms', 'lms', 'api', 'ai',
  'user', 'users', 'account', 'accounts', 'auth', 'login', 'register', 'signup', 'admin',
  'order', 'group', 'select', 'table', 'tables', 'column', 'columns', 'index', 'key', 'keys',
  'value', 'values', 'type', 'types', 'status', 'statuses', 'role', 'roles', 'data', 'info', 'information',
  'thing', 'things', 'stuff', 'something', 'anything', 'feature', 'features', 'screen', 'screens',
]);

function titleWord(word: string): string {
  if (!word) return '';
  if (word.length <= 4 && word === word.toUpperCase() && /[A-Z]/.test(word)) return word;
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** Derives a short 2–4 word title from the user's idea, falling back to 'My App'. */
export function deriveAppName(idea: string): string {
  const cleaned = idea.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'My App';

  const firstClause = cleaned.split(/[.,;!?\n()]/)[0] ?? cleaned;
  const tokens = (firstClause.match(/[a-zA-Z0-9]+/g) ?? []).length > 0
    ? (firstClause.match(/[a-zA-Z0-9]+/g) ?? [])
    : (cleaned.match(/[a-zA-Z0-9]+/g) ?? []);

  const chosen: string[] = [];
  for (const raw of tokens) {
    const lower = raw.toLowerCase();
    if (CLAUSE_BREAK_WORDS.has(lower) && chosen.length >= 2) break;
    if (TITLE_STOP_WORDS.has(lower)) continue;
    if (/^\d+$/.test(raw)) continue;
    chosen.push(titleWord(raw));
    if (chosen.length >= 3) break;
  }

  if (chosen.length === 0) return 'My App';
  if (chosen.length === 1) return `${chosen[0]} App`;
  return chosen.join(' ').slice(0, 60).trim() || 'My App';
}

/** Formats a clean non-empty app description from `idea` or a domain fallback. */
export function deriveDescription(idea: string, fallback: string): string {
  const cleaned = idea.replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  const normalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  const capped = normalized.length > 280 ? `${normalized.slice(0, 277).trimEnd()}...` : normalized;
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
}

/** Merges explicit `input.stack` overrides with inferred stack and defaults. */
export function resolveStack(requested?: BlueprintStackInput, inferred?: Stack): Stack {
  return {
    framework: requested?.framework ?? inferred?.framework ?? DEFAULT_STACK.framework,
    db: requested?.db ?? inferred?.db ?? DEFAULT_STACK.db,
    auth: requested?.auth ?? inferred?.auth ?? DEFAULT_STACK.auth,
  };
}

function singularizeNoun(pluralWord: string): string {
  const w = pluralWord.toLowerCase();
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.endsWith('ses') || w.endsWith('xes')) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function pluralizeSqlNoun(word: string): string {
  const w = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!w || w.length < 3 || !/^[a-z]/.test(w)) return '';
  if (w.endsWith('ies') || w.endsWith('ses') || w.endsWith('xes') || w.endsWith('ches') || w.endsWith('shes')) {
    return w;
  }
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w;
  }
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(?:s|x|z|ch|sh)$/.test(w)) return `${w}es`;
  return `${w}s`;
}

function extractFallbackNouns(idea: string): [string, string] {
  const tokens = idea.match(/[a-zA-Z]+/g) ?? [];
  const nouns: string[] = [];
  const seenSingular = new Set<string>(['user', 'item', 'record']);

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower.length < 3 || NOUN_SKIP_WORDS.has(lower)) continue;
    if (lower.endsWith('ing') || lower.endsWith('ed') || lower.endsWith('ly')) continue;
    const plural = pluralizeSqlNoun(lower);
    if (!plural) continue;
    const sing = singularizeNoun(plural);
    if (seenSingular.has(sing)) continue;
    seenSingular.add(sing);
    nouns.push(plural);
    if (nouns.length >= 2) break;
  }

  const primary = nouns[0] ?? 'items';
  const secondary = nouns[1] ?? (primary === 'records' ? 'entries' : 'records');
  return [primary, secondary];
}

function detectDomain(idea: string): DomainTemplate | null {
  let best: DomainTemplate | null = null;
  let bestScore = 0;

  for (const domain of DOMAIN_TEMPLATES) {
    let score = 0;
    for (const [pattern, weight] of domain.patterns) {
      if (pattern.test(idea)) score += weight;
    }
    if (score > bestScore) {
      bestScore = score;
      best = domain;
    }
  }
  return bestScore > 0 ? best : null;
}

function buildFallbackBlueprint(idea: string, stack: Stack): Blueprint {
  const [primary, secondary] = extractFallbackNouns(idea);
  const primarySingular = singularizeNoun(primary);
  const primaryTitle = titleWord(primary);
  const secondaryTitle = titleWord(secondary);

  const schema: BlueprintTable[] = [
    USERS_TABLE,
    {
      table: primary,
      columns: [
        { name: 'id', type: 'UUID PRIMARY KEY' },
        { name: 'user_id', type: 'UUID REFERENCES users(id)' },
        { name: 'title', type: 'VARCHAR(200) NOT NULL' },
        { name: 'description', type: 'TEXT' },
        { name: 'status', type: "VARCHAR(40) DEFAULT 'active'" },
        { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
      ],
    },
    {
      table: secondary,
      columns: [
        { name: 'id', type: 'UUID PRIMARY KEY' },
        { name: 'user_id', type: 'UUID REFERENCES users(id)' },
        { name: `${primarySingular}_id`, type: `UUID REFERENCES ${primary}(id)` },
        { name: 'label', type: 'VARCHAR(160) NOT NULL' },
        { name: 'notes', type: 'TEXT' },
        { name: 'created_at', type: 'TIMESTAMP DEFAULT now()' },
      ],
    },
  ];

  const endpoints: BlueprintEndpoint[] = [
    ...AUTH_ENDPOINTS,
    { method: 'GET', path: `/api/${primary}`, description: `List ${primary} for the signed-in user`, auth: true },
    { method: 'GET', path: `/api/${primary}/:id`, description: `Get one ${primarySingular}`, auth: true },
    { method: 'POST', path: `/api/${primary}`, description: `Create a new ${primarySingular}`, auth: true },
    { method: 'PATCH', path: `/api/${primary}/:id`, description: `Update an existing ${primarySingular}`, auth: true },
    { method: 'DELETE', path: `/api/${primary}/:id`, description: `Delete a ${primarySingular}`, auth: true },
    { method: 'GET', path: `/api/${secondary}`, description: `List ${secondary}`, auth: true },
    { method: 'POST', path: `/api/${secondary}`, description: `Create a ${singularizeNoun(secondary)}`, auth: true },
    { method: 'DELETE', path: `/api/${secondary}/:id`, description: `Delete a ${singularizeNoun(secondary)}`, auth: true },
  ];

  const screens: BlueprintScreen[] = [
    { name: 'Home', path: '/', icon: 'home', components: `Overview banner, search input, recent ${primary} list` },
    { name: 'Dashboard', path: '/dashboard', icon: 'layout-dashboard', components: `Summary metrics, ${secondary} activity feed, quick create action` },
    { name: primaryTitle, path: `/${primary}`, icon: 'list', components: `${primaryTitle} table, detail view, create and edit modal` },
  ];

  const authMethod = stack.auth ?? DEFAULT_STACK.auth;
  const candidate: Record<string, unknown> = {
    appName: deriveAppName(idea),
    description: deriveDescription(idea, `A web application to manage ${primary} and ${secondary}.`),
    targetUsers: 'Signed-in members and administrators',
    complexity: 'Medium',
    stack,
    features: {
      authentication: [AUTH_FEATURE[authMethod]],
      core: [`Create, view, update, and delete ${primary}`, `Track ${secondary} linked to ${primary}`],
      admin: [`Manage ${primary} and ${secondaryTitle.toLowerCase()} records`],
      optional: ['Search and filter lists'],
    },
    schema,
    endpoints,
    screens,
  };

  const parsed = parseBlueprint(candidate);
  if (!parsed.ok) {
    throw new Error(`Fallback blueprint failed validation: ${parsed.problems.join(' ')}`);
  }
  return parsed.blueprint;
}

/**
 * Pure deterministic blueprint generator when `LLM_PROVIDER=none` or external LLM calls fail.
 * Always produces a valid Build Coach `Blueprint` passing `parseBlueprint(...)`.
 */
export function buildDeterministicBlueprint(idea: string, requestedStack?: BlueprintStackInput): Blueprint {
  const stack = resolveStack(requestedStack);
  const domain = detectDomain(idea);
  if (!domain) {
    return buildFallbackBlueprint(idea, stack);
  }

  const authMethod = stack.auth ?? DEFAULT_STACK.auth;
  const candidate: Record<string, unknown> = {
    appName: deriveAppName(idea),
    description: deriveDescription(idea, domain.defaultDescription),
    targetUsers: domain.targetUsers,
    complexity: domain.complexity,
    stack,
    features: {
      authentication: [AUTH_FEATURE[authMethod]],
      core: domain.coreFeatures,
      admin: domain.adminFeatures,
      optional: domain.optionalFeatures,
    },
    schema: [USERS_TABLE, ...domain.tables],
    endpoints: [...AUTH_ENDPOINTS, ...domain.endpoints],
    screens: domain.screens,
  };

  const parsed = parseBlueprint(candidate);
  if (!parsed.ok) {
    throw new Error(`Domain blueprint (${domain.id}) failed validation: ${parsed.problems.join(' ')}`);
  }
  return parsed.blueprint;
}

/** Strips optional `<think>...</think>` blocks and markdown code fences around an LLM JSON response. */
export function stripJsonCodeFences(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (withoutThink.startsWith('```')) {
    return withoutThink.replace(/^```(?:[a-zA-Z0-9_-]+)?\s*/i, '').replace(/\s*```$/g, '').trim();
  }
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1] !== undefined) {
    return fenced[1].trim();
  }
  return withoutThink;
}

/**
 * Extracts the first outermost balanced JSON object `{...}` from an LLM reply after
 * removing reasoning tags and code fences. Handles leading/trailing explanations safely.
 */
export function extractJsonObject(raw: string): string {
  const cleaned = stripJsonCodeFences(raw);
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    return cleaned;
  }

  const start = cleaned.indexOf('{');
  if (start === -1) return cleaned;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return cleaned.slice(start, i + 1);
      }
    }
  }
  return cleaned;
}

/**
 * Parses and validates LLM blueprint JSON, enforces explicit `requestedStack` overrides,
 * and ensures every screen has an explicit URL `path`. Returns `null` on invalid JSON or schema errors.
 */
export function parseAndNormalizeLlmBlueprint(raw: string, requestedStack?: BlueprintStackInput): Blueprint | null {
  try {
    const cleaned = extractJsonObject(raw);
    const json = JSON.parse(cleaned) as unknown;
    const parsed = parseBlueprint(json);
    if (!parsed.ok) return null;

    const stack = resolveStack(requestedStack, parsed.blueprint.stack);
    const seenPaths = new Set<string>();
    const screens: BlueprintScreen[] = parsed.blueprint.screens.map((screen, idx) => {
      const trimmedPath = screen.path?.trim();
      let path = trimmedPath
        ? trimmedPath.startsWith('/')
          ? trimmedPath
          : `/${trimmedPath}`
        : slugScreenPath(screen.name);
      if (seenPaths.has(path)) {
        path = `${path === '/' ? '/page' : path}-${idx + 1}`;
      }
      seenPaths.add(path);
      return { ...screen, path };
    });

    const finalParsed = parseBlueprint({
      ...parsed.blueprint,
      stack,
      screens,
    });
    return finalParsed.ok ? finalParsed.blueprint : null;
  } catch {
    return null;
  }
}
