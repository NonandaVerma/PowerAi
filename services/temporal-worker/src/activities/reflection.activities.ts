import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { temporalConfig } from '../config/temporal.config';
import {
  getProjectEngineeringContext,
  getProjectSourceSnapshot,
  getWorkerPrisma,
  publishWorkerEvent,
  recordWorkerMemory,
} from '../services/db';

async function callAiEngine(path: string, body: Record<string, unknown>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const resp = await fetch(`${temporalConfig.AI_ENGINE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${temporalConfig.INTERNAL_SERVICE_TOKEN}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`AI Engine ${path} failed (${resp.status}): ${txt}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function captureMetricBaselineActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
  executionId: string | null;
  environment?: string;
}): Promise<{ baselineId: string | null; status: string; metricName: string }> {
  const prisma = getWorkerPrisma();
  const env = input.environment || 'production';

  const loop = await prisma.improvementLoop.findFirst({
    where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
    include: { goal: true },
  });
  const metricName = String((loop?.monitoringConfig as Record<string, unknown>)?.metricName || 'api_latency');

  // Idempotent guard: avoid duplicate baseline per executionId + metricName
  if (input.executionId) {
    const existing = await prisma.metricBaseline.findFirst({
      where: {
        projectId: input.projectId,
        organizationId: input.organizationId,
        executionId: input.executionId,
        metricName,
      },
    });
    if (existing) {
      return { baselineId: existing.id, status: existing.status, metricName: existing.metricName };
    }
  }

  const def = await prisma.metricDefinition.findFirst({
    where: { projectId: input.projectId, organizationId: input.organizationId, name: metricName },
  });

  const rawObs = def
    ? await prisma.metricObservation.findMany({
        where: { projectId: input.projectId, organizationId: input.organizationId, metricDefinitionId: def.id },
        orderBy: { timestamp: 'asc' },
        take: 250,
      })
    : [];

  const perfFallback =
    rawObs.length === 0
      ? await prisma.performanceMetric.findMany({
          where: { projectId: input.projectId, organizationId: input.organizationId },
          orderBy: { windowStart: 'asc' },
          take: 100,
        })
      : [];

  const obsPayload =
    rawObs.length > 0
      ? rawObs.map((o) => ({ value: o.value, timestamp: o.timestamp.toISOString(), environment: o.environment }))
      : perfFallback
          .filter((p) => p.p95Ms !== null)
          .map((p) => ({ value: p.p95Ms, timestamp: p.windowStart.toISOString(), environment: env }));

  const computed = await callAiEngine('/internal/v1/baselines/compute', {
    organization_id: input.organizationId,
    project_id: input.projectId,
    metric_name: metricName,
    endpoint_or_service: 'default',
    environment: env,
    aggregation_type: 'WINDOW_AVERAGE',
    min_samples: 3,
    observations: obsPayload,
    unit: def?.unit || 'ms',
  });

  const now = new Date();
  const baseline = await prisma.metricBaseline.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      goalId: input.goalId,
      loopId: input.loopId,
      executionId: input.executionId,
      metricDefinitionId: def?.id || null,
      metricName,
      endpointOrService: 'default',
      baselineValue: computed.baseline_value ?? null,
      unit: computed.unit || 'ms',
      sampleSize: computed.sample_size || 0,
      aggregationType: computed.aggregation_type || 'WINDOW_AVERAGE',
      source: 'TEMPORAL_CAPTURE',
      environment: env,
      status: computed.status,
      metadata: computed.metadata || {},
      windowStart: computed.window_start ? new Date(computed.window_start) : now,
      windowEnd: computed.window_end ? new Date(computed.window_end) : now,
    },
  });

  await prisma.loopEvent.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      loopId: input.loopId,
      executionId: input.executionId,
      eventType: 'METRIC_BASELINE_CAPTURED',
      actorType: 'TEMPORAL',
      summary: `Captured ${baseline.status} baseline for ${metricName} (samples=${baseline.sampleSize})`,
      payload: { schemaVersion: EVENT_SCHEMA_VERSION, baselineId: baseline.id, status: baseline.status },
    },
  });

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.METRIC_BASELINE_CAPTURED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: { baselineId: baseline.id, loopId: input.loopId, status: baseline.status },
  });

  return { baselineId: baseline.id, status: baseline.status, metricName };
}

