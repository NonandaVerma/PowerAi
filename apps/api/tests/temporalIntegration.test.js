import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

describe('API Temporal Integration & Telemetry Triggers', () => {
  it('starts/pauses/resumes/cancels workflows idempotently, updates schedules, and deduplicates telemetry triggers', async () => {
    const prisma = createInMemoryPrisma();
    prisma.workflowExecution = {
      items: [],
      async findFirst({ where } = {}) {
        return this.items.find((r) => r.temporalWorkflowId === where?.temporalWorkflowId) || null;
      },
      async findMany({ where } = {}) {
        return this.items.filter((r) => r.temporalWorkflowId === where?.temporalWorkflowId);
      },
      async create({ data }) {
        const rec = { id: `wf-${this.items.length + 1}`, createdAt: new Date(), ...data };
        this.items.push(rec);
        return rec;
      },
      async updateMany({ where, data }) {
        for (const item of this.items) {
          if (item.temporalWorkflowId === where.temporalWorkflowId) Object.assign(item, data);
        }
        return { count: 1 };
      },
    };

    const startedIds = new Set();
    const signaledTelemetry = [];
    const temporalClient = {
      health: vi.fn(async () => ({ status: 'connected' })),
      startImprovementLoopWorkflow: vi.fn(async (loop) => {
        const alreadyRunning = startedIds.has(loop.id);
        startedIds.add(loop.id);
        return { workflowId: `improvement-loop-${loop.id}`, runId: 'run-123', alreadyRunning };
      }),
      pauseLoopWorkflow: vi.fn(async () => ({ paused: true })),
      resumeLoopWorkflow: vi.fn(async () => ({ resumed: true })),
      cancelLoopWorkflow: vi.fn(async () => ({ cancelled: true })),
      updateLoopSchedule: vi.fn(async (loopId, scheduleCron) => ({
        scheduleId: `schedule-loop-${loopId}`,
        scheduleCron,
      })),
      getLoopWorkflowStatus: vi.fn(async (loopId) => ({
        exists: true,
        workflowId: `improvement-loop-${loopId}`,
        temporalStatus: 'RUNNING',
      })),
      signalApprovalDecision: vi.fn(async () => ({ signaled: true })),
      signalTelemetry: vi.fn(async (loopId, payload) => {
        signaledTelemetry.push({ loopId, payload });
        return { signaled: true };
      }),
    };

    const app = createApp({
      prisma,
      eventBus: createEventBus(),
      aiClient: { async health() { return { status: 'ok' }; } },
      temporalClient,
    });

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'temporal@powerai.dev',
      password: 'Password123!',
      fullName: 'Temporal Admin',
      organizationName: 'Temporal Org',
    });
    const token = reg.body.data.accessToken;

    const regOther = await request(app).post('/api/v1/auth/register').send({
      email: 'intruder@powerai.dev',
      password: 'Password123!',
      fullName: 'Other User',
      organizationName: 'Other Org',
    });
    const otherToken = regOther.body.data.accessToken;

    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Payment Service' });
    const projectId = projRes.body.data.id;

    const goalRes = await request(app)
      .post(`/api/v1/projects/${projectId}/goals`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Latency SLA',
        objective: 'Keep p95 < 300ms',
        successMetrics: [{ metric: 'p95_ms', target: 300 }],
        targetValues: { p95_ms: 300 },
      });

    const loopRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        goalId: goalRes.body.data.id,
        name: 'Payment SLA Loop',
        monitoringConfig: { metricName: 'api_latency' },
      });
    const loopId = loopRes.body.data.id;

    // Activate twice -> idempotent workflow start
    const act1 = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/activate`)
      .set('Authorization', `Bearer ${token}`);
    expect(act1.status).toBe(200);
    expect(act1.body.data.workflowBinding.alreadyRunning).toBe(false);

    const act2 = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/activate`)
      .set('Authorization', `Bearer ${token}`);
    expect(act2.status).toBe(200);
    expect(act2.body.data.workflowBinding.alreadyRunning).toBe(true);

    // Query workflow status & enforce tenant isolation
    const wfStatus = await request(app)
      .get(`/api/v1/projects/${projectId}/loops/${loopId}/workflow`)
      .set('Authorization', `Bearer ${token}`);
    expect(wfStatus.status).toBe(200);
    expect(wfStatus.body.data.live.temporalStatus).toBe('RUNNING');

    const crossTenant = await request(app)
      .get(`/api/v1/projects/${projectId}/loops/${loopId}/workflow`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(crossTenant.status).toBe(403);

    // Update schedule
    const schedRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/loops/${loopId}/schedule`)
      .set('Authorization', `Bearer ${token}`)
      .send({ scheduleCron: '*/5 * * * *' });
    expect(schedRes.status).toBe(200);
    expect(temporalClient.updateLoopSchedule).toHaveBeenCalledWith(loopId, '*/5 * * * *', undefined);

    // Telemetry ingestion + deduplication
    const srcRes = await request(app)
      .post(`/api/v1/projects/${projectId}/observability/sources`)
      .set('Authorization', `Bearer ${token}`)
      .send({ sourceType: 'OPENTELEMETRY', anomalyThresholds: { p95Ms: 400 } });
    const slug = srcRes.body.data.endpointSlug;

    const tel1 = await request(app).post(`/api/v1/telemetry/ingest/${slug}`).send({
      eventId: 'otel-span-999',
      metricName: 'api_latency',
      endpointOrService: '/api/pay',
      p95Ms: 920,
    });
    expect(tel1.status).toBe(201);
    expect(tel1.body.data.triggeredLoops).toBe(1);

    const telDup = await request(app).post(`/api/v1/telemetry/ingest/${slug}`).send({
      eventId: 'otel-span-999',
      metricName: 'api_latency',
      endpointOrService: '/api/pay',
      p95Ms: 920,
    });
    expect(telDup.status).toBe(200);
    expect(telDup.body.data.deduplicated).toBe(true);

    // Allow setImmediate async signal dispatch to run
    await new Promise((r) => setTimeout(r, 25));
    expect(signaledTelemetry).toHaveLength(1);

    // Pause, Resume, Cancel
    const pauseRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/pause`)
      .set('Authorization', `Bearer ${token}`);
    expect(pauseRes.status).toBe(200);
    expect(temporalClient.pauseLoopWorkflow).toHaveBeenCalled();

    const resumeRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/resume`)
      .set('Authorization', `Bearer ${token}`);
    expect(resumeRes.status).toBe(200);
    expect(temporalClient.resumeLoopWorkflow).toHaveBeenCalled();

    const cancelRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/cancel`)
      .set('Authorization', `Bearer ${token}`);
    expect(cancelRes.status).toBe(200);
    expect(temporalClient.cancelLoopWorkflow).toHaveBeenCalled();
  });
});
