import { SAMPLE_BLUEPRINT } from './sample';

export interface BlueprintTemplate {
  id: string;
  name: string;
  tagline: string;
  stackLabel: string;
  tablesCount: number;
  endpointsCount: number;
  screensCount: number;
  json: string;
}

const SAAS_CORE_BLUEPRINT = JSON.stringify(
  {
    appName: 'TeamPulse Billing',
    description: 'Multi-tenant team workspace with seat billing, invite tokens, and audit logs.',
    stack: { framework: 'next', db: 'prisma', auth: 'jwt' },
    schema: [
      {
        table: 'organizations',
        columns: [
          { name: 'id', type: 'text', required: true },
          { name: 'name', type: 'text', required: true },
          { name: 'plan', type: 'text', required: true },
          { name: 'created_at', type: 'timestamp', required: true },
        ],
      },
      {
        table: 'memberships',
        columns: [
          { name: 'id', type: 'text', required: true },
          { name: 'org_id', type: 'text', required: true },
          { name: 'user_email', type: 'text', required: true },
          { name: 'role', type: 'text', required: true },
        ],
      },
      {
        table: 'audit_events',
        columns: [
          { name: 'id', type: 'text', required: true },
          { name: 'org_id', type: 'text', required: true },
          { name: 'action', type: 'text', required: true },
          { name: 'created_at', type: 'timestamp', required: true },
        ],
      },
    ],
    endpoints: [
      { method: 'POST', path: '/api/auth/login', auth: false, description: 'Sign in with workspace email and password' },
      { method: 'GET', path: '/api/orgs', auth: true, description: 'List organizations for the signed-in member' },
      { method: 'POST', path: '/api/orgs', auth: true, description: 'Create a new workspace organization' },
      { method: 'POST', path: '/api/orgs/invite', auth: true, description: 'Invite a teammate by email with role check' },
      { method: 'GET', path: '/api/audit', auth: true, description: 'Read workspace audit log events' },
    ],
    screens: [
      { name: 'Workspace dashboard', path: '/dashboard', description: 'Overview of seat count, plan tier, and recent audit activity' },
      { name: 'Team members', path: '/members', description: 'Manage pending invites and member roles' },
    ],
    features: {
      authentication: ['JWT session cookies and role-based workspace checks'],
      core: ['Create organizations', 'Invite teammates', 'Record audit trail events'],
      screens: ['Workspace dashboard metrics', 'Member directory table'],
    },
  },
  null,
  2,
);

const API_NOTES_BLUEPRINT = JSON.stringify(
  {
    appName: 'FieldNotes Vault',
    description: 'Fast markdown knowledge base with full-text search tags and project notebooks.',
    stack: { framework: 'fastify', db: 'drizzle', auth: 'jwt' },
    schema: [
      {
        table: 'users',
        columns: [
          { name: 'id', type: 'uuid', required: true },
          { name: 'email', type: 'text', required: true },
          { name: 'password_hash', type: 'text', required: true },
        ],
      },
      {
        table: 'notes',
        columns: [
          { name: 'id', type: 'uuid', required: true },
          { name: 'user_id', type: 'uuid', required: true },
          { name: 'title', type: 'text', required: true },
          { name: 'body', type: 'text', required: true },
          { name: 'updated_at', type: 'timestamp', required: true },
        ],
      },
    ],
    endpoints: [
      { method: 'POST', path: '/api/auth/register', auth: false, description: 'Create user account' },
      { method: 'GET', path: '/api/notes', auth: true, description: 'List all notes owned by current user' },
      { method: 'POST', path: '/api/notes', auth: true, description: 'Create and persist a markdown note' },
      { method: 'PATCH', path: '/api/notes/:id', auth: true, description: 'Update note title or body with ownership guard' },
      { method: 'DELETE', path: '/api/notes/:id', auth: true, description: 'Delete note with ownership guard' },
    ],
    screens: [
      { name: 'Notes editor', path: '/notes', description: 'Split markdown editor with tag sidebar' },
    ],
    features: {
      authentication: ['Register and sign in with hashed passwords and bearer JWT'],
      core: ['Create and edit markdown notes', 'Delete owned notes safely'],
      screens: ['Split markdown notes workspace'],
    },
  },
  null,
  2,
);

export const BLUEPRINT_TEMPLATES: BlueprintTemplate[] = [
  {
    id: 'shop',
    name: 'Corner Shop',
    tagline: 'Full-stack store with user auth, catalog, and authenticated order checkout.',
    stackLabel: 'Express · PostgreSQL · JWT',
    tablesCount: 3,
    endpointsCount: 9,
    screensCount: 3,
    json: SAMPLE_BLUEPRINT,
  },
  {
    id: 'saas',
    name: 'TeamPulse Billing',
    tagline: 'Multi-tenant SaaS workspace with member invites and compliance audit trail.',
    stackLabel: 'Next.js · Prisma · JWT',
    tablesCount: 3,
    endpointsCount: 5,
    screensCount: 2,
    json: SAAS_CORE_BLUEPRINT,
  },
  {
    id: 'notes',
    name: 'FieldNotes Vault',
    tagline: 'High-throughput knowledge API with Drizzle ORM schema and owner guards.',
    stackLabel: 'Fastify · Drizzle · JWT',
    tablesCount: 2,
    endpointsCount: 5,
    screensCount: 1,
    json: API_NOTES_BLUEPRINT,
  },
];
