import { describe, expect, it } from 'vitest';
import { extractSchema, typeFamily, normalizePath } from '../src/index.js';

describe('extractSchema', () => {
  it('reads tables and columns', () => {
    const facts = extractSchema({
      'db/001.sql': `CREATE TABLE users (id UUID PRIMARY KEY, email VARCHAR(255) NOT NULL);`,
    });
    expect(facts.tables.get('users')?.columns.get('email')).toBe('varchar');
    expect(facts.tables.get('users')?.line).toBe(1);
  });

  it('replays migrations in filename order', () => {
    const facts = extractSchema({
      'migrations/010_drop.sql': `ALTER TABLE orders DROP COLUMN note;`,
      'migrations/002_add.sql': `ALTER TABLE orders ADD COLUMN note TEXT; ALTER TABLE orders ADD COLUMN status TEXT;`,
      'migrations/001_init.sql': `CREATE TABLE orders (id UUID PRIMARY KEY, total INTEGER);`,
    });
    const orders = facts.tables.get('orders')!;
    expect([...orders.columns.keys()].sort()).toEqual(['id', 'status', 'total']);
  });

  it('handles renames and dropped tables', () => {
    const facts = extractSchema({
      '1.sql': `CREATE TABLE a (x INT); CREATE TABLE b (y INT); ALTER TABLE a RENAME COLUMN x TO z; DROP TABLE b;`,
    });
    expect(facts.tables.has('b')).toBe(false);
    expect(facts.tables.get('a')?.columns.has('z')).toBe(true);
  });

  it('still reads the tables around a statement it cannot parse', () => {
    const facts = extractSchema({
      '1.sql': `CREATE TABLE a (x INT);\nTHIS IS NOT SQL AT ALL;\nCREATE TABLE b (y INT);`,
    });
    expect(facts.tables.has('a')).toBe(true);
    expect(facts.tables.has('b')).toBe(true);
    expect(facts.parseErrors.length).toBeGreaterThan(0);
  });

  it('reports when there are no sql files', () => {
    expect(extractSchema({ 'a.ts': '' }).sqlFiles).toBe(0);
  });
});

describe('normalising', () => {
  it('compares column types by family', () => {
    expect(typeFamily('VARCHAR(255) UNIQUE NOT NULL')).toBe('text');
    expect(typeFamily('UUID PRIMARY KEY')).toBe('uuid');
    expect(typeFamily('TIMESTAMP DEFAULT now()')).toBe('timestamp');
    expect(typeFamily('INTEGER NOT NULL')).toBe('integer');
    expect(typeFamily('double precision')).toBe('number');
    expect(typeFamily('character varying')).toBe('text');
    expect(typeFamily('geometry')).toBe('other');
  });

  it('makes equivalent routes compare equal', () => {
    expect(normalizePath('/Orders/:orderId/')).toBe('/orders/:param');
    expect(normalizePath('/orders/{id}')).toBe('/orders/:param');
    expect(normalizePath('orders//x')).toBe('/orders/x');
    expect(normalizePath('/')).toBe('/');
  });
});
