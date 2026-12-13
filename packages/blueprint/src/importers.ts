import { parseBlueprint } from './parse.js';
import { isPlainObject, slugScreenPath } from './normalize.js';
import type { Blueprint, BlueprintEndpoint, BlueprintScreen, BlueprintTable, HttpMethod, Stack } from './schema.js';

export type BlueprintImportResult =
  | { ok: true; blueprint: Blueprint; blueprintJson: string; warnings: string[] }
  | { ok: false; problems: string[] };

const OPENAPI_METHODS: ReadonlyArray<{ key: string; method: HttpMethod }> = [
  { key: 'get', method: 'GET' },
  { key: 'post', method: 'POST' },
  { key: 'put', method: 'PUT' },
  { key: 'patch', method: 'PATCH' },
  { key: 'delete', method: 'DELETE' },
];

const PRISMA_TYPE_MAP: Record<string, string> = {
  string: 'TEXT',
  int: 'INTEGER',
  bigint: 'BIGINT',
  float: 'REAL',
  decimal: 'NUMERIC',
  boolean: 'BOOLEAN',
  datetime: 'TIMESTAMP',
  json: 'JSONB',
  bytes: 'BYTEA',
};

const SKIP_RESOURCE_SEGMENTS = new Set(['api', 'health', 'healthz', 'ready', 'metrics', 'docs', 'swagger']);
const AUTH_RESOURCE_SEGMENTS = new Set(['auth', 'login', 'register', 'signup', 'sign-up', 'signin', 'sign-in', 'logout']);

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function toSnakeCase(name: string): string {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function pluralizeSnake(snake: string): string {
  if (!snake) return 'items';
  if (
    snake.endsWith('ies') ||
    snake.endsWith('ses') ||
    snake.endsWith('xes') ||
    snake.endsWith('ches') ||
    snake.endsWith('shes')
  ) {
    return snake;
  }
  if (snake.endsWith('ss')) return `${snake}es`;
  if (snake.endsWith('us') || snake.endsWith('is') || snake.endsWith('s')) return snake;
  if (snake.endsWith('y') && !/[aeiou]y$/.test(snake)) return `${snake.slice(0, -1)}ies`;
  if (/(x|z|ch|sh)$/.test(snake)) return `${snake}es`;
  return `${snake}s`;
}

function singularWord(word: string): string {
  const lower = word.toLowerCase();
  if (lower.endsWith('ies') && lower.length > 3) return `${lower.slice(0, -3)}y`;
  if (/(ses|xes|ches|shes)$/.test(lower) && lower.length > 3) return lower.slice(0, -2);
  if (lower.endsWith('s') && !/(ss|us|is)$/.test(lower) && lower.length > 1) return lower.slice(0, -1);
  return lower;
}

function humanizeName(raw: string): string {
  const spaced = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return 'Items';
  return spaced
    .split(' ')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function makeScreenCollector() {
  const screens: BlueprintScreen[] = [];
  const usedNames = new Set<string>();
  const usedPaths = new Set<string>();

  function add(name: string, preferredPath?: string, components?: string): void {
    let uniqueName = name.trim() || 'Screen';
    let suffix = 2;
    while (usedNames.has(uniqueName.toLowerCase())) {
      uniqueName = `${name.trim() || 'Screen'} ${suffix++}`;
    }

    let path = preferredPath ? preferredPath.trim() : slugScreenPath(uniqueName);
    if (!path.startsWith('/')) path = `/${path}`;
    let pathSuffix = 2;
    const basePath = path;
    while (usedPaths.has(path.toLowerCase())) {
      path = basePath === '/' ? `/page-${pathSuffix++}` : `${basePath}-${pathSuffix++}`;
    }

    usedNames.add(uniqueName.toLowerCase());
    usedPaths.add(path.toLowerCase());
    screens.push(components ? { name: uniqueName, path, components } : { name: uniqueName, path });
  }

  return { screens, add };
}

function finalizeBlueprint(candidate: Record<string, unknown>, warnings: string[]): BlueprintImportResult {
  const parsed = parseBlueprint(candidate);
  if (!parsed.ok) return { ok: false, problems: parsed.problems };
  return {
    ok: true,
    blueprint: parsed.blueprint,
    blueprintJson: JSON.stringify(parsed.blueprint, null, 2),
    warnings,
  };
}

// ============================================================================
// OpenAPI 3.x importer
// ============================================================================

function convertOpenApiPath(rawPath: string): string {
  const withParams = rawPath.trim().replace(/\{([^}]*)\}/g, (_match, param: string) => {
    const clean = param.trim().replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    return `:${clean || 'id'}`;
  });
  const collapsed = withParams.replace(/\/{2,}/g, '/');
  const prefixed = collapsed.startsWith('/') ? collapsed : `/${collapsed}`;
  return prefixed.length > 1 ? prefixed.replace(/\/+$/, '') : prefixed;
}

function hasSecurityRequirement(sec: unknown): boolean {
  if (!Array.isArray(sec)) return false;
  return sec.some((entry) => isPlainObject(entry) && Object.keys(entry).length > 0);
}

function inferOpenApiAuthProvider(doc: Record<string, unknown>): Stack['auth'] | undefined {
  const components = isPlainObject(doc.components) ? doc.components : undefined;
  const schemes = components && isPlainObject(components.securitySchemes) ? components.securitySchemes : undefined;
  if (!schemes) return undefined;

  let hasBearer = false;
  for (const [name, rawScheme] of Object.entries(schemes)) {
    if (!isPlainObject(rawScheme)) continue;
    const combined = `${name} ${nonEmptyString(rawScheme.description) ?? ''} ${nonEmptyString(rawScheme.bearerFormat) ?? ''}`;
    if (/\bclerk\b/i.test(combined)) return 'clerk';
    if (/\bnext-?auth\b|\bauth\.js\b/i.test(combined)) return 'nextauth';
    if (/\bjwt\b/i.test(combined)) return 'jwt';
    if (rawScheme.type === 'http' && typeof rawScheme.scheme === 'string' && rawScheme.scheme.toLowerCase() === 'bearer') {
      hasBearer = true;
    }
  }
  return hasBearer ? 'jwt' : undefined;
}

function resolveSchemaRef(
  rawSchema: unknown,
  schemas: Record<string, unknown>,
  visited: Set<string>,
): Record<string, unknown> | null {
  if (!isPlainObject(rawSchema)) return null;

  if (typeof rawSchema.$ref === 'string') {
    const match = rawSchema.$ref.match(/^#\/components\/schemas\/(.+)$/);
    if (!match) return null;
    const refName = decodeURIComponent(match[1]!);
    if (visited.has(refName)) return null;
    const target = schemas[refName];
    if (!isPlainObject(target)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(refName);
    return resolveSchemaRef(target, schemas, nextVisited);
  }

  if (Array.isArray(rawSchema.allOf)) {
    const mergedProps: Record<string, unknown> = isPlainObject(rawSchema.properties) ? { ...rawSchema.properties } : {};
    const mergedRequired = new Set<string>(
      Array.isArray(rawSchema.required) ? rawSchema.required.filter((r): r is string => typeof r === 'string') : [],
    );
    for (const part of rawSchema.allOf) {
      const resolvedPart = resolveSchemaRef(part, schemas, visited);
      if (!resolvedPart) continue;
      if (isPlainObject(resolvedPart.properties)) {
        Object.assign(mergedProps, resolvedPart.properties);
      }
      if (Array.isArray(resolvedPart.required)) {
        for (const req of resolvedPart.required) {
          if (typeof req === 'string') mergedRequired.add(req);
        }
      }
    }
    return {
      ...rawSchema,
      type: rawSchema.type ?? 'object',
      properties: mergedProps,
      required: [...mergedRequired],
    };
  }

  const union = Array.isArray(rawSchema.oneOf)
    ? rawSchema.oneOf
    : Array.isArray(rawSchema.anyOf)
      ? rawSchema.anyOf
      : null;
  if (union) {
    for (const option of union) {
      if (isPlainObject(option) && option.type === 'null') continue;
      const resolvedOption = resolveSchemaRef(option, schemas, visited);
      if (resolvedOption) return resolvedOption;
    }
  }

  return rawSchema;
}

function openApiPropToSqlType(
  rawProp: unknown,
  colName: string,
  isRequired: boolean,
  schemas: Record<string, unknown>,
): string {
  const isRef = isPlainObject(rawProp) && typeof rawProp.$ref === 'string';
  const resolved = resolveSchemaRef(rawProp, schemas, new Set());
  let sqlType = 'TEXT';

  if (resolved) {
    const type = typeof resolved.type === 'string' ? resolved.type.toLowerCase() : '';
    const format = typeof resolved.format === 'string' ? resolved.format.toLowerCase() : '';

    if (type === 'string') {
      if (format === 'uuid') sqlType = 'UUID';
      else if (format === 'date-time') sqlType = 'TIMESTAMPTZ';
      else if (format === 'date') sqlType = 'DATE';
      else if (format === 'time') sqlType = 'TIME';
      else if (format === 'email' || format === 'uri' || format === 'url') sqlType = 'VARCHAR(255)';
      else sqlType = 'TEXT';
    } else if (type === 'integer') {
      sqlType = format === 'int64' ? 'BIGINT' : 'INTEGER';
    } else if (type === 'number') {
      if (format === 'float') sqlType = 'REAL';
      else if (format === 'double') sqlType = 'DOUBLE PRECISION';
      else sqlType = 'NUMERIC';
    } else if (type === 'boolean') {
      sqlType = 'BOOLEAN';
    } else if (type === 'array' || type === 'object' || isPlainObject(resolved.properties)) {
      sqlType = isRef && /_?id$/i.test(colName) ? 'UUID' : 'JSONB';
    }
  } else if (isRef) {
    sqlType = /_?id$/i.test(colName) ? 'UUID' : 'JSONB';
  }

  if (colName.toLowerCase() === 'id') return `${sqlType} PRIMARY KEY`;
  if (isRequired) return `${sqlType} NOT NULL`;
  return sqlType;
}

function extractResourceFromPath(path: string): string | null {
  const segments = path.split('/').filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (lower.startsWith(':')) continue;
    if (/^v\d+$/i.test(lower)) continue;
    if (SKIP_RESOURCE_SEGMENTS.has(lower)) continue;
    if (AUTH_RESOURCE_SEGMENTS.has(lower)) return null;
    return lower;
  }
  return null;
}

function isAuthPath(path: string): boolean {
  const segments = path.split('/').filter(Boolean).map((s) => s.toLowerCase());
  return segments.some((s) => AUTH_RESOURCE_SEGMENTS.has(s));
}

function shouldSkipDtoSchema(name: string, schemaNamesLower: Set<string>): boolean {
  if (/^(?:.*Error(?:Response|Dto|Payload)?|ProblemDetails|ValidationError)$/i.test(name)) return true;
  const dtoMatch = name.match(/^(?:Create|Update|Patch|Upsert)?([A-Za-z0-9_]+?)(?:Request|Response|Dto|DTO|Input|Payload)$/);
  if (!dtoMatch) return false;
  const base = dtoMatch[1]!.toLowerCase();
  return schemaNamesLower.has(base) || schemaNamesLower.has(singularWord(base));
}

/**
 * Converts a JSON OpenAPI 3.x specification into a validated Build Coach blueprint.
 */
export function blueprintFromOpenApi(rawText: string): BlueprintImportResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return { ok: false, problems: ['The OpenAPI input is empty. Paste a JSON OpenAPI 3.x specification.'] };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(rawText);
  } catch {
    return { ok: false, problems: ['The OpenAPI specification is not valid JSON.'] };
  }

  if (!isPlainObject(doc)) {
    return { ok: false, problems: ['An OpenAPI specification must be a JSON object.'] };
  }

  const openapiVersion = typeof doc.openapi === 'string' ? doc.openapi.trim() : '';
  if (!/^3\./.test(openapiVersion)) {
    return {
      ok: false,
      problems: ['Expected an OpenAPI 3.x JSON document with an "openapi": "3.x" version field.'],
    };
  }

  if (!isPlainObject(doc.paths)) {
    return { ok: false, problems: ['The OpenAPI document is missing a "paths" object.'] };
  }

  const warnings: string[] = [];
  const info = isPlainObject(doc.info) ? doc.info : {};
  let appName = nonEmptyString(info.title);
  if (!appName) {
    appName = 'Imported API App';
    warnings.push('OpenAPI info.title was missing; defaulted appName to "Imported API App".');
  }

  const description =
    nonEmptyString(info.description) ??
    nonEmptyString(info.summary) ??
    `REST API application imported from ${appName}.`;

  const docHasSecurity = hasSecurityRequirement(doc.security);
  const endpoints: BlueprintEndpoint[] = [];
  const seenEndpoints = new Set<string>();

  for (const [rawPath, pathItem] of Object.entries(doc.paths)) {
    if (!isPlainObject(pathItem)) continue;
    const normalizedPath = convertOpenApiPath(rawPath);

    for (const { key, method } of OPENAPI_METHODS) {
      const op = pathItem[key];
      if (!isPlainObject(op)) continue;

      const endpointKey = `${method} ${normalizedPath}`;
      if (seenEndpoints.has(endpointKey)) {
        warnings.push(`Duplicate endpoint ${endpointKey} skipped.`);
        continue;
      }
      seenEndpoints.add(endpointKey);

      const auth = op.security !== undefined ? hasSecurityRequirement(op.security) : docHasSecurity;
      const rawDesc =
        nonEmptyString(op.summary) ??
        nonEmptyString(op.description) ??
        nonEmptyString(op.operationId) ??
        `${method} ${normalizedPath}`;

      endpoints.push({
        method,
        path: normalizedPath,
        description: rawDesc.replace(/\s+/g, ' ').trim(),
        auth,
      });
    }
  }

  if (endpoints.length === 0) {
    return {
      ok: false,
      problems: ['No supported HTTP operations (GET, POST, PUT, PATCH, DELETE) were found under OpenAPI "paths".'],
    };
  }

  const schemasObj =
    isPlainObject(doc.components) && isPlainObject(doc.components.schemas) ? doc.components.schemas : {};
  const schemaNamesLower = new Set(Object.keys(schemasObj).map((k) => k.toLowerCase()));
  const tableMap = new Map<string, BlueprintTable>();

  for (const [schemaName, rawSchema] of Object.entries(schemasObj)) {
    if (shouldSkipDtoSchema(schemaName, schemaNamesLower)) continue;
    const resolved = resolveSchemaRef(rawSchema, schemasObj, new Set([schemaName]));
    if (!resolved || !isPlainObject(resolved.properties)) continue;

    const props = resolved.properties;
    const propEntries = Object.entries(props);
    if (propEntries.length === 0) continue;

    const requiredSet = new Set<string>(
      Array.isArray(resolved.required) ? resolved.required.filter((r): r is string => typeof r === 'string') : [],
    );

    const tableName = pluralizeSnake(toSnakeCase(schemaName));
    const existing = tableMap.get(tableName);
    const existingColNames = new Set(existing?.columns.map((c) => c.name.toLowerCase()) ?? []);
    const columns = existing ? [...existing.columns] : [];

    for (const [propName, propSchema] of propEntries) {
      const colName = toSnakeCase(propName) || propName;
      if (existingColNames.has(colName.toLowerCase())) continue;
      existingColNames.add(colName.toLowerCase());
      columns.push({
        name: colName,
        type: openApiPropToSqlType(propSchema, colName, requiredSet.has(propName), schemasObj),
      });
    }

    tableMap.set(tableName, { table: tableName, columns });
  }

  const pathResources: string[] = [];
  const seenResources = new Set<string>();
  for (const ep of endpoints) {
    const res = extractResourceFromPath(ep.path);
    if (!res) continue;
    const snake = pluralizeSnake(toSnakeCase(res));
    if (!seenResources.has(snake)) {
      seenResources.add(snake);
      pathResources.push(snake);
    }
  }

  if (tableMap.size === 0) {
    for (const res of pathResources) {
      tableMap.set(res, {
        table: res,
        columns: [
          { name: 'id', type: 'UUID PRIMARY KEY' },
          { name: 'name', type: 'TEXT NOT NULL' },
          { name: 'created_at', type: 'TIMESTAMPTZ DEFAULT now()' },
        ],
      });
    }
    if (tableMap.size > 0) {
      warnings.push('No object schemas found in components.schemas; inferred starter tables from API resource paths.');
    }
  }

  const tables = [...tableMap.values()];
  const screenCollector = makeScreenCollector();
  screenCollector.add('Home', '/', `${appName} overview and navigation`);

  const hasAuth = endpoints.some((ep) => ep.auth || isAuthPath(ep.path));
  if (hasAuth) {
    screenCollector.add('Login', '/login', 'Sign-in and registration form');
  }

  const screenResources = pathResources.length > 0 ? pathResources : tables.map((t) => t.table);
  for (const resource of screenResources) {
    const label = humanizeName(resource);
    screenCollector.add(label, slugScreenPath(label), `${label} list, create form, and detail actions`);
  }

  const inferredAuth = inferOpenApiAuthProvider(doc);
  const stack: Stack = {};
  if (inferredAuth) {
    stack.auth = inferredAuth;
  } else if (hasAuth) {
    stack.auth = 'jwt';
  }

  const authFeatures = endpoints.filter((ep) => isAuthPath(ep.path)).map((ep) => ep.description);
  if (authFeatures.length === 0 && hasAuth) {
    authFeatures.push('Authenticate users before accessing protected endpoints');
  }
  const coreFeatures = [...new Set(endpoints.filter((ep) => !isAuthPath(ep.path)).map((ep) => ep.description))];

  const candidate: Record<string, unknown> = {
    appName,
    description,
    ...(Object.keys(stack).length > 0 ? { stack } : {}),
    features: {
      authentication: authFeatures,
      core: coreFeatures,
      admin: [],
      optional: [],
    },
    schema: tables,
    endpoints,
    screens: screenCollector.screens,
  };

  return finalizeBlueprint(candidate, warnings);
}

