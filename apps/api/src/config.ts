import type { LlmConfig, LlmProviderKind } from '@coach/llm';

export interface Config {
  port: number;
  host: string;
  databaseFile: string;
  databaseUrl?: string | undefined;
  databaseAuthToken?: string | undefined;
  corsOrigin: string;
  maxUploadBytes: number;
  analysisTimeoutMs: number;
  /** worker: run the check in a worker thread with a time limit. inline: run in-process (tests). */
  analysisMode: 'worker' | 'inline';
  retentionDays: number;
  rateLimit: boolean;
  trustProxy: boolean;
  collectRepairOutcomes: boolean;
  staticDir?: string | undefined;
  githubToken?: string | undefined;
  buildxAppUrl: string;
  buildxApiUrl: string;
  buildxAllowedHosts: string[];
  /** Optional fetch override (used by tests) for BuildX blueprint imports. */
  buildxFetchImpl?: typeof fetch | undefined;
  llm: LlmConfig;
}

const num = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function parseHostname(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const url = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`http://${trimmed}`);
    return url.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function parseAllowedHosts(envValue: string | undefined, urls: string[]): string[] {
  const hosts = new Set<string>();
  for (const url of urls) {
    const host = parseHostname(url);
    if (host) hosts.add(host);
  }
  if (envValue) {
    for (const part of envValue.split(',')) {
      const host = parseHostname(part);
      if (host) hosts.add(host);
    }
  }
  return [...hosts];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const buildxAppUrl = (env.BUILDX_APP_URL?.trim() || 'https://my-buildx.vercel.app').replace(/\/+$/, '');
  const buildxApiUrl = (env.BUILDX_API_URL?.trim() || 'https://buildx-3sqg.onrender.com').replace(/\/+$/, '');

  return {
    port: num(env.PORT, 8787),
    host: env.HOST ?? '127.0.0.1',
    databaseFile: env.DATABASE_FILE ?? 'data/coach.db',
    databaseUrl: env.DATABASE_URL || undefined,
    databaseAuthToken: env.DATABASE_AUTH_TOKEN || undefined,
    corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:5173',
    maxUploadBytes: num(env.MAX_UPLOAD_MB, 20) * 1024 * 1024,
    analysisTimeoutMs: num(env.ANALYSIS_TIMEOUT_MS, 30_000),
    analysisMode: env.ANALYSIS_MODE === 'inline' ? 'inline' : 'worker',
    retentionDays: num(env.RETENTION_DAYS, 30),
    rateLimit: env.RATE_LIMIT !== 'off',
    trustProxy: env.TRUST_PROXY === 'on' || (env.HOST === '0.0.0.0' && env.TRUST_PROXY !== 'off'),
    collectRepairOutcomes: env.COLLECT_REPAIR_OUTCOMES !== 'off',
    staticDir: env.STATIC_DIR || undefined,
    githubToken: env.GITHUB_TOKEN || undefined,
    buildxAppUrl,
    buildxApiUrl,
    buildxAllowedHosts: parseAllowedHosts(env.BUILDX_ALLOWED_HOSTS, [buildxAppUrl, buildxApiUrl]),
    llm: {
      provider: (['openai', 'gemini', 'anthropic'].includes(env.LLM_PROVIDER ?? '') ? env.LLM_PROVIDER : 'none') as LlmProviderKind,
      apiKey: env.LLM_API_KEY || undefined,
      model: env.LLM_MODEL || undefined,
      fallbackModel: env.LLM_FALLBACK_MODEL || undefined,
      baseUrl: env.LLM_BASE_URL || undefined,
      fallbackBaseUrl: env.LLM_FALLBACK_URL || undefined,
      timeoutMs: num(env.LLM_TIMEOUT_MS, 25_000),
    },
  };
}
