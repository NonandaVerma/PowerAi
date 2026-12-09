import {
  condition,
  continueAsNew,
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
  workflowInfo,
} from '@temporalio/workflow';

export interface ImprovementLoopWorkflowInput {
  loopId: string;
  goalId: string;
  projectId: string;
  organizationId: string;
  scheduleCron: string;
  scheduleEnabled?: boolean;
  monitoringIntervalMs?: number;
  startPaused?: boolean;
  requiresApproval?: boolean;
  processedEventIds?: string[];
  iterationCount?: number;
}

export interface IntegrationEventSignalPayload {
  eventId: string;
  provider: string;
  eventType: string;
  severity?: string;
  environment?: string;
  resourceType?: string;
  resourceId?: string | null;
  actionable?: boolean;
  occurredAt?: string;
  data?: Record<string, unknown>;
}

export interface ManualTriggerPayload {
  triggerSource?: string;
  requestedById?: string;
  reason?: string;
  executionId?: string | null;
}

export interface CancelExecutionPayload {
  executionId?: string;
  reason?: string;
}

export interface TelemetrySignalPayload {
  eventId: string;
  metricName: string;
  endpointOrService: string;
  p50Ms?: number | null;
  p95Ms?: number | null;
  p99Ms?: number | null;
  errorRate?: number | null;
  isAnomalous: boolean;
  observedAt: string;
}

export interface ApprovalDecisionPayload {
  approvalId?: string;
  decidedById: string;
  note?: string;
}

export interface SolutionDecisionPayload {
  solutionId?: string;
  suggestionId?: string;
  decidedById: string;
  reason?: string;
}

export interface DeploymentUpdatePayload {
  status: 'DEPLOYED' | 'NOT_DEPLOYED' | 'DEPLOYMENT_FAILED' | 'ROLLED_BACK' | 'PENDING';
  environment?: string;
  deploymentRef?: string | null;
  deployedAt?: string;
}

export interface ConfigUpdatePayload {
  scheduleCron?: string;
  scheduleEnabled?: boolean;
  monitoringIntervalMs?: number;
  requiresApproval?: boolean;
}

export interface WorkflowStatusQueryResult {
  workflowId: string;
  runId: string;
  loopId: string;
  currentStatus: string;
  currentStage: string | null;
  paused: boolean;
  cancelled: boolean;
  scheduleEnabled: boolean;
  iterationCount: number;
  pendingTelemetryCount: number;
  pendingIntegrationEventsCount: number;
  activeExecutionId: string | null;
  budgetBlockedReason: string | null;
  lastError: string | null;
}

export const telemetryReceivedSignal = defineSignal<[TelemetrySignalPayload]>('telemetryReceived');
export const integrationEventReceivedSignal = defineSignal<[IntegrationEventSignalPayload]>('integrationEventReceived');
export const manualTriggerSignal = defineSignal<[ManualTriggerPayload]>('manualTrigger');
export const cancelExecutionSignal = defineSignal<[CancelExecutionPayload]>('cancelExecution');
export const pauseLoopSignal = defineSignal<[{ reason?: string }?]>('pauseLoop');
export const resumeLoopSignal = defineSignal<[{ reason?: string }?]>('resumeLoop');
export const approvalGrantedSignal = defineSignal<[ApprovalDecisionPayload]>('approvalGranted');
export const approvalRejectedSignal = defineSignal<[ApprovalDecisionPayload]>('approvalRejected');
export const solutionSelectedSignal = defineSignal<[SolutionDecisionPayload]>('solutionSelected');
export const solutionRejectedSignal = defineSignal<[SolutionDecisionPayload]>('solutionRejected');
export const deploymentUpdatedSignal = defineSignal<[DeploymentUpdatePayload]>('deploymentUpdated');
export const cancelLoopSignal = defineSignal<[{ reason?: string }?]>('cancelLoop');
export const configurationUpdatedSignal = defineSignal<[ConfigUpdatePayload]>('configurationUpdated');