// ============================================================================
// Prisma & SQL Schema importer
// ============================================================================

function stripComments(source: string, style: 'prisma' | 'sql'): string {
  let out = '';
  let i = 0;
  let quote: '"' | "'" | '`' | null = null;

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === '\\' && quote !== "'" && i + 1 < source.length) {
        out += source[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === "'" && quote === "'" && next === "'") {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'" || (style === 'sql' && ch === '`')) {
      quote = ch;
      out += ch;
      i++;
      continue;
    }

    if ((style === 'prisma' && ch === '/' && next === '/') || (style === 'sql' && ch === '-' && next === '-')) {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function findMatchingDelimiter(text: string, openIndex: number, openChar: '(' | '{', closeChar: ')' | '}'): number {
  let depth = 0;
  let quote: '"' | "'" | '`' | null = null;

  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (quote) {
      if (ch === '\\' && quote !== "'" && i + 1 < text.length) {
        i++;
        continue;
      }
      if (ch === "'" && quote === "'" && next === "'") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }

    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parsePrismaBlocks(cleanText: string): {
  tables: BlueprintTable[];
  db?: Stack['db'];
  warnings: string[];
} {
  const warnings: string[] = [];
  const enumNames = new Set<string>();
  const modelBlocks: Array<{ modelName: string; body: string }> = [];

  for (const match of cleanText.matchAll(/\benum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)) {
    enumNames.add(match[1]!.toLowerCase());
  }

  const modelRegex = /\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  for (const match of cleanText.matchAll(modelRegex)) {
    const modelName = match[1]!;
    const openBrace = (match.index ?? 0) + match[0].lastIndexOf('{');
    const closeBrace = findMatchingDelimiter(cleanText, openBrace, '{', '}');
    if (closeBrace === -1) continue;
    modelBlocks.push({ modelName, body: cleanText.slice(openBrace + 1, closeBrace) });
  }

  const modelNames = new Set(modelBlocks.map((m) => m.modelName.toLowerCase()));

  let db: Stack['db'];
  const providerMatch = cleanText.match(/\bdatasource\s+[A-Za-z_][A-Za-z0-9_]*\s*\{[\s\S]*?\bprovider\s*=\s*["']([^"']+)["']/);
  if (providerMatch) {
    const provider = providerMatch[1]!.toLowerCase();
    if (provider === 'postgresql' || provider === 'postgres') db = 'postgres';
    else if (provider === 'mongodb') db = 'mongo';
  }

  const tables: BlueprintTable[] = [];
  const seenTables = new Set<string>();

  for (const { modelName, body } of modelBlocks) {
    let tableName = modelName.toLowerCase();
    const columns: BlueprintTable['columns'] = [];
    const seenCols = new Set<string>();

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;

      const mapTable = line.match(/^@@map\(\s*(?:name\s*:\s*)?["']([^"']+)["']\s*\)/);
      if (mapTable) {
        tableName = mapTable[1]!.trim();
        continue;
      }
      if (line.startsWith('@@')) continue;

      const fieldMatch = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\])?(\?)?(.*)$/);
      if (!fieldMatch) continue;

      const rawField = fieldMatch[1]!;
      const rawType = fieldMatch[2]!;
      const isList = fieldMatch[3] === '[]';
      const isOptional = fieldMatch[4] === '?';
      const attrs = fieldMatch[5] ?? '';
      const lowerType = rawType.toLowerCase();

      if (modelNames.has(lowerType) || /@relation\b/.test(attrs)) continue;

      let baseSqlType = PRISMA_TYPE_MAP[lowerType];
      if (!baseSqlType && enumNames.has(lowerType)) {
        baseSqlType = 'TEXT';
      }
      if (!baseSqlType) {
        if (!isList) warnings.push(`Skipped unsupported Prisma field type "${rawType}" on ${modelName}.${rawField}.`);
        continue;
      }

      if (lowerType === 'string' && /@default\(\s*uuid\s*\(\s*\)\s*\)|@db\.Uuid\b/i.test(attrs)) {
        baseSqlType = 'UUID';
      }
      if (isList) {
        baseSqlType = `${baseSqlType}[]`;
      }

      const qualifiers: string[] = [baseSqlType];
      if (/@id\b/.test(attrs)) qualifiers.push('PRIMARY KEY');
      else {
        if (/@unique\b/.test(attrs)) qualifiers.push('UNIQUE');
        if (!isOptional) qualifiers.push('NOT NULL');
      }

      const colMap = attrs.match(/@map\(\s*(?:name\s*:\s*)?["']([^"']+)["']\s*\)/);
      const colName = colMap ? colMap[1]!.trim() : rawField;

      if (seenCols.has(colName.toLowerCase())) continue;
      seenCols.add(colName.toLowerCase());
      columns.push({ name: colName, type: qualifiers.join(' ') });
    }

    if (columns.length === 0) {
      warnings.push(`Skipped Prisma model "${modelName}" because it had no scalar columns.`);
      continue;
    }

    const key = tableName.toLowerCase();
    if (seenTables.has(key)) {
      warnings.push(`Duplicate table "${tableName}" skipped.`);
      continue;
    }
    seenTables.add(key);
    tables.push({ table: tableName, columns });
  }

  return { tables, ...(db ? { db } : {}), warnings };
}

