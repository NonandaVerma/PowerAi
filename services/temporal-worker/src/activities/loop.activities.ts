import path from 'node:path';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { getProjectSourceSnapshot, getWorkerPrisma, publishWorkerEvent } from '../services/db';

type StateMachineModule = {
  assertValidLoopTransition: (fromStatus: string, toStatus: string) => void;
};

type OrchestratorModule = {
  createInitialStageCheckpoints: () => Record<string, unknown>;
  mergeStageCheckpoint: (
    existing: Record<string, unknown>,
    stage: string,
    update: Record<string, unknown>
  ) => Record<string, unknown>;
  evaluateAndConsumeLoopBudget: (args: Record<string, unknown>) => Promise<{
    allowed: boolean;
    code?: string;
    reason?: string;
    usage?: Record<string, unknown>;
  }>;
  recordLoopFailureCooldown: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

let cachedStateMachine: StateMachineModule | null = null;
let cachedOrchestrator: OrchestratorModule | null = null;

async function getStateMachine(): Promise<StateMachineModule> {
  if (!cachedStateMachine) {
    const smPath = path.resolve(__dirname, '../../../../apps/api/src/modules/loops/loopStateMachine.js');
    cachedStateMachine = (await import(smPath)) as StateMachineModule;
  }
  return cachedStateMachine;
}

async function getOrchestrator(): Promise<OrchestratorModule> {
  if (!cachedOrchestrator) {
    const orchPath = path.resolve(__dirname, '../../../../apps/api/src/modules/loops/loopOrchestrator.js');
    cachedOrchestrator = (await import(orchPath)) as OrchestratorModule;
  }
  return cachedOrchestrator;
}

const STATUS_TO_STAGE: Record<string, string> = {
  MONITORING: 'OBSERVATION',
  ISSUE_DETECTED: 'DETECTION',
  INVESTIGATING: 'DETECTION',
  SOLUTION_PENDING: 'SOLUTIONS',
  BUILDING: 'CODING',
  TESTING: 'VALIDATION',
  AWAITING_APPROVAL: 'APPROVAL',
  PR_OPEN: 'PUBLISHING',
  DEPLOYMENT_PENDING: 'DEPLOYMENT',
  DEPLOYMENT_TRACKING: 'DEPLOYMENT',
  REFLECTION_PENDING: 'MEASUREMENT',
  REFLECTING: 'REFLECTION',
  REFLECTION_COMPLETED: 'REFLECTION',
};

export async function transitionLoopStateActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  toStatus: string;
  summary: string;
  actorType?: string;
  triggerSource?: string;
  executionId?: string | null;
  payload?: Record<string, unknown>;
}): Promise<{ status: string; executionId: string | null }> {
  const prisma = getWorkerPrisma();
  const [{ assertValidLoopTransition }, { createInitialStageCheckpoints, mergeStageCheckpoint }] =
    await Promise.all([getStateMachine(), getOrchestrator()]);

  const result = await prisma.$transaction(async (tx) => {
    const loop = await tx.improvementLoop.findFirst({
      where: {
        id: input.loopId,
        organizationId: input.organizationId,
        projectId: input.projectId,
      },
    });
    if (!loop) {
      throw new Error(`ImprovementLoop ${input.loopId} not found in tenant ${input.organizationId}`);
    }

    assertValidLoopTransition(loop.status, input.toStatus);
    const prevStatus = loop.status;
    const mappedStage = STATUS_TO_STAGE[input.toStatus] || null;

    let executionId = input.executionId ?? null;
    if (input.toStatus === 'ISSUE_DETECTED' && !executionId) {
      const initialCheckpoints = mergeStageCheckpoint(
        createInitialStageCheckpoints(),
        'DETECTION',
        { status: 'RUNNING', refs: input.payload || {} }
      );
      const exec = await tx.loopExecution.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: loop.id,
          triggerSource: input.triggerSource || 'SCHEDULE',
          status: input.toStatus as any,
          currentStage: 'DETECTION',
          stageCheckpoints: initialCheckpoints as any,
          observedMetrics: (input.payload || {}) as any,
          triggerPayload: (input.payload || {}) as any,
        },
      });
      executionId = exec.id;
    } else if (executionId) {
      const existingExec = await tx.loopExecution.findFirst({
        where: { id: executionId, loopId: loop.id },
      });
      const nextCheckpoints =
        existingExec && mappedStage
          ? mergeStageCheckpoint(
              (existingExec.stageCheckpoints as Record<string, unknown>) || {},
              mappedStage,
              {
                status:
                  input.toStatus === 'FAILED'
                    ? 'FAILED'
                    : input.toStatus === 'REFLECTION_COMPLETED' || input.toStatus === 'SUCCESSFUL'
                      ? 'COMPLETED'
                      : 'RUNNING',
                refs: input.payload || {},
                ...(input.toStatus === 'FAILED' ? { error: input.summary } : {}),
              }
            )
          : existingExec?.stageCheckpoints;
      await tx.loopExecution.updateMany({
        where: { id: executionId, loopId: loop.id },
        data: {
          status: input.toStatus as any,
          ...(mappedStage ? { currentStage: mappedStage } : {}),
          ...(nextCheckpoints ? { stageCheckpoints: nextCheckpoints as any } : {}),
          ...(input.toStatus === 'MONITORING' || input.toStatus === 'SUCCESSFUL' || input.toStatus === 'FAILED'
            ? { completedAt: new Date() }
            : {}),
          ...(input.toStatus === 'FAILED' ? { errorMessage: input.summary } : {}),
        },
      });
    }

    const updated = await tx.improvementLoop.update({
      where: { id: loop.id },
      data: {
        status: input.toStatus as any,
        lastCheckedAt: new Date(),
        ...(input.toStatus === 'ISSUE_DETECTED' ? { lastTriggeredAt: new Date() } : {}),
      },
    });

    await tx.loopEvent.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopId: loop.id,
        executionId,
        eventType: 'LOOP_STATE_CHANGED',
        fromStatus: prevStatus,
        toStatus: input.toStatus as any,
        actorType: input.actorType || 'TEMPORAL',
        summary: input.summary,
        payload: {
          schemaVersion: EVENT_SCHEMA_VERSION,
          ...(input.payload || {}),
        } as any,
      },
    });

    return { status: updated.status, executionId, prevStatus };
  });

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.LOOP_STATE_CHANGED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: {
      loopId: input.loopId,
      fromStatus: result.prevStatus,
      toStatus: result.status,
      executionId: result.executionId,
    },
  });

  return { status: result.status, executionId: result.executionId };
}