export async function collectMetricObservationsActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  executionId: string | null;
  environment?: string;
}): Promise<{ collectedCount: number; status: string }> {
  const prisma = getWorkerPrisma();
  const env = input.environment || 'production';

  const recentPerf = await prisma.performanceMetric.findMany({
    where: { projectId: input.projectId, organizationId: input.organizationId },
    orderBy: { windowStart: 'desc' },
    take: 50,
  });

  const collectRes = await callAiEngine('/internal/v1/metrics/collect', {
    organization_id: input.organizationId,
    project_id: input.projectId,
    provider: 'INTERNAL',
    environment: env,
    raw_payloads: recentPerf,
  });

  let saved = 0;
  for (const s of collectRes.normalized_samples || []) {
    const def = await prisma.metricDefinition.upsert({
      where: { projectId_name: { projectId: input.projectId, name: s.name } },
      update: {},
      create: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        name: s.name,
        displayName: s.display_name || s.name,
        category: s.category,
        direction: s.direction,
        unit: s.unit,
      },
    });
    if (s.dedupe_key) {
      const exists = await prisma.metricObservation.findUnique({
        where: { projectId_dedupeKey: { projectId: input.projectId, dedupeKey: s.dedupe_key } },
      });
      if (exists) continue;
    }
    await prisma.metricObservation.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        metricDefinitionId: def.id,
        value: s.value,
        timestamp: s.timestamp ? new Date(s.timestamp) : new Date(),
        source: s.source || 'INTERNAL',
        environment: s.environment || env,
        tags: s.tags || {},
        dimensions: s.dimensions || {},
        dedupeKey: s.dedupe_key || null,
      },
    });
    saved += 1;
  }

  return { collectedCount: saved, status: collectRes.status || 'COMPLETED' };
}

export async function compareMetricsAndDetectRegressionsActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  executionId: string | null;
  environment?: string;
}): Promise<{ comparisonsCount: number; regressionsCount: number; summaryStatus: string }> {
  const prisma = getWorkerPrisma();
  const env = input.environment || 'production';

  const [definitions, baselines, observations] = await Promise.all([
    prisma.metricDefinition.findMany({ where: { projectId: input.projectId, organizationId: input.organizationId } }),
    prisma.metricBaseline.findMany({
      where: {
        projectId: input.projectId,
        organizationId: input.organizationId,
        ...(input.executionId ? { executionId: input.executionId } : { loopId: input.loopId }),
      },
    }),
    prisma.metricObservation.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId, environment: env },
      include: { metricDefinition: true },
      orderBy: { timestamp: 'asc' },
      take: 500,
    }),
  ]);

  const splitMs = baselines[0]?.capturedAt ? new Date(baselines[0].capturedAt).getTime() : 0;
  const beforeObs = [];
  const afterObs = [];
  for (const o of observations) {
    const rec = {
      metricName: o.metricDefinition?.name,
      value: o.value,
      timestamp: o.timestamp.toISOString(),
      environment: o.environment,
    };
    if (splitMs && o.timestamp.getTime() <= splitMs) beforeObs.push(rec);
    else afterObs.push(rec);
  }

  const cmpRes = await callAiEngine('/internal/v1/metrics/compare', {
    organization_id: input.organizationId,
    project_id: input.projectId,
    baselines,
    before_observations: beforeObs,
    after_observations: afterObs,
    metric_definitions: definitions,
    environment: env,
  });

  return {
    comparisonsCount: (cmpRes.comparisons || []).length,
    regressionsCount: (cmpRes.regressions || []).length,
    summaryStatus: cmpRes.summary_status || 'INCONCLUSIVE',
  };
}

