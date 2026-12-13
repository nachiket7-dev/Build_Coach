import type { Blueprint } from '@coach/blueprint';
import type { CodeChunk, CriterionResult, ProjectSummary } from '@coach/checker';
import type { BanditState, FollowUpStrategy, PlannedTask } from '@coach/prompts';
import type { FollowUpDTO, Profile, Report, Score } from '@coach/shared';
import type { AttemptRow, ProjectRow, TaskRow } from './store.js';

export interface BanditArmDelta {
  bucket: string;
  strategy: FollowUpStrategy;
  reward: boolean;
}

export interface RepairOutcomeInput {
  stackKey: string;
  criterionKind: string;
  strategy: FollowUpStrategy;
  promptText: string;
  scoreBefore: number;
  scoreAfter: number;
  reward: boolean;
}

export interface RepairOutcomeRow extends RepairOutcomeInput {
  id: string;
  createdAt: string;
}

/**
 * Async storage contract separating persistence from Fastify routes and analysis workers.
 * Implemented by `Store` (`node:sqlite`) and `LibsqlStore` (`@libsql/client` for Turso/remote libSQL).
 */
export interface ProjectStore {
  createProject(input: { name: string; description: string; profile: Profile; blueprint: Blueprint; tasks: PlannedTask[] }): Promise<string>;
  getProject(id: string): Promise<ProjectRow | null>;
  getBlueprint(id: string): Promise<Blueprint | null>;
  touch(id: string): Promise<void>;
  setProfile(id: string, profile: Profile): Promise<void>;
  getBanditState(id: string): Promise<BanditState>;
  setBanditState(id: string, state: BanditState): Promise<void>;
  getGlobalBanditState(): Promise<BanditState>;
  updateGlobalBanditArms(deltas: BanditArmDelta[]): Promise<void>;
  recordRepairOutcome(outcome: RepairOutcomeInput): Promise<void>;
  listRepairOutcomes(limit?: number): Promise<RepairOutcomeRow[]>;
  deleteProject(id: string): Promise<boolean>;
  purgeInactive(days: number): Promise<number>;
  listTasks(projectId: string): Promise<TaskRow[]>;
  getTask(id: string): Promise<TaskRow | null>;
  setTaskDone(id: string, done: boolean): Promise<void>;
  updateTaskDetails(id: string, updates: { title?: string | undefined; summary?: string | undefined }): Promise<void>;
  splitTask(projectId: string, taskId: string, parts: Omit<PlannedTask, 'order'>[]): Promise<string[]>;
  createAttempt(projectId: string, uploadHash: string): Promise<string>;
  completeAttempt(id: string, data: { score: Score; results: CriterionResult[]; summary?: ProjectSummary | undefined; chunks?: CodeChunk[] | undefined }): Promise<void>;
  setFollowUps(id: string, followUps: FollowUpDTO[]): Promise<void>;
  setReport(id: string, report: Report): Promise<void>;
  failAttempt(id: string, message: string): Promise<void>;
  getAttempt(id: string): Promise<AttemptRow | null>;
  listAttempts(projectId: string): Promise<AttemptRow[]>;
  latestDoneAttempt(projectId: string): Promise<AttemptRow | null>;
  failureCounts(projectId: string): Promise<Record<string, number>>;
  close(): Promise<void>;
}
