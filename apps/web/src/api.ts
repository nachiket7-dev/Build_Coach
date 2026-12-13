import type {
  AttemptDetailDTO, AttemptSummaryDTO, BlueprintImportResponseDTO, BlueprintPreviewDTO, FollowUpDTO, GradeResultDTO, HealthDTO, Profile, ProjectDTO, ProjectExportDTO, TaskDTO, TaskDetailDTO, TaskPromptsDTO, TriageResultDTO,
} from '@coach/shared';

/** A failure with a message that is safe and useful to show as it is. */
export class ApiFailure extends Error {
  constructor(message: string, readonly problems: string[] = [], readonly status = 0) {
    super(message);
  }
}

const BASE: string = import.meta.env.VITE_API_URL ?? '';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, init);
  } catch {
    throw new ApiFailure('Could not reach the server. Check that the API is running, then try again.');
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as { error?: string; problems?: string[] } | null;
  if (!res.ok) throw new ApiFailure(data?.error ?? 'Something went wrong. Try again.', data?.problems ?? [], res.status);
  return data as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  health: () => request<HealthDTO>('/health'),
  previewBlueprint: (blueprint: unknown) => request<BlueprintPreviewDTO>('/blueprint/preview', json('POST', { blueprint })),
  importBuildx: (urlOrId: string) =>
    request<BlueprintImportResponseDTO>('/blueprint/import-buildx', json('POST', { urlOrId })),
  generateBlueprint: (idea: string, stack?: { framework?: string; db?: string; auth?: string }) => {
    const cleanStack = stack
      ? Object.fromEntries(Object.entries(stack).filter(([, v]) => typeof v === 'string' && v.trim().length > 0))
      : undefined;
    return request<BlueprintImportResponseDTO>(
      '/blueprint/generate',
      json('POST', cleanStack && Object.keys(cleanStack).length > 0 ? { idea, stack: cleanStack } : { idea }),
    );
  },
  inferBlueprintFromZip: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<BlueprintImportResponseDTO>('/blueprint/infer-zip', { method: 'POST', body: form });
  },
  importSpec: (rawText: string, filename?: string) =>
    request<BlueprintImportResponseDTO>(
      '/blueprint/import-spec',
      json('POST', filename ? { rawText, filename } : { rawText }),
    ),
  demo: (variant: 'shop-partial' | 'shop-complete') =>
    request<{ project: ProjectDTO; attempt: AttemptSummaryDTO }>(`/demo/${variant}`, { method: 'POST' }),
  blueprintJson: (id: string) => request<Record<string, unknown>>(`/projects/${id}/blueprint`),
  createProject: (blueprint: string, profile: Profile) =>
    request<{ project: ProjectDTO; tasks: TaskDTO[] }>('/projects', json('POST', { blueprint, profile })),
  project: (id: string) => request<ProjectDTO>(`/projects/${id}`),
  setProfile: (id: string, profile: Profile) => request<ProjectDTO>(`/projects/${id}`, json('PATCH', { profile })),
  deleteProject: (id: string) => request<void>(`/projects/${id}`, { method: 'DELETE' }),
  tasks: (id: string) => request<TaskDTO[]>(`/projects/${id}/tasks`),
  history: (id: string) => request<AttemptSummaryDTO[]>(`/projects/${id}/history`),
  task: (id: string) => request<TaskDetailDTO>(`/tasks/${id}`),
  prompts: (id: string) => request<TaskPromptsDTO>(`/tasks/${id}/prompt`),
  markDone: (id: string, done: boolean) => request<TaskDetailDTO>(`/tasks/${id}`, json('PATCH', { done })),
  updateTask: (id: string, patch: { title?: string; summary?: string }) =>
    request<TaskDetailDTO>(`/tasks/${id}`, json('PATCH', patch)),
  splitTask: (id: string) => request<TaskDTO[]>(`/tasks/${id}/split`, { method: 'POST' }),
  triageTask: (id: string, pastedText: string) => request<TriageResultDTO>(`/tasks/${id}/triage`, json('POST', { pastedText })),
  smokeTests: (projectId: string) => request<{ filename: string; content: string }>(`/projects/${projectId}/smoke-tests`),
  upload: (projectId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ attempt: AttemptSummaryDTO; cached: boolean }>(`/projects/${projectId}/attempts`, { method: 'POST', body: form });
  },
  uploadGithub: (projectId: string, repoUrl: string, ref?: string) =>
    request<{ attempt: AttemptSummaryDTO; cached: boolean }>(`/projects/${projectId}/attempts/github`, json('POST', { repoUrl, ...(ref ? { ref } : {}) })),
  grade: (blueprint: string, file: File) => {
    const form = new FormData();
    if (blueprint.trim().length > 0) {
      form.append('blueprint', blueprint);
    }
    form.append('file', file);
    return request<GradeResultDTO>('/grade', { method: 'POST', body: form });
  },
  exportProject: (projectId: string) => request<ProjectExportDTO>(`/projects/${projectId}/export`),
  attempt: (id: string) => request<AttemptDetailDTO>(`/attempts/${id}`),
  followUps: (id: string) => request<FollowUpDTO[]>(`/attempts/${id}/followups`, { method: 'POST' }),
};