export const getLoopWorkflowStateQuery = defineQuery<WorkflowStatusQueryResult>('getLoopWorkflowState');

interface LoopActivities {
  transitionLoopStateActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    toStatus: string;
    summary: string;
    actorType?: string;
    triggerSource?: string;
    executionId?: string | null;
    payload?: Record<string, unknown>;
  }): Promise<{ status: string; executionId: string | null }>;

  recordLoopWorkflowBindingActivity(input: {
    loopId: string;
    organizationId: string;
    projectId: string;
    workflowId: string;
    runId: string;
    status: string;
  }): Promise<void>;

  evaluateTelemetryThresholdActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
  }): Promise<{
    breached: boolean;
    metricName?: string;
    endpointOrService?: string;
    observedValue?: number | null;
    targetValue?: number | null;
    reason: string;
  }>;

  runLangGraphInvestigationActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
    executionId: string | null;
    triggerContext: Record<string, unknown>;
  }): Promise<{
    sessionId: string;
    findingsCount: number;
    summary: string;
    actionable: boolean;
  }>;

  generateSuggestionsActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
    executionId: string | null;
    triggerContext: Record<string, unknown>;
  }): Promise<{
    suggestionsCount: number;
    topSuggestionId: string | null;
    topPriorityScore: number | null;
  }>;

  exploreSolutionsActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
    executionId: string | null;
    suggestionId: string;
  }): Promise<{
    proposalsCount: number;
    recommendedSolutionId: string | null;
    alreadyExplored: boolean;
  }>;

  executeCodingTaskActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
    executionId: string | null;
    suggestionId: string;
    solutionProposalId: string;
  }): Promise<{
    taskId: string;
    status: 'AWAITING_APPROVAL' | 'FAILED';
    branchName: string | null;
    sandboxId: string | null;
    resultingCommitSha: string | null;
    alreadyExecuted: boolean;
  }>;

  evaluateReflectionOutcomeActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    executionId: string | null;
  }): Promise<{
    achieved: boolean;
    outcome: 'SUCCESSFUL' | 'PARTIALLY_SUCCESSFUL' | 'UNSUCCESSFUL';
    summary: string;
  }>;

  captureMetricBaselineActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
    executionId: string | null;
    environment?: string;
  }): Promise<{ baselineId: string | null; status: string; metricName: string }>;

  collectMetricObservationsActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    executionId: string | null;
    environment?: string;
  }): Promise<{ collectedCount: number; status: string }>;

  compareMetricsAndDetectRegressionsActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    executionId: string | null;
    environment?: string;
  }): Promise<{ comparisonsCount: number; regressionsCount: number; summaryStatus: string }>;

  generateReflectionReportActivity(input: {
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
  }>;

  checkLoopBudgetActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    kind?: 'execution' | 'coding' | 'event';
  }): Promise<{ allowed: boolean; code?: string; reason?: string }>;

  recordStageCheckpointActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    executionId: string | null;
    stage: string;
    status: 'NOT_STARTED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
    refs?: Record<string, unknown>;
    error?: string | null;
  }): Promise<void>;

  runObservationCycleActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    goalId: string;
  }): Promise<{
    newEvidenceCount: number;
    actionable: boolean;
    summary: string;
    eventRefs: string[];
    analysisMode?: string;
    skippedSources?: Array<{ provider: string; reason: string }>;
  }>;

  cancelLoopExecutionActivity(input: {
    organizationId: string;
    projectId: string;
    loopId: string;
    executionId: string | null;
    reason?: string;
  }): Promise<void>;
}

const activities = proxyActivities<LoopActivities>({
  startToCloseTimeout: '90 seconds',
  retry: {
    initialInterval: '2 seconds',
    backoffCoefficient: 2,
    maximumInterval: '30 seconds',
    maximumAttempts: 3,
  },
});

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MAX_PROCESSED_IDS = 100;
const MAX_ITERATIONS_BEFORE_CONTINUE_AS_NEW = 80;

