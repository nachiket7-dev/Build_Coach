import type { Blueprint, BlueprintEndpoint, BlueprintTable } from '@coach/blueprint';
import type { Criterion, CriterionResult } from '@coach/checker';
import type { NeuralHandlerSignalDTO, Profile, SemanticFindingDTO } from '@coach/shared';
import { buildDeterministicBlueprint, parseAndNormalizeLlmBlueprint, resolveStack } from './blueprint-gen.js';

export type LlmProviderKind = 'none' | 'openai' | 'gemini' | 'anthropic';

export interface LlmConfig {
  provider: LlmProviderKind;
  apiKey?: string | undefined;
  model?: string | undefined;
  baseUrl?: string | undefined;
  fallbackBaseUrl?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface TriageInput {
  blueprint: Blueprint;
  taskTitle: string;
  criteria: Criterion[];
  results: CriterionResult[];
  pastedText: string;
  profile: Profile;
}

export interface TriageOutput {
  source: 'llm' | 'template';
  diagnosis: string;
  nextPrompt: string;
  suggestSplit: boolean;
}

/**
 * Deterministic fallback when LLM_PROVIDER=none or an external LLM request fails/times out.
 * Never alters deterministic checker verdicts or scores.
 */
export function deterministicTriage(input: TriageInput): TriageOutput {
  const byId = new Map(input.criteria.map((c) => [c.id, c]));
  const failing = input.results.filter((r) => r.status === 'missing' || r.status === 'mismatch');
  const trimmed = input.pastedText.trim();
  const hasError = /(error|exception|cannot find|syntaxerror|typeerror|failed|enoent|econnrefused)/i.test(trimmed);

  const missingLabels = failing.map((r) => `- ${byId.get(r.criterionId)?.label ?? r.criterionId} (${r.detail})`).join('\n');
  const suggestSplit = failing.length > 1;

  const diagnosis = hasError
    ? 'Your AI tool ran into an error before finishing this step. Ask it to fix the specific error first without changing unrelated files.'
    : 'Your AI tool explained its state, and the items below are still not matching the blueprint. Ask it to make one small targeted fix.';

  const role =
    input.profile === 'editor-agent'
      ? 'You are a careful full-stack developer working in an existing project.'
      : 'You are helping me build a web app. I do not read code, so explain things in plain words.';

  const nextPrompt = [
    `Role: ${role}`,
    `Context: I am building ${input.blueprint.appName}. We are on "${input.taskTitle}".`,
    trimmed ? `What you said / the error I saw:\n"""\n${trimmed.slice(0, 1500)}\n"""` : '',
    missingLabels ? `What is still missing in the code:\n${missingLabels}` : '',
    'Task: Make the smallest change needed to resolve the issue above so every item in the list is present.',
    'Constraints:\n- Do not rewrite unrelated files.\n- Keep everything that already works.',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { source: 'template', diagnosis, nextPrompt, suggestSplit };
}

async function callOpenAiEndpoint(
  baseUrl: string,
  apiKey: string,
  model: string,
  system: string,
  user: string,
  timeoutMs: number,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const base = baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callProvider(config: LlmConfig, system: string, user: string, maxTokens = 900): Promise<string | null> {
  if (config.provider === 'none') return null;
  const timeoutMs = config.timeoutMs ?? 12_000;

  if (config.provider === 'openai') {
    const apiKey = config.apiKey ?? 'local';
    const model = config.model ?? 'gpt-4o-mini';
    const primary = await callOpenAiEndpoint(config.baseUrl ?? 'https://api.openai.com/v1', apiKey, model, system, user, timeoutMs);
    if (primary) return primary;
    if (config.fallbackBaseUrl) {
      return callOpenAiEndpoint(config.fallbackBaseUrl, apiKey, model, system, user, timeoutMs);
    }
    return null;
  }

  if (!config.apiKey) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (config.provider === 'gemini') {
      const model = config.model ?? 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { temperature: 0.2 },
        }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
    }

    if (config.provider === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': config.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: config.model ?? 'claude-3-5-haiku-latest',
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: user }],
        }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      return data.content?.[0]?.text ?? null;
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Guardrailed triage for blocked steps: translates the user's pasted AI reply or error
 * into a plain-English diagnosis and a targeted next prompt. Falls back seamlessly to
 * `deterministicTriage` on missing key, timeout, or malformed output.
 */
export async function triageBlockedStep(input: TriageInput, config: LlmConfig): Promise<TriageOutput> {
  const fallback = deterministicTriage(input);
  if (config.provider === 'none' || !config.apiKey) return fallback;

  const system =
    'You are Build Coach, helping a non-coder fix a stuck software step. ' +
    'Never claim code works or override check results. ' +
    'Respond with strict JSON: {"diagnosis":"plain 1-2 sentence explanation","nextPrompt":"clear prompt to paste into the AI tool","suggestSplit":boolean}.';

  const user = JSON.stringify({
    appName: input.blueprint.appName,
    profile: input.profile,
    taskTitle: input.taskTitle,
    failing: input.results.filter((r) => r.status === 'missing' || r.status === 'mismatch'),
    pastedReply: input.pastedText.slice(0, 2000),
  });

  const raw = await callProvider(config, system, user);
  if (!raw) return fallback;

  try {
    const cleaned = raw.replace(/^```json\s*|\s*```$/g, '').trim();
    const parsed = JSON.parse(cleaned) as Partial<TriageOutput>;
    if (typeof parsed.diagnosis === 'string' && typeof parsed.nextPrompt === 'string') {
      return {
        source: 'llm',
        diagnosis: parsed.diagnosis,
        nextPrompt: parsed.nextPrompt,
        suggestSplit: Boolean(parsed.suggestSplit),
      };
    }
  } catch {
    // Fall back to deterministic template if LLM output is not valid JSON
  }
  return fallback;
}

export interface SemanticVerifyInput {
  criterionId: string;
  blueprint: Blueprint;
  endpoint: BlueprintEndpoint;
  file: string;
  line: number;
  handlerCode: string;
  relatedTables: BlueprintTable[];
  onnxSignal?: NeuralHandlerSignalDTO | undefined;
}

/**
 * Neuro-Symbolic Semantic Judge:
 * Uses bounded AST-extracted handler code + target schema to detect stubs,
 * missing DB writes, plaintext passwords, or missing ownership checks.
 * Falls back cleanly to Pillar 2's ONNX AST-Transformer signal when LLM is disabled/offline.
 */
export async function verifySemanticLogic(input: SemanticVerifyInput, config: LlmConfig): Promise<SemanticFindingDTO> {
  const fallbackFinding = (): SemanticFindingDTO => {
    const flags: string[] = [];
    const sig = input.onnxSignal;
    if (sig?.implQuality === 'stub_or_mock') flags.push('stub_or_mock');
    if (input.endpoint.auth && sig?.authStrength === 'noop_or_weak') flags.push('weak_auth_guard');
    if (/password/i.test(input.handlerCode) && !/bcrypt|argon2|scrypt|hash/i.test(input.handlerCode) && input.endpoint.path.includes('register')) {
      flags.push('plaintext_password_risk');
    }

    const verdict: SemanticFindingDTO['verdict'] =
      sig?.implQuality === 'stub_or_mock'
        ? 'stub_or_mock'
        : flags.length > 0 || sig?.implQuality === 'partial_logic'
          ? 'logic_gap'
          : 'implemented';

    const plainExplanation =
      verdict === 'stub_or_mock'
        ? `${input.endpoint.method} ${input.endpoint.path} returns placeholder data instead of working with real records.`
        : verdict === 'logic_gap'
          ? `${input.endpoint.method} ${input.endpoint.path} exists, but parts of the expected logic or checks may still be missing.`
          : `${input.endpoint.method} ${input.endpoint.path} appears to implement its main behavior in code.`;

    return {
      criterionId: input.criterionId,
      method: input.endpoint.method,
      path: input.endpoint.path,
      file: input.file,
      line: input.line,
      verdict,
      securityFlags: flags,
      plainExplanation,
      ...(verdict !== 'implemented'
        ? { fixHint: `Update ${input.file} near line ${input.line} so ${input.endpoint.method} ${input.endpoint.path} performs real database and validation steps.` }
        : {}),
      source: sig ? 'onnx' : 'heuristic',
    };
  };

  if (config.provider === 'none' || (!config.apiKey && !config.baseUrl)) {
    return fallbackFinding();
  }

  const system =
    'You are a careful neuro-symbolic code reviewer checking whether one backend route handler implements its blueprint requirement or is a mock stub/has security flaws. ' +
    'Respond with strict JSON only: {"verdict":"implemented"|"stub_or_mock"|"logic_gap","securityFlags":string[],"plainExplanation":"1 plain sentence for non-coders","fixHint":"optional 1 sentence"}.';

  const user = JSON.stringify({
    appName: input.blueprint.appName,
    endpoint: input.endpoint,
    relatedTables: input.relatedTables.map((t) => ({ table: t.table, columns: t.columns.map((c) => c.name) })),
    onnxHint: input.onnxSignal ? { implQuality: input.onnxSignal.implQuality, authStrength: input.onnxSignal.authStrength } : undefined,
    handlerCode: input.handlerCode.slice(0, 1800),
  });

  const raw = await callProvider(config, system, user);
  if (!raw) return fallbackFinding();

  try {
    const cleaned = raw.replace(/^```json\s*|\s*```$/g, '').trim();
    const parsed = JSON.parse(cleaned) as Partial<SemanticFindingDTO>;
    if (
      (parsed.verdict === 'implemented' || parsed.verdict === 'stub_or_mock' || parsed.verdict === 'logic_gap') &&
      typeof parsed.plainExplanation === 'string'
    ) {
      return {
        criterionId: input.criterionId,
        method: input.endpoint.method,
        path: input.endpoint.path,
        file: input.file,
        line: input.line,
        verdict: parsed.verdict,
        securityFlags: Array.isArray(parsed.securityFlags) ? parsed.securityFlags.filter((x): x is string => typeof x === 'string') : [],
        plainExplanation: parsed.plainExplanation,
        ...(typeof parsed.fixHint === 'string' && parsed.fixHint ? { fixHint: parsed.fixHint } : {}),
        source: 'llm',
      };
    }
  } catch {
    // Fall back to ONNX/heuristic finding
  }
  return fallbackFinding();
}

export interface GenerateBlueprintInput {
  idea: string;
  stack?: Partial<{
    framework: 'next' | 'express' | 'fastify';
    db: 'postgres' | 'supabase' | 'mongo';
    auth: 'jwt' | 'clerk' | 'nextauth';
  }> | undefined;
}

export interface GenerateBlueprintOutput {
  source: 'llm' | 'template';
  blueprint: Blueprint;
}

/**
 * Pure deterministic fallback when `LLM_PROVIDER=none` or an external LLM request
 * fails or produces invalid JSON. Always yields a schema-valid Blueprint.
 */
export function deterministicBlueprintFromIdea(input: GenerateBlueprintInput): Blueprint {
  return buildDeterministicBlueprint(input.idea, input.stack);
}

/**
 * Converts a plain-English app idea into a validated Build Coach Blueprint.
 * Uses the configured LLM when enabled, enforces explicit `input.stack` choices,
 * and falls back seamlessly to `deterministicBlueprintFromIdea` on any failure.
 */
export async function generateBlueprintFromIdea(
  input: GenerateBlueprintInput,
  config: LlmConfig,
): Promise<GenerateBlueprintOutput> {
  const fallback = deterministicBlueprintFromIdea(input);
  const hasCustomOpenAiBase =
    config.provider === 'openai' && Boolean(config.baseUrl?.trim() || config.fallbackBaseUrl?.trim());
  if (config.provider === 'none' || (!config.apiKey?.trim() && !hasCustomOpenAiBase)) {
    return { source: 'template', blueprint: fallback };
  }

  const targetStack = resolveStack(input.stack);
  const systemPrompt =
    'You are Build Coach, turning an app idea into a compact full-stack Blueprint JSON. ' +
    'Respond with strict JSON only (no markdown prose) matching: ' +
    '{"appName":"short title","description":"concise description","targetUsers":"who uses it","complexity":"Low"|"Medium"|"High",' +
    '"stack":{"framework":"next"|"express"|"fastify","db":"postgres"|"supabase"|"mongo","auth":"jwt"|"clerk"|"nextauth"},' +
    '"features":{"authentication":string[],"core":string[],"admin":string[],"optional":string[]},' +
    '"schema":[{"table":"snake_case_name","columns":[{"name":"col","type":"SQL TYPE"}]}],' +
    '"endpoints":[{"method":"GET"|"POST"|"PUT"|"PATCH"|"DELETE","path":"/api/...","description":"what it does","auth":boolean}],' +
    '"screens":[{"name":"Screen Name","path":"/route","icon":"icon-name","components":"UI elements"}]}. ' +
    'Include a users table plus 2-3 domain tables with typed columns, auth + CRUD REST endpoints (auth:true on protected mutations), and screens with explicit route paths starting with "/".';

  const userPrompt = JSON.stringify({
    idea: input.idea.trim(),
    requestedStack: targetStack,
  });

  const raw = await callProvider(config, systemPrompt, userPrompt, 2048);
  if (!raw) {
    return { source: 'template', blueprint: fallback };
  }

  const parsed = parseAndNormalizeLlmBlueprint(raw, input.stack);
  if (!parsed) {
    return { source: 'template', blueprint: fallback };
  }
  return { source: 'llm', blueprint: parsed };
}
