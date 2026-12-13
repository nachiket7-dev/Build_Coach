import type { TypeFamily } from './types.js';

/**
 * Makes two spellings of the same route comparable:
 * /Orders/:orderId/  and  /orders/{id}  both become  /orders/:param
 */
export function normalizePath(path: string): string {
  let s = path.trim().toLowerCase();
  s = s.replace(/\{[^}]*\}/g, ':param').replace(/:[a-z0-9_]+\??/g, ':param');
  s = s.replace(/\/{2,}/g, '/');
  if (!s.startsWith('/')) s = '/' + s;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}

export function joinPaths(...parts: string[]): string {
  return normalizePath(parts.filter((p) => p !== '').join('/'));
}

const FAMILIES: Array<[RegExp, TypeFamily]> = [
  [/^uuid\b/, 'uuid'],
  [/^(timestamp|timestamptz|datetime|date|time)\b/, 'timestamp'],
  [/^(boolean|bool)\b/, 'boolean'],
  [/^(jsonb|json)\b/, 'json'],
  [/^(bigserial|smallserial|serial|bigint|smallint|integer|int2|int4|int8|int)\b/, 'integer'],
  [/^(numeric|decimal|real|float4|float8|float|double)\b/, 'number'],
  [/^(character|varchar|citext|bpchar|text|char|string)\b/, 'text'],
];

/** Compares column types by family (text, integer, ...) instead of exact spelling. */
export function typeFamily(type: string): TypeFamily {
  const t = type.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return 'other';
  for (const [pattern, family] of FAMILIES) if (pattern.test(t)) return family;
  return 'other';
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}
