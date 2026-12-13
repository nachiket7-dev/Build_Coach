import { createClient, type Client, type InValue } from '@libsql/client';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Blueprint } from '@coach/blueprint';
import type { CodeChunk, CriterionResult, ProjectSummary } from '@coach/checker';
import type { BanditState, FollowUpStrategy, PlannedTask } from '@coach/prompts';
import type { FollowUpDTO, Profile, Report, Score } from '@coach/shared';
import type { AttemptRow, ProjectRow, TaskRow } from './store.js';
import type { BanditArmDelta, ProjectStore, RepairOutcomeInput, RepairOutcomeRow } from './store-interface.js';

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    profile TEXT NOT NULL,
    blueprint_json TEXT NOT NULL,
    bandit_json TEXT,
    created_at TEXT NOT NULL,
    last_active_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    key TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    depends_on TEXT NOT NULL,
    refs TEXT NOT NULL,
    criteria_json TEXT NOT NULL,
    manual_done INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS tasks_by_project ON tasks(project_id, ord)`,
  `CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    upload_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    score_json TEXT,
    results_json TEXT,
    report_json TEXT,
    followups_json TEXT,
    summary_json TEXT,
    chunks_json TEXT,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS attempts_by_project ON attempts(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS global_bandit (
    bucket TEXT NOT NULL,
    strategy TEXT NOT NULL,
    alpha REAL NOT NULL DEFAULT 1,
    beta REAL NOT NULL DEFAULT 1,
    PRIMARY KEY (bucket, strategy)
  )`,
  `CREATE TABLE IF NOT EXISTS repair_outcomes (
    id TEXT PRIMARY KEY,
    stack_key TEXT NOT NULL,
    criterion_kind TEXT NOT NULL,
    strategy TEXT NOT NULL,
    prompt_text TEXT NOT NULL,
    score_before INTEGER NOT NULL,
    score_after INTEGER NOT NULL,
    reward INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS repair_outcomes_by_date ON repair_outcomes(created_at DESC)`,
];

type Raw = Record<string, any>;
const json = <T>(value: unknown): T | null => (typeof value === 'string' ? (JSON.parse(value) as T) : null);

const toProject = (r: Raw): ProjectRow => ({
  id: r.id, name: r.name, description: r.description, profile: r.profile, createdAt: r.created_at, lastActiveAt: r.last_active_at,
});
const toTask = (r: Raw): TaskRow => ({
  id: r.id, projectId: r.project_id, order: Number(r.ord), key: r.key, kind: r.kind, title: r.title, summary: r.summary,
  dependsOn: JSON.parse(r.depends_on), refs: JSON.parse(r.refs), criteria: JSON.parse(r.criteria_json), manualDone: Number(r.manual_done) === 1,
});
const toAttempt = (r: Raw): AttemptRow => ({
  id: r.id, projectId: r.project_id, uploadHash: r.upload_hash, status: r.status, createdAt: r.created_at,
  score: json<Score>(r.score_json), results: json<CriterionResult[]>(r.results_json), report: json<Report>(r.report_json),
  followUps: json<FollowUpDTO[]>(r.followups_json), summary: json<ProjectSummary>(r.summary_json), chunks: json<CodeChunk[]>(r.chunks_json), error: r.error ?? null,
});

export class LibsqlStore implements ProjectStore {
  private constructor(private readonly client: Client) {}

  static async open(url: string, authToken?: string): Promise<LibsqlStore> {
    const client = createClient(authToken ? { url, authToken } : { url });
    await client.execute('PRAGMA foreign_keys = ON');
    for (const sql of SCHEMA_STATEMENTS) {
      await client.execute(sql);
    }
    const cols = await client.execute("PRAGMA table_info('attempts')");
    if (!cols.rows.some((r) => String(r.name) === 'summary_json')) {
      await client.execute('ALTER TABLE attempts ADD COLUMN summary_json TEXT');
    }
    if (!cols.rows.some((r) => String(r.name) === 'chunks_json')) {
      await client.execute('ALTER TABLE attempts ADD COLUMN chunks_json TEXT');
    }
    const pCols = await client.execute("PRAGMA table_info('projects')");
    if (!pCols.rows.some((r) => String(r.name) === 'bandit_json')) {
      await client.execute('ALTER TABLE projects ADD COLUMN bandit_json TEXT');
    }
    return new LibsqlStore(client);
  }

  async createProject(input: { name: string; description: string; profile: Profile; blueprint: Blueprint; tasks: PlannedTask[] }): Promise<string> {
    const id = randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const stmts: Array<{ sql: string; args: InValue[] }> = [
      {
        sql: 'INSERT INTO projects (id, name, description, profile, blueprint_json, created_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [id, input.name, input.description, input.profile, JSON.stringify(input.blueprint), now, now],
      },
      ...input.tasks.map((t) => ({
        sql: 'INSERT INTO tasks (id, project_id, ord, key, kind, title, summary, depends_on, refs, criteria_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [randomUUID(), id, t.order, t.key, t.kind, t.title, t.summary, JSON.stringify(t.dependsOn), JSON.stringify(t.refs), JSON.stringify(t.criteria)],
      })),
    ];
    await this.client.batch(stmts, 'write');
    return id;
  }

  async getProject(id: string): Promise<ProjectRow | null> {
    const res = await this.client.execute({ sql: 'SELECT * FROM projects WHERE id = ?', args: [id] });
    const row = res.rows[0] as Raw | undefined;
    return row ? toProject(row) : null;
  }

  async getBlueprint(id: string): Promise<Blueprint | null> {
    const res = await this.client.execute({ sql: 'SELECT blueprint_json FROM projects WHERE id = ?', args: [id] });
    const row = res.rows[0] as Raw | undefined;
    return row ? (JSON.parse(row.blueprint_json) as Blueprint) : null;
  }

  async touch(id: string): Promise<void> {
    await this.client.execute({ sql: 'UPDATE projects SET last_active_at = ? WHERE id = ?', args: [new Date().toISOString(), id] });
  }

  async setProfile(id: string, profile: Profile): Promise<void> {
    await this.client.execute({ sql: 'UPDATE projects SET profile = ? WHERE id = ?', args: [profile, id] });
  }

  async getBanditState(id: string): Promise<BanditState> {
    const res = await this.client.execute({ sql: 'SELECT bandit_json FROM projects WHERE id = ?', args: [id] });
    const row = res.rows[0] as Raw | undefined;
    return row && typeof row.bandit_json === 'string' ? (JSON.parse(row.bandit_json) as BanditState) : {};
  }

  async setBanditState(id: string, state: BanditState): Promise<void> {
    await this.client.execute({ sql: 'UPDATE projects SET bandit_json = ? WHERE id = ?', args: [JSON.stringify(state), id] });
  }

  async getGlobalBanditState(): Promise<BanditState> {
    const res = await this.client.execute('SELECT bucket, strategy, alpha, beta FROM global_bandit');
    const state: BanditState = {};
    for (const r of res.rows as Raw[]) {
      const strat = String(r.strategy) as FollowUpStrategy;
      const bucketName = String(r.bucket);
      const bucket = state[bucketName] ?? {
        targeted: { alpha: 1, beta: 1 },
        'split-hint': { alpha: 1, beta: 1 },
        'example-guided': { alpha: 1, beta: 1 },
        'explain-first': { alpha: 1, beta: 1 },
      };
      bucket[strat] = { alpha: Number(r.alpha), beta: Number(r.beta) };
      state[bucketName] = bucket;
    }
    return state;
  }

  async updateGlobalBanditArms(deltas: BanditArmDelta[]): Promise<void> {
    if (deltas.length === 0) return;
    await this.client.batch(
      deltas.map((d) => ({
        sql: `INSERT INTO global_bandit (bucket, strategy, alpha, beta)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(bucket, strategy) DO UPDATE SET
                alpha = alpha + excluded.alpha - 1,
                beta = beta + excluded.beta - 1`,
        args: [d.bucket, d.strategy, d.reward ? 2 : 1, d.reward ? 1 : 2],
      })),
      'write',
    );
  }

  async recordRepairOutcome(outcome: RepairOutcomeInput): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO repair_outcomes (id, stack_key, criterion_kind, strategy, prompt_text, score_before, score_after, reward, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        outcome.stackKey,
        outcome.criterionKind,
        outcome.strategy,
        outcome.promptText,
        outcome.scoreBefore,
        outcome.scoreAfter,
        outcome.reward ? 1 : 0,
        new Date().toISOString(),
      ],
    });
  }

  async listRepairOutcomes(limit = 500): Promise<RepairOutcomeRow[]> {
    const res = await this.client.execute({
      sql: 'SELECT * FROM repair_outcomes ORDER BY created_at DESC LIMIT ?',
      args: [limit],
    });
    return (res.rows as Raw[]).map((r) => ({
      id: String(r.id),
      stackKey: String(r.stack_key),
      criterionKind: String(r.criterion_kind),
      strategy: String(r.strategy) as FollowUpStrategy,
      promptText: String(r.prompt_text),
      scoreBefore: Number(r.score_before),
      scoreAfter: Number(r.score_after),
      reward: Number(r.reward) === 1,
      createdAt: String(r.created_at),
    }));
  }

  async deleteProject(id: string): Promise<boolean> {
    const res = await this.client.execute({ sql: 'DELETE FROM projects WHERE id = ?', args: [id] });
    return res.rowsAffected > 0;
  }

  async purgeInactive(days: number): Promise<number> {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const res = await this.client.execute({ sql: 'DELETE FROM projects WHERE last_active_at < ?', args: [cutoff] });
    return res.rowsAffected;
  }

  async listTasks(projectId: string): Promise<TaskRow[]> {
    const res = await this.client.execute({ sql: 'SELECT * FROM tasks WHERE project_id = ? ORDER BY ord', args: [projectId] });
    return (res.rows as Raw[]).map(toTask);
  }

  async getTask(id: string): Promise<TaskRow | null> {
    const res = await this.client.execute({ sql: 'SELECT * FROM tasks WHERE id = ?', args: [id] });
    const row = res.rows[0] as Raw | undefined;
    return row ? toTask(row) : null;
  }

  async setTaskDone(id: string, done: boolean): Promise<void> {
    await this.client.execute({ sql: 'UPDATE tasks SET manual_done = ? WHERE id = ?', args: [done ? 1 : 0, id] });
  }

  async updateTaskDetails(id: string, updates: { title?: string | undefined; summary?: string | undefined }): Promise<void> {
    if (updates.title !== undefined) {
      await this.client.execute({ sql: 'UPDATE tasks SET title = ? WHERE id = ?', args: [updates.title, id] });
    }
    if (updates.summary !== undefined) {
      await this.client.execute({ sql: 'UPDATE tasks SET summary = ? WHERE id = ?', args: [updates.summary, id] });
    }
  }

  async splitTask(projectId: string, taskId: string, parts: Omit<PlannedTask, 'order'>[]): Promise<string[]> {
    const tasks = await this.listTasks(projectId);
    const idx = tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return [];

    const createdIds: string[] = [];
    const stmts: Array<{ sql: string; args: InValue[] }> = [{ sql: 'DELETE FROM tasks WHERE id = ?', args: [taskId] }];
    const before = tasks.slice(0, idx);
    const after = tasks.slice(idx + 1);
    let ord = 1;
    for (const t of before) stmts.push({ sql: 'UPDATE tasks SET ord = ? WHERE id = ?', args: [ord++, t.id] });
    for (const p of parts) {
      const newId = randomUUID();
      createdIds.push(newId);
      stmts.push({
        sql: 'INSERT INTO tasks (id, project_id, ord, key, kind, title, summary, depends_on, refs, criteria_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [newId, projectId, ord++, p.key, p.kind, p.title, p.summary, JSON.stringify(p.dependsOn), JSON.stringify(p.refs), JSON.stringify(p.criteria)],
      });
    }
    for (const t of after) stmts.push({ sql: 'UPDATE tasks SET ord = ? WHERE id = ?', args: [ord++, t.id] });
    await this.client.batch(stmts, 'write');
    return createdIds;
  }

  async createAttempt(projectId: string, uploadHash: string): Promise<string> {
    const id = randomUUID();
    await this.client.execute({
      sql: "INSERT INTO attempts (id, project_id, upload_hash, status, created_at) VALUES (?, ?, ?, 'running', ?)",
      args: [id, projectId, uploadHash, new Date().toISOString()],
    });
    return id;
  }

  async completeAttempt(id: string, data: { score: Score; results: CriterionResult[]; summary?: ProjectSummary | undefined; chunks?: CodeChunk[] | undefined }): Promise<void> {
    await this.client.execute({
      sql: "UPDATE attempts SET status = 'done', score_json = ?, results_json = ?, summary_json = ?, chunks_json = ? WHERE id = ?",
      args: [
        JSON.stringify(data.score),
        JSON.stringify(data.results),
        data.summary ? JSON.stringify(data.summary) : null,
        data.chunks ? JSON.stringify(data.chunks) : null,
        id,
      ],
    });
  }

  async setFollowUps(id: string, followUps: FollowUpDTO[]): Promise<void> {
    await this.client.execute({ sql: 'UPDATE attempts SET followups_json = ? WHERE id = ?', args: [JSON.stringify(followUps), id] });
  }

  async setReport(id: string, report: Report): Promise<void> {
    await this.client.execute({ sql: 'UPDATE attempts SET report_json = ? WHERE id = ?', args: [JSON.stringify(report), id] });
  }

  async failAttempt(id: string, message: string): Promise<void> {
    await this.client.execute({ sql: "UPDATE attempts SET status = 'failed', error = ? WHERE id = ?", args: [message, id] });
  }

  async getAttempt(id: string): Promise<AttemptRow | null> {
    const res = await this.client.execute({ sql: 'SELECT * FROM attempts WHERE id = ?', args: [id] });
    const row = res.rows[0] as Raw | undefined;
    return row ? toAttempt(row) : null;
  }

  async listAttempts(projectId: string): Promise<AttemptRow[]> {
    const res = await this.client.execute({ sql: 'SELECT * FROM attempts WHERE project_id = ? ORDER BY created_at DESC, rowid DESC', args: [projectId] });
    return (res.rows as Raw[]).map(toAttempt);
  }

  async latestDoneAttempt(projectId: string): Promise<AttemptRow | null> {
    const res = await this.client.execute({
      sql: "SELECT * FROM attempts WHERE project_id = ? AND status = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      args: [projectId],
    });
    const row = res.rows[0] as Raw | undefined;
    return row ? toAttempt(row) : null;
  }

  async failureCounts(projectId: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const res = await this.client.execute({
      sql: "SELECT results_json FROM attempts WHERE project_id = ? AND status = 'done' ORDER BY created_at ASC, rowid ASC",
      args: [projectId],
    });
    for (const row of res.rows as Raw[]) {
      for (const r of JSON.parse(row.results_json) as CriterionResult[]) {
        if (r.status === 'missing' || r.status === 'mismatch') counts[r.criterionId] = (counts[r.criterionId] ?? 0) + 1;
        else if (r.status === 'found') counts[r.criterionId] = 0;
      }
    }
    return counts;
  }

  async close(): Promise<void> {
    this.client.close();
  }
}
