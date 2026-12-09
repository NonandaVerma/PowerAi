import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import {
  approvalGrantedSignal,
  cancelExecutionSignal,
  cancelLoopSignal,
  configurationUpdatedSignal,
  deploymentUpdatedSignal,
  getLoopWorkflowStateQuery,
  improvementLoopWorkflow,
  integrationEventReceivedSignal,
  parseCronIntervalMs,
  pauseLoopSignal,
  resumeLoopSignal,
  solutionRejectedSignal,
  solutionSelectedSignal,
  telemetryReceivedSignal,
} from '../src/workflows/improvementLoop.workflow';

function makePhaseIActivityStubs() {
  return {
    async checkLoopBudgetActivity() {
      return { allowed: true };
    },
    async recordStageCheckpointActivity() {},
    async runObservationCycleActivity() {
      return { newEvidenceCount: 0, actionable: false, summary: 'ok', eventRefs: [] };
    },
    async cancelLoopExecutionActivity() {},
  };
}

describe('ImprovementLoopWorkflow (Temporal TestWorkflowEnvironment)', () => {
  let testEnv: TestWorkflowEnvironment;

  beforeAll(async () => {
    testEnv = await TestWorkflowEnvironment.createTimeSkipping();
  }, 60_000);

  afterAll(async () => {
    await testEnv?.teardown();
  });

  it('parses cron schedule expressions into durable interval milliseconds', () => {
    expect(parseCronIntervalMs('*/5 * * * *')).toBe(5 * 60 * 1000);
    expect(parseCronIntervalMs('*/15 * * * *')).toBe(15 * 60 * 1000);
    expect(parseCronIntervalMs('0 * * * *')).toBe(60 * 60 * 1000);
    expect(parseCronIntervalMs('0 0 * * *')).toBe(24 * 60 * 60 * 1000);
  });

  it('handles telemetry signals, deduplication, pause/resume, approval gate, and cancellation', async () => {
    const transitions: string[] = [];
    let investigationCalls = 0;

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-loop-queue',
      workflowsPath: path.resolve(__dirname, '../src/workflows/improvementLoop.workflow.ts'),
      activities: {
        ...makePhaseIActivityStubs(),
        async recordLoopWorkflowBindingActivity() {},
        async transitionLoopStateActivity(input: { toStatus: string }) {
          transitions.push(input.toStatus);
          return {
            status: input.toStatus,
            executionId: input.toStatus === 'ISSUE_DETECTED' ? 'exec-1' : null,
          };
        },
        async evaluateTelemetryThresholdActivity() {
          return { breached: false, reason: 'ok' };
        },
        async runLangGraphInvestigationActivity() {
          investigationCalls += 1;
          return {
            sessionId: 'sess-1',
            findingsCount: 1,
            summary: 'Slow query detected in /api/checkout',
            actionable: true,
          };
        },
        async generateSuggestionsActivity() {
          return {
            suggestionsCount: 1,
            topSuggestionId: 'sugg-1',
            topPriorityScore: 88.5,
          };
        },
        async exploreSolutionsActivity() {
          return {
            proposalsCount: 2,
            recommendedSolutionId: 'sol-rec-1',
            version: 1,
          };
        },
        async executeCodingTaskActivity() {
          return {
            taskId: 'task-1',
            status: 'AWAITING_APPROVAL' as const,
            branchName: 'powerai/task-1',
            sandboxId: 'sbx-1',
            resultingCommitSha: 'sha-123',
            alreadyExecuted: false,
          };
        },
        async evaluateReflectionOutcomeActivity() {
          return {
            achieved: true,
            outcome: 'SUCCESSFUL' as const,
            summary: 'p95 improved from 950ms to 210ms',
          };
        },
        async captureMetricBaselineActivity() {
          return { baselineId: 'base-1', status: 'CAPTURED', metricName: 'api_latency' };
        },
        async collectMetricObservationsActivity() {
          return { collectedCount: 3, status: 'COMPLETED' };
        },
        async compareMetricsAndDetectRegressionsActivity() {
          return { comparisonsCount: 1, regressionsCount: 0, summaryStatus: 'IMPROVED' };
        },
        async generateReflectionReportActivity() {
          return {
            reportId: 'rep-1',
            achieved: true,
            overallOutcome: 'SUCCESSFUL_IMPROVEMENT',
            summary: 'p95 improved from 950ms to 210ms',
          };
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(improvementLoopWorkflow, {
        workflowId: 'wf-loop-test-1',
        taskQueue: 'test-loop-queue',
        args: [
          {
            loopId: 'loop-1',
            goalId: 'goal-1',
            projectId: 'proj-1',
            organizationId: 'org-1',
            scheduleCron: '*/15 * * * *',
            monitoringIntervalMs: 60_000,
            requiresApproval: true,
          },
        ],
      });

      // Pause & resume test
      await handle.signal(pauseLoopSignal, { reason: 'maintenance' });
      await testEnv.sleep(200);
      let state = await handle.query(getLoopWorkflowStateQuery);
      expect(state.paused).toBe(true);

      await handle.signal(resumeLoopSignal, { reason: 'done' });
      await handle.signal(configurationUpdatedSignal, { scheduleCron: '*/5 * * * *' });

      // Send duplicate telemetry events with same eventId; only 1 should trigger investigation
      const anomaly = {
        eventId: 'evt-anom-001',
        metricName: 'api_latency',
        endpointOrService: '/api/checkout',
        p95Ms: 950,
        isAnomalous: true,
        observedAt: new Date().toISOString(),
      };
      await handle.signal(telemetryReceivedSignal, anomaly);
      await handle.signal(telemetryReceivedSignal, anomaly);

      // Advance until workflow reaches SOLUTION_PENDING and awaits human solution selection
      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        state = await handle.query(getLoopWorkflowStateQuery);
        if (state.currentStatus === 'SOLUTION_PENDING') break;
      }
      expect(state.currentStatus).toBe('SOLUTION_PENDING');

      await handle.signal(solutionSelectedSignal, {
        solutionId: 'sol-rec-1',
        suggestionId: 'sugg-1',
        decidedById: 'user-1',
      });

      // Advance until workflow reaches AWAITING_APPROVAL
      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        state = await handle.query(getLoopWorkflowStateQuery);
        if (state.currentStatus === 'AWAITING_APPROVAL') break;
      }
      expect(state.currentStatus).toBe('AWAITING_APPROVAL');
      expect(investigationCalls).toBe(1);

      // Grant human approval then report deployment
      await handle.signal(approvalGrantedSignal, { decidedById: 'user-1', note: 'LGTM' });
      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(300);
        if (transitions.includes('DEPLOYMENT_PENDING')) break;
      }
      await handle.signal(deploymentUpdatedSignal, { status: 'DEPLOYED', environment: 'production' });
      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        state = await handle.query(getLoopWorkflowStateQuery);
        if (transitions.includes('SUCCESSFUL') && state.currentStatus === 'MONITORING') break;
      }

      expect(transitions).toContain('ISSUE_DETECTED');
      expect(transitions).toContain('INVESTIGATING');
      expect(transitions).toContain('AWAITING_APPROVAL');
      expect(transitions).toContain('PR_OPEN');
      expect(transitions).toContain('DEPLOYMENT_PENDING');
      expect(transitions).toContain('DEPLOYMENT_TRACKING');
      expect(transitions).toContain('REFLECTING');
      expect(transitions).toContain('REFLECTION_COMPLETED');
      expect(transitions).toContain('SUCCESSFUL');
      expect(state.currentStatus).toBe('MONITORING');

      await handle.signal(cancelLoopSignal, { reason: 'test complete' });
      await handle.result();
    });
  }, 60_000);

  it('retries failed AI Engine investigation up to limit and records FAILED state without fabricating output', async () => {
    const transitions: string[] = [];
    let attempts = 0;

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-loop-retry-queue',
      workflowsPath: path.resolve(__dirname, '../src/workflows/improvementLoop.workflow.ts'),
      activities: {
        ...makePhaseIActivityStubs(),
        async recordLoopWorkflowBindingActivity() {},
        async transitionLoopStateActivity(input: { toStatus: string }) {
          transitions.push(input.toStatus);
          return { status: input.toStatus, executionId: 'exec-retry' };
        },
        async evaluateTelemetryThresholdActivity() {
          return { breached: true, reason: 'p95 > 300ms' };
        },
        async runLangGraphInvestigationActivity() {
          attempts += 1;
          throw new Error('AI Engine connection refused');
        },
        async generateSuggestionsActivity() {
          return { suggestionsCount: 0, topSuggestionId: null, topPriorityScore: null };
        },
        async exploreSolutionsActivity() {
          return { proposalsCount: 0, recommendedSolutionId: null, version: 1 };
        },
        async executeCodingTaskActivity() {
          return {
            taskId: '',
            status: 'FAILED' as const,
            branchName: null,
            sandboxId: null,
            resultingCommitSha: null,
            alreadyExecuted: false,
          };
        },
        async evaluateReflectionOutcomeActivity() {
          return { achieved: false, outcome: 'UNSUCCESSFUL' as const, summary: 'n/a' };
        },
        async captureMetricBaselineActivity() {
          return { baselineId: null, status: 'BASELINE_UNAVAILABLE', metricName: 'api_latency' };
        },
        async collectMetricObservationsActivity() {
          return { collectedCount: 0, status: 'COMPLETED' };
        },
        async compareMetricsAndDetectRegressionsActivity() {
          return { comparisonsCount: 0, regressionsCount: 0, summaryStatus: 'INCONCLUSIVE' };
        },
        async generateReflectionReportActivity() {
          return { reportId: 'rep-retry', achieved: false, overallOutcome: 'FAILED_IMPLEMENTATION', summary: 'n/a' };
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(improvementLoopWorkflow, {
        workflowId: 'wf-loop-retry-1',
        taskQueue: 'test-loop-retry-queue',
        args: [
          {
            loopId: 'loop-retry',
            goalId: 'goal-1',
            projectId: 'proj-1',
            organizationId: 'org-1',
            scheduleCron: '*/5 * * * *',
            monitoringIntervalMs: 1_000,
          },
        ],
      });

      for (let i = 0; i < 30; i++) {
        await testEnv.sleep(2_000);
        if (transitions.includes('FAILED')) break;
      }

      expect(attempts).toBe(3); // Bounded retry maximumAttempts: 3
      expect(transitions).toContain('FAILED');
      expect(transitions).not.toContain('SOLUTION_PENDING');

      await handle.signal(cancelLoopSignal, { reason: 'done' });
      await handle.result();
    });
  }, 60_000);

  it('halts progression cleanly when user rejects explored solution proposals', async () => {
    const transitions: string[] = [];
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-loop-sol-reject-queue',
      workflowsPath: path.resolve(__dirname, '../src/workflows/improvementLoop.workflow.ts'),
      activities: {
        ...makePhaseIActivityStubs(),
        async recordLoopWorkflowBindingActivity() {},
        async transitionLoopStateActivity(input: { toStatus: string }) {
          transitions.push(input.toStatus);
          return { status: input.toStatus, executionId: 'exec-rej' };
        },
        async evaluateTelemetryThresholdActivity() {
          return { breached: true, reason: 'p95 > 300ms' };
        },
        async runLangGraphInvestigationActivity() {
          return {
            sessionId: 'sess-rej',
            findingsCount: 1,
            summary: 'Query issue detected',
            actionable: true,
          };
        },
        async generateSuggestionsActivity() {
          return { suggestionsCount: 1, topSuggestionId: 'sugg-rej', topPriorityScore: 70 };
        },
        async exploreSolutionsActivity() {
          return { proposalsCount: 2, recommendedSolutionId: 'sol-1', version: 1 };
        },
        async executeCodingTaskActivity() {
          return {
            taskId: 'task-unused',
            status: 'AWAITING_APPROVAL' as const,
            branchName: null,
            sandboxId: null,
            resultingCommitSha: null,
            alreadyExecuted: false,
          };
        },
        async evaluateReflectionOutcomeActivity() {
          return { achieved: false, outcome: 'UNSUCCESSFUL' as const, summary: 'rejected' };
        },
        async captureMetricBaselineActivity() {
          return { baselineId: null, status: 'BASELINE_UNAVAILABLE', metricName: 'api_latency' };
        },
        async collectMetricObservationsActivity() {
          return { collectedCount: 0, status: 'COMPLETED' };
        },
        async compareMetricsAndDetectRegressionsActivity() {
          return { comparisonsCount: 0, regressionsCount: 0, summaryStatus: 'INCONCLUSIVE' };
        },
        async generateReflectionReportActivity() {
          return { reportId: 'rep-rej', achieved: false, overallOutcome: 'INSUFFICIENT_EVIDENCE', summary: 'rejected' };
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(improvementLoopWorkflow, {
        workflowId: 'wf-loop-sol-reject-1',
        taskQueue: 'test-loop-sol-reject-queue',
        args: [
          {
            loopId: 'loop-sol-reject',
            goalId: 'goal-1',
            projectId: 'proj-1',
            organizationId: 'org-1',
            scheduleCron: '*/5 * * * *',
            monitoringIntervalMs: 1_000,
            requiresApproval: true,
          },
        ],
      });

      let state = await handle.query(getLoopWorkflowStateQuery);
      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(1_000);
        state = await handle.query(getLoopWorkflowStateQuery);
        if (state.currentStatus === 'SOLUTION_PENDING') break;
      }
      expect(state.currentStatus).toBe('SOLUTION_PENDING');

      await handle.signal(solutionRejectedSignal, {
        solutionId: 'sol-1',
        suggestionId: 'sugg-rej',
        decidedById: 'user-1',
        note: 'Need broader architectural review',
      });

      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        state = await handle.query(getLoopWorkflowStateQuery);
        if (state.currentStatus === 'MONITORING' && state.iterationCount >= 1) break;
      }

      expect(transitions).toContain('SOLUTION_PENDING');
      expect(transitions).not.toContain('BUILDING');
      expect(transitions).not.toContain('AWAITING_APPROVAL');
      expect(state.currentStatus).toBe('MONITORING');

      await handle.signal(cancelLoopSignal, { reason: 'done' });
      await handle.result();
    });
  }, 60_000);

  it('halts in FAILED state without opening approval when executeCodingTaskActivity returns FAILED', async () => {
    const transitions: string[] = [];
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-loop-coding-fail-queue',
      workflowsPath: path.resolve(__dirname, '../src/workflows/improvementLoop.workflow.ts'),
      activities: {
        ...makePhaseIActivityStubs(),
        async recordLoopWorkflowBindingActivity() {},
        async transitionLoopStateActivity(input: { toStatus: string }) {
          transitions.push(input.toStatus);
          return { status: input.toStatus, executionId: 'exec-cfail' };
        },
        async evaluateTelemetryThresholdActivity() {
          return { breached: true, reason: 'p95 > 300ms' };
        },
        async runLangGraphInvestigationActivity() {
          return {
            sessionId: 'sess-cfail',
            findingsCount: 1,
            summary: 'Query defect detected',
            actionable: true,
          };
        },
        async generateSuggestionsActivity() {
          return { suggestionsCount: 1, topSuggestionId: 'sugg-cfail', topPriorityScore: 80 };
        },
        async exploreSolutionsActivity() {
          return { proposalsCount: 2, recommendedSolutionId: 'sol-cfail', version: 1 };
        },
        async executeCodingTaskActivity() {
          return {
            taskId: 'task-cfail',
            status: 'FAILED' as const,
            branchName: 'powerai/task-cfail',
            sandboxId: 'sbx-cfail',
            resultingCommitSha: null,
            alreadyExecuted: false,
          };
        },
        async evaluateReflectionOutcomeActivity() {
          return { achieved: false, outcome: 'UNSUCCESSFUL' as const, summary: 'n/a' };
        },
        async captureMetricBaselineActivity() {
          return { baselineId: null, status: 'BASELINE_UNAVAILABLE', metricName: 'api_latency' };
        },
        async collectMetricObservationsActivity() {
          return { collectedCount: 0, status: 'COMPLETED' };
        },
        async compareMetricsAndDetectRegressionsActivity() {
          return { comparisonsCount: 0, regressionsCount: 0, summaryStatus: 'INCONCLUSIVE' };
        },
        async generateReflectionReportActivity() {
          return { reportId: 'rep-retry', achieved: false, overallOutcome: 'FAILED_IMPLEMENTATION', summary: 'n/a' };
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(improvementLoopWorkflow, {
        workflowId: 'wf-loop-coding-fail-1',
        taskQueue: 'test-loop-coding-fail-queue',
        args: [
          {
            loopId: 'loop-coding-fail',
            goalId: 'goal-1',
            projectId: 'proj-1',
            organizationId: 'org-1',
            scheduleCron: '*/5 * * * *',
            monitoringIntervalMs: 1_000,
            requiresApproval: true,
          },
        ],
      });

      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(1_000);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (st.currentStatus === 'SOLUTION_PENDING') break;
      }

      await handle.signal(solutionSelectedSignal, {
        solutionId: 'sol-cfail',
        suggestionId: 'sugg-cfail',
        decidedById: 'user-1',
      });

      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        if (transitions.includes('FAILED')) break;
      }

      expect(transitions).toContain('BUILDING');
      expect(transitions).toContain('TESTING');
      expect(transitions).toContain('FAILED');
      expect(transitions).not.toContain('AWAITING_APPROVAL');
      expect(transitions).not.toContain('PR_OPEN');

      await handle.signal(cancelLoopSignal, { reason: 'done' });
      await handle.result();
    });
  }, 60_000);

  it('continues gracefully after deployment timeout when post-deploy telemetry is unavailable', async () => {
    const transitions: string[] = [];
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-loop-dep-timeout-queue',
      workflowsPath: path.resolve(__dirname, '../src/workflows/improvementLoop.workflow.ts'),
      activities: {
        ...makePhaseIActivityStubs(),
        async recordLoopWorkflowBindingActivity() {},
        async transitionLoopStateActivity(input: { toStatus: string }) {
          transitions.push(input.toStatus);
          return { status: input.toStatus, executionId: 'exec-to' };
        },
        async evaluateTelemetryThresholdActivity() {
          return { breached: true, reason: 'p95 > 300ms' };
        },
        async runLangGraphInvestigationActivity() {
          return { sessionId: 'sess-to', findingsCount: 1, summary: 'Slow query', actionable: true };
        },
        async generateSuggestionsActivity() {
          return { suggestionsCount: 1, topSuggestionId: 'sugg-to', topPriorityScore: 75 };
        },
        async exploreSolutionsActivity() {
          return { proposalsCount: 1, recommendedSolutionId: 'sol-to', version: 1 };
        },
        async executeCodingTaskActivity() {
          return {
            taskId: 'task-to',
            status: 'AWAITING_APPROVAL' as const,
            branchName: 'powerai/task-to',
            sandboxId: 'sbx-to',
            resultingCommitSha: 'sha-to',
            alreadyExecuted: false,
          };
        },
        async captureMetricBaselineActivity() {
          return { baselineId: 'base-to', status: 'BASELINE_UNAVAILABLE', metricName: 'api_latency' };
        },
        async collectMetricObservationsActivity() {
          return { collectedCount: 0, status: 'COMPLETED' };
        },
        async compareMetricsAndDetectRegressionsActivity() {
          return { comparisonsCount: 0, regressionsCount: 0, summaryStatus: 'BASELINE_UNAVAILABLE' };
        },
        async generateReflectionReportActivity() {
          return {
            reportId: 'rep-to',
            achieved: false,
            overallOutcome: 'AWAITING_DEPLOYMENT',
            summary: 'Awaiting deployment confirmation after timeout',
          };
        },
        async evaluateReflectionOutcomeActivity() {
          return { achieved: false, outcome: 'PARTIALLY_SUCCESSFUL' as const, summary: 'pending' };
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(improvementLoopWorkflow, {
        workflowId: 'wf-loop-dep-timeout-1',
        taskQueue: 'test-loop-dep-timeout-queue',
        args: [
          {
            loopId: 'loop-dep-timeout',
            goalId: 'goal-1',
            projectId: 'proj-1',
            organizationId: 'org-1',
            scheduleCron: '*/5 * * * *',
            monitoringIntervalMs: 1_000,
            requiresApproval: true,
          },
        ],
      });

      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(1_000);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (st.currentStatus === 'SOLUTION_PENDING') break;
      }

      await handle.signal(solutionSelectedSignal, {
        solutionId: 'sol-to',
        suggestionId: 'sugg-to',
        decidedById: 'user-1',
      });

      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (st.currentStatus === 'AWAITING_APPROVAL') break;
      }

      await handle.signal(approvalGrantedSignal, { decidedById: 'user-1', note: 'Approved' });

      // Do NOT send deploymentUpdatedSignal -> wait for bounded timeout -> REFLECTION_COMPLETED -> MONITORING
      for (let i = 0; i < 30; i++) {
        await testEnv.sleep(1_000);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (transitions.includes('REFLECTION_COMPLETED') && st.currentStatus === 'MONITORING') break;
      }

      expect(transitions).toContain('DEPLOYMENT_PENDING');
      expect(transitions).not.toContain('DEPLOYMENT_TRACKING');
      expect(transitions).toContain('REFLECTION_COMPLETED');
      expect(transitions).not.toContain('SUCCESSFUL');

      await handle.signal(cancelLoopSignal, { reason: 'done' });
      await handle.result();
    });
  }, 60_000);

  it('handles integration event signals with dedupe, enforces budget limits, and cancels execution safely', async () => {
    const transitions: string[] = [];
    let obsCalls = 0;
    let cancelCalled = 0;
    let invCalls = 0;
    let allowBudget = true;

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-loop-phasei-queue',
      workflowsPath: path.resolve(__dirname, '../src/workflows/improvementLoop.workflow.ts'),
      activities: {
        async recordLoopWorkflowBindingActivity() {},
        async checkLoopBudgetActivity() {
          return allowBudget ? { allowed: true } : { allowed: false, code: 'MAX_EXECUTIONS_PER_DAY', reason: 'Daily limit reached' };
        },
        async recordStageCheckpointActivity() {},
        async runObservationCycleActivity() {
          obsCalls += 1;
          return { newEvidenceCount: 0, actionable: false, summary: 'ok', eventRefs: [] };
        },
        async cancelLoopExecutionActivity() {
          cancelCalled += 1;
        },
        async transitionLoopStateActivity(input: { toStatus: string }) {
          transitions.push(input.toStatus);
          return { status: input.toStatus, executionId: 'exec-phasei-1' };
        },
        async evaluateTelemetryThresholdActivity() {
          return { breached: false, reason: 'ok' };
        },
        async runLangGraphInvestigationActivity() {
          invCalls += 1;
          return { sessionId: 'sess-pi', findingsCount: 1, summary: 'Sentry issue found', actionable: true };
        },
        async generateSuggestionsActivity() {
          return { suggestionsCount: 1, topSuggestionId: 'sugg-pi', topPriorityScore: 85 };
        },
        async exploreSolutionsActivity() {
          return { proposalsCount: 1, recommendedSolutionId: 'sol-pi', version: 1 };
        },
        async executeCodingTaskActivity() {
          return { taskId: 't-pi', status: 'AWAITING_APPROVAL' as const, branchName: null, sandboxId: null, resultingCommitSha: null, alreadyExecuted: false };
        },
        async captureMetricBaselineActivity() {
          return { baselineId: 'b-pi', status: 'CAPTURED', metricName: 'error_rate' };
        },
        async collectMetricObservationsActivity() {
          return { collectedCount: 0, status: 'COMPLETED' };
        },
        async compareMetricsAndDetectRegressionsActivity() {
          return { comparisonsCount: 0, regressionsCount: 0, summaryStatus: 'INCONCLUSIVE' };
        },
        async generateReflectionReportActivity() {
          return { reportId: 'r-pi', achieved: false, overallOutcome: 'AWAITING_DEPLOYMENT', summary: 'ok' };
        },
        async evaluateReflectionOutcomeActivity() {
          return { achieved: false, outcome: 'PARTIALLY_SUCCESSFUL' as const, summary: 'ok' };
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(improvementLoopWorkflow, {
        workflowId: 'wf-loop-phasei-1',
        taskQueue: 'test-loop-phasei-queue',
        args: [
          {
            loopId: 'loop-phasei',
            goalId: 'goal-pi',
            projectId: 'proj-pi',
            organizationId: 'org-pi',
            scheduleCron: '*/15 * * * *',
            scheduleEnabled: true,
            monitoringIntervalMs: 1_000,
            requiresApproval: true,
          },
        ],
      });

      // Scheduled observation runs on timer when actionable=false
      await testEnv.sleep(1_200);
      expect(obsCalls).toBeGreaterThanOrEqual(1);

      // Duplicate integration event signals are deduplicated cleanly
      await handle.signal(integrationEventReceivedSignal, {
        eventId: 'evt-int-dedupe-1',
        provider: 'SENTRY',
        eventType: 'issue.created',
        severity: 'HIGH',
        actionable: true,
      });
      await handle.signal(integrationEventReceivedSignal, {
        eventId: 'evt-int-dedupe-1',
        provider: 'SENTRY',
        eventType: 'issue.created',
        severity: 'HIGH',
        actionable: true,
      });

      for (let i = 0; i < 20; i++) {
        await testEnv.sleep(500);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (st.currentStatus === 'SOLUTION_PENDING') break;
      }
      expect(invCalls).toBe(1);

      // Cancel in-flight execution without cancelling the persistent workflow
      await handle.signal(cancelExecutionSignal, { executionId: 'exec-phasei-1', reason: 'Operator cancel run' });
      for (let i = 0; i < 15; i++) {
        await testEnv.sleep(300);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (st.currentStatus === 'MONITORING' && cancelCalled >= 1) break;
      }
      expect(cancelCalled).toBe(1);

      // Budget exhaustion blocks new execution safely until cleared
      allowBudget = false;
      await handle.signal(integrationEventReceivedSignal, {
        eventId: 'evt-int-budget-2',
        provider: 'SENTRY',
        eventType: 'issue.regressed',
        severity: 'CRITICAL',
        actionable: true,
      });
      for (let i = 0; i < 15; i++) {
        await testEnv.sleep(300);
        const st = await handle.query(getLoopWorkflowStateQuery);
        if (st.budgetBlockedReason) break;
      }
      const blockedState = await handle.query(getLoopWorkflowStateQuery);
      expect(blockedState.budgetBlockedReason).toContain('Daily limit reached');

      // Configuration update clears budget block & disables recurring schedule cleanly
      allowBudget = true;
      await handle.signal(configurationUpdatedSignal, { scheduleEnabled: false });
      await testEnv.sleep(200);
      const afterCfg = await handle.query(getLoopWorkflowStateQuery);
      expect(afterCfg.scheduleEnabled).toBe(false);
      expect(afterCfg.budgetBlockedReason).toBeNull();

      await handle.signal(cancelLoopSignal, { reason: 'done' });
      await handle.result();
    });
  }, 60_000);
});
