import { afterEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { Server } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { readZipBundle } from '../src/zip.js';
import { attempt, blueprint, createProject, loadProject, multipart, testServer, upload, zipOf } from './helpers.js';

let server: Server;
afterEach(async () => {
  vi.unstubAllGlobals();
  await server?.close();
  server = undefined as unknown as Server;
});

describe('projects', () => {
  it('creates a project from a blueprint and returns the plan', async () => {
    server = await testServer();
    const { res, body } = await createProject(server);
    expect(res.statusCode).toBe(201);
    expect(body.project.id).toMatch(/^[a-f0-9]{32}$/);
    expect(body.project.name).toBe('Corner Shop');
    expect(body.tasks).toHaveLength(10);
    expect(body.tasks[0]).toMatchObject({ title: 'Set up the project', status: 'todo', isCurrent: true });
    expect(body.tasks.at(-1).status).toBe('manual');
  });

  it('explains a bad blueprint in plain words', async () => {
    server = await testServer();
    const bad = blueprint();
    delete bad.endpoints;
    const res = await server.app.inject({ method: 'POST', url: '/api/projects', payload: { blueprint: bad } });
    expect(res.statusCode).toBe(400);
    expect(res.json().problems.join(' ')).toMatch(/API endpoints/);
  });

  it('does not store starter code from a BuildX export', async () => {
    server = await testServer();
    const bp = { ...blueprint(), code: { frontend: 'SECRET-ish', backend: 'x', sql: 'y' } };
    const res = await server.app.inject({ method: 'POST', url: '/api/projects', payload: { blueprint: bp } });
    const id = res.json().project.id;
    expect(JSON.stringify(await server.store.getBlueprint(id))).not.toContain('SECRET-ish');
  });

  it('404s on unknown or malformed ids, and sends safe headers', async () => {
    server = await testServer();
    const a = await server.app.inject({ url: '/api/projects/' + 'a'.repeat(32) });
    const b = await server.app.inject({ url: '/api/projects/not-an-id' });
    expect(a.statusCode).toBe(404);
    expect(b.statusCode).toBe(404);
    expect(a.headers['x-content-type-options']).toBe('nosniff');
    expect(a.headers['cache-control']).toBe('no-store');
  });

  it('switches the prompt style for the AI tool the person uses', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const taskId = body.tasks[3].id;
    const before = (await server.app.inject({ url: `/api/tasks/${taskId}/prompt` })).json();
    expect(before.initial.text).toContain('careful full-stack developer');
    await server.app.inject({ method: 'PATCH', url: `/api/projects/${body.project.id}`, payload: { profile: 'no-code-builder' } });
    const after = (await server.app.inject({ url: `/api/tasks/${taskId}/prompt` })).json();
    expect(after.initial.text).toContain('I do not read code');
    expect(after.followUp).toBeNull();
  });

  it('deletes everything for a project', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const del = await server.app.inject({ method: 'DELETE', url: `/api/projects/${body.project.id}` });
    expect(del.statusCode).toBe(204);
    expect((await server.app.inject({ url: `/api/projects/${body.project.id}` })).statusCode).toBe(404);
    expect((await server.app.inject({ url: `/api/tasks/${body.tasks[0].id}` })).statusCode).toBe(404);
  });
});

