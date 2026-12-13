import type { Blueprint } from '@coach/blueprint';
import type { CodeChunk } from '@coach/checker';
import type { FeatureTraceDTO } from '@coach/shared';
import { CodeEmbedder, cosineSimilarity } from './embedder.js';

export interface RetrievedChunk {
  file: string;
  startLine: number;
  endLine: number;
  symbolName: string;
  code: string;
  similarity: number;
}

function chunkTextForEmbedding(chunk: CodeChunk): string {
  return `${chunk.file} ${chunk.kind} ${chunk.symbolName} ${chunk.astSummary}\n${chunk.code.slice(0, 900)}`;
}

/**
 * Requirements Traceability Link Recovery (TLR):
 * Maps natural-language blueprint features (`authentication`, `core`, `admin`) and screen
 * descriptions onto AST code chunks via semantic embedding similarity.
 */
export async function traceBlueprintFeatures(
  blueprint: Blueprint,
  chunks: CodeChunk[],
  embedder = new CodeEmbedder(),
): Promise<FeatureTraceDTO[]> {
  const queries: Array<{ group: FeatureTraceDTO['featureGroup']; text: string }> = [
    ...blueprint.features.authentication.map((text) => ({ group: 'authentication' as const, text })),
    ...blueprint.features.core.map((text) => ({ group: 'core' as const, text })),
    ...blueprint.features.admin.map((text) => ({ group: 'admin' as const, text })),
    ...blueprint.screens.map((s) => ({
      group: 'screen' as const,
      text: `${s.name}${s.components ? `: ${s.components}` : ''}`,
    })),
  ];

  if (queries.length === 0) return [];
  if (chunks.length === 0) {
    return queries.map((q) => ({
      featureGroup: q.group,
      featureText: q.text,
      status: 'untraced',
      score: 0,
      evidenceChunks: [],
    }));
  }

  const chunkTexts = chunks.map(chunkTextForEmbedding);
  const queryTexts = queries.map((q) => q.text);
  const [{ vectors: chunkVecs, backend }, { vectors: queryVecs }] = await Promise.all([
    embedder.embedBatch(chunkTexts),
    embedder.embedBatch(queryTexts),
  ]);

  // ONNX dense vectors have higher baseline similarity than sparse hashed lexical vectors.
  const tracedThreshold = backend === 'onnx' ? 0.42 : 0.22;
  const weakThreshold = backend === 'onnx' ? 0.28 : 0.10;

  return queries.map((q, qi) => {
    const qv = queryVecs[qi] ?? [];
    const ranked = chunks
      .map((c, ci) => ({
        chunk: c,
        similarity: Number(cosineSimilarity(qv, chunkVecs[ci] ?? []).toFixed(3)),
      }))
      .sort((a, b) => b.similarity - a.similarity);

    const top = ranked.slice(0, 2).filter((r) => r.similarity > 0);
    const best = top[0]?.similarity ?? 0;
    const status: FeatureTraceDTO['status'] =
      best >= tracedThreshold ? 'traced' : best >= weakThreshold ? 'weak' : 'untraced';

    return {
      featureGroup: q.group,
      featureText: q.text,
      status,
      score: best,
      evidenceChunks: top.map((r) => ({
        file: r.chunk.file,
        startLine: r.chunk.startLine,
        endLine: r.chunk.endLine,
        symbolName: r.chunk.symbolName,
        similarity: r.similarity,
      })),
    };
  });
}

/**
 * AST RAG retrieval for prompts: selects the top-k most relevant code chunks
 * for a given task so prompt injection stays inside PROMPT_LENGTH_BUDGET.
 */
export async function retrieveTaskContext(
  queryText: string,
  chunks: CodeChunk[],
  k = 3,
  embedder = new CodeEmbedder(),
): Promise<RetrievedChunk[]> {
  if (chunks.length === 0 || !queryText.trim()) return [];
  const [{ vectors: chunkVecs }, { vectors: queryVecs }] = await Promise.all([
    embedder.embedBatch(chunks.map(chunkTextForEmbedding)),
    embedder.embedBatch([queryText]),
  ]);
  const qv = queryVecs[0] ?? [];
  return chunks
    .map((c, ci) => ({
      file: c.file,
      startLine: c.startLine,
      endLine: c.endLine,
      symbolName: c.symbolName,
      code: c.code,
      similarity: Number(cosineSimilarity(qv, chunkVecs[ci] ?? []).toFixed(3)),
    }))
    .filter((r) => r.similarity > 0.05)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, k);
}
