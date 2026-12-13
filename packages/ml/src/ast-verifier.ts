import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linearizeHandlerAst } from '@coach/checker';
import type { NeuralHandlerSignalDTO } from '@coach/shared';

const IMPL_LABELS = ['real_implementation', 'partial_logic', 'stub_or_mock'] as const;
const AUTH_LABELS = ['verified_token_or_session', 'noop_or_weak', 'no_auth'] as const;
const CRUD_LABELS = ['create', 'list', 'read_one', 'update', 'delete'] as const;

export interface HandlerPrediction {
  implQuality: NeuralHandlerSignalDTO['implQuality'];
  authStrength: NeuralHandlerSignalDTO['authStrength'];
  crudIntent: NeuralHandlerSignalDTO['crudIntent'];
  confidence: number;
  backend: 'onnx' | 'heuristic';
}

function softmaxArgmax(logits: Float32Array): { index: number; prob: number } {
  let maxVal = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i]! > maxVal) maxVal = logits[i]!;
  let sum = 0;
  const exps = new Float32Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i]! - maxVal);
    exps[i] = e;
    sum += e;
  }
  let bestIdx = 0;
  for (let i = 1; i < exps.length; i++) if (exps[i]! > exps[bestIdx]!) bestIdx = i;
  return { index: bestIdx, prob: sum > 0 ? exps[bestIdx]! / sum : 0 };
}

function heuristicPredict(code: string): HandlerPrediction {
  const isStub = /\/\/\s*(TODO|FIXME|STUB|MOCK)/i.test(code) || /res\.(json|send)\s*\(\s*(\[\s*\]|\{\s*\})\s*\)/.test(code);
  const hasDb = /\b(select|insert|update|delete|findMany|findUnique|create|query|save)\b/i.test(code);
  const implQuality: HandlerPrediction['implQuality'] = isStub && !hasDb ? 'stub_or_mock' : hasDb ? 'real_implementation' : 'partial_logic';
  const authStrength: HandlerPrediction['authStrength'] = /\b(jwt\.verify|jwtVerify|getAuth|getServerSession|supabase\.auth\.getUser)\b/.test(code)
    ? 'verified_token_or_session'
    : /\b(auth|token|session)\b/i.test(code)
      ? 'noop_or_weak'
      : 'no_auth';
  const crudIntent: HandlerPrediction['crudIntent'] = /\bdelete\b/i.test(code)
    ? 'delete'
    : /\b(update|patch)\b/i.test(code)
      ? 'update'
      : /\b(insert|create|201)\b/i.test(code)
        ? 'create'
        : /\b(params\.id|findUnique|findById)\b/i.test(code)
          ? 'read_one'
          : 'list';
  return { implQuality, authStrength, crudIntent, confidence: 0.7, backend: 'heuristic' };
}

let cachedSession: Promise<import('onnxruntime-node').InferenceSession | null> | null = null;
let cachedPath = '';

async function loadSession(modelPath: string): Promise<import('onnxruntime-node').InferenceSession | null> {
  if (cachedSession && cachedPath === modelPath) return cachedSession;
  cachedPath = modelPath;
  cachedSession = (async () => {
    if (!existsSync(modelPath)) return null;
    try {
      const ort = await import('onnxruntime-node');
      return await ort.InferenceSession.create(modelPath);
    } catch {
      return null;
    }
  })();
  return cachedSession;
}

export function defaultAstOnnxPath(): string {
  if (process.env.AST_MODEL_PATH) return process.env.AST_MODEL_PATH;
  const fromCwd = resolve(process.cwd(), 'ml/artifacts/ast-verifier.int8.onnx');
  if (existsSync(fromCwd)) return fromCwd;
  // Works regardless of workspace cwd (e.g. apps/api vs repo root)
  const fromModule = fileURLToPath(new URL('../../../ml/artifacts/ast-verifier.int8.onnx', import.meta.url));
  return fromModule;
}

/**
 * Classifies a route handler or middleware snippet using the trained-from-scratch
 * AST-Transformer ONNX model (falling back cleanly if the model artifact is absent).
 */
export async function classifyHandlerAst(code: string, modelPath = defaultAstOnnxPath()): Promise<HandlerPrediction> {
  const session = await loadSession(modelPath);
  if (!session) return heuristicPredict(code);

  try {
    const ort = await import('onnxruntime-node');
    const lin = linearizeHandlerAst(code);
    const tokTensor = new ort.Tensor('int64', BigInt64Array.from(lin.tokenIds.map((n) => BigInt(n))), [1, lin.tokenIds.length]);
    const depTensor = new ort.Tensor('int64', BigInt64Array.from(lin.depthIds.map((n) => BigInt(n))), [1, lin.depthIds.length]);
    const out = await session.run({ token_ids: tokTensor, depth_ids: depTensor });

    const impl = softmaxArgmax(out.impl_logits!.data as Float32Array);
    const auth = softmaxArgmax(out.auth_logits!.data as Float32Array);
    const crud = softmaxArgmax(out.crud_logits!.data as Float32Array);

    return {
      implQuality: IMPL_LABELS[impl.index] ?? 'partial_logic',
      authStrength: AUTH_LABELS[auth.index] ?? 'no_auth',
      crudIntent: CRUD_LABELS[crud.index] ?? 'list',
      confidence: Number(((impl.prob + auth.prob + crud.prob) / 3).toFixed(3)),
      backend: 'onnx',
    };
  } catch {
    return heuristicPredict(code);
  }
}