describe('checking a project', () => {
  it('reports the planted gaps and writes targeted follow-up prompts', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const res = await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    expect(res.statusCode).toBe(202);

    const done = await attempt(server, res.json().attempt.id);
    expect(done.status).toBe('done');
    expect(done.score.percent).toBeLessThan(100);
    expect(done.report.headline).toMatch(/found in the code/);

    const statuses = Object.fromEntries(done.report.tasks.map((t: any) => [t.title, t.status]));
    expect(statuses['Set up the project']).toBe('complete');
    expect(statuses['Create the orders table']).toBe('needs_work');
    expect(statuses['Build the orders endpoints']).toBe('needs_work');
    expect(statuses['Build the products endpoints']).toBe('complete');

    const titles = done.followUps.map((f: any) => f.taskTitle);
    expect(titles).toEqual(['Create the orders table', 'Build the orders endpoints']);
    expect(done.followUps[1].prompt.kind).toBe('targeted');
    expect(done.followUps[1].prompt.text).toContain('POST /api/orders');

    const project = (await server.app.inject({ url: `/api/projects/${body.project.id}` })).json();
    expect(project.progress.complete).toBeGreaterThanOrEqual(3);
    expect(project.currentTaskId).toBe(body.tasks.find((t: any) => t.title === 'Create the orders table').id);
  });

  it('returns the earlier result when the same ZIP is uploaded again', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const zip = zipOf(loadProject('shop-partial'));
    await upload(server, body.project.id, zip);
    const again = await upload(server, body.project.id, zip);
    expect(again.statusCode).toBe(200);
    expect(again.json().cached).toBe(true);
    const history = (await server.app.inject({ url: `/api/projects/${body.project.id}/history` })).json();
    expect(history).toHaveLength(1);
  });

  it('moves on once everything is found', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    const fixed = await upload(server, body.project.id, zipOf(loadProject('shop-complete')));
    const done = await attempt(server, fixed.json().attempt.id);
    expect(done.score.percent).toBe(100);
    expect(done.followUps).toEqual([]);

    const tasks = (await server.app.inject({ url: `/api/projects/${body.project.id}/tasks` })).json();
    expect(tasks.filter((t: any) => t.status === 'complete')).toHaveLength(7);
    const current = tasks.find((t: any) => t.isCurrent);
    expect(current.title).toBe('Build the Product list screen');
    expect(current.status).toBe('manual');

    const history = (await server.app.inject({ url: `/api/projects/${body.project.id}/history` })).json();
    expect(history).toHaveLength(2);
    expect(history[0].score.percent).toBe(100);
  });

  it('changes approach after two failed checks in a row', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const files = loadProject('shop-partial');
    await upload(server, body.project.id, zipOf(files));
    const second = await upload(server, body.project.id, zipOf({ ...files, 'NOTES.md': 'second try' }));
    const done = await attempt(server, second.json().attempt.id);
    const statuses = Object.fromEntries(done.report.tasks.map((t: any) => [t.title, t.status]));
    expect(statuses['Build the orders endpoints']).toBe('blocked');
    const f = done.followUps.find((x: any) => x.taskTitle === 'Build the orders endpoints');
    expect(f.prompt.kind).toBe('explain-first');
    expect(f.prompt.advice).toMatch(/split this step/);
  });

  it('lets people confirm steps that have no automatic checks, and only those', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const screen = body.tasks.find((t: any) => t.kind === 'screen');
    const ok = await server.app.inject({ method: 'PATCH', url: `/api/tasks/${screen.id}`, payload: { done: true } });
    expect(ok.json().status).toBe('confirmed');
    const checked = body.tasks.find((t: any) => t.kind === 'resource');
    const no = await server.app.inject({ method: 'PATCH', url: `/api/tasks/${checked.id}`, payload: { done: true } });
    expect(no.statusCode).toBe(400);
    expect(no.json().error).toMatch(/checked automatically/);
  });

  it('skips secret files and says so, without storing them', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const res = await upload(server, body.project.id, zipOf({ ...loadProject('shop-complete'), '.env': 'JWT_SECRET=do-not-store-me' }));
    const done = await attempt(server, res.json().attempt.id);
    expect(done.report.notes.join(' ')).toMatch(/may hold secrets \(\.env\)/);
    expect(JSON.stringify(done)).not.toContain('do-not-store-me');
  });
});

