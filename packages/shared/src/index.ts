/**
 * Types that cross the network between the API and the web app.
 * Types only, no dependencies, so the browser bundle never pulls in server code.
 */

export type Status = 'found' | 'missing' | 'mismatch' | 'undetermined';
export type Confidence = 'high' | 'medium' | 'low';

export interface Evidence {
  file: string;
  line?: number;
}

export interface CriterionResult {
  criterionId: string;
  status: Status;
  confidence: Confidence;
  detail: string;
  evidence?: Evidence;
}

export interface Score {
  /** Share of checkable weight found, 0 to 100. Null when nothing could be checked. */
  percent: number | null;
  /** Undetermined items counted as missing. */
  low: number | null;
  /** Undetermined items counted as found. */
  high: number | null;
  found: number;
  missing: number;
  mismatch: number;
  undetermined: number;
}

/** Which kind of AI tool the prompts are written for. */
export type Profile = 'editor-agent' | 'no-code-builder';

/**
 * todo: not checked yet. manual: no automatic checks exist for this step yet.
 * needs_review: everything checkable was found, but some items could not be determined.
 * confirmed: a step with no automatic checks that the person marked as done themselves.
 */
export type TaskStatus = 'todo' | 'complete' | 'needs_work' | 'needs_review' | 'blocked' | 'manual' | 'confirmed';

export type TaskKind = 'setup' | 'table' | 'auth' | 'resource' | 'screen';

export interface ReportItem {
  criterionId: string;
  label: string;
  why: string;
  status: Status;
  confidence: Confidence;
  detail: string;
  evidence?: Evidence;
}

export interface ReportTask {
  taskId: string;
  title: string;
  status: TaskStatus;
  items: ReportItem[];
}

export interface FeatureTraceDTO {
  featureGroup: 'authentication' | 'core' | 'admin' | 'screen';
  featureText: string;
  status: 'traced' | 'weak' | 'untraced';
  score: number;
  evidenceChunks: Array<{
    file: string;
    startLine: number;
    endLine: number;
    symbolName: string;
    similarity: number;
  }>;
}

export interface NeuralHandlerSignalDTO {
  file: string;
  line: number;
  method: string;
  path: string;
  implQuality: 'real_implementation' | 'partial_logic' | 'stub_or_mock';
  authStrength: 'verified_token_or_session' | 'noop_or_weak' | 'no_auth';
  crudIntent: 'create' | 'list' | 'read_one' | 'update' | 'delete';
  confidence: number;
  backend?: 'onnx' | 'heuristic';
}

export interface SemanticFindingDTO {
  criterionId: string;
  method: string;
  path: string;
  file: string;
  line: number;
  verdict: 'implemented' | 'stub_or_mock' | 'logic_gap';
  securityFlags: string[];
  plainExplanation: string;
  fixHint?: string;
  source: 'llm' | 'onnx' | 'heuristic';
}

export interface Report {
  headline: string;
  score: Score;
  tasks: ReportTask[];
  notes: string[];
  limitations: string[];
  featureTraces?: FeatureTraceDTO[];
  neuralSignals?: NeuralHandlerSignalDTO[];
  semanticFindings?: SemanticFindingDTO[];
}

export interface ProjectSummaryDTO {
  framework: string | null;
  schemaSources: Array<'sql' | 'prisma' | 'drizzle' | 'mongoose'>;
  routeFiles: string[];
  schemaFiles: string[];
  guardFiles: string[];
  hasFrontend: boolean;
}

export interface CodeChunkDTO {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  kind: 'route_handler' | 'middleware' | 'schema_model' | 'react_component' | 'function';
  symbolName: string;
  code: string;
  astSummary: string;
}

export interface TaskDTO {
  id: string;
  order: number;
  kind: TaskKind;
  title: string;
  summary: string;
  status: TaskStatus;
  criteriaCount: number;
  isCurrent: boolean;
  dependsOn: string[];
  dependsOnIds?: string[];
  refs?: string[];
  prereqsComplete: boolean;
}

export interface TaskCriterionDTO {
  id: string;
  kind: string;
  label: string;
  why: string;
  failureCount?: number;
  latest?: { status: Status; confidence: Confidence; detail: string; evidence?: Evidence };
}

export interface TaskDetailDTO extends TaskDTO {
  criteria: TaskCriterionDTO[];
}

export interface PromptDTO {
  kind: 'initial' | 'targeted' | 'explain-first';
  strategy?: string;
  text: string;
  tooLong: boolean;
  advice?: string;
  createdAt: string;
}

export interface RetrievedChunkDTO {
  file: string;
  startLine: number;
  endLine: number;
  symbolName: string;
  code: string;
  similarity: number;
}

export interface TaskPromptsDTO {
  initial: PromptDTO;
  /** Set when the latest check found something missing in this task. */
  followUp: PromptDTO | null;
  relevantChunks?: RetrievedChunkDTO[];
}

export interface SourceBuildxRef {
  id?: string;
  url?: string;
  apiUrl?: string;
  githubUrl?: string;
}

export interface ProjectDTO {
  id: string;
  name: string;
  description: string;
  profile: Profile;
  createdAt: string;
  stack: { framework?: string; db?: string; auth?: string };
  sourceBuildx?: SourceBuildxRef;
  progress: { total: number; complete: number; checkable: number };
  latestScore: Score | null;
  currentTaskId: string | null;
}

export interface AttemptSummaryDTO {
  id: string;
  createdAt: string;
  status: 'running' | 'done' | 'failed';
  score: Score | null;
  error?: string;
}

export interface FollowUpDTO {
  taskId: string;
  taskTitle: string;
  prompt: PromptDTO;
}

export interface AttemptDetailDTO extends AttemptSummaryDTO {
  report: Report | null;
  followUps: FollowUpDTO[];
  summary?: ProjectSummaryDTO | null;
  chunks?: CodeChunkDTO[];
  previousAttemptId?: string | null;
}

export interface HealthDTO {
  ok: true;
  engines: {
    llmProvider: string;
    llmModel?: string;
    hasLlm: boolean;
    onnxAstVerifier: boolean;
  };
}

export type BlueprintPreviewDTO =
  | {
      valid: true;
      appName: string;
      description: string;
      stack: ProjectDTO['stack'];
      tasks: Array<{
        key: string;
        order: number;
        kind: TaskKind;
        title: string;
        summary: string;
        criteriaCount: number;
        dependsOn: string[];
        refs: string[];
      }>;
      stats: {
        tables: number;
        endpoints: number;
        screens: number;
        checkableCriteria: number;
      };
    }
  | {
      valid: false;
      problems: string[];
    };

export interface BlueprintImportResponseDTO {
  origin: 'buildx' | 'openapi' | 'schema' | 'zip-embedded' | 'ast-inferred' | 'generated';
  source?: 'llm' | 'template';
  blueprintJson: string;
  preview: BlueprintPreviewDTO;
  sourceBuildx?: SourceBuildxRef;
  warnings?: string[];
}

export interface GradeResultDTO {
  appName: string;
  checkedAt: string;
  report: Report;
  followUps: FollowUpDTO[];
}

export interface ProjectExportDTO {
  version: '1.0';
  exportedAt: string;
  project: ProjectDTO;
  tasks: TaskDTO[];
  latestReport: Report | null;
  followUps: FollowUpDTO[];
}

export interface TriageResultDTO {
  source: 'llm' | 'template';
  diagnosis: string;
  nextPrompt: string;
  suggestSplit: boolean;
}

export interface ApiError {
  error: string;
  problems?: string[];
}
