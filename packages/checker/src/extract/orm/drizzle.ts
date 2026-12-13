import { Node, Project, SyntaxKind } from 'ts-morph';
import type { ProjectFiles } from '../../types.js';
import type { TableFact } from '../schema.js';
import { createTsProject } from '../ts-project.js';

const DRIZZLE_TABLE_FNS = new Set(['pgTable', 'mysqlTable', 'sqliteTable']);
const DRIZZLE_TYPE_MAP: Record<string, string> = {
  uuid: 'uuid',
  text: 'text',
  varchar: 'varchar',
  char: 'char',
  integer: 'integer',
  int: 'integer',
  serial: 'integer',
  bigserial: 'bigint',
  bigint: 'bigint',
  smallint: 'integer',
  real: 'real',
  doublePrecision: 'real',
  numeric: 'numeric',
  decimal: 'numeric',
  boolean: 'boolean',
  timestamp: 'timestamp',
  date: 'timestamp',
  json: 'json',
  jsonb: 'jsonb',
};

/**
 * Extracts Drizzle ORM tables defined via `pgTable('name', { ... })`,
 * `mysqlTable(...)`, or `sqliteTable(...)`.
 */
export function extractDrizzleSchema(files: ProjectFiles, existingProject?: Project): { tables: Map<string, TableFact>; drizzleFiles: number } {
  const project = existingProject ?? createTsProject(files);
  const tables = new Map<string, TableFact>();
  const matchedFiles = new Set<string>();

  for (const sf of project.getSourceFiles()) {
    const file = sf.getFilePath().replace(/^\//, '');
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const fnName = call.getExpression().getText();
      if (!DRIZZLE_TABLE_FNS.has(fnName)) continue;

      const args = call.getArguments();
      const nameArg = args[0];
      const colsArg = args[1];
      if (!nameArg || !Node.isStringLiteral(nameArg) || !colsArg || !Node.isObjectLiteralExpression(colsArg)) continue;

      matchedFiles.add(file);
      const tableName = nameArg.getLiteralText().toLowerCase();
      const columns = new Map<string, string>();

      for (const prop of colsArg.getProperties()) {
        if (!Node.isPropertyAssignment(prop)) continue;
        const propName = prop.getName().replace(/['"]/g, '');
        const init = prop.getInitializer();
        if (!init) continue;
        const text = init.getText();
        const builderMatch = text.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(?:['"]([^'"]+)['"])?/);
        const builderFn = builderMatch?.[1] ?? '';
        const colSqlName = (builderMatch?.[2] ?? propName).toLowerCase();
        const colType = DRIZZLE_TYPE_MAP[builderFn] ?? builderFn.toLowerCase();
        columns.set(colSqlName, colType);
      }

      tables.set(tableName, { name: tableName, columns, file, line: call.getStartLineNumber() });
    }
  }

  return { tables, drizzleFiles: matchedFiles.size };
}