describe('unsafe or broken uploads', () => {
  const failedWith = async (zip: Buffer, pattern: RegExp, name = 'project.zip') => {
    const { body } = await createProject(server);
    const { payload, headers } = multipart(zip, name);
    const res = await server.app.inject({ method: 'POST', url: `/api/projects/${body.project.id}/attempts`, payload, headers });
    await server.idle();
    const done = await attempt(server, res.json().attempt.id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(pattern);
    expect(done.report).toBeNull();
  };

  it('rejects a file that is not a ZIP', async () => {
    server = await testServer();
    await failedWith(Buffer.from('hello, not a zip'), /not a ZIP/);
  });

  it('rejects paths that climb out of the project folder', async () => {
    server = await testServer();
    const evil = Buffer.from(zipSync({ '../../etc/evil.js': strToU8('x'), 'ok.ts': strToU8('x') }));
    await failedWith(evil, /outside the project folder/);
  });

  it('rejects symbolic links', async () => {
    server = await testServer();
    const link = Buffer.from(zipSync({ 'link.ts': [strToU8('/etc/passwd'), { os: 3, attrs: (0o120777 << 16) >>> 0 }] }));
    await failedWith(link, /symbolic links/);
  });

  it('rejects a ZIP bomb', async () => {
    server = await testServer();
    const bomb = Buffer.from(zipSync({ 'big.js': new Uint8Array(8 * 1024 * 1024) }, { level: 9 }));
    expect(bomb.length).toBeLessThan(100_000);
    await failedWith(bomb, /suspiciously compressed/);
  });

  it('rejects a ZIP with too many files', async () => {
    server = await testServer();
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 2100; i++) many[`f${i}.ts`] = strToU8('x');
    await failedWith(Buffer.from(zipSync(many)), /more than 2000 files/);
  });

  it('refuses an oversized upload before reading it', async () => {
    server = await testServer({ maxUploadBytes: 1024 });
    const { body } = await createProject(server);
    const { payload, headers } = multipart(zipOf(loadProject('shop-complete')));
    const res = await server.app.inject({ method: 'POST', url: `/api/projects/${body.project.id}/attempts`, payload, headers });
    expect(res.statusCode).toBe(413);
    expect(res.json().error).toMatch(/too large/);
  });

  it('asks for a file when none is sent', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const res = await server.app.inject({
      method: 'POST',
      url: `/api/projects/${body.project.id}/attempts`,
      payload: '--b--\r\n',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('Phase 1 workflows: profile sync, task split, export, grading, github validation', () => {
  it('refreshes follow-ups on the latest attempt when profile changes', async () => {
    server = await testServer();
    const { body } = await createProject(server, 'editor-agent');
    const up = await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    const attemptId = up.json().attempt.id;

    const before = await attempt(server, attemptId);
    expect(before.followUps[0].prompt.text).toContain('careful full-stack developer');

    await server.app.inject({ method: 'PATCH', url: `/api/projects/${body.project.id}`, payload: { profile: 'no-code-builder' } });
    const after = await attempt(server, attemptId);
    expect(after.followUps[0].prompt.text).toContain('I do not read code');
  });

  it('splits a multi-criterion task into smaller sequential steps', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const ordersTask = body.tasks.find((t: any) => t.title === 'Build the orders endpoints');
    const res = await server.app.inject({ method: 'POST', url: `/api/tasks/${ordersTask.id}/split` });
    expect(res.statusCode).toBe(200);
    const updatedTasks = res.json();
    expect(updatedTasks.length).toBeGreaterThan(body.tasks.length);
    expect(updatedTasks.some((t: any) => t.title.includes('POST /api/orders'))).toBe(true);
  });

  it('exports a project report bundle and runs standalone grading', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    await upload(server, body.project.id, zipOf(loadProject('shop-complete')));
    const exp = await server.app.inject({ url: `/api/projects/${body.project.id}/export` });
    expect(exp.statusCode).toBe(200);
    expect(exp.json().version).toBe('1.0');
    expect(exp.json().latestReport.score.percent).toBe(100);

    const boundary = '----gradetest';
    const zip = zipOf(loadProject('shop-partial'));
    const bpText = JSON.stringify(blueprint());
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="blueprint"\r\n\r\n${bpText}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="shop.zip"\r\nContent-Type: application/zip\r\n\r\n`),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const grade = await server.app.inject({
      method: 'POST',
      url: '/api/grade',
      payload,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    expect(grade.statusCode).toBe(200);
    expect(grade.json().report.score.percent).toBeLessThan(100);
  });

  it('rejects non-github URLs on github import', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    const res = await server.app.inject({
      method: 'POST',
      url: `/api/projects/${body.project.id}/attempts/github`,
      payload: { repoUrl: 'https://evil.example.com/owner/repo' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/github\.com/);
  });

  it('triages a blocked step and generates smoke tests', async () => {
    server = await testServer();
    const { body } = await createProject(server);
    await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    const ordersTask = body.tasks.find((t: any) => t.title === 'Build the orders endpoints');

    const triage = await server.app.inject({
      method: 'POST',
      url: `/api/tasks/${ordersTask.id}/triage`,
      payload: { pastedText: 'TypeError: router.post is not a function' },
    });
    expect(triage.statusCode).toBe(200);
    expect(triage.json().source).toBe('template');
    expect(triage.json().nextPrompt).toContain('POST /api/orders');

    const smoke = await server.app.inject({ url: `/api/projects/${body.project.id}/smoke-tests` });
    expect(smoke.statusCode).toBe(200);
    expect(smoke.json().filename).toBe('coach.smoke.test.ts');
    expect(smoke.json().content).toContain("request(BASE_URL).post('/api/orders')");
  });

  it('runs full project lifecycle against LibsqlStore (:memory:)', async () => {
    const { LibsqlStore } = await import('../src/store-libsql.js');
    const { createServer } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const store = await LibsqlStore.open(':memory:');
    server = await createServer({
      config: { ...loadConfig({}), analysisMode: 'inline', rateLimit: false },
      store,
    });
    const { res, body } = await createProject(server);
    expect(res.statusCode).toBe(201);
    await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    const up = await upload(server, body.project.id, zipOf(loadProject('shop-complete')));
    const done = await attempt(server, up.json().attempt.id);
    expect(done.score.percent).toBe(100);
    expect(Object.keys(await store.getGlobalBanditState()).length).toBeGreaterThan(0);
    expect((await store.listRepairOutcomes(20)).length).toBeGreaterThan(0);
  });

  it('injects AST RAG context into task prompts and updates bandit state across attempts', async () => {
    server = await testServer();
    const { body } = await createProject(server, 'editor-agent');
    await upload(server, body.project.id, zipOf(loadProject('shop-partial')));

    const ordersTask = body.tasks.find((t: any) => t.title === 'Build the orders endpoints');
    const promptRes = await server.app.inject({ url: `/api/tasks/${ordersTask.id}/prompt` });
    expect(promptRes.statusCode).toBe(200);
    expect(promptRes.json().initial.text).toContain('Relevant existing code:');

    await upload(server, body.project.id, zipOf(loadProject('shop-complete')));
    const bandit = await server.store.getBanditState(body.project.id);
    expect(Object.keys(bandit).length).toBeGreaterThan(0);
  });

  it('exposes engine health, blueprint preview/download, demo runs, and previousAttemptId + chunks telemetry', async () => {
    server = await testServer();
    const health = (await server.app.inject({ url: '/api/health' })).json();
    expect(health.ok).toBe(true);
    expect(health.engines).toMatchObject({ hasLlm: false, onnxAstVerifier: true });

    const previewOk = (await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/preview',
      payload: { blueprint: blueprint() },
    })).json();
    expect(previewOk.valid).toBe(true);
    expect(previewOk.tasks).toHaveLength(10);
    expect(previewOk.stats.checkableCriteria).toBe(30);

    const previewBad = (await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/preview',
      payload: { blueprint: '{ bad json' },
    })).json();
    expect(previewBad.valid).toBe(false);

    const demo = await server.app.inject({ method: 'POST', url: '/api/demo/shop-partial' });
    expect(demo.statusCode).toBe(202);
    const demoBody = demo.json();
    await server.idle();
    const firstAttempt = await attempt(server, demoBody.attempt.id);
    expect(firstAttempt.chunks.length).toBeGreaterThan(0);
    expect(firstAttempt.summary.framework).toBe('express');
    expect(firstAttempt.previousAttemptId).toBeNull();

    const bpRes = await server.app.inject({ url: `/api/projects/${demoBody.project.id}/blueprint` });
    expect(bpRes.statusCode).toBe(200);
    expect(bpRes.json().appName).toBe('Corner Shop');

    const secondUp = await upload(server, demoBody.project.id, zipOf(loadProject('shop-complete')));
    const secondAttempt = await attempt(server, secondUp.json().attempt.id);
    expect(secondAttempt.previousAttemptId).toBe(firstAttempt.id);
  });

  it('persists cross-project global bandit priors and anonymized repair_outcomes cleanly', async () => {
    server = await testServer();
    const { body } = await createProject(server, 'editor-agent');
    await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    await upload(server, body.project.id, zipOf(loadProject('shop-complete')));

    const globalBandit = await server.store.getGlobalBanditState();
    expect(Object.keys(globalBandit).length).toBeGreaterThan(0);

    const outcomes = await server.store.listRepairOutcomes(50);
    expect(outcomes.length).toBeGreaterThan(0);
    expect(outcomes[0]!.stackKey).toBe('express+postgres+jwt');
    expect(outcomes[0]!.reward).toBe(true);
    expect(JSON.stringify(outcomes)).not.toContain(body.project.id);
  });

  it('skips repair_outcomes logging when collectRepairOutcomes is false', async () => {
    server = await testServer({ collectRepairOutcomes: false });
    const { body } = await createProject(server, 'editor-agent');
    await upload(server, body.project.id, zipOf(loadProject('shop-partial')));
    await upload(server, body.project.id, zipOf(loadProject('shop-complete')));

    expect(await server.store.listRepairOutcomes()).toHaveLength(0);
    // Global bandit statistical updates still run even when prompt logging is disabled
    expect(Object.keys(await server.store.getGlobalBanditState()).length).toBeGreaterThan(0);
  });
});

describe('Component 4: BuildX import, blueprint generation, ZIP/spec inference, auto-grading, and sourceBuildx privacy', () => {
  const sampleOpenApiSpec = {
    openapi: '3.0.3',
    info: { title: 'Catalog API', description: 'Manage catalog items' },
    components: {
      schemas: {
        Item: {
          type: 'object',
          required: ['id', 'title'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            title: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/api/items': {
        get: { summary: 'List items' },
        post: { summary: 'Create item' },
      },
    },
  };

  it('derives buildxAllowedHosts safely from config URLs and env allowlist', () => {
    const defaults = loadConfig({});
    expect(defaults.buildxAppUrl).toBe('https://my-buildx.vercel.app');
    expect(defaults.buildxApiUrl).toBe('https://buildx-3sqg.onrender.com');
    expect(defaults.buildxAllowedHosts).toEqual(['my-buildx.vercel.app', 'buildx-3sqg.onrender.com']);

    const custom = loadConfig({
      BUILDX_APP_URL: 'http://localhost:3000/',
      BUILDX_API_URL: 'http://127.0.0.1:4000/',
      BUILDX_ALLOWED_HOSTS: 'staging.buildx.dev, https://preview.buildx.app:8443',
    });
    expect(custom.buildxAppUrl).toBe('http://localhost:3000');
    expect(custom.buildxApiUrl).toBe('http://127.0.0.1:4000');
    expect(custom.buildxAllowedHosts).toEqual(['localhost', '127.0.0.1', 'staging.buildx.dev', 'preview.buildx.app']);
  });

  it('imports a legacy CodePro-style BuildX response lacking stack, handles 403/404, and blocks SSRF hosts', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.endsWith('/private-proj')) {
        return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/missing-proj')) {
        return new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            id: 'codepro_42',
            appName: 'CodePro',
            description: 'AI code workspace and team snippets platform.',
            githubUrl: 'https://github.com/acme/codepro',
            architecture: {
              frontend: 'Next.js 14',
              backend: 'Node.js / Express',
              database: 'PostgreSQL',
              auth: 'JWT',
            },
            code: { frontend: 'SHOULD_NOT_SURVIVE', backend: 'SECRET_CODE' },
            diagrams: { erd: 'SHOULD_NOT_SURVIVE_DIAGRAM' },
            schema: [{ table: 'snippets', columns: [{ name: 'id', type: 'UUID PRIMARY KEY' }] }],
            endpoints: [
              { method: 'get', path: '/api/snippets', description: 'List snippets', auth: false },
              { method: 'post', path: '/api/snippets', description: 'Create snippet', auth: true },
            ],
            screens: [{ name: 'Home' }, { name: 'Snippet Editor' }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    server = await testServer({ buildxFetchImpl: mockFetch });

    // Valid import via BuildX app URL (/blueprint/:id)
    const okRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-buildx',
      payload: { urlOrId: 'https://my-buildx.vercel.app/blueprint/codepro_42' },
    });
    expect(okRes.statusCode).toBe(200);
    const okBody = okRes.json();
    expect(okBody.origin).toBe('buildx');
    expect(okBody.preview.valid).toBe(true);
    expect(okBody.preview.stack).toEqual({ framework: 'express', db: 'postgres', auth: 'jwt' });
    expect(okBody.sourceBuildx).toEqual({
      id: 'codepro_42',
      url: 'https://my-buildx.vercel.app/blueprint/codepro_42',
      apiUrl: 'https://buildx-3sqg.onrender.com',
      githubUrl: 'https://github.com/acme/codepro',
    });
    expect(okBody.blueprintJson).not.toContain('SHOULD_NOT_SURVIVE');
    const parsedBp = JSON.parse(okBody.blueprintJson);
    expect(parsedBp.screens).toEqual([
      { name: 'Home', path: '/' },
      { name: 'Snippet Editor', path: '/snippet-editor' },
    ]);
    expect(calls[0]).toBe('https://buildx-3sqg.onrender.com/api/blueprint/codepro_42');

    // Bare ID and /agent/:id support
    const agentRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-buildx',
      payload: { urlOrId: 'https://my-buildx.vercel.app/agent/codepro_42' },
    });
    expect(agentRes.statusCode).toBe(200);

    // Direct API URL (/api/blueprint/:id) resolves same-origin apiUrl cleanly
    const apiUrlRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-buildx',
      payload: { urlOrId: 'https://buildx-3sqg.onrender.com/api/blueprint/codepro_42' },
    });
    expect(apiUrlRes.statusCode).toBe(200);
    expect(apiUrlRes.json().sourceBuildx.apiUrl).toBe('https://buildx-3sqg.onrender.com');

    // 403 and 404 guidance
    const privRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-buildx',
      payload: { urlOrId: 'private-proj' },
    });
    expect(privRes.statusCode).toBe(400);
    expect(privRes.json().error).toContain('Copy Blueprint JSON or Download blueprint.json');

    const missRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-buildx',
      payload: { urlOrId: 'missing-proj' },
    });
    expect(missRes.statusCode).toBe(404);
    expect(missRes.json().error).toContain('private or removed');

    // SSRF rejection: non-BuildX hosts and local metadata IPs must never be fetched
    const callsBeforeSsrf = calls.length;
    for (const evil of [
      'https://evil.example.com/blueprint/codepro_42',
      'http://169.254.169.254/api/blueprint/codepro_42',
      'http://127.0.0.1:8787/api/blueprint/codepro_42',
      'ftp://my-buildx.vercel.app/blueprint/codepro_42',
    ]) {
      const ssrf = await server.app.inject({
        method: 'POST',
        url: '/api/blueprint/import-buildx',
        payload: { urlOrId: evil },
      });
      expect(ssrf.statusCode).toBe(400);
    }
    expect(calls.length).toBe(callsBeforeSsrf);
  });

  it('generates a deterministic blueprint from an idea and custom stack offline', async () => {
    server = await testServer();

    const bad = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/generate',
      payload: { idea: 'hi' },
    });
    expect(bad.statusCode).toBe(400);

    const res = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/generate',
      payload: {
        idea: 'Pet clinic appointment booking app with vets and invoices',
        stack: { framework: 'fastify', db: 'mongo', auth: 'clerk' },
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.origin).toBe('generated');
    expect(body.source).toBe('template');
    expect(body.preview.valid).toBe(true);
    expect(body.preview.stack).toEqual({ framework: 'fastify', db: 'mongo', auth: 'clerk' });
    expect(body.preview.tasks.length).toBeGreaterThan(0);
    expect(JSON.parse(body.blueprintJson).appName).toBe(body.preview.appName);
  });

  it('infers blueprints from code-only ZIPs and extracts embedded blueprint.json or openapi.json', async () => {
    server = await testServer();

    // 1. Code-only ZIP -> AST inferred
    const codeOnlyZip = zipOf(loadProject('shop-complete'));
    const codePart = multipart(codeOnlyZip);
    const astRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/infer-zip',
      payload: codePart.payload,
      headers: codePart.headers,
    });
    expect(astRes.statusCode).toBe(200);
    const astBody = astRes.json();
    expect(astBody.origin).toBe('ast-inferred');
    expect(astBody.preview.valid).toBe(true);
    expect(astBody.warnings.length).toBeGreaterThan(0);
    expect(astBody.preview.stats.endpoints).toBeGreaterThan(0);
    expect(astBody.preview.stats.tables).toBeGreaterThan(0);

    // 2. BuildX ZIP containing nested and root blueprint.json -> prefers root-most & strips code/diagrams
    const rootBp = {
      ...blueprint(),
      sourceBuildx: { id: 'bx_zip_1', url: 'https://my-buildx.vercel.app/blueprint/bx_zip_1' },
      code: { backend: 'DROP_ME' },
      diagrams: { erd: 'DROP_DIAGRAM' },
    };
    const nestedBp = { ...blueprint(), appName: 'Wrong Nested App' };
    const buildxZip = Buffer.from(
      zipSync({
        'my-app/nested/blueprint.json': strToU8(JSON.stringify(nestedBp)),
        'my-app/blueprint.json': strToU8(JSON.stringify(rootBp)),
        'my-app/src/index.ts': strToU8('console.log("ok");'),
      }),
    );
    const bxPart = multipart(buildxZip);
    const bxRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/infer-zip',
      payload: bxPart.payload,
      headers: bxPart.headers,
    });
    expect(bxRes.statusCode).toBe(200);
    const bxBody = bxRes.json();
    expect(bxBody.origin).toBe('zip-embedded');
    expect(bxBody.preview.appName).toBe('Corner Shop');
    expect(bxBody.sourceBuildx).toEqual(rootBp.sourceBuildx);
    expect(bxBody.blueprintJson).not.toContain('DROP_ME');
    expect(bxBody.blueprintJson).not.toContain('DROP_DIAGRAM');

    // 3. ZIP containing docs/openapi.json + .env secret -> readZipBundle skips secret content and extracts OpenAPI
    const openApiZip = Buffer.from(
      zipSync({
        'my-app/docs/openapi.json': strToU8(JSON.stringify(sampleOpenApiSpec)),
        'my-app/.env': strToU8('SECRET_KEY=topsecret'),
      }),
    );
    const bundle = await readZipBundle(openApiZip);
    expect(bundle.files['my-app/.env']).toBe('');
    expect(bundle.embeddedOpenApiRaw).toBeDefined();

    const oaPart = multipart(openApiZip);
    const oaRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/infer-zip',
      payload: oaPart.payload,
      headers: oaPart.headers,
    });
    expect(oaRes.statusCode).toBe(200);
    expect(oaRes.json().origin).toBe('openapi');
    expect(oaRes.json().preview.appName).toBe('Catalog API');
  });

  it('imports blueprints from OpenAPI JSON, SQL DDL, and Prisma schemas via /api/blueprint/import-spec', async () => {
    server = await testServer();

    const oaRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-spec',
      payload: { rawText: JSON.stringify(sampleOpenApiSpec), filename: 'openapi.json' },
    });
    expect(oaRes.statusCode).toBe(200);
    expect(oaRes.json().origin).toBe('openapi');
    expect(oaRes.json().preview.appName).toBe('Catalog API');

    const sqlRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-spec',
      payload: {
        rawText: 'CREATE TABLE tasks (id UUID PRIMARY KEY, title TEXT NOT NULL);',
        filename: 'task-board.sql',
      },
    });
    expect(sqlRes.statusCode).toBe(200);
    expect(sqlRes.json().origin).toBe('schema');
    expect(sqlRes.json().preview.appName).toBe('Task Board');
    expect(sqlRes.json().preview.stats.tables).toBe(1);

    const prismaRes = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-spec',
      payload: {
        rawText: `
          datasource db { provider = "postgresql" url = env("DATABASE_URL") }
          model Invoice {
            id Int @id @default(autoincrement())
            totalCents Int
          }
        `,
        filename: 'schema.prisma',
      },
    });
    expect(prismaRes.statusCode).toBe(200);
    expect(prismaRes.json().origin).toBe('schema');
    expect(prismaRes.json().preview.appName).toBe('Imported Schema App');
    expect(prismaRes.json().preview.stack.db).toBe('postgres');

    const invalid = await server.app.inject({
      method: 'POST',
      url: '/api/blueprint/import-spec',
      payload: { rawText: 'not valid sql or prisma' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().problems.length).toBeGreaterThan(0);
  });

  it('grades a ZIP without a blueprint field when the ZIP contains blueprint.json', async () => {
    server = await testServer();

    const filesWithBp = {
      ...loadProject('shop-complete'),
      'blueprint.json': JSON.stringify(blueprint()),
    };
    const { payload, headers } = multipart(zipOf(filesWithBp));
    const grade = await server.app.inject({
      method: 'POST',
      url: '/api/grade',
      payload,
      headers,
    });
    expect(grade.statusCode).toBe(200);
    expect(grade.json().appName).toBe('Corner Shop');
    expect(grade.json().report.score.percent).toBe(100);

    // When neither field nor embedded spec is provided, returns clear 400 guidance
    const noBp = multipart(zipOf(loadProject('shop-partial')));
    const missing = await server.app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: noBp.payload,
      headers: noBp.headers,
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe(
      'Include blueprint JSON on the left, or upload a ZIP containing blueprint.json or openapi.json.',
    );

    // Whitespace-only blueprint field falls back to embedded openapi.json
    const boundary = '----gradeopenapi';
    const oaZip = zipOf({
      'openapi.json': JSON.stringify(sampleOpenApiSpec),
      'src/index.ts': 'import express from "express"; const app = express(); app.get("/api/items", (_req, res) => res.json([]));',
    });
    const oaPayload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="blueprint"\r\n\r\n   \r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="oa.zip"\r\nContent-Type: application/zip\r\n\r\n`),
      oaZip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const oaGrade = await server.app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: oaPayload,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    expect(oaGrade.statusCode).toBe(200);
    expect(oaGrade.json().appName).toBe('Catalog API');
  });

  it('exposes sourceBuildx on projectDTO while stripping starter code and diagrams', async () => {
    server = await testServer();
    const bp = {
      ...blueprint(),
      sourceBuildx: {
        id: 'bx_99',
        url: 'https://my-buildx.vercel.app/blueprint/bx_99',
        apiUrl: 'https://buildx-3sqg.onrender.com',
        githubUrl: 'https://github.com/acme/shop',
      },
      code: { frontend: 'SENSITIVE_CODE_PAYLOAD' },
      diagrams: { erd: 'SENSITIVE_DIAGRAM_PAYLOAD' },
    };

    const created = await server.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { blueprint: bp },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json();
    expect(createdBody.project.sourceBuildx).toEqual(bp.sourceBuildx);

    const fetched = await server.app.inject({ url: `/api/projects/${createdBody.project.id}` });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().sourceBuildx).toEqual(bp.sourceBuildx);

    const stored = await server.store.getBlueprint(createdBody.project.id);
    const storedText = JSON.stringify(stored);
    expect(storedText).not.toContain('SENSITIVE_CODE_PAYLOAD');
    expect(storedText).not.toContain('SENSITIVE_DIAGRAM_PAYLOAD');
    expect(stored?.sourceBuildx).toEqual(bp.sourceBuildx);
  });

  it('exposes llmModel in health, probes readiness via /api/llm/warm, and parses LLM_FALLBACK_MODEL', async () => {
    const cfg = loadConfig({
      LLM_PROVIDER: 'openai',
      LLM_MODEL: 'coach-7b',
      LLM_FALLBACK_MODEL: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
      LLM_BASE_URL: 'https://modal.example.com/v1',
      LLM_FALLBACK_URL: 'http://127.0.0.1:8080/v1',
    });
    expect(cfg.llm.fallbackModel).toBe('mlx-community/Qwen2.5-Coder-7B-Instruct-4bit');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).endsWith('/models')) {
          return { ok: true, status: 200, json: async () => ({ data: [] }) };
        }
        return { ok: false, status: 500 };
      }),
    );

    server = await testServer({ llm: cfg.llm });
    const health = (await server.app.inject({ url: '/api/health' })).json();
    expect(health.engines).toMatchObject({
      hasLlm: true,
      llmProvider: 'openai',
      llmModel: 'coach-7b',
      onnxAstVerifier: true,
    });

    const warm = await server.app.inject({ method: 'POST', url: '/api/llm/warm' });
    expect(warm.statusCode).toBe(200);
    expect(warm.json()).toEqual({
      ok: true,
      configured: true,
      reachable: true,
      model: 'coach-7b',
    });
  });

  it('short-circuits semantic LLM calls across remaining endpoints when the LLM server is unreachable', async () => {
    let chatCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).endsWith('/chat/completions')) {
          chatCalls++;
        }
        return { ok: false, status: 503 };
      }),
    );

    server = await testServer({
      llm: {
        provider: 'openai',
        baseUrl: 'http://127.0.0.1:19999/v1',
        model: 'Qwen/Qwen2.5-Coder-7B-Instruct-AWQ',
        timeoutMs: 1000,
      },
    });
    const { body } = await createProject(server);
    const up = await upload(server, body.project.id, zipOf(loadProject('shop-complete')));
    const done = await attempt(server, up.json().attempt.id);

    expect(done.report.semanticFindings.length).toBeGreaterThan(1);
    expect(done.report.semanticFindings.every((f: { source: string }) => f.source !== 'llm')).toBe(true);
    // Only the first endpoint should attempt /chat/completions before the circuit breaker opens.
    expect(chatCalls).toBe(1);
  });
});
