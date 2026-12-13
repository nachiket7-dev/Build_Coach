export const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
export const stripPeriod = (s: string) => s.trim().replace(/[.\s]+$/, '');

export function singular(word: string): string {
  const w = word.toLowerCase();
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.endsWith('ses') || w.endsWith('xes')) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

const FRAMEWORK: Record<string, string> = { express: 'Express', fastify: 'Fastify', next: 'Next.js' };
const DB: Record<string, string> = { postgres: 'PostgreSQL', supabase: 'Supabase', mongo: 'MongoDB' };
const AUTH: Record<string, string> = { jwt: 'JWT sign-in', clerk: 'Clerk sign-in', nextauth: 'NextAuth sign-in' };

export function stackLine(stack: { framework?: string | undefined; db?: string | undefined; auth?: string | undefined } | undefined): string {
  if (!stack) return '';
  const parts = [
    stack.framework ? (FRAMEWORK[stack.framework] ?? stack.framework) : '',
    stack.db ? (DB[stack.db] ?? stack.db) : '',
    stack.auth ? (AUTH[stack.auth] ?? stack.auth) : '',
  ].filter(Boolean);
  return joinList(parts);
}