export async function recordLoopWorkflowBindingActivity(input: {
  loopId: string;
  organizationId: string;
  projectId: string;
  workflowId: string;
  runId: string;
  status: string;
}): Promise<void> {
  const prisma = getWorkerPrisma();

  await prisma.improvementLoop.updateMany({
    where: { id: input.loopId, organizationId: input.organizationId },
    data: { temporalWorkflowId: input.workflowId },
  });

  const existing = await prisma.workflowExecution.findFirst({
    where: {
      temporalWorkflowId: input.workflowId,
      projectId: input.projectId,
      organizationId: input.organizationId,
    },
  });

  if (existing) {
    await prisma.workflowExecution.update({
      where: { id: existing.id },
      data: {
        temporalRunId: input.runId,
        status: input.status as any,
        currentStep: 'IMPROVEMENT_LOOP',
        ...(input.status === 'CANCELLED' || input.status === 'COMPLETED' || input.status === 'FAILED'
          ? { completedAt: new Date() }
          : {}),
      },
    });
  } else {
    await prisma.workflowExecution.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        workflowType: 'IMPROVEMENT_EVAL',
        temporalWorkflowId: input.workflowId,
        temporalRunId: input.runId,
        status: input.status as any,
        currentStep: 'IMPROVEMENT_LOOP',
        startedAt: new Date(),
      },
    });
  }
}

export async function evaluateReflectionOutcomeActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  executionId: string | null;
}): Promise<{
  achieved: boolean;
  outcome: 'SUCCESSFUL' | 'PARTIALLY_SUCCESSFUL' | 'UNSUCCESSFUL';
  summary: string;
}> {
  const prisma = getWorkerPrisma();
  const [goal, latestMetric] = await Promise.all([
    prisma.improvementLoop
      .findFirst({
        where: { id: input.loopId, organizationId: input.organizationId },
        include: { goal: true },
      })
      .then((l) => l?.goal),
    prisma.performanceMetric.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { windowStart: 'desc' },
    }),
  ]);

  const targetP95 = (goal?.targetValues as Record<string, unknown> | undefined)?.p95_ms;
  if (latestMetric && typeof targetP95 === 'number' && latestMetric.p95Ms !== null) {
    const achieved = latestMetric.p95Ms <= targetP95;
    return {
      achieved,
      outcome: achieved ? 'SUCCESSFUL' : 'UNSUCCESSFUL',
      summary: achieved
        ? `Post-approval metric p95=${latestMetric.p95Ms}ms meets target <= ${targetP95}ms`
        : `Post-approval metric p95=${latestMetric.p95Ms}ms still exceeds target <= ${targetP95}ms`,
    };
  }

  return {
    achieved: false,
    outcome: 'PARTIALLY_SUCCESSFUL',
    summary: 'Reflection checkpoint reached; awaiting new post-deployment telemetry sample.',
  };
}

export async function checkLoopBudgetActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  kind?: 'execution' | 'coding' | 'event';
}): Promise<{ allowed: boolean; code?: string; reason?: string }> {
  const prisma = getWorkerPrisma();
  const loop = await prisma.improvementLoop.findFirst({
    where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
  });
  if (!loop) {
    return { allowed: false, code: 'LOOP_NOT_FOUND', reason: 'Improvement loop not found.' };
  }
  const { evaluateAndConsumeLoopBudget } = await getOrchestrator();
  const res = await evaluateAndConsumeLoopBudget({
    prisma,
    loop,
    kind: input.kind || 'execution',
  });
  return { allowed: res.allowed, code: res.code, reason: res.reason };
}

export async function recordStageCheckpointActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  executionId: string | null;
  stage: string;
  status: 'NOT_STARTED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
  refs?: Record<string, unknown>;
  error?: string | null;
}): Promise<void> {
  if (!input.executionId) return;
  const prisma = getWorkerPrisma();
  const exec = await prisma.loopExecution.findFirst({
    where: { id: input.executionId, loopId: input.loopId, organizationId: input.organizationId },
  });
  if (!exec) return;
  const { mergeStageCheckpoint } = await getOrchestrator();
  const next = mergeStageCheckpoint((exec.stageCheckpoints as Record<string, unknown>) || {}, input.stage, {
    status: input.status,
    refs: input.refs || {},
    error: input.error ?? null,
  });
  await prisma.loopExecution.update({
    where: { id: exec.id },
    data: {
      currentStage: input.stage,
      stageCheckpoints: next as any,
    },
  });
}

