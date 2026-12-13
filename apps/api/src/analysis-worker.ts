import { parentPort, workerData } from 'node:worker_threads';
import { analyzeProject } from '@coach/checker';
import type { AnalysisInput } from './analysis.js';

// Runs the pure checker in its own thread so a slow or huge project cannot freeze the API.
const { files, criteria, stack } = workerData as AnalysisInput;
parentPort?.postMessage(analyzeProject(files, criteria, { stack }));