export function parseCronIntervalMs(cronExpr?: string, fallbackMs = DEFAULT_INTERVAL_MS): number {
  if (!cronExpr) return fallbackMs;
  const trimmed = cronExpr.trim();
  const minMatch = trimmed.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
  if (minMatch) {
    const mins = Math.max(1, Number(minMatch[1]));
    return mins * 60 * 1000;
  }
  const hourMatch = trimmed.match(/^0\s+\*\/(\d+)\s+\*\s+\*\s+\*$/);
  if (hourMatch) {
    return Math.max(1, Number(hourMatch[1])) * 60 * 60 * 1000;
  }
  if (trimmed === '0 * * * *') return 60 * 60 * 1000;
  if (trimmed === '0 0 * * *') return 24 * 60 * 60 * 1000;
  return fallbackMs;
}

export async function improvementLoopWorkflow(input: ImprovementLoopWorkflowInput): Promise<void> {
  const info = workflowInfo();
  let currentStatus = input.startPaused ? 'PAUSED' : 'MONITORING';
  let currentStage: string | null = 'OBSERVATION';
  let paused = Boolean(input.startPaused);
  let cancelled = false;
  let scheduleEnabled = input.scheduleEnabled !== false;
  let scheduleCron = input.scheduleCron;
  let monitoringIntervalMs = input.monitoringIntervalMs ?? parseCronIntervalMs(scheduleCron);
  let requiresApproval = input.requiresApproval ?? true;
  let iterationCount = input.iterationCount ?? 0;
  let activeExecutionId: string | null = null;
  let budgetBlockedReason: string | null = null;
  let lastError: string | null = null;
  let executionCancelled = false;

  const processedIds = [...(input.processedEventIds ?? [])];
  const telemetryQueue: TelemetrySignalPayload[] = [];
  const integrationEventQueue: IntegrationEventSignalPayload[] = [];
  const manualTriggerQueue: ManualTriggerPayload[] = [];
  let approvalDecision: { approved: boolean; payload: ApprovalDecisionPayload } | null = null;
  let solutionDecision: { selected: boolean; payload: SolutionDecisionPayload } | null = null;
  let deploymentInfo: DeploymentUpdatePayload | null = null;

  setHandler(telemetryReceivedSignal, (payload) => {
    if (cancelled) return;
    if (processedIds.includes(payload.eventId) || telemetryQueue.some((t) => t.eventId === payload.eventId)) {
      return;
    }
    telemetryQueue.push(payload);
  });

  setHandler(integrationEventReceivedSignal, (payload) => {
    if (cancelled) return;
    if (processedIds.includes(payload.eventId) || integrationEventQueue.some((e) => e.eventId === payload.eventId)) {
      return;
    }
    integrationEventQueue.push(payload);
  });

  setHandler(manualTriggerSignal, (payload) => {
    if (cancelled) return;
    manualTriggerQueue.push(payload || {});
  });

  setHandler(cancelExecutionSignal, (payload) => {
    if (!payload?.executionId || payload.executionId === activeExecutionId) {
      executionCancelled = true;
    }
  });

  setHandler(pauseLoopSignal, () => {
    paused = true;
  });

  setHandler(resumeLoopSignal, () => {
    paused = false;
    budgetBlockedReason = null;
  });

  setHandler(approvalGrantedSignal, (payload) => {
    approvalDecision = { approved: true, payload };
  });

  setHandler(approvalRejectedSignal, (payload) => {
    approvalDecision = { approved: false, payload };
  });

  setHandler(solutionSelectedSignal, (payload) => {
    solutionDecision = { selected: true, payload };
  });

  setHandler(solutionRejectedSignal, (payload) => {
    solutionDecision = { selected: false, payload };
  });

  setHandler(deploymentUpdatedSignal, (payload) => {
    deploymentInfo = payload;
  });

  setHandler(cancelLoopSignal, () => {
    cancelled = true;
  });

  setHandler(configurationUpdatedSignal, (payload) => {
    if (payload.scheduleCron) {
      scheduleCron = payload.scheduleCron;
      monitoringIntervalMs = payload.monitoringIntervalMs ?? parseCronIntervalMs(scheduleCron);
    } else if (payload.monitoringIntervalMs) {
      monitoringIntervalMs = payload.monitoringIntervalMs;
    }
    if (payload.scheduleEnabled !== undefined) {
      scheduleEnabled = payload.scheduleEnabled;
    }
    if (payload.requiresApproval !== undefined) {
      requiresApproval = payload.requiresApproval;
    }
    budgetBlockedReason = null;
  });

  setHandler(getLoopWorkflowStateQuery, () => ({
    workflowId: info.workflowId,
    runId: info.runId,
    loopId: input.loopId,
    currentStatus,
    currentStage,
    paused,
    cancelled,
    scheduleEnabled,
    iterationCount,
    pendingTelemetryCount: telemetryQueue.length,
    pendingIntegrationEventsCount: integrationEventQueue.length,
    activeExecutionId,
    budgetBlockedReason,
    lastError,
  }));

  await activities.recordLoopWorkflowBindingActivity({
    loopId: input.loopId,
    organizationId: input.organizationId,
    projectId: input.projectId,
    workflowId: info.workflowId,
    runId: info.runId,
    status: 'RUNNING',
  });

  if (!paused && iterationCount === 0) {
    const res = await activities.transitionLoopStateActivity({
      organizationId: input.organizationId,
      projectId: input.projectId,
      loopId: input.loopId,
      toStatus: 'MONITORING',
      summary: 'Temporal workflow started durable monitoring',
      actorType: 'TEMPORAL',
      payload: { workflowId: info.workflowId, runId: info.runId },
    });
    currentStatus = res.status;
  }

  while (!cancelled) {
    if (paused) {
      if (currentStatus !== 'PAUSED') {
        const res = await activities.transitionLoopStateActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          toStatus: 'PAUSED',
          summary: 'Workflow entered paused state',
          actorType: 'TEMPORAL',
        });
        currentStatus = res.status;
      }
      await condition(() => !paused || cancelled);
      if (cancelled) break;

      const res = await activities.transitionLoopStateActivity({
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopId: input.loopId,
        toStatus: 'MONITORING',
        summary: 'Workflow resumed monitoring',
        actorType: 'TEMPORAL',
      });
      currentStatus = res.status;
    }

    // Wait durably until a signal arrives, schedule is stopped, or schedule timer expires
    const hasPendingWork = () =>
      telemetryQueue.length > 0 ||
      integrationEventQueue.length > 0 ||
      manualTriggerQueue.length > 0 ||
      paused ||
      cancelled;

    const wokenBySignal = scheduleEnabled
      ? await condition(hasPendingWork, monitoringIntervalMs)
      : await condition(hasPendingWork);

    if (cancelled) break;
    if (paused) continue;

    iterationCount += 1;
    executionCancelled = false;
    let triggerSource: 'TELEMETRY_ANOMALY' | 'INTEGRATION_EVENT' | 'MANUAL' | 'SCHEDULE' = 'SCHEDULE';
    let triggerContext: Record<string, unknown> = {};
    let shouldInvestigate = false;
    let preCreatedExecutionId: string | null = null;

    if (wokenBySignal && manualTriggerQueue.length > 0) {
      const man = manualTriggerQueue.shift()!;
      shouldInvestigate = true;
      triggerSource = 'MANUAL';
      triggerContext = { ...man };
      preCreatedExecutionId = man.executionId || null;
    } else if (wokenBySignal && integrationEventQueue.length > 0) {
      const evt = integrationEventQueue.shift()!;
      processedIds.push(evt.eventId);
      if (processedIds.length > MAX_PROCESSED_IDS) processedIds.shift();
      if (evt.actionable !== false) {
        shouldInvestigate = true;
        triggerSource = 'INTEGRATION_EVENT';
        triggerContext = { ...evt };
      }
    } else if (wokenBySignal && telemetryQueue.length > 0) {
      const event = telemetryQueue.shift()!;
      processedIds.push(event.eventId);
      if (processedIds.length > MAX_PROCESSED_IDS) {
        processedIds.shift();
      }
      if (event.isAnomalous) {
        shouldInvestigate = true;
        triggerSource = 'TELEMETRY_ANOMALY';
        triggerContext = { ...event };
      }
    } else {
      currentStage = 'OBSERVATION';
      const obsRes = await activities.runObservationCycleActivity({
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopId: input.loopId,
        goalId: input.goalId,
      });
      const evalRes = await activities.evaluateTelemetryThresholdActivity({
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopId: input.loopId,
        goalId: input.goalId,
      });
      if (evalRes.breached || obsRes.actionable) {
        shouldInvestigate = true;
        triggerSource = 'SCHEDULE';
        triggerContext = { ...evalRes, observation: obsRes };
      }
    }

    if (shouldInvestigate) {
      if (!preCreatedExecutionId) {
        const execBudget = await activities.checkLoopBudgetActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          kind: 'execution',
        });
        if (!execBudget.allowed) {
          budgetBlockedReason = execBudget.reason || execBudget.code || 'Execution budget reached';
          continue;
        }
      }
      budgetBlockedReason = null;

      try {
        currentStage = 'DETECTION';
        const detected = await activities.transitionLoopStateActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          toStatus: 'ISSUE_DETECTED',
          summary: `Issue detected via ${triggerSource}`,
          actorType: 'TEMPORAL',
          triggerSource,
          executionId: preCreatedExecutionId,
          payload: triggerContext,
        });
        currentStatus = detected.status;
        activeExecutionId = detected.executionId;
        await activities.recordStageCheckpointActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          executionId: activeExecutionId,
          stage: 'OBSERVATION',
          status: 'COMPLETED',
          refs: {
            triggerSource,
            ...(triggerContext.observation && typeof triggerContext.observation === 'object'
              ? {
                  analysisMode: (triggerContext.observation as any).analysisMode,
                  skippedSources: (triggerContext.observation as any).skippedSources,
                }
              : {}),
          },
        });

        const investigating = await activities.transitionLoopStateActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          toStatus: 'INVESTIGATING',
          summary: 'Dispatching LangGraph Supervisor investigation',
          actorType: 'TEMPORAL',
          executionId: activeExecutionId,
          payload: triggerContext,
        });
        currentStatus = investigating.status;

        const invResult = await activities.runLangGraphInvestigationActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          goalId: input.goalId,
          executionId: activeExecutionId,
          triggerContext,
        });
        await activities.recordStageCheckpointActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          executionId: activeExecutionId,
          stage: 'DETECTION',
          status: 'COMPLETED',
          refs: { sessionId: invResult.sessionId, findingsCount: invResult.findingsCount },
        });

        if (executionCancelled) {
          await activities.cancelLoopExecutionActivity({
            organizationId: input.organizationId,
            projectId: input.projectId,
            loopId: input.loopId,
            executionId: activeExecutionId,
          });
          await activities.transitionLoopStateActivity({
            organizationId: input.organizationId,
            projectId: input.projectId,
            loopId: input.loopId,
            toStatus: 'MONITORING',
            summary: 'Execution cancelled by user; returned loop to MONITORING',
            actorType: 'USER',
            executionId: activeExecutionId,
          });
          activeExecutionId = null;
          executionCancelled = false;
          continue;
        }

        if (invResult.actionable) {
          currentStage = 'SUGGESTIONS';
          const suggResult = await activities.generateSuggestionsActivity({
            organizationId: input.organizationId,
            projectId: input.projectId,
            loopId: input.loopId,
            goalId: input.goalId,
            executionId: activeExecutionId,
            triggerContext,
          });
          await activities.recordStageCheckpointActivity({
            organizationId: input.organizationId,
            projectId: input.projectId,
            loopId: input.loopId,
            executionId: activeExecutionId,
            stage: 'SUGGESTIONS',
            status: 'COMPLETED',
            refs: { suggestionsCount: suggResult.suggestionsCount, topSuggestionId: suggResult.topSuggestionId },
          });

          currentStage = 'SOLUTIONS';
          const solPending = await activities.transitionLoopStateActivity({
            organizationId: input.organizationId,
            projectId: input.projectId,
            loopId: input.loopId,
            toStatus: 'SOLUTION_PENDING',
            summary: invResult.summary,
            actorType: 'AGENT',
            executionId: activeExecutionId,
            payload: {
              sessionId: invResult.sessionId,
              findingsCount: invResult.findingsCount,
              suggestionsCount: suggResult.suggestionsCount,
              topSuggestionId: suggResult.topSuggestionId,
            },
          });
          currentStatus = solPending.status;

          let proceedToBuildGate = true;
          let selectedSolutionId: string | null = null;
          if (suggResult.topSuggestionId) {
            const exploredRes = await activities.exploreSolutionsActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              goalId: input.goalId,
              executionId: activeExecutionId,
              suggestionId: suggResult.topSuggestionId,
            });
            if (exploredRes.proposalsCount > 0) {
              solutionDecision = null;
              await condition(() => solutionDecision !== null || cancelled || paused || executionCancelled);
              if (cancelled) break;
              if (executionCancelled) {
                await activities.cancelLoopExecutionActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                });
                await activities.transitionLoopStateActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  toStatus: 'MONITORING',
                  summary: 'Execution cancelled while waiting for solution selection',
                  actorType: 'USER',
                  executionId: activeExecutionId,
                });
                activeExecutionId = null;
                executionCancelled = false;
                continue;
              }
              if (paused) continue;
              const resolvedSolution = solutionDecision as {
                selected: boolean;
                payload: SolutionDecisionPayload;
              } | null;
              proceedToBuildGate = Boolean(resolvedSolution && resolvedSolution.selected);
              selectedSolutionId =
                resolvedSolution?.payload?.solutionId || exploredRes.recommendedSolutionId || null;
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'SOLUTIONS',
                status: proceedToBuildGate ? 'COMPLETED' : 'SKIPPED',
                refs: { selectedSolutionId, rejected: !proceedToBuildGate },
              });
            }
          }

          // Capture baseline before coding, check coding budget, then run Autonomous Coding Agent inside sandbox
          if (proceedToBuildGate && requiresApproval) {
            const codingBudget = await activities.checkLoopBudgetActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              kind: 'coding',
            });
            if (!codingBudget.allowed) {
              budgetBlockedReason = codingBudget.reason || 'Daily coding budget reached';
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'CODING',
                status: 'FAILED',
                error: budgetBlockedReason,
              });
              continue;
            }

            currentStage = 'CODING';
            await activities.captureMetricBaselineActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              goalId: input.goalId,
              executionId: activeExecutionId,
            });

            await activities.transitionLoopStateActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              toStatus: 'BUILDING',
              summary: 'Executing autonomous coding agent in isolated sandbox workspace',
              actorType: 'TEMPORAL',
              executionId: activeExecutionId,
            });

            let codingPassed = true;
            let codingTaskId = '';
            if (suggResult.topSuggestionId && selectedSolutionId) {
              const codingRes = await activities.executeCodingTaskActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                goalId: input.goalId,
                executionId: activeExecutionId,
                suggestionId: suggResult.topSuggestionId,
                solutionProposalId: selectedSolutionId,
              });
              codingPassed = codingRes.status !== 'FAILED';
              codingTaskId = codingRes.taskId;
            }

            await activities.transitionLoopStateActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              toStatus: 'TESTING',
              summary: codingPassed
                ? 'Verified sandbox diff and test execution results'
                : 'Sandbox verification or tests failed during coding execution',
              actorType: 'TEMPORAL',
              executionId: activeExecutionId,
              payload: codingTaskId ? { taskId: codingTaskId } : undefined,
            });

            if (!codingPassed) {
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'VALIDATION',
                status: 'FAILED',
                error: 'Sandbox verification or tests failed during coding execution',
              });
              await activities.transitionLoopStateActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                toStatus: 'FAILED',
                summary: 'Autonomous coding execution failed sandbox verification or tests',
                actorType: 'TEMPORAL',
                executionId: activeExecutionId,
              });
              continue;
            }
            await activities.recordStageCheckpointActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              executionId: activeExecutionId,
              stage: 'CODING',
              status: 'COMPLETED',
              refs: codingTaskId ? { taskId: codingTaskId } : {},
            });
            await activities.recordStageCheckpointActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              executionId: activeExecutionId,
              stage: 'VALIDATION',
              status: 'COMPLETED',
              refs: codingTaskId ? { taskId: codingTaskId } : {},
            });
            currentStage = 'APPROVAL';
            const awaiting = await activities.transitionLoopStateActivity({
              organizationId: input.organizationId,
              projectId: input.projectId,
              loopId: input.loopId,
              toStatus: 'AWAITING_APPROVAL',
              summary: 'Awaiting human approval signal before PR / deployment',
              actorType: 'TEMPORAL',
              executionId: activeExecutionId,
            });
            currentStatus = awaiting.status;

            approvalDecision = null;
            await condition(() => approvalDecision !== null || cancelled || paused);
            if (cancelled) break;
            if (paused) continue;

            const resolvedDecision = approvalDecision as {
              approved: boolean;
              payload: ApprovalDecisionPayload;
            } | null;

            if (resolvedDecision && resolvedDecision.approved) {
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'APPROVAL',
                status: 'COMPLETED',
                refs: { decidedById: resolvedDecision.payload.decidedById, decision: 'APPROVED' },
              });
              currentStage = 'PUBLISHING';
              await activities.transitionLoopStateActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                toStatus: 'PR_OPEN',
                summary: `Approved by ${resolvedDecision.payload.decidedById}`,
                actorType: 'USER',
                executionId: activeExecutionId,
              });
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'PUBLISHING',
                status: 'COMPLETED',
                refs: { approved: true },
              });

              currentStage = 'DEPLOYMENT';

              await activities.transitionLoopStateActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                toStatus: 'DEPLOYMENT_PENDING',
                summary: 'Awaiting deployment confirmation or telemetry observation window',
                actorType: 'TEMPORAL',
                executionId: activeExecutionId,
              });

              deploymentInfo = null;
              await condition(() => deploymentInfo !== null || cancelled || paused, Math.min(monitoringIntervalMs, 10_000));
              if (cancelled) break;
              if (paused) continue;

              const currentDeployment = deploymentInfo as DeploymentUpdatePayload | null;
              if (currentDeployment && currentDeployment.status === 'DEPLOYED') {
                await activities.transitionLoopStateActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  toStatus: 'DEPLOYMENT_TRACKING',
                  summary: `Deployment confirmed (${currentDeployment.environment || 'production'})`,
                  actorType: 'TEMPORAL',
                  executionId: activeExecutionId,
                });
                await activities.collectMetricObservationsActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                  environment: currentDeployment.environment,
                });
                const cmpRes = await activities.compareMetricsAndDetectRegressionsActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                  environment: currentDeployment.environment,
                });
                await activities.recordStageCheckpointActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                  stage: 'DEPLOYMENT',
                  status: 'COMPLETED',
                  refs: { environment: currentDeployment.environment, deploymentRef: currentDeployment.deploymentRef || null },
                });
                await activities.recordStageCheckpointActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                  stage: 'MEASUREMENT',
                  status: 'COMPLETED',
                  refs: { summaryStatus: cmpRes.summaryStatus, regressionsCount: cmpRes.regressionsCount },
                });
              } else {
                await activities.recordStageCheckpointActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                  stage: 'DEPLOYMENT',
                  status: currentDeployment?.status === 'DEPLOYMENT_FAILED' ? 'FAILED' : 'SKIPPED',
                  refs: { deploymentStatus: currentDeployment?.status || 'NOT_DEPLOYED' },
                });
                await activities.recordStageCheckpointActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  executionId: activeExecutionId,
                  stage: 'MEASUREMENT',
                  status: 'SKIPPED',
                  refs: { reason: 'Deployment not confirmed yet' },
                });
              }

              currentStage = 'REFLECTION';
              await activities.transitionLoopStateActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                toStatus: 'REFLECTION_PENDING',
                summary: 'Preparing post-change reflection evaluation',
                actorType: 'TEMPORAL',
                executionId: activeExecutionId,
              });
              await activities.transitionLoopStateActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                toStatus: 'REFLECTING',
                summary: 'Evaluating implementation, technical, deployment, and metric outcomes',
                actorType: 'TEMPORAL',
                executionId: activeExecutionId,
              });

              const reflection = await activities.generateReflectionReportActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                goalId: input.goalId,
                executionId: activeExecutionId,
                deploymentInfo: currentDeployment ? { ...currentDeployment } : null,
              });

              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'REFLECTION',
                status: 'COMPLETED',
                refs: { reportId: reflection.reportId, overallOutcome: reflection.overallOutcome },
              });

              await activities.transitionLoopStateActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                toStatus: 'REFLECTION_COMPLETED',
                summary: reflection.summary,
                actorType: 'TEMPORAL',
                executionId: activeExecutionId,
                payload: { reportId: reflection.reportId, overallOutcome: reflection.overallOutcome },
              });

              if (reflection.achieved) {
                await activities.transitionLoopStateActivity({
                  organizationId: input.organizationId,
                  projectId: input.projectId,
                  loopId: input.loopId,
                  toStatus: 'SUCCESSFUL',
                  summary: reflection.summary,
                  actorType: 'TEMPORAL',
                  executionId: activeExecutionId,
                });
              }
            } else if (resolvedDecision && !resolvedDecision.approved) {
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'APPROVAL',
                status: 'FAILED',
                error: 'Human approval rejected; publishing halted',
                refs: { decidedById: resolvedDecision.payload.decidedById, decision: 'REJECTED' },
              });
              await activities.recordStageCheckpointActivity({
                organizationId: input.organizationId,
                projectId: input.projectId,
                loopId: input.loopId,
                executionId: activeExecutionId,
                stage: 'PUBLISHING',
                status: 'SKIPPED',
              });
            }
          }
        }

        const backToMonitor = await activities.transitionLoopStateActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          toStatus: 'MONITORING',
          summary: 'Returning loop to continuous monitoring',
          actorType: 'TEMPORAL',
          executionId: activeExecutionId,
        });
        currentStatus = backToMonitor.status;
        activeExecutionId = null;
        lastError = null;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        const failed = await activities.transitionLoopStateActivity({
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          toStatus: 'FAILED',
          summary: `Loop cycle failed: ${lastError}`,
          actorType: 'TEMPORAL',
          executionId: activeExecutionId,
          payload: { error: lastError },
        });
        currentStatus = failed.status;
        await condition(() => cancelled || !paused, 60_000);
        if (!cancelled) {
          const recovered = await activities.transitionLoopStateActivity({
            organizationId: input.organizationId,
            projectId: input.projectId,
            loopId: input.loopId,
            toStatus: 'MONITORING',
            summary: 'Loop recovered back to MONITORING after failure cooldown',
            actorType: 'TEMPORAL',
          });
          currentStatus = recovered.status;
        }
      }
    }

    if (iterationCount >= MAX_ITERATIONS_BEFORE_CONTINUE_AS_NEW && !cancelled) {
      await continueAsNew<typeof improvementLoopWorkflow>({
        ...input,
        scheduleCron,
        monitoringIntervalMs,
        startPaused: paused,
        requiresApproval,
        processedEventIds: processedIds,
        iterationCount: 0,
      });
    }
  }

  await activities.recordLoopWorkflowBindingActivity({
    loopId: input.loopId,
    organizationId: input.organizationId,
    projectId: input.projectId,
    workflowId: info.workflowId,
    runId: info.runId,
    status: 'CANCELLED',
  });
}
