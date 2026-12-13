import { randomBytes, randomUUID } from 'node:crypto';
import type { Blueprint } from '@coach/blueprint';
import type { CodeChunk, Criterion, CriterionResult, ProjectSummary } from '@coach/checker';
import type { BanditState, FollowUpStrategy, PlannedTask } from '@coach/prompts';
import type { FollowUpDTO, Profile, Report, Score, TaskKind } from '@coach/shared';
import type { Db } from './db.js';
import type { BanditArmDelta, ProjectStore, RepairOutcomeInput, RepairOutcomeRow } from './store-interface.js';

export interface ProjectRow {
  id: string;
  name: string;
  description: string;
  profile: Profile;
  createdAt: string;
  lastActiveAt: string;
}

export interface TaskRow {
  id: string;
  projectId: string;
  order: number;
  key: string;
  kind: TaskKind;
  title: string;
  summary: string;
  dependsOn: string[];
  refs: string[];
  criteria: Criterion[];
  manualDone: boolean;
}

export interface AttemptRow {
  id: string;
  projectId: string;
  uploadHash: string;
  status: 'running' | 'done' | 'failed';
  createdAt: string;
  score: Score | null;
  results: CriterionResult[] | null;
  report: Report | null;
  followUps: FollowUpDTO[] | null;
  summary: ProjectSummary | null;
  chunks: CodeChunk[] | null;
  error: string | null;
}

type Raw = Record<string, any>;
const json = <T>(value: unknown): T | null => (typeof value === 'string' ? (JSON.parse(value) as T) : null);

const toProject = (r: Raw): ProjectRow => ({
  id: r.id, name: r.name, description: r.description, profile: r.profile, createdAt: r.created_at, lastActiveAt: r.last_active_at,
});
const toTask = (r: Raw): TaskRow => ({
  id: r.id, projectId: r.project_id, order: r.ord, key: r.key, kind: r.kind, title: r.title, summary: r.summary,
  dependsOn: JSON.parse(r.depends_on), refs: JSON.parse(r.refs), criteria: JSON.parse(r.criteria_json), manualDone: r.manual_done === 1,
});
const toAttempt = (r: Raw): AttemptRow => ({
  id: r.id, projectId: r.project_id, uploadHash: r.upload_hash, status: r.status, createdAt: r.created_at,
  score: json<Score>(r.score_json), results: json<CriterionResult[]>(r.results_json), report: json<Report>(r.report_json),
  followUps: json<FollowUpDTO[]>(r.followups_json), summary: json<ProjectSummary>(r.summary_json), chunks: json<CodeChunk[]>(r.chunks_json), error: r.error ?? null,
});

export class Store implements ProjectStore {
  constructor(private readonly db: Db) {}

