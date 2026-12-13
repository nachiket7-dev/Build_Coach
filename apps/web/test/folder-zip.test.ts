import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { packFolderAsZip } from '../src/folder-zip.js';

function fakeFileList(entries: Record<string, string>): FileList {
  const list = Object.entries(entries).map(([relPath, content]) => {
    const f = new File([content], relPath.split('/').pop() ?? relPath, { type: 'text/plain' });
    Object.defineProperty(f, 'webkitRelativePath', { value: relPath });
    return f;
  });
  return list as unknown as FileList;
}

describe('packFolderAsZip', () => {
  it('excludes node_modules, .git, and secret files before zipping', async () => {
    const packed = await packFolderAsZip(
      fakeFileList({
        'my-shop/package.json': '{"name":"shop"}',
        'my-shop/src/index.ts': 'export const ok = true;',
        'my-shop/.env': 'JWT_SECRET=supersecret',
        'my-shop/.env.example': 'JWT_SECRET=',
        'my-shop/keys/id_rsa': 'PRIVATE KEY',
        'my-shop/node_modules/express/index.js': 'ignored',
        'my-shop/.git/HEAD': 'ref: refs/heads/main',
      }),
    );

    expect(packed.included).toBe(2);
    expect(packed.skippedSecrets).toBe(2);
    expect(packed.skippedIgnored).toBe(3);

    const unzipped = unzipSync(new Uint8Array(await packed.file.arrayBuffer()));
    const names = Object.keys(unzipped).sort();
    expect(names).toEqual(['my-shop/package.json', 'my-shop/src/index.ts']);
    expect(strFromU8(unzipped['my-shop/src/index.ts']!)).toBe('export const ok = true;');
  });

  it('includes root and docs/ blueprint.json / openapi.json while still blocking secrets and ignored dirs', async () => {
    const oversized = 'x'.repeat(1_000_005);
    const packed = await packFolderAsZip(
      fakeFileList({
        'my-shop/blueprint.json': '{"appName":"Shop"}',
        'my-shop/docs/openapi.json': '{"openapi":"3.0.0"}',
        'my-shop/nested/other/blueprint.json': '{"ignored":true}',
        'my-shop/node_modules/pkg/openapi.json': '{"ignored":true}',
        'my-shop/.git/blueprint.json': '{"ignored":true}',
        'my-shop/.env': 'SECRET=123',
        'my-shop/keys/server.key': 'KEY',
        'my-shop/openapi.json': oversized,
      }),
    );

    expect(packed.included).toBe(2);
    expect(packed.skippedSecrets).toBe(2);
    expect(packed.skippedIgnored).toBe(4);

    const unzipped = unzipSync(new Uint8Array(await packed.file.arrayBuffer()));
    expect(Object.keys(unzipped).sort()).toEqual([
      'my-shop/blueprint.json',
      'my-shop/docs/openapi.json',
    ]);
    expect(strFromU8(unzipped['my-shop/docs/openapi.json']!)).toBe('{"openapi":"3.0.0"}');
  });

  it('throws when no readable project files exist', async () => {
    await expect(packFolderAsZip(fakeFileList({ 'my-shop/logo.png': 'binary' }))).rejects.toThrow(/No source/);
  });
});
