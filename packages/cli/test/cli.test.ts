import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectProjectFiles, parseArgs, runOfflineCheck, runOnce } from '../src/index.js';

const fixtures = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
const bp = join(fixtures, 'blueprints', 'shop.blueprint.json');

const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('@coach/cli', () => {
  it('collects only source, sql, and package.json files', () => {
    const files = collectProjectFiles(join(fixtures, 'projects', 'shop-complete'));
    expect(Object.keys(files)).toContain('package.json');
    expect(Object.keys(files)).toContain('src/index.ts');
    expect(Object.keys(files)).toContain('migrations/002_orders.sql');
  });

  it('scores 100% offline on shop-complete', () => {
    const { report, followUps } = runOfflineCheck({ dir: join(fixtures, 'projects', 'shop-complete'), blueprintPath: bp });
    expect(report.score.percent).toBe(100);
    expect(followUps).toHaveLength(0);
  });

  it('reports planted gaps and follow-ups offline on shop-partial', () => {
    const { report, followUps } = runOfflineCheck({ dir: join(fixtures, 'projects', 'shop-partial'), blueprintPath: bp });
    expect(report.score.percent).toBeLessThan(100);
    expect(followUps.length).toBeGreaterThanOrEqual(2);
  });

  it('infers API origin automatically from production project URLs and maps Vite dev ports', () => {
    const id = 'a'.repeat(32);
    const prod = parseArgs(['watch', '.', '--project', `https://coach.example.com/p/${id}`], undefined);
    expect(prod.projectId).toBe(id);
    expect(prod.apiBase).toBe('https://coach.example.com');

    const dev = parseArgs(['watch', '.', '--project', `http://localhost:5173/p/${id}`], undefined);
    expect(dev.apiBase).toBe('http://127.0.0.1:8787');

    const custom = parseArgs(['check', '--project', `https://coach.example.com/p/${id}`, '--api', 'http://127.0.0.1:9000'], undefined);
    expect(custom.apiBase).toBe('http://127.0.0.1:9000');
  });

  it('auto-detects ./blueprint.json in the target folder when --blueprint is omitted', async () => {
    const completeDir = mkdtempSync(join(tmpdir(), 'coach-cli-complete-'));
    tempDirs.push(completeDir);
    cpSync(join(fixtures, 'projects', 'shop-complete'), completeDir, { recursive: true });
    cpSync(bp, join(completeDir, 'blueprint.json'));

    const offline = runOfflineCheck({ dir: completeDir });
    expect(offline.report.score.percent).toBe(100);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const okCode = await runOnce(parseArgs(['check', completeDir], undefined));
    expect(okCode).toBe(0);
    expect(logSpy).toHaveBeenCalled();

    const partialDir = mkdtempSync(join(tmpdir(), 'coach-cli-partial-'));
    tempDirs.push(partialDir);
    cpSync(join(fixtures, 'projects', 'shop-partial'), partialDir, { recursive: true });
    cpSync(bp, join(partialDir, 'blueprint.json'));

    const failCode = await runOnce(parseArgs(['check', partialDir], undefined));
    expect(failCode).toBe(1);

    const emptyDir = mkdtempSync(join(tmpdir(), 'coach-cli-empty-'));
    tempDirs.push(emptyDir);
    const missingCode = await runOnce(parseArgs(['check', emptyDir], undefined));
    expect(missingCode).toBe(2);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('./blueprint.json'));
  });
});
