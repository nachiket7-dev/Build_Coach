import { Worker } from 'node:worker_threads';
import { analyzeProject, type AnalysisResult, type Criterion, type ProjectFiles, type StackSpec } from '@coach/checker';

export interface AnalysisInput {
  files: ProjectFiles;
  criteria: Criterion[];
  stack: StackSpec | undefined;
}

export class AnalysisTimeout extends Error {}

/**
 * worker: the check runs in a worker thread with a time limit and a memory cap.
 * inline: runs in this thread. Used by tests, where a worker cannot load TypeScript.
 */
export function runAnalysis(input: AnalysisInput, mode: 'worker' | 'inline', timeoutMs: number): Promise<AnalysisResult> {
  if (mode === 'inline') {
    return Promise.resolve().then(() => analyzeProject(input.files, input.criteria, { stack: input.stack }));
  }

  return new Promise((resolve, reject) => {
    const workerFile = import.meta.url.endsWith('.js') ? './analysis-worker.js' : './analysis-worker.ts';
    const worker = new Worker(new URL(workerFile, import.meta.url), {
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new AnalysisTimeout('The check took too long and was stopped. Try a smaller project, or leave out folders like node_modules.'));
    }, timeoutMs);

    worker.once('message', (result: AnalysisResult) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Analysis worker stopped with code ${code}`));
    });
  });
}
