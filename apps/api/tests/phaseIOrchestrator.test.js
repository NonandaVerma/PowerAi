import { describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

describe('Phase I — Continuous Improvement Orchestrator', () => {
  it('supports goal progress, loop policies, budgets, execution checkpoints, coalescing, cancellation, archival & tenant isolation', async () => {
    const prisma = createInMemoryPrisma();
    const signaledEvents = [];
    const temporalClient = {
      async health() { return { status: 'connected' }; },
      async startImprovementLoopWorkflow(loop) {
        return { workflowId: `improvement-loop-${loop.id}`, runId: 'run-pi-1', alreadyRunning: false };
      },
      async signalManualRun(loopId, payload) {
        signaledEvents.push({ type: 'manual', loopId, payload });
      },
      async signalIntegrationEvent(loopId, payload) {
        signaledEvents.push({ type: 'integration', loopId, payload });
      },
      async signalCancelExecution(loopId, payload) {
        signaledEvents.push({ type: 'cancelExec', loopId, payload });
      },
      updateLoopSchedule: vi.fn(async (loopId, cron, reqApp, enabled) => ({
        scheduleId: `schedule-loop-${loopId}`,
        scheduleCron: cron,
        scheduleEnabled: enabled,
      })),
      async pauseLoopWorkflow() { return { paused: true }; },
      async resumeLoopWorkflow() { return { resumed: true }; },
      async cancelLoopWorkflow() { return { cancelled: true }; },
      async getLoopWorkflowStatus(loopId) {
        return { exists: true, workflowId: `improvement-loop-${loopId}`, temporalStatus: 'RUNNING', state: { currentStatus: 'MONITORING' } };
      },
    };

    const app = createApp({
      prisma,
      eventBus: createEventBus(),
      aiClient: { async health() { return { status: 'ok' }; } },
      temporalClient,
    });

    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'phasei-a@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice Orchestrator',
      organizationName: 'PhaseI Org A',
    });
    const tokenA = regA.body.data.accessToken;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'phasei-b@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob Other',
      organizationName: 'PhaseI Org B',
    });
    const tokenB = regB.body.data.accessToken;

    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Stitch Loop Storefront' });
    const projectId = projRes.body.data.id;

    // 1. Create Goal & verify insufficient data does NOT fabricate progress
    const goalRes = await request(app)
      .post(`/api/v1/projects/${projectId}/goals`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Reduce Checkout Latency',
        category: 'LATENCY',
        objective: 'Keep api_latency <= 300ms',
        metricName: 'api_latency',
        direction: 'LOWER_IS_BETTER',
        successMetrics: [{ metric: 'api_latency', target: 300 }],
        baselineValues: { api_latency: 800 },
        targetValues: { api_latency: 300 },
      });
    expect(goalRes.status).toBe(201);
    const goalId = goalRes.body.data.id;

    const emptyProgress = await request(app)
      .get(`/api/v1/projects/${projectId}/goals/${goalId}/progress`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(emptyProgress.status).toBe(200);
    expect(emptyProgress.body.data.progress.sufficientData).toBe(false);
    expect(emptyProgress.body.data.progress.currentValue).toBeNull();
    expect(emptyProgress.body.data.progress.progressPercent).toBeNull();

    // 2. Create Loop with cadence preset '30m' & daily budget = 2 executions
    const loopRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        goalId,
        name: 'Continuous Latency & Sentry Loop',
        scheduleCron: '30m',
        activateImmediately: true,
        monitoringConfig: { metricName: 'api_latency', enabledSources: ['SENTRY', 'PROMETHEUS'] },
        budgetConfig: { maxExecutionsPerDay: 2, maxConcurrentExecutions: 2, maxCodingTasksPerDay: 1 },
      });
    expect(loopRes.status).toBe(201);
    const loopId = loopRes.body.data.id;
    expect(loopRes.body.data.scheduleCron).toBe('*/30 * * * *');
    expect(loopRes.body.data.scheduleEnabled).toBe(true);

    // Org-wide /loops overview lists active loop
    const orgLoops = await request(app)
      .get('/api/v1/loops')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(orgLoops.status).toBe(200);
    expect(orgLoops.body.data.loops).toHaveLength(1);
    expect(orgLoops.body.data.summary.active).toBe(1);

    // 3. Start Execution #1 -> check 11-stage timeline & NOT_STARTED stages
    const run1 = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/run`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Initial manual run' });
    expect(run1.status).toBe(201);
    const exec1Id = run1.body.data.execution.id;
    expect(run1.body.data.budgetUsage.executionsToday).toBe(1);

    const execDetail = await request(app)
      .get(`/api/v1/loops/executions/${exec1Id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(execDetail.status).toBe(200);
    expect(execDetail.body.data.stageCheckpoints.OBSERVATION.status).toBe('COMPLETED');
    expect(execDetail.body.data.stageCheckpoints.DETECTION.status).toBe('RUNNING');
    expect(execDetail.body.data.stageCheckpoints.CODING.status).toBe('NOT_STARTED');
    expect(execDetail.body.data.stageCheckpoints.REFLECTION.status).toBe('NOT_STARTED');

    // 4. Incoming Sentry webhook event coalesces into active execution exec1Id without launching duplicates
    const sentryInt = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'SENTRY', displayName: 'Sentry Feed', config: { fixtureMode: true } });
    const sentrySecret = 'sentry-phasei-secret-123';
    await request(app)
      .post(`/api/v1/integrations/${sentryInt.body.data.id}/webhooks/register`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ endpointUrl: 'http://localhost:4000/api/v1/webhooks/sentry', secret: sentrySecret });

    const sPayload = JSON.stringify({
      id: 'evt-pi-sentry-1',
      action: 'created',
      data: { issue: { id: 'ISS-401', title: 'Timeout in checkout query', culprit: 'checkout.js', level: 'error', count: 14 } },
    });
    const sSig = crypto.createHmac('sha256', sentrySecret).update(sPayload).digest('hex');
    const hookRes = await request(app)
      .post(`/api/v1/webhooks/sentry?integrationId=${sentryInt.body.data.id}&projectId=${projectId}`)
      .set('Content-Type', 'application/json')
      .set('sentry-hook-signature', sSig)
      .send(sPayload);
    expect(hookRes.status).toBe(202);

    const afterCoalesce = await request(app)
      .get(`/api/v1/loops/executions/${exec1Id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(afterCoalesce.body.data.coalescedEventIds).toHaveLength(1);

    // 5. Cancel current execution -> returns loop to MONITORING cleanly without archiving loop
    const cancelExec = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/executions/${exec1Id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Abort run 1' });
    expect(cancelExec.status).toBe(200);
    expect(cancelExec.body.data.cancelledAt).toBeTruthy();

    // 6. Retry execution -> creates execution #2 cleanly without overwriting execution #1
    const retryRes = await request(app)
      .post(`/api/v1/loops/executions/${exec1Id}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retryRes.status).toBe(201);
    expect(retryRes.body.data.retriedFromExecutionId).toBe(exec1Id);
    expect(retryRes.body.data.execution.id).not.toBe(exec1Id);

    // 7. Budget enforcement: 3rd execution blocked cleanly with 429 MAX_EXECUTIONS_PER_DAY
    const run3Blocked = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/run`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(run3Blocked.status).toBe(429);
    expect(run3Blocked.body.error.code).toBe('MAX_EXECUTIONS_PER_DAY');

    // Adjust budget limit cleanly & clear limit
    const updBudget = await request(app)
      .patch(`/api/v1/projects/${projectId}/loops/${loopId}/budget`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ maxExecutionsPerDay: 5, resetCooldown: true });
    expect(updBudget.status).toBe(200);
    expect(updBudget.body.data.budgetConfig.maxExecutionsPerDay).toBe(5);

    // 8. Disable future scheduled executions without archiving
    const stopSched = await request(app)
      .patch(`/api/v1/projects/${projectId}/loops/${loopId}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ scheduleCron: '1h', scheduleEnabled: false });
    expect(stopSched.status).toBe(200);
    expect(stopSched.body.data.loop.scheduleEnabled).toBe(false);
    expect(stopSched.body.data.loop.scheduleCron).toBe('0 * * * *');

    // 9. Archive loop (Admin+) -> terminal ARCHIVED state
    const archRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/archive`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(archRes.status).toBe(200);
    expect(archRes.body.data.status).toBe('ARCHIVED');

    // 10. Tenant Isolation checks (Org B -> 403 / 404)
    const crossExec = await request(app)
      .get(`/api/v1/loops/executions/${exec1Id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossExec.status).toBe(404);

    const crossBudget = await request(app)
      .get(`/api/v1/projects/${projectId}/loops/${loopId}/budget`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossBudget.status).toBe(403);
  });
});
