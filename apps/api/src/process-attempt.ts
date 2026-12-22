import { hasLlmCredentials, probeLlmEndpoint, verifySemanticLogic } from '@coach/llm';
import { classifyHandlerAst, traceBlueprintFeatures } from '@coach/ml';
import { banditBucketKey, buildReport, updateBanditState } from '@coach/prompts';
import type { FollowUpStrategy } from '@coach/prompts';
import type { NeuralHandlerSignalDTO, SemanticFindingDTO } from '@coach/shared';
import { AnalysisTimeout, runAnalysis } from './analysis.js';
import type { Config } from './config.js';
import type { BanditArmDelta, ProjectStore } from './store-interface.js';
import { followUpsFor, loadView } from './view.js';
import { UploadRejected, readZip } from './zip.js';

/** Maps items through an async callback with a fixed maximum worker concurrency. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]!, idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runWorker));
  return results;
}

/**
 * Runs one check: unpack safely, analyse, then write the report and follow-ups.
 * The uploaded bytes exist only in memory here and are dropped when this returns.
 */
export async function processAttempt(
  deps: { store: ProjectStore; config: Config; log: { error: (obj: unknown, msg?: string) => void } },
  args: { attemptId: string; projectId: string; buffer: Buffer },
): Promise<void> {
  const { store, config, log } = deps;
  try {
    if (hasLlmCredentials(config.llm)) {
      void probeLlmEndpoint(config.llm, Math.min(config.llm.timeoutMs ?? 25_000, 15_000));
    }
    const files = await readZip(args.buffer);
    const [tasks, blueprint, prevDone, project] = await Promise.all([
      store.listTasks(args.projectId),
      store.getBlueprint(args.projectId),
      store.latestDoneAttempt(args.projectId),
      store.getProject(args.projectId),
    ]);
    if (!blueprint || !project) throw new Error('project was deleted during the check');

    const analysis = await runAnalysis(
      { files, criteria: tasks.flatMap((t) => t.criteria), stack: blueprint.stack },
      config.analysisMode,
      config.analysisTimeoutMs,
    );

    const boundedChunks = analysis.chunks.slice(0, 40).map((c) => ({ ...c, code: c.code.slice(0, 600) }));
    await store.completeAttempt(args.attemptId, {
      score: analysis.score,
      results: analysis.results,
      summary: analysis.summary,
      chunks: boundedChunks,
    });

    // Update Thompson Sampling contextual bandit from previous attempt outcomes (local + global priors)
    if (prevDone?.results) {
      let bandit = await store.getBanditState(args.projectId);
      const deltas: BanditArmDelta[] = [];
      const prevMap = new Map(prevDone.results.map((r) => [r.criterionId, r]));
      const nowMap = new Map(analysis.results.map((r) => [r.criterionId, r]));
      const prevFollowUps = new Map(
        (prevDone.followUps ?? []).map((f) => [f.taskId, f]),
      );

      for (const task of tasks) {
        const prevFollow = prevFollowUps.get(task.id);
        const strat: FollowUpStrategy = (prevFollow?.prompt.strategy ?? prevFollow?.prompt.kind ?? 'targeted') as FollowUpStrategy;
        let firstFailedKind: string | null = null;
        let taskHadFailed = false;
        let taskFixedAny = false;

        for (const c of task.criteria) {
          const prevRes = prevMap.get(c.id);
          const nowRes = nowMap.get(c.id);
          if (!prevRes || !nowRes) continue;
          if (prevRes.status === 'missing' || prevRes.status === 'mismatch') {
            taskHadFailed = true;
            if (!firstFailedKind) firstFailedKind = c.kind;
            const bucket = banditBucketKey(c.kind, project.profile);
            if (nowRes.status === 'found') {
              taskFixedAny = true;
              bandit = updateBanditState(bandit, c.kind, project.profile, strat, true);
              deltas.push({ bucket, strategy: strat, reward: true });
            } else if (nowRes.status === 'missing' || nowRes.status === 'mismatch') {
              bandit = updateBanditState(bandit, c.kind, project.profile, strat, false);
              deltas.push({ bucket, strategy: strat, reward: false });
            }
          }
        }

        if (
          config.collectRepairOutcomes &&
          prevFollow &&
          taskHadFailed &&
          prevDone.score?.percent !== null &&
          prevDone.score?.percent !== undefined &&
          analysis.score.percent !== null
        ) {
          const stackKey = [blueprint.stack?.framework, blueprint.stack?.db, blueprint.stack?.auth].filter(Boolean).join('+') || 'default';
          await store.recordRepairOutcome({
            stackKey,
            criterionKind: firstFailedKind ?? 'endpoint_exists',
            strategy: strat,
            promptText: prevFollow.prompt.text.slice(0, 2000),
            scoreBefore: prevDone.score.percent,
            scoreAfter: analysis.score.percent,
            reward: taskFixedAny || analysis.score.percent > prevDone.score.percent,
          });
        }
      }
      await store.setBanditState(args.projectId, bandit);
      await store.updateGlobalBanditArms(deltas);
    }

    // Failure counts now include this attempt, which is what the report and follow-ups need.
    const view = await loadView(store, args.projectId);
    if (!view) return;
    const counts = view.counts;
    const results = new Map(analysis.results.map((r) => [r.criterionId, r]));
    const report = buildReport({
      tasks: view.tasks.map((t) => ({ id: t.id, title: t.title, criteria: t.criteria })),
      results: analysis.results,
      score: analysis.score,
      notes: analysis.notes,
      failureCounts: counts,
    });
    // Manual steps are not in the report's task list with criteria, so mark confirmed ones.
    for (const rt of report.tasks) {
      const row = view.tasks.find((t) => t.id === rt.taskId);
      if (row && row.criteria.length === 0 && row.manualDone) rt.status = 'confirmed';
    }
    report.featureTraces = await traceBlueprintFeatures(blueprint, analysis.chunks);

    // Pillar 2 + Pillar 3: evaluate found route handlers with ONNX AST-Transformer + neuro-symbolic semantic judge
    const neuralSignals: NeuralHandlerSignalDTO[] = [];
    const foundEndpoints = analysis.results.filter(
      (r) => r.status === 'found' && r.criterionId.startsWith('ep:') && r.evidence?.file,
    );
    const endpointWork: Array<{
      criterionId: string;
      epSpec: NonNullable<(typeof blueprint.endpoints)[number]>;
      file: string;
      line: number;
      code: string;
      signal: NeuralHandlerSignalDTO;
    }> = [];

    for (const r of foundEndpoints) {
      const epSpec = blueprint.endpoints.find((e) => `ep:${e.method} ${e.path}` === r.criterionId);
      if (!epSpec || !r.evidence) continue;
      const line = r.evidence.line ?? 1;
      const chunk =
        analysis.chunks.find((c) => c.file === r.evidence!.file && line >= c.startLine && line <= c.endLine) ??
        analysis.chunks.find((c) => c.file === r.evidence!.file);
      const code = chunk?.code ?? files[r.evidence.file]?.slice(0, 1800) ?? '';
      if (!code) continue;

      const pred = await classifyHandlerAst(code);
      const signal: NeuralHandlerSignalDTO = {
        file: r.evidence.file,
        line,
        method: epSpec.method,
        path: epSpec.path,
        implQuality: pred.implQuality,
        authStrength: pred.authStrength,
        crudIntent: pred.crudIntent,
        confidence: pred.confidence,
        backend: pred.backend,
      };
      neuralSignals.push(signal);
      endpointWork.push({ criterionId: r.criterionId, epSpec, file: r.evidence.file, line, code, signal });
    }

    let semanticFindings: SemanticFindingDTO[] = [];
    if (endpointWork.length > 0) {
      const verifyOne = (item: (typeof endpointWork)[number], llmCfg: Config['llm']) =>
        verifySemanticLogic(
          {
            criterionId: item.criterionId,
            blueprint,
            endpoint: item.epSpec,
            file: item.file,
            line: item.line,
            handlerCode: item.code,
            relatedTables: blueprint.schema,
            onnxSignal: item.signal,
          },
          llmCfg,
        );

      const first = await verifyOne(endpointWork[0]!, config.llm);
      let remainingConfig = config.llm;
      if (hasLlmCredentials(config.llm) && first.source !== 'llm') {
        const reachable = await probeLlmEndpoint(config.llm, 2_000);
        if (!reachable) {
          // Circuit breaker: skip redundant timeouts on remaining handlers in this attempt.
          remainingConfig = { ...config.llm, provider: 'none' };
        }
      }

      const rest = await mapWithConcurrency(endpointWork.slice(1), 4, (item) =>
        verifyOne(item, remainingConfig),
      );
      semanticFindings = [first, ...rest];
    }
    if (neuralSignals.length > 0) report.neuralSignals = neuralSignals;
    if (semanticFindings.length > 0) report.semanticFindings = semanticFindings;

    await store.setReport(args.attemptId, report);
    await store.setFollowUps(args.attemptId, followUpsFor(view, results, counts));
  } catch (error) {
    if (error instanceof UploadRejected || error instanceof AnalysisTimeout) {
      await store.failAttempt(args.attemptId, error.message);
    } else {
      log.error(error, 'check failed');
      await store.failAttempt(args.attemptId, 'Something went wrong while checking the project. Try again, and if it keeps happening, try a smaller ZIP.');
    }
  }
}
