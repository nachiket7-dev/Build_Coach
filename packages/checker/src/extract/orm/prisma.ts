import type { ProjectFiles } from '../../types.js';
import type { TableFact } from '../schema.js';

const PRISMA_TYPE_MAP: Record<string, string> = {
  string: 'text',
  int: 'integer',
  bigint: 'bigint',
  float: 'real',
  decimal: 'numeric',
  boolean: 'boolean',
  datetime: 'timestamp',
  json: 'jsonb',
  bytes: 'bytea',
};

/**
 * Extracts models and columns from `.prisma` schema files, respecting `@@map` and `@map`.
 */
export function extractPrismaSchema(files: ProjectFiles): { tables: Map<string, TableFact>; prismaFiles: number } {
  const tables = new Map<string, TableFact>();
  let prismaFiles = 0;

  for (const [file, text] of Object.entries(files)) {
    if (!file.toLowerCase().endsWith('.prisma')) continue;
    prismaFiles++;
    const lines = text.split('\n');
    let currentModel: { name: string; line: number; columns: Map<string, string> } | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line || line.startsWith('//')) continue;

      const modelMatch = line.match(/^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
      if (modelMatch) {
        currentModel = { name: modelMatch[1]!, line: i + 1, columns: new Map() };
        continue;
      }
      if (currentModel && line.startsWith('}')) {
        const key = currentModel.name.toLowerCase();
        tables.set(key, { name: key, columns: currentModel.columns, file, line: currentModel.line });
        currentModel = null;
        continue;
      }
      if (!currentModel) continue;

      const mapTable = line.match(/^@@map\(\s*["']([^"']+)["']\s*\)/);
      if (mapTable) {
        currentModel.name = mapTable[1]!;
        continue;
      }
      if (line.startsWith('@@')) continue;

      const fieldMatch = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (!fieldMatch) continue;
      const rawField = fieldMatch[1]!;
      const rawType = fieldMatch[2]!.toLowerCase();
      // Skip relation fields (capitalized model types not in PRISMA_TYPE_MAP)
      const mappedBase = PRISMA_TYPE_MAP[rawType];
      if (!mappedBase) continue;

      const colMap = line.match(/@map\(\s*["']([^"']+)["']\s*\)/);
      const colName = (colMap?.[1] ?? rawField).toLowerCase();
      const effectiveType = /@default\(\s*uuid\s*\(\s*\)\s*\)/.test(line) ? 'uuid' : mappedBase;
      currentModel.columns.set(colName, effectiveType);
    }
  }

  return { tables, prismaFiles };
}