export async function generateReflectionReportActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
  executionId: string | null;
  deploymentInfo?: Record<string, unknown> | null;
}): Promise<{
  reportId: string;
  achieved: boolean;
  overallOutcome: string;
  summary: string;
}> {
  const prisma = getWorkerPrisma();

  if (input.executionId) {
    const existing = await prisma.reflectionReport.findFirst({
      where: {
        loopExecutionId: input.executionId,
        projectId: input.projectId,
        organizationId: input.organizationId,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      return {
        reportId: existing.id,
        achieved: existing.overallOutcome === 'SUCCESSFUL_IMPROVEMENT',
        overallOutcome: existing.overallOutcome,
        summary: existing.summary,
      };
    }
  }

  const [loop, execution] = await Promise.all([
    prisma.improvementLoop.findFirst({
      where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
      include: { goal: true },
    }),
    input.executionId
      ? prisma.loopExecution.findFirst({ where: { id: input.executionId, projectId: input.projectId } })
      : Promise.resolve(null),
  ]);

  const task = execution?.taskId
    ? await prisma.engineeringTask.findFirst({
        where: { id: execution.taskId, projectId: input.projectId },
        include: {
          solutionProposal: { include: { suggestion: true } },
          suggestion: true,
          codeChanges: true,
          testExecutions: true,
          approvalRequests: true,
          pullRequests: true,
        },
      })
    : null;

  const [definitions, baselines, observations, newFindings] = await Promise.all([
    prisma.metricDefinition.findMany({ where: { projectId: input.projectId, organizationId: input.organizationId } }),
    prisma.metricBaseline.findMany({
      where: {
        projectId: input.projectId,
        organizationId: input.organizationId,
        ...(input.executionId ? { executionId: input.executionId } : { loopId: input.loopId }),
      },
    }),
    prisma.metricObservation.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      include: { metricDefinition: true },
      orderBy: { timestamp: 'asc' },
      take: 500,
    }),
    prisma.engineeringFinding.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId, status: 'OPEN' },
      take: 10,
    }),
  ]);

  const splitMs = baselines[0]?.capturedAt ? new Date(baselines[0].capturedAt).getTime() : 0;
  const beforeObs = [];
  const afterObs = [];
  for (const o of observations) {
    const rec = {
      metricName: o.metricDefinition?.name,
      value: o.value,
      timestamp: o.timestamp.toISOString(),
      environment: o.environment,
    };
    if (splitMs && o.timestamp.getTime() <= splitMs) beforeObs.push(rec);
    else afterObs.push(rec);
  }

  const [sourceProfile, engineeringContext] = await Promise.all([
    getProjectSourceSnapshot(prisma, input.organizationId, input.projectId).catch(() => null),
    getProjectEngineeringContext(prisma, input.organizationId, input.projectId, {
      stage: 'reflection',
      query: loop?.goal?.name || task?.title || '',
      affectedFiles: (task?.codeChanges || []).map((c: any) => c.filePath).filter(Boolean),
    }).catch(() => null),
  ]);

  const refRes = await callAiEngine('/internal/v1/reflections/generate', {
    organization_id: input.organizationId,
    project_id: input.projectId,
    improvement_goal: loop?.goal || null,
    improvement_loop: loop || null,
    loop_execution: execution || null,
    suggestion: task?.suggestion || task?.solutionProposal?.suggestion || null,
    solution_proposal: task?.solutionProposal || null,
    engineering_task: task || null,
    code_changes: task?.codeChanges || [],
    test_executions: task?.testExecutions || [],
    approval_requests: task?.approvalRequests || [],
    pull_requests: task?.pullRequests || [],
    deployment_info: input.deploymentInfo || (execution?.observedMetrics as any)?.deploymentInfo || null,
    baselines,
    before_observations: beforeObs,
    after_observations: afterObs,
    metric_definitions: definitions,
    new_findings: newFindings,
    source_profile: sourceProfile,
    engineering_context: engineeringContext,
  });

  const report = await prisma.reflectionReport.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      improvementGoalId: loop?.goal?.id || input.goalId,
      improvementLoopId: input.loopId,
      loopExecutionId: input.executionId,
      engineeringTaskId: task?.id || null,
      solutionProposalId: task?.solutionProposalId || null,
      status: refRes.status,
      generationMode: refRes.generation_mode,
      implementationOutcome: refRes.implementation_outcome,
      technicalOutcome: refRes.technical_outcome,
      deploymentOutcome: refRes.deployment_outcome,
      productOutcome: refRes.product_outcome,
      overallOutcome: refRes.overall_outcome,
      confidence: refRes.confidence,
      summary: refRes.summary,
      evidence: refRes.evidence || {},
      metricComparisonIds: [],
      identifiedRegressions: refRes.regressions || [],
      remainingRisks: refRes.remaining_risks || [],
      recommendations: refRes.recommendations || [],
      limitations: refRes.limitations || [],
    },
  });

  for (const rf of refRes.findings || []) {
    await prisma.reflectionFinding.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        reflectionReportId: report.id,
        findingType: rf.finding_type,
        severity: rf.severity,
        title: rf.title,
        description: rf.description,
        metricName: rf.metric_name || null,
        beforeValue: rf.before_value ?? null,
        afterValue: rf.after_value ?? null,
        observedChange: rf.observed_change || null,
        expectedThreshold: rf.expected_threshold || null,
        evidenceSource: rf.evidence_source || null,
        evidenceRefs: rf.evidence_refs || [],
        confidence: rf.confidence || 0.0,
        recommendation: rf.recommendation || null,
      },
    });
  }

  if (refRes.goal_achieved && loop?.goal) {
    await prisma.improvementGoal.update({
      where: { id: loop.goal.id },
      data: { achievedAt: new Date(), achievedSummary: refRes.summary },
    });
  }

  await prisma.loopEvent.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      loopId: input.loopId,
      executionId: input.executionId,
      eventType: 'REFLECTION_COMPLETED',
      actorType: 'TEMPORAL',
      summary: refRes.summary,
      payload: {
        schemaVersion: EVENT_SCHEMA_VERSION,
        reflectionReportId: report.id,
        overallOutcome: report.overallOutcome,
      },
    },
  });

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.REFLECTION_COMPLETED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: { reflectionReportId: report.id, loopId: input.loopId, overallOutcome: report.overallOutcome },
  });

  await recordWorkerMemory(prisma, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    memoryKey: `operational:reflection:${report.id}`,
    category:
      report.overallOutcome === 'REGRESSION_DETECTED' || report.overallOutcome === 'FAILED_IMPLEMENTATION'
        ? 'UNRESOLVED'
        : 'OPERATIONAL',
    memoryType: 'REFLECTION_REPORT',
    title: `Reflection outcome (${report.overallOutcome})`,
    content: {
      reflectionReportId: report.id,
      overallOutcome: report.overallOutcome,
      productOutcome: report.productOutcome,
      confidence: report.confidence,
      summary: refRes.summary,
    },
    provenance: report.productOutcome === 'PRODUCT_IMPACT_UNVERIFIED' ? 'INFERRED' : 'INTEGRATION_IMPORTED',
    verificationStatus: report.productOutcome === 'PRODUCT_IMPACT_UNVERIFIED' ? 'PARTIAL' : 'VERIFIED',
    loopId: input.loopId,
    reflectionId: report.id,
  });

  return {
    reportId: report.id,
    achieved: Boolean(refRes.goal_achieved),
    overallOutcome: report.overallOutcome,
    summary: refRes.summary,
  };
}
