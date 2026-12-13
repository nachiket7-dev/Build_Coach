import { BlueprintSchema, type Blueprint } from './schema.js';
import { normalizeBlueprintInput } from './normalize.js';

export type ParseResult =
  | { ok: true; blueprint: Blueprint }
  | { ok: false; problems: string[] };

const FIELD_NAMES: Record<string, string> = {
  appName: 'the app name',
  description: 'the description',
  schema: 'the database tables ("schema")',
  endpoints: 'the API endpoints',
  screens: 'the screens',
  features: 'the features',
};

/** Turns an issue path like endpoints.2.path into words a non-coder can act on. */
function describePath(path: PropertyKey[]): string {
  if (path.length === 0) return 'The blueprint';
  const [first, ...rest] = path.map(String);
  const label = FIELD_NAMES[first ?? ''] ?? `"${first}"`;
  if (rest.length === 0) return label.charAt(0).toUpperCase() + label.slice(1);
  const index = Number(rest[0]);
  const where = Number.isInteger(index) ? `item ${index + 1} of ${label}` : `${label}, ${rest[0]}`;
  const detail = rest.slice(Number.isInteger(index) ? 1 : 1).join(' > ');
  return (where.charAt(0).toUpperCase() + where.slice(1)) + (detail ? ` (${detail})` : '');
}

/**
 * Accepts the JSON text or an already-parsed value.
 * Never throws: problems come back as plain sentences.
 */
export function parseBlueprint(input: unknown): ParseResult {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, problems: ['That is not valid JSON. Paste the whole blueprint file, starting with { and ending with }.'] };
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, problems: ['A blueprint is a JSON object, starting with { and ending with }.'] };
  }

  const normalized = normalizeBlueprintInput(value as Record<string, unknown>);
  const result = BlueprintSchema.safeParse(normalized);
  if (result.success) return { ok: true, blueprint: result.data };

  const problems = result.error.issues.slice(0, 8).map((issue) => {
    const missing = issue.code === 'invalid_type' && issue.message.toLowerCase().includes('received undefined');
    const reason = missing ? 'is missing' : issue.message.replace(/^Invalid input: /, '');
    return `${describePath(issue.path)} ${reason}.`;
  });
  return { ok: false, problems };
}
