export type EmbedMode = 'auto' | 'onnx' | 'lexical';

export interface EmbedderOptions {
  mode?: EmbedMode;
  modelId?: string;
}

const DEFAULT_MODEL = 'Xenova/bge-small-en-v1.5';
const LEXICAL_DIM = 256;

let cachedPipeline: Promise<((texts: string[], opts: Record<string, unknown>) => Promise<{ data: Float32Array; dims: number[] }>) | null> | null = null;
let cachedModelId = '';

const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'for', 'with', 'on', 'is', 'are', 'that', 'this', 'from', 'api']);

/** Splits camelCase, snake_case, kebab-case, and paths into normalized tokens. */
export function tokenizeCodeAndProse(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .toLowerCase();
  const tokens: string[] = [];
  for (const raw of expanded.split(/\s+/)) {
    if (!raw || raw.length < 2 || STOP_WORDS.has(raw)) continue;
    tokens.push(raw);
    if (raw.length >= 5) {
      // Stem simple English plurals and add 4-char prefix for cross-form matching (e.g. orders/order, register/registration)
      if (raw.endsWith('s') && !raw.endsWith('ss')) tokens.push(raw.slice(0, -1));
      tokens.push(raw.slice(0, 4));
    }
  }
  return tokens;
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic feature-hashed lexical vector (256-dim L2-normalized) used in offline CI and as fallback. */
export function lexicalEmbed(text: string): number[] {
  const vec = new Float64Array(LEXICAL_DIM);
  const tokens = tokenizeCodeAndProse(text);
  for (const tok of tokens) {
    const idx = fnv1a(tok) % LEXICAL_DIM;
    const sign = (fnv1a('s:' + tok) & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign;
  }
  let norm = 0;
  for (let i = 0; i < LEXICAL_DIM; i++) norm += vec[i]! * vec[i]!;
  norm = Math.sqrt(norm);
  if (norm === 0) return Array.from(vec);
  return Array.from(vec, (v) => v / norm);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

async function getOnnxExtractor(modelId: string) {
  if (cachedPipeline && cachedModelId === modelId) return cachedPipeline;
  cachedModelId = modelId;
  cachedPipeline = (async () => {
    try {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.allowRemoteModels = process.env.ML_ALLOW_REMOTE !== 'false';
      const pipe = await pipeline('feature-extraction', modelId, { dtype: 'q8' });
      return pipe as unknown as (texts: string[], opts: Record<string, unknown>) => Promise<{ data: Float32Array; dims: number[] }>;
    } catch {
      return null;
    }
  })();
  return cachedPipeline;
}

export class CodeEmbedder {
  private readonly mode: EmbedMode;
  private readonly modelId: string;

  constructor(options: EmbedderOptions = {}) {
    const envMode = process.env.ML_EMBED_MODE as EmbedMode | undefined;
    const isTest = Boolean(process.env.VITEST);
    this.mode = options.mode ?? envMode ?? (isTest ? 'lexical' : 'auto');
    this.modelId = options.modelId ?? process.env.ML_EMBED_MODEL ?? DEFAULT_MODEL;
  }

  async embedBatch(texts: string[]): Promise<{ vectors: number[][]; backend: 'onnx' | 'lexical' }> {
    if (texts.length === 0) return { vectors: [], backend: 'lexical' };
    if (this.mode !== 'lexical') {
      const extractor = await getOnnxExtractor(this.modelId);
      if (extractor) {
        try {
          const out = await extractor(texts, { pooling: 'mean', normalize: true });
          const dim = out.dims[1] ?? Math.floor(out.data.length / texts.length);
          const vectors: number[][] = [];
          for (let i = 0; i < texts.length; i++) {
            vectors.push(Array.from(out.data.subarray(i * dim, (i + 1) * dim)));
          }
          return { vectors, backend: 'onnx' };
        } catch {
          if (this.mode === 'onnx') throw new Error('ONNX embedding failed');
        }
      }
    }
    return { vectors: texts.map(lexicalEmbed), backend: 'lexical' };
  }
}