  /** node:sqlite has no transaction helper, so this is BEGIN, then COMMIT or ROLLBACK. */
  private transaction(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** 128 random bits: the project link is the only key to it, so it must be unguessable. */
  async createProject(input: { name: string; description: string; profile: Profile; blueprint: Blueprint; tasks: PlannedTask[] }): Promise<string> {
    const id = randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const insertTask = this.db.prepare(
      'INSERT INTO tasks (id, project_id, ord, key, kind, title, summary, depends_on, refs, criteria_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.transaction(() => {
      this.db
        .prepare('INSERT INTO projects (id, name, description, profile, blueprint_json, created_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, input.name, input.description, input.profile, JSON.stringify(input.blueprint), now, now);
      for (const t of input.tasks) {
        insertTask.run(randomUUID(), id, t.order, t.key, t.kind, t.title, t.summary, JSON.stringify(t.dependsOn), JSON.stringify(t.refs), JSON.stringify(t.criteria));
      }
    });
    return id;
  }

  async getProject(id: string): Promise<ProjectRow | null> {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Raw | undefined;
    return row ? toProject(row) : null;
  }

  async getBlueprint(id: string): Promise<Blueprint | null> {
    const row = this.db.prepare('SELECT blueprint_json FROM projects WHERE id = ?').get(id) as Raw | undefined;
    return row ? (JSON.parse(row.blueprint_json) as Blueprint) : null;
  }

  async touch(id: string): Promise<void> {
    this.db.prepare('UPDATE projects SET last_active_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  async setProfile(id: string, profile: Profile): Promise<void> {
    this.db.prepare('UPDATE projects SET profile = ? WHERE id = ?').run(profile, id);
  }

  async getBanditState(id: string): Promise<BanditState> {
    const row = this.db.prepare('SELECT bandit_json FROM projects WHERE id = ?').get(id) as Raw | undefined;
    return row && typeof row.bandit_json === 'string' ? (JSON.parse(row.bandit_json) as BanditState) : {};
  }

  async setBanditState(id: string, state: BanditState): Promise<void> {
    this.db.prepare('UPDATE projects SET bandit_json = ? WHERE id = ?').run(JSON.stringify(state), id);
  }

  async getGlobalBanditState(): Promise<BanditState> {
    const rows = this.db.prepare('SELECT bucket, strategy, alpha, beta FROM global_bandit').all() as Raw[];
    const state: BanditState = {};
    for (const r of rows) {
      const strat = r.strategy as FollowUpStrategy;
      const bucket = (state[r.bucket] ?? {
        targeted: { alpha: 1, beta: 1 },
        'split-hint': { alpha: 1, beta: 1 },
        'example-guided': { alpha: 1, beta: 1 },
        'explain-first': { alpha: 1, beta: 1 },
      });
      bucket[strat] = { alpha: Number(r.alpha), beta: Number(r.beta) };
      state[r.bucket] = bucket;
    }
    return state;
  }

  async updateGlobalBanditArms(deltas: BanditArmDelta[]): Promise<void> {
    if (deltas.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO global_bandit (bucket, strategy, alpha, beta)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(bucket, strategy) DO UPDATE SET
         alpha = alpha + excluded.alpha - 1,
         beta = beta + excluded.beta - 1`,
    );
    this.transaction(() => {
      for (const d of deltas) {
        stmt.run(d.bucket, d.strategy, d.reward ? 2 : 1, d.reward ? 1 : 2);
      }
    });
  }

  async recordRepairOutcome(outcome: RepairOutcomeInput): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO repair_outcomes (id, stack_key, criterion_kind, strategy, prompt_text, score_before, score_after, reward, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        outcome.stackKey,
        outcome.criterionKind,
        outcome.strategy,
        outcome.promptText,
        outcome.scoreBefore,
        outcome.scoreAfter,
        outcome.reward ? 1 : 0,
        new Date().toISOString(),
      );
  }

  async listRepairOutcomes(limit = 500): Promise<RepairOutcomeRow[]> {
    const rows = this.db
      .prepare('SELECT * FROM repair_outcomes ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Raw[];
    return rows.map((r) => ({
      id: r.id,
      stackKey: r.stack_key,
      criterionKind: r.criterion_kind,
      strategy: r.strategy as FollowUpStrategy,
      promptText: r.prompt_text,
      scoreBefore: Number(r.score_before),
      scoreAfter: Number(r.score_after),
      reward: Number(r.reward) === 1,
      createdAt: r.created_at,
    }));
  }

  async deleteProject(id: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes > 0;
  }

  /** Removes projects nobody has opened for a while. */
  async purgeInactive(days: number): Promise<number> {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return Number(this.db.prepare('DELETE FROM projects WHERE last_active_at < ?').run(cutoff).changes);
  }

  async listTasks(projectId: string): Promise<TaskRow[]> {
    return (this.db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY ord').all(projectId) as Raw[]).map(toTask);
  }

  async getTask(id: string): Promise<TaskRow | null> {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Raw | undefined;
    return row ? toTask(row) : null;
  }

  async setTaskDone(id: string, done: boolean): Promise<void> {
    this.db.prepare('UPDATE tasks SET manual_done = ? WHERE id = ?').run(done ? 1 : 0, id);
  }

  async updateTaskDetails(id: string, updates: { title?: string | undefined; summary?: string | undefined }): Promise<void> {
    if (updates.title !== undefined) {
      this.db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(updates.title, id);
    }
    if (updates.summary !== undefined) {
      this.db.prepare('UPDATE tasks SET summary = ? WHERE id = ?').run(updates.summary, id);
    }
  }

  /**
   * Splits one multi-criterion task into smaller sequential tasks in place,
   * preserving project ordering. Returns the new task IDs.
   */
  async splitTask(projectId: string, taskId: string, parts: Omit<PlannedTask, 'order'>[]): Promise<string[]> {
    const tasks = await this.listTasks(projectId);
    const idx = tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return [];

    const createdIds: string[] = [];
    this.transaction(() => {
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
      const before = tasks.slice(0, idx);
      const after = tasks.slice(idx + 1);
      let ord = 1;
      const updateOrd = this.db.prepare('UPDATE tasks SET ord = ? WHERE id = ?');
      const insertTask = this.db.prepare(
        'INSERT INTO tasks (id, project_id, ord, key, kind, title, summary, depends_on, refs, criteria_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const t of before) updateOrd.run(ord++, t.id);
      for (const p of parts) {
        const newId = randomUUID();
        createdIds.push(newId);
        insertTask.run(newId, projectId, ord++, p.key, p.kind, p.title, p.summary, JSON.stringify(p.dependsOn), JSON.stringify(p.refs), JSON.stringify(p.criteria));
      }
      for (const t of after) updateOrd.run(ord++, t.id);
    });
    return createdIds;
  }

  async createAttempt(projectId: string, uploadHash: string): Promise<string> {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO attempts (id, project_id, upload_hash, status, created_at) VALUES (?, ?, ?, 'running', ?)")
      .run(id, projectId, uploadHash, new Date().toISOString());
    return id;
  }

  /** Saves the raw results. The report and follow-ups are added next, once failure counts include this attempt. */
  async completeAttempt(id: string, data: { score: Score; results: CriterionResult[]; summary?: ProjectSummary | undefined; chunks?: CodeChunk[] | undefined }): Promise<void> {
    this.db
      .prepare("UPDATE attempts SET status = 'done', score_json = ?, results_json = ?, summary_json = ?, chunks_json = ? WHERE id = ?")
      .run(
        JSON.stringify(data.score),
        JSON.stringify(data.results),
        data.summary ? JSON.stringify(data.summary) : null,
        data.chunks ? JSON.stringify(data.chunks) : null,
        id,
      );
  }

  async setFollowUps(id: string, followUps: FollowUpDTO[]): Promise<void> {
    this.db.prepare('UPDATE attempts SET followups_json = ? WHERE id = ?').run(JSON.stringify(followUps), id);
  }

  async setReport(id: string, report: Report): Promise<void> {
    this.db.prepare('UPDATE attempts SET report_json = ? WHERE id = ?').run(JSON.stringify(report), id);
  }

  async failAttempt(id: string, message: string): Promise<void> {
    this.db.prepare("UPDATE attempts SET status = 'failed', error = ? WHERE id = ?").run(message, id);
  }

  async getAttempt(id: string): Promise<AttemptRow | null> {
    const row = this.db.prepare('SELECT * FROM attempts WHERE id = ?').get(id) as Raw | undefined;
    return row ? toAttempt(row) : null;
  }

  async listAttempts(projectId: string): Promise<AttemptRow[]> {
    return (this.db.prepare('SELECT * FROM attempts WHERE project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId) as Raw[]).map(toAttempt);
  }

  async latestDoneAttempt(projectId: string): Promise<AttemptRow | null> {
    const row = this.db
      .prepare("SELECT * FROM attempts WHERE project_id = ? AND status = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(projectId) as Raw | undefined;
    return row ? toAttempt(row) : null;
  }

  /**
   * Consecutive failed checks per criterion, oldest attempt to newest.
   * Found resets the count, undetermined leaves it alone.
   */
  async failureCounts(projectId: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const rows = this.db
      .prepare("SELECT results_json FROM attempts WHERE project_id = ? AND status = 'done' ORDER BY created_at ASC, rowid ASC")
      .all(projectId) as Raw[];
    for (const row of rows) {
      for (const r of JSON.parse(row.results_json) as CriterionResult[]) {
        if (r.status === 'missing' || r.status === 'mismatch') counts[r.criterionId] = (counts[r.criterionId] ?? 0) + 1;
        else if (r.status === 'found') counts[r.criterionId] = 0;
      }
    }
    return counts;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
