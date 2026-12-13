import { Node, Project, SyntaxKind } from 'ts-morph';
import type { ProjectFiles } from '../../types.js';
import type { TableFact } from '../schema.js';
import { createTsProject } from '../ts-project.js';

const MONGOOSE_TYPE_MAP: Record<string, string> = {
  String: 'text',
  Number: 'number',
  Boolean: 'boolean',
  Date: 'timestamp',
  ObjectId: 'uuid',
  'Schema.Types.ObjectId': 'uuid',
  'mongoose.Schema.Types.ObjectId': 'uuid',
  Mixed: 'json',
};

function pluralLower(name: string): string {
  const n = name.toLowerCase();
  if (n.endsWith('s')) return n;
  return n + 's';
}

/**
 * Extracts Mongoose schemas (`new Schema({...})` + `mongoose.model('Order', schema)`).
 */
export function extractMongooseSchema(files: ProjectFiles, existingProject?: Project): { tables: Map<string, TableFact>; mongooseFiles: number } {
  const project = existingProject ?? createTsProject(files);
  const tables = new Map<string, TableFact>();
  const matchedFiles = new Set<string>();

  for (const sf of project.getSourceFiles()) {
    const file = sf.getFilePath().replace(/^\//, '');
    const schemas = new Map<string, { columns: Map<string, string>; line: number }>();

    const parseSchemaObj = (obj: Node): Map<string, string> => {
      const cols = new Map<string, string>();
      cols.set('_id', 'uuid');
      cols.set('id', 'uuid');
      if (!Node.isObjectLiteralExpression(obj)) return cols;
      for (const prop of obj.getProperties()) {
        if (!Node.isPropertyAssignment(prop)) continue;
        const name = prop.getName().replace(/['"]/g, '').toLowerCase();
        const init = prop.getInitializer();
        if (!init) continue;
        let typeStr = 'other';
        if (Node.isObjectLiteralExpression(init)) {
          const typeProp = init.getProperty('type');
          if (typeProp && Node.isPropertyAssignment(typeProp)) {
            const t = typeProp.getInitializer()?.getText() ?? '';
            typeStr = MONGOOSE_TYPE_MAP[t] ?? t.toLowerCase();
          }
        } else {
          const t = init.getText();
          typeStr = MONGOOSE_TYPE_MAP[t] ?? t.toLowerCase();
        }
        cols.set(name, typeStr);
      }
      return cols;
    };

    for (const vd of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      const init = vd.getInitializer();
      if (!init || !Node.isNewExpression(init)) continue;
      const expr = init.getExpression().getText();
      if (expr !== 'Schema' && expr !== 'mongoose.Schema') continue;
      const arg = init.getArguments()[0];
      if (!arg) continue;
      schemas.set(vd.getName(), { columns: parseSchemaObj(arg), line: vd.getStartLineNumber() });
    }

    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression().getText();
      if (expr !== 'mongoose.model' && expr !== 'model') continue;
      const args = call.getArguments();
      const nameArg = args[0];
      const schemaArg = args[1];
      if (!nameArg || !Node.isStringLiteral(nameArg)) continue;
      matchedFiles.add(file);
      const collection = pluralLower(nameArg.getLiteralText());
      const cols = schemaArg && Node.isIdentifier(schemaArg)
        ? (schemas.get(schemaArg.getText())?.columns ?? new Map([['id', 'uuid']]))
        : schemaArg && Node.isNewExpression(schemaArg) && schemaArg.getArguments()[0]
          ? parseSchemaObj(schemaArg.getArguments()[0]!)
          : new Map([['id', 'uuid']]);
      tables.set(collection, { name: collection, columns: cols, file, line: call.getStartLineNumber() });
    }
  }

  return { tables, mongooseFiles: matchedFiles.size };
}
