import { Node, Project, SyntaxKind } from 'ts-morph';
import type { ProjectFiles } from '../types.js';
import { createTsProject } from './ts-project.js';

export type ChunkKind = 'route_handler' | 'middleware' | 'schema_model' | 'react_component' | 'function';

export interface CodeChunk {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  kind: ChunkKind;
  symbolName: string;
  code: string;
  /** Compact summary of APIs, SQL/ORM calls, and JSX elements inside this chunk. */
  astSummary: string;
}

const DEFAULT_MAX_CHARS = 1800;
const MERGE_THRESHOLD_CHARS = 320;
const ROUTE_CALL_RE = /^(get|post|put|patch|delete|all|route|use)$/;

function summarizeAst(node: Node): string {
  const calls = new Set<string>();
  for (const call of node.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression().getText().replace(/\s+/g, '');
    if (expr.length <= 40) calls.add(expr);
    if (calls.size >= 10) break;
  }
  return [...calls].join(', ');
}

function classifyDeclaration(name: string, text: string): ChunkKind {
  if (/(router|app)\.(get|post|put|patch|delete|route)\s*\(/i.test(text)) return 'route_handler';
  if (/(auth|jwt|verify|middleware|next\s*\(\s*\))/i.test(name + ' ' + text)) return 'middleware';
  if (/(pgTable|mysqlTable|sqliteTable|mongoose\.model|new\s+Schema)/i.test(text)) return 'schema_model';
  if (/<[A-Z][A-Za-z0-9]*|<div|<form|<button|<table|<Route/.test(text)) return 'react_component';
  return 'function';
}

/**
 * cAST-inspired structural AST chunker:
 * Splits TypeScript/JavaScript source files along AST declaration and route boundaries
 * rather than arbitrary line/token boundaries, and merges tiny adjacent siblings.
 */
export function extractCodeChunks(
  files: ProjectFiles,
  existingProject?: Project,
  maxChars = DEFAULT_MAX_CHARS,
): CodeChunk[] {
  const project = existingProject ?? createTsProject(files);
  const out: CodeChunk[] = [];

  for (const sf of project.getSourceFiles()) {
    const file = sf.getFilePath().replace(/^\//, '');
    const rawPieces: Array<{ startLine: number; endLine: number; kind: ChunkKind; symbolName: string; code: string; astSummary: string }> = [];

    // 1. Collect top-level functions, classes, and exported/route variable statements
    for (const st of sf.getStatements()) {
      const code = st.getText();
      if (!code.trim() || Node.isImportDeclaration(st)) continue;

      const startLine = st.getStartLineNumber();
      const endLine = st.getEndLineNumber();

      if (Node.isFunctionDeclaration(st)) {
        const name = st.getName() ?? 'anonymous';
        rawPieces.push({
          startLine,
          endLine,
          kind: classifyDeclaration(name, code),
          symbolName: name,
          code: code.slice(0, maxChars),
          astSummary: summarizeAst(st),
        });
        continue;
      }

      if (Node.isVariableStatement(st)) {
        const decl = st.getDeclarations()[0];
        const name = decl?.getName() ?? 'var';
        rawPieces.push({
          startLine,
          endLine,
          kind: classifyDeclaration(name, code),
          symbolName: name,
          code: code.slice(0, maxChars),
          astSummary: summarizeAst(st),
        });
        continue;
      }

      if (Node.isExpressionStatement(st)) {
        const expr = st.getExpression();
        let symbolName = 'statement';
        if (Node.isCallExpression(expr)) {
          const callee = expr.getExpression();
          if (Node.isPropertyAccessExpression(callee) && ROUTE_CALL_RE.test(callee.getName())) {
            const firstArg = expr.getArguments()[0];
            const pathHint = firstArg && Node.isStringLiteral(firstArg) ? firstArg.getLiteralText() : '';
            symbolName = `${callee.getName().toUpperCase()} ${pathHint}`.trim();
          } else {
            symbolName = callee.getText().slice(0, 40);
          }
        }
        rawPieces.push({
          startLine,
          endLine,
          kind: classifyDeclaration(symbolName, code),
          symbolName,
          code: code.slice(0, maxChars),
          astSummary: summarizeAst(st),
        });
        continue;
      }

      rawPieces.push({
        startLine,
        endLine,
        kind: classifyDeclaration('block', code),
        symbolName: file.split('/').pop() ?? file,
        code: code.slice(0, maxChars),
        astSummary: summarizeAst(st),
      });
    }

    // 2. Greedy sibling merge (cAST merge pass) for small contiguous chunks under maxChars
    const merged: typeof rawPieces = [];
    for (const piece of rawPieces) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.kind === piece.kind &&
        prev.code.length < MERGE_THRESHOLD_CHARS &&
        prev.code.length + piece.code.length + 2 <= maxChars
      ) {
        prev.endLine = piece.endLine;
        prev.code = `${prev.code}\n${piece.code}`;
        prev.symbolName = prev.symbolName === piece.symbolName ? prev.symbolName : `${prev.symbolName}, ${piece.symbolName}`.slice(0, 80);
        prev.astSummary = [prev.astSummary, piece.astSummary].filter(Boolean).join(', ').slice(0, 140);
      } else {
        merged.push({ ...piece });
      }
    }

    merged.forEach((m, i) => {
      out.push({
        id: `${file}:${m.startLine}-${m.endLine}#${i}`,
        file,
        startLine: m.startLine,
        endLine: m.endLine,
        kind: m.kind,
        symbolName: m.symbolName,
        code: m.code,
        astSummary: m.astSummary,
      });
    });
  }

  // 3. Also chunk .sql and .prisma files at CREATE TABLE / model boundaries
  for (const [file, text] of Object.entries(files)) {
    if (!/\.(sql|prisma)$/i.test(file)) continue;
    const blocks = text.split(/\n{2,}/).filter((b) => b.trim().length > 0);
    let lineCursor = 1;
    blocks.forEach((block, i) => {
      const lines = block.split('\n').length;
      const match = block.match(/(?:CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|model\s+)([A-Za-z_][A-Za-z0-9_]*)/i);
      out.push({
        id: `${file}:${lineCursor}#${i}`,
        file,
        startLine: lineCursor,
        endLine: lineCursor + lines - 1,
        kind: 'schema_model',
        symbolName: match?.[1] ?? file,
        code: block.slice(0, maxChars),
        astSummary: match?.[1] ? `schema:${match[1]}` : 'schema',
      });
      lineCursor += lines + 1;
    });
  }

  return out;
}
