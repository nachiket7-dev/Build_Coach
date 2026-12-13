import { parse } from 'pgsql-ast-parser';
import type { Project } from 'ts-morph';
import type { ProjectFiles } from '../types.js';
import { extractDrizzleSchema } from './orm/drizzle.js';
import { extractMongooseSchema } from './orm/mongoose.js';
import { extractPrismaSchema } from './orm/prisma.js';

export interface TableFact {
  name: string;
  /** column name (lower case) -> type as written */
  columns: Map<string, string>;
  file: string;
  line: number;
}

export interface SchemaFacts {
  tables: Map<string, TableFact>;
  sqlFiles: number;
  schemaFiles: number;
  sources: Array<'sql' | 'prisma' | 'drizzle' | 'mongoose'>;
  /** Statements or files the SQL parser could not read. */
  parseErrors: { file: string; message: string }[];
}

type AnyNode = Record<string, any>;

function lineAt(text: string, offset: number | undefined): number {
  if (offset === undefined) return 1;
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function typeText(dataType: AnyNode | undefined): string {
  if (!dataType) return '';
  if (typeof dataType.name === 'string') return dataType.name;
  if (dataType.kind === 'array' && dataType.arrayOf) return `${typeText(dataType.arrayOf)}[]`;
  return String(dataType.kind ?? '');
}

function statementsOf(sql: string): { list: AnyNode[]; error?: string } {
  try {
    return { list: parse(sql, { locationTracking: true }) as AnyNode[] };
  } catch (error) {
    return { list: [], error: error instanceof Error ? error.message.split('\n')[0] : 'parse error' };
  }
}

/**
 * Replays CREATE TABLE / ALTER TABLE / DROP TABLE across all .sql files in
 * filename order (001_init.sql before 002_orders.sql) to get the final schema.
 * If a file does not parse as a whole, each statement is tried on its own so
 * one unsupported statement (a trigger, say) does not hide the tables around it.
 */
export function extractSchema(files: ProjectFiles, existingProject?: Project): SchemaFacts {
  const facts: SchemaFacts = { tables: new Map(), sqlFiles: 0, schemaFiles: 0, sources: [], parseErrors: [] };
  const sqlPaths = Object.keys(files)
    .filter((p) => p.toLowerCase().endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  for (const file of sqlPaths) {
    facts.sqlFiles++;
    const text = files[file] ?? '';
    const whole = statementsOf(text);
    let statements = whole.list;
    let textOffsets: number[] | null = null;

    if (whole.error) {
      statements = [];
      textOffsets = [];
      let cursor = 0;
      for (const piece of text.split(/;\s*\n/)) {
        const attempt = statementsOf(piece);
        if (attempt.error) facts.parseErrors.push({ file, message: attempt.error });
        for (const st of attempt.list) {
          statements.push(st);
          textOffsets.push(cursor);
        }
        cursor += piece.length + 2;
      }
    }

    statements.forEach((st, index) => {
      const base = textOffsets ? (textOffsets[index] ?? 0) : 0;
      const line = lineAt(text, base + (st._location?.start ?? 0));
      applyStatement(facts, st, file, line);
    });
  }

  if (facts.sqlFiles > 0) facts.sources.push('sql');

  const prisma = extractPrismaSchema(files);
  if (prisma.prismaFiles > 0) {
    facts.sources.push('prisma');
    for (const [k, v] of prisma.tables) if (!facts.tables.has(k)) facts.tables.set(k, v);
  }

  const drizzle = extractDrizzleSchema(files, existingProject);
  if (drizzle.drizzleFiles > 0) {
    facts.sources.push('drizzle');
    for (const [k, v] of drizzle.tables) if (!facts.tables.has(k)) facts.tables.set(k, v);
  }

  const mongoose = extractMongooseSchema(files, existingProject);
  if (mongoose.mongooseFiles > 0) {
    facts.sources.push('mongoose');
    for (const [k, v] of mongoose.tables) if (!facts.tables.has(k)) facts.tables.set(k, v);
  }

  facts.schemaFiles = facts.sqlFiles + prisma.prismaFiles + drizzle.drizzleFiles + mongoose.mongooseFiles;
  return facts;
}

function applyStatement(facts: SchemaFacts, st: AnyNode, file: string, line: number): void {
  switch (st.type) {
    case 'create table': {
      const name = String(st.name?.name ?? '').toLowerCase();
      if (!name) return;
      if (facts.tables.has(name) && st.ifNotExists) return;
      const columns = new Map<string, string>();
      for (const col of st.columns ?? []) {
        if (col.kind === 'column') columns.set(String(col.name?.name ?? '').toLowerCase(), typeText(col.dataType));
      }
      facts.tables.set(name, { name, columns, file, line });
      return;
    }
    case 'alter table': {
      const name = String(st.table?.name ?? '').toLowerCase();
      const table = facts.tables.get(name);
      for (const change of st.changes ?? []) {
        if (change.type === 'rename') {
          const to = String(change.to?.name ?? '').toLowerCase();
          if (table && to) {
            facts.tables.delete(name);
            facts.tables.set(to, { ...table, name: to });
          }
        } else if (table && change.type === 'add column') {
          table.columns.set(String(change.column?.name?.name ?? '').toLowerCase(), typeText(change.column?.dataType));
        } else if (table && change.type === 'drop column') {
          table.columns.delete(String(change.column?.name ?? '').toLowerCase());
        } else if (table && change.type === 'rename column') {
          const from = String(change.column?.name ?? '').toLowerCase();
          const to = String(change.to?.name ?? '').toLowerCase();
          const kept = table.columns.get(from);
          if (kept !== undefined && to) {
            table.columns.delete(from);
            table.columns.set(to, kept);
          }
        } else if (table && change.type === 'alter column' && change.alter?.type === 'set data type') {
          table.columns.set(String(change.column?.name ?? '').toLowerCase(), typeText(change.alter.dataType));
        }
      }
      return;
    }
    case 'drop table': {
      for (const n of st.names ?? []) facts.tables.delete(String(n.name ?? '').toLowerCase());
      return;
    }
    default:
  }
}
