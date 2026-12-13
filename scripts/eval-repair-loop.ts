import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBlueprint, type Blueprint } from '@coach/blueprint';
import { analyzeProject, type ProjectFiles } from '@coach/checker';
import { buildFollowUp, buildPrompt, planTasks } from '@coach/prompts';

interface LoopMetrics {
  mode: 'baseline' | 'coach-deterministic' | 'coach-neuro-symbolic';
  blueprint: string;
  passAt1: boolean;
  iterations: number;
  finalScore: number;
  regressions: number;
}

const DEFAULT_BASE_URL = process.env.LLM_BASE_URL ?? 'http://127.0.0.1:8080/v1';
const DEFAULT_MODEL = process.env.LLM_MODEL ?? 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit';

async function callCodingModel(prompt: string): Promise<string> {
  const res = await fetch(`${DEFAULT_BASE_URL.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.LLM_API_KEY ?? 'local'}` },
    body: JSON.stringify({
      model: DEFAULT_MODEL,
      temperature: 0.2,
      max_tokens: 1800,
      messages: [
        { role: 'system', content: 'Return ONLY JSON mapping relative file paths to file contents: {"files":{"path":"content"}}.' },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM server responded ${res.status}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content ?? '{}';
}

function parseGeneratedFiles(raw: string): ProjectFiles {
  const cleaned = raw.replace(/^```json\s*|\s*```$/g, '').trim();
  const parsed = JSON.parse(cleaned) as { files?: ProjectFiles };
  return parsed.files ?? {};
}

async function runCondition(bp: Blueprint, mode: LoopMetrics['mode'], maxTurns: number, logStream: unknown[]) {
  const tasks = planTasks(bp);
  const criteria = tasks.flatMap((t) => t.criteria);
  let files: ProjectFiles = {};
  let prevFound = new Set<string>();
  let regressions = 0;
  let passAt1 = false;
  const failCounts: Record<string, number> = {};

  for (let turn = 1; turn <= maxTurns; turn++) {
    let promptText = '';
    if (turn === 1 || mode === 'baseline') {
      promptText =
        mode === 'baseline'
          ? `Build ${bp.appName}: ${bp.description}. Tables: ${JSON.stringify(bp.schema)}. Endpoints: ${JSON.stringify(bp.endpoints)}.`
          : tasks.map((t) => buildPrompt({ blueprint: bp, task: t, profile: 'editor-agent' }).text).join('\n\n---\n\n');
    } else {
      const analysis = analyzeProject(files, criteria, { stack: bp.stack });
      const byId = new Map(analysis.results.map((r) => [r.criterionId, r]));
      const followUps = tasks
        .map((t) =>
          buildFollowUp({
            blueprint: bp,
            task: t,
            results: t.criteria.flatMap((c) => (byId.has(c.id) ? [byId.get(c.id)!] : [])),
            failureCounts: failCounts,
            profile: 'editor-agent',
          }),
        )
        .filter(Boolean);
      promptText = followUps.map((f) => f!.text).join('\n\n');
      if (!promptText) break;
    }

    const rawOut = await callCodingModel(promptText);
    const patch = parseGeneratedFiles(rawOut);
    files = { ...files, ...patch };

    const check = analyzeProject(files, criteria, { stack: bp.stack });
    const nowFound = new Set(check.results.filter((r) => r.status === 'found').map((r) => r.criterionId));
    for (const id of prevFound) if (!nowFound.has(id)) regressions++;
    for (const r of check.results) {
      if (r.status === 'missing' || r.status === 'mismatch') failCounts[r.criterionId] = (failCounts[r.criterionId] ?? 0) + 1;
      else if (r.status === 'found') failCounts[r.criterionId] = 0;
    }

    logStream.push({
      blueprint: bp.appName,
      mode,
      turn,
      prompt: promptText.slice(0, 2500),
      score: check.score.percent ?? 0,
      results: check.results,
    });

    if (turn === 1 && (check.score.percent ?? 0) === 100) passAt1 = true;
    if ((check.score.percent ?? 0) === 100) {
      return { mode, blueprint: bp.appName, passAt1, iterations: turn, finalScore: 100, regressions };
    }
    prevFound = nowFound;
  }

  const finalCheck = analyzeProject(files, criteria, { stack: bp.stack });
  return { mode, blueprint: bp.appName, passAt1, iterations: maxTurns, finalScore: finalCheck.score.percent ?? 0, regressions };
}

async function main() {
  const maxTurns = Number(process.argv.includes('--max-turns') ? process.argv[process.argv.indexOf('--max-turns') + 1] : 4);
  const bpJson = JSON.parse(readFileSync(join(process.cwd(), 'fixtures/blueprints/shop.blueprint.json'), 'utf8'));
  const parsed = parseBlueprint(bpJson);
  if (!parsed.ok) throw new Error('Invalid fixture blueprint');

  const trajectories: unknown[] = [];
  const results: LoopMetrics[] = [];
  for (const mode of ['baseline', 'coach-deterministic', 'coach-neuro-symbolic'] as const) {
    results.push(await runCondition(parsed.blueprint, mode, maxTurns, trajectories));
  }

  mkdirSync(join(process.cwd(), 'ml/data'), { recursive: true });
  writeFileSync(join(process.cwd(), 'ml/data/repair_trajectories.jsonl'), trajectories.map((x) => JSON.stringify(x)).join('\n') + '\n');
  console.table(results);
}

main().catch((err) => {
  console.error(err.message);
  console.error('Make sure an OpenAI-compatible model server (e.g. mlx_lm.server on :8080) is running before calling eval-repair-loop.');
  process.exit(1);
});