function unquoteSqlIdent(ident: string): string {
  const trimmed = ident.trim();
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | '`' | '[' | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if ((quote === '[' && ch === ']') || (quote !== '[' && ch === quote)) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'" || ch === '`' || ch === '[') {
      quote = ch;
    } else if (ch === '.') {
      if (current) parts.push(current);
      current = '';
    } else if (!/\s/.test(ch)) {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return (parts[parts.length - 1] ?? trimmed).trim();
}

function splitTopLevelSqlItems(body: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let quote: '"' | "'" | '`' | null = null;
  let start = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    const next = body[i + 1];

    if (quote) {
      if (ch === "'" && quote === "'" && next === "'") {
        i++;
        continue;
      }
      if (ch === '\\' && quote !== "'" && i + 1 < body.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      if (depth > 0) depth--;
    } else if (ch === ',' && depth === 0) {
      items.push(body.slice(start, i));
      start = i + 1;
    }
  }
  items.push(body.slice(start));
  return items;
}

const SQL_TABLE_CONSTRAINT_RE =
  /^(?:constraint\b|primary\s+key\b|foreign\s+key\b|exclude\b|like\b|fulltext\b|spatial\b|check\s*\(|unique\s*(?:\(|key\b|index\b)|index\b|key\s+(?:[A-Za-z_"`[\]][A-Za-z0-9_$"`[\]]*\s*)?\()/i;

function parseSqlColumnDef(rawItem: string): { name: string; type: string } | null {
  const item = rawItem.trim();
  if (!item || SQL_TABLE_CONSTRAINT_RE.test(item)) return null;

  let colName = '';
  let rest = '';

  const quotedMatch = item.match(/^(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\])\s*(.*)$/s);
  if (quotedMatch) {
    colName = (quotedMatch[1] ?? quotedMatch[2] ?? quotedMatch[3] ?? '').trim();
    rest = quotedMatch[4] ?? '';
  } else {
    const bareMatch = item.match(/^([A-Za-z_][A-Za-z0-9_$]*)\s*(.*)$/s);
    if (!bareMatch) return null;
    colName = bareMatch[1]!;
    rest = bareMatch[2] ?? '';
  }

  if (!colName) return null;
  const type = rest.replace(/\s+/g, ' ').trim() || 'TEXT';
  return { name: colName, type };
}

function parseSqlTables(cleanText: string): { tables: BlueprintTable[]; warnings: string[] } {
  const warnings: string[] = [];
  const tables: BlueprintTable[] = [];
  const seenTables = new Set<string>();

  const createRegex =
    /\bcreate\s+(?:temp(?:orary)?\s+)?table\s+(?:if\s+not\s+exists\s+)?((?:(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_$]*))\s*\(/gi;

  for (const match of cleanText.matchAll(createRegex)) {
    const rawTableName = match[1]!;
    const tableName = unquoteSqlIdent(rawTableName).toLowerCase();
    const openParen = (match.index ?? 0) + match[0].lastIndexOf('(');
    const closeParen = findMatchingDelimiter(cleanText, openParen, '(', ')');
    if (closeParen === -1) {
      warnings.push(`Skipped SQL table "${tableName}" due to unbalanced parentheses.`);
      continue;
    }

    const body = cleanText.slice(openParen + 1, closeParen);
    const columns: BlueprintTable['columns'] = [];
    const seenCols = new Set<string>();

    for (const rawItem of splitTopLevelSqlItems(body)) {
      const col = parseSqlColumnDef(rawItem);
      if (!col) continue;
      if (seenCols.has(col.name.toLowerCase())) continue;
      seenCols.add(col.name.toLowerCase());
      columns.push(col);
    }

    if (columns.length === 0) {
      warnings.push(`Skipped SQL table "${tableName}" because no columns were found.`);
      continue;
    }

    if (seenTables.has(tableName)) {
      warnings.push(`Duplicate SQL table "${tableName}" skipped.`);
      continue;
    }
    seenTables.add(tableName);
    tables.push({ table: tableName, columns });
  }

  return { tables, warnings };
}

/**
 * Deterministically parses a Prisma schema (`model Name { ... }`) or SQL
 * `CREATE TABLE` migration text into a validated Build Coach blueprint with
 * REST CRUD endpoints and UI screens with paths.
 */
export function blueprintFromSchemaText(rawText: string, appNameHint?: string): BlueprintImportResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return {
      ok: false,
      problems: ['Schema text is empty. Paste a Prisma schema or SQL CREATE TABLE statements.'],
    };
  }

  const cleanPrisma = stripComments(rawText, 'prisma');
  const cleanSql = stripComments(rawText, 'sql');

  const looksLikePrisma = /\bmodel\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(cleanPrisma);
  const looksLikeSql = /\bcreate\s+(?:temp(?:orary)?\s+)?table\b/i.test(cleanSql);

  if (!looksLikePrisma && !looksLikeSql) {
    return {
      ok: false,
      problems: ['Could not find any Prisma "model" definitions or SQL "CREATE TABLE" statements.'],
    };
  }

  let tables: BlueprintTable[] = [];
  let warnings: string[] = [];
  let inferredDb: Stack['db'] | undefined;

  if (looksLikePrisma) {
    const prisma = parsePrismaBlocks(cleanPrisma);
    tables = prisma.tables;
    warnings = prisma.warnings;
    inferredDb = prisma.db;
  } else {
    const sql = parseSqlTables(cleanSql);
    tables = sql.tables;
    warnings = sql.warnings;
    inferredDb = 'postgres';
  }

  if (tables.length === 0) {
    return {
      ok: false,
      problems: [
        warnings[0] ?? 'No valid tables with columns could be extracted from the provided schema.',
      ],
    };
  }

  const endpoints: BlueprintEndpoint[] = [];
  const screenCollector = makeScreenCollector();
  const seenResources = new Set<string>();

  for (const table of tables) {
    const resource = table.table.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'items';
    if (!seenResources.has(resource)) {
      seenResources.add(resource);
      const basePath = `/api/${resource}`;
      const one = singularWord(resource);
      endpoints.push(
        { method: 'GET', path: basePath, description: `List ${resource}`, auth: false },
        { method: 'GET', path: `${basePath}/:id`, description: `Get ${one} by id`, auth: false },
        { method: 'POST', path: basePath, description: `Create ${one}`, auth: false },
        { method: 'PATCH', path: `${basePath}/:id`, description: `Update ${one}`, auth: false },
        { method: 'DELETE', path: `${basePath}/:id`, description: `Delete ${one}`, auth: false },
      );
    }

    const screenName = humanizeName(table.table);
    screenCollector.add(screenName, slugScreenPath(screenName), `${screenName} table, search filter, and create/edit form`);
  }

  const appName = nonEmptyString(appNameHint) ?? 'Imported Schema App';
  const description = `Database-backed application for ${tables.map((t) => t.table).join(', ')} with REST CRUD endpoints.`;

  const candidate: Record<string, unknown> = {
    appName,
    description,
    ...(inferredDb ? { stack: { db: inferredDb } } : {}),
    features: {
      authentication: [],
      core: tables.map((t) => `Manage ${t.table}`),
      admin: [],
      optional: [],
    },
    schema: tables,
    endpoints,
    screens: screenCollector.screens,
  };

  return finalizeBlueprint(candidate, warnings);
}