export async function runObservationCycleActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
}): Promise<{
  newEvidenceCount: number;
  actionable: boolean;
  summary: string;
  eventRefs: string[];
  analysisMode: string;
  skippedSources: Array<{ provider: string; reason: string }>;
}> {
  const prisma = getWorkerPrisma();
  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.LOOP_OBSERVATION_STARTED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: { loopId: input.loopId },
  });

  const [loop, sourceSnapshot] = await Promise.all([
    prisma.improvementLoop.findFirst({
      where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    getProjectSourceSnapshot(prisma, input.organizationId, input.projectId),
  ]);

  const enabledSources = ((loop?.monitoringConfig as Record<string, unknown>)?.enabledSources as string[] | undefined) || [];
  const connectedSet = new Set(sourceSnapshot.connectedProviders);
  const effectiveProviders =
    enabledSources.length > 0
      ? enabledSources.filter((p) => connectedSet.size === 0 || connectedSet.has(p))
      : sourceSnapshot.connectedProviders;
  const since = loop?.lastCheckedAt || new Date(Date.now() - 60 * 60_000);

  const [recentEvents, openFindings, anomalousMetrics, unresolvedMemories] = await Promise.all([
    effectiveProviders.length > 0
      ? prisma.integrationEvent.findMany({
          where: {
            organizationId: input.organizationId,
            projectId: input.projectId,
            receivedAt: { gte: since },
            provider: { in: effectiveProviders },
          },
          orderBy: { receivedAt: 'desc' },
          take: 25,
        })
      : Promise.resolve([]),
    prisma.engineeringFinding.count({
      where: { organizationId: input.organizationId, projectId: input.projectId, status: 'OPEN' },
    }),
    sourceSnapshot.analysisMode !== 'SOURCE_CODE_ONLY' || connectedSet.has('PROMETHEUS')
      ? prisma.performanceMetric.count({
          where: { organizationId: input.organizationId, projectId: input.projectId, isAnomalous: true, createdAt: { gte: since } },
        })
      : Promise.resolve(0),
    prisma.engineeringMemory
      .count({
        where: { organizationId: input.organizationId, projectId: input.projectId, category: 'UNRESOLVED', validityStatus: 'CURRENT' },
      })
      .catch(() => 0),
  ]);

  await prisma.improvementLoop.updateMany({
    where: { id: input.loopId, organizationId: input.organizationId },
    data: { lastCheckedAt: new Date() },
  });

  const newEvidenceCount = recentEvents.length + anomalousMetrics;
  const actionable =
    recentEvents.some((e) => ['HIGH', 'CRITICAL'].includes(String(e.severity || '').toUpperCase())) ||
    anomalousMetrics > 0 ||
    openFindings > 0;

  const skipSummary =
    sourceSnapshot.skippedSources.length > 0
      ? ` Skipped: ${sourceSnapshot.skippedSources.map((s) => s.provider).join(', ')}.`
      : '';
  const summary = `Mode=${sourceSnapshot.analysisMode}. Observed ${recentEvents.length} integration event(s), ${anomalousMetrics} anomaly metric(s), ${openFindings} open finding(s), ${unresolvedMemories} unresolved memory item(s).${skipSummary}`;

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.LOOP_OBSERVATION_COMPLETED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: {
      loopId: input.loopId,
      analysisMode: sourceSnapshot.analysisMode,
      skippedSources: sourceSnapshot.skippedSources,
      newEvidenceCount,
      actionable,
      summary,
    },
  });

  return {
    newEvidenceCount,
    actionable,
    summary,
    eventRefs: recentEvents.map((e) => e.id),
    analysisMode: sourceSnapshot.analysisMode,
    skippedSources: sourceSnapshot.skippedSources,
  };
}

export async function cancelLoopExecutionActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  executionId: string | null;
  reason?: string;
}): Promise<void> {
  if (!input.executionId) return;
  const prisma = getWorkerPrisma();
  await prisma.loopExecution.updateMany({
    where: { id: input.executionId, loopId: input.loopId, organizationId: input.organizationId },
    data: { cancelledAt: new Date(), completedAt: new Date(), errorMessage: input.reason || 'Execution cancelled by user' },
  });
  await prisma.loopEvent.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      loopId: input.loopId,
      executionId: input.executionId,
      eventType: 'EXECUTION_CANCELLED',
      actorType: 'USER',
      summary: input.reason || 'Active loop execution cancelled cleanly',
    },
  });
  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.LOOP_EXECUTION_CANCELLED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: { loopId: input.loopId, executionId: input.executionId, reason: input.reason || 'Cancelled' },
  });
}
