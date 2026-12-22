import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = path.resolve(import.meta.dirname, '../../../scripts/set-llm-url.mjs');

describe('scripts/set-llm-url.mjs', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('normalizes trailing /v1 and updates apps/api/.env while preserving comments and fallback vars', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-env-'));
    tempDirs.push(tmp);
    const envFile = path.join(tmp, '.env');
    fs.writeFileSync(
      envFile,
      [
        '# Modal or Colab setup',
        'LLM_PROVIDER=openai',
        'LLM_API_KEY=existing-secret-token',
        'LLM_MODEL=Qwen/Qwen2.5-Coder-7B-Instruct-AWQ',
        'LLM_BASE_URL=https://old.example.com/v1',
        '',
        'LLM_FALLBACK_URL=http://127.0.0.1:8080/v1',
        'LLM_TIMEOUT_MS=45000',
        '',
      ].join('\n'),
      'utf8',
    );

    execFileSync(
      'node',
      [
        SCRIPT_PATH,
        'https://sample-tunnel.trycloudflare.com/',
        'coach-7b',
        '--target-env',
        envFile,
        '--no-probe',
      ],
      { encoding: 'utf8' },
    );

    const next = fs.readFileSync(envFile, 'utf8');
    expect(next).toContain('# Modal or Colab setup');
    expect(next).toContain('LLM_PROVIDER=openai');
    expect(next).toContain('LLM_BASE_URL=https://sample-tunnel.trycloudflare.com/v1');
    expect(next).toContain('LLM_MODEL=coach-7b');
    expect(next).toContain('LLM_API_KEY=existing-secret-token');
    expect(next).toContain('LLM_FALLBACK_URL=http://127.0.0.1:8080/v1');
    expect(next).toContain('LLM_TIMEOUT_MS=45000');
  });

  it('avoids duplicating /v1 when already present and updates --api-key cleanly', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-env-'));
    tempDirs.push(tmp);
    const envFile = path.join(tmp, '.env');

    execFileSync(
      'node',
      [
        SCRIPT_PATH,
        'https://another-tunnel.trycloudflare.com/v1/',
        'Qwen/Qwen2.5-Coder-7B-Instruct-AWQ',
        '--api-key',
        'fresh-colab-secret',
        '--target-env',
        envFile,
        '--no-probe',
      ],
      { encoding: 'utf8' },
    );

    const next = fs.readFileSync(envFile, 'utf8');
    expect(next).toContain('LLM_BASE_URL=https://another-tunnel.trycloudflare.com/v1');
    expect(next).not.toContain('/v1/v1');
    expect(next).toContain('LLM_API_KEY=fresh-colab-secret');
    expect(next).toContain('LLM_MODEL=Qwen/Qwen2.5-Coder-7B-Instruct-AWQ');
  });

  it('rejects malformed or non-http URLs with a non-zero exit status', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-env-'));
    tempDirs.push(tmp);
    const envFile = path.join(tmp, '.env');

    expect(() =>
      execFileSync('node', [SCRIPT_PATH, 'ftp://bad.example.com', '--target-env', envFile, '--no-probe'], {
        stdio: 'pipe',
      }),
    ).toThrow();
  });
});
