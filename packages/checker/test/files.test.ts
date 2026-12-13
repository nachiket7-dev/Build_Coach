import { describe, expect, it } from 'vitest';
import { prepareFiles, looksSecret } from '../src/index.js';

describe('prepareFiles', () => {
  it('removes a single shared top-level folder', () => {
    const { files, rootStripped } = prepareFiles({ 'shop/package.json': '{}', 'shop/src/a.ts': 'x' });
    expect(rootStripped).toBe('shop');
    expect(Object.keys(files).sort()).toEqual(['package.json', 'src/a.ts']);
  });

  it('skips junk folders and keeps only readable file types', () => {
    const { files, skippedIgnored } = prepareFiles({
      'node_modules/x/index.js': 'x',
      'src/a.ts': 'x',
      'logo.png': 'x',
      'db/1.sql': 'x',
    });
    expect(Object.keys(files).sort()).toEqual(['db/1.sql', 'src/a.ts']);
    expect(skippedIgnored).toBe(1);
  });

  it('never keeps secret files, but allows .env.example', () => {
    const out = prepareFiles({ '.env': 'SECRET=1', '.env.production': 'X=1', '.env.example': 'X=', 'keys/id_rsa': 'k', 'a.ts': 'x' });
    expect(out.skippedSecrets.sort()).toEqual(['.env', '.env.production', 'keys/id_rsa']);
    expect(Object.keys(out.files)).toEqual(['a.ts']);
    expect(looksSecret('.env.example')).toBe(false);
  });
});
