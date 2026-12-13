import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Node's built-in SQLite (node:sqlite). No native module to compile, so install works on any supported Node. */
export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  profile TEXT NOT NULL,
  blueprint_json TEXT NOT NULL,
  bandit_json TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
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
);
CREATE INDEX IF NOT EXISTS tasks_by_project ON tasks(project_id, ord);
CREATE TABLE IF NOT EXISTS attempts (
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
);
CREATE INDEX IF NOT EXISTS attempts_by_project ON attempts(project_id, created_at);
CREATE TABLE IF NOT EXISTS global_bandit (
  bucket TEXT NOT NULL,
  strategy TEXT NOT NULL,
  alpha REAL NOT NULL DEFAULT 1,
  beta REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, strategy)
);
CREATE TABLE IF NOT EXISTS repair_outcomes (
  id TEXT PRIMARY KEY,
  stack_key TEXT NOT NULL,
  criterion_kind TEXT NOT NULL,
  strategy TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  score_before INTEGER NOT NULL,
  score_after INTEGER NOT NULL,
  reward INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS repair_outcomes_by_date ON repair_outcomes(created_at DESC);
`;

/** Opens the database. Only metadata and results are stored, never uploaded source files. */
export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec(SCHEMA);
  const attemptCols = db.prepare("PRAGMA table_info('attempts')").all() as Array<{ name: string }>;
  if (!attemptCols.some((c) => c.name === 'summary_json')) {
    db.exec('ALTER TABLE attempts ADD COLUMN summary_json TEXT');
  }
  if (!attemptCols.some((c) => c.name === 'chunks_json')) {
    db.exec('ALTER TABLE attempts ADD COLUMN chunks_json TEXT');
  }
  const projectCols = db.prepare("PRAGMA table_info('projects')").all() as Array<{ name: string }>;
  if (!projectCols.some((c) => c.name === 'bandit_json')) {
    db.exec('ALTER TABLE projects ADD COLUMN bandit_json TEXT');
  }
  return db;
}
