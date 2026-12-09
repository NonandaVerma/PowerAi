import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';
import { assertValidLoopTransition, canTransitionLoop } from '../src/modules/loops/loopStateMachine.js';

describe('Improvement Loop State Machine & Lifecycle API', () => {
  it('enforces valid finite-state transitions for persistent loops', () => {
    expect(canTransitionLoop('DRAFT', 'ACTIVE')).toBe(true);
    expect(canTransitionLoop('MONITORING', 'ISSUE_DETECTED')).toBe(true);
    expect(canTransitionLoop('REFLECTING', 'SUCCESSFUL')).toBe(true);
    expect(canTransitionLoop('SUCCESSFUL', 'MONITORING')).toBe(true);
    expect(canTransitionLoop('DRAFT', 'PR_OPEN')).toBe(false);
    expect(() => assertValidLoopTransition('DRAFT', 'PR_OPEN')).toThrow();
  });

  it('creates improvement goals, loops, transitions, baselines, and enforces tenant isolation', async () => {
    const prisma = createInMemoryPrisma();
    const eventBus = createEventBus();
    const app = createApp({
      prisma,
      eventBus,
      aiClient: { async health() { return { status: 'ok' }; } },
    });

    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'loop-owner@powerai.dev',
      password: 'Password123!',
      fullName: 'Loop Owner',
      organizationName: 'Loop Org',
    });
    const tokenA = regA.body.data.accessToken;
    const orgA = regA.body.data.organization.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'other@powerai.dev',
      password: 'Password123!',
      fullName: 'Other User',
      organizationName: 'Other Org',
    });
    const tokenB = regB.body.data.accessToken;

    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ name: 'Checkout API' });
    const projectId = projRes.body.data.id;

    // Create Improvement Goal
    const goalRes = await request(app)
      .post(`/api/v1/projects/${projectId}/goals`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Keep Checkout API p95 under 300ms',
        category: 'LATENCY',
        objective: 'Maintain p95 API latency <= 300ms on /api/checkout',
        successMetrics: [{ metric: 'p95_ms', operator: '<=', target: 300 }],
        baselineValues: { p95_ms: 480 },
        targetValues: { p95_ms: 300 },
      });
    expect(goalRes.status).toBe(201);
    const goalId = goalRes.body.data.id;

    // Create Improvement Loop (DRAFT)
    const loopRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        goalId,
        name: 'Checkout Latency Guard Loop',
        scheduleCron: '*/5 * * * *',
      });
    expect(loopRes.status).toBe(201);
    const loopId = loopRes.body.data.id;
    expect(loopRes.body.data.status).toBe('DRAFT');

    // Invalid direct jump DRAFT -> PR_OPEN should fail 400
    const badTrans = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/transition`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ toStatus: 'PR_OPEN' });
    expect(badTrans.status).toBe(400);

    // Activate DRAFT -> ACTIVE -> MONITORING
    const act1 = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/activate`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(act1.status).toBe(200);
    expect(act1.body.data.loop.status).toBe('ACTIVE');

    const act2 = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/activate`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(act2.body.data.loop.status).toBe('MONITORING');

    // Trigger ISSUE_DETECTED -> creates LoopExecution & LoopEvent
    const issueTrans = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/transition`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        toStatus: 'ISSUE_DETECTED',
        triggerSource: 'TELEMETRY_ANOMALY',
        summary: 'p95 latency rose to 950ms on /api/checkout',
        payload: { p95Ms: 950 },
      });
    expect(issueTrans.status).toBe(200);
    expect(issueTrans.body.data.execution).toBeTruthy();

    // Capture MetricBaseline
    const baseRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loopId}/baselines`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        metricName: 'api_p95_latency',
        endpointOrService: '/api/checkout',
        baselineValue: 480,
        unit: 'ms',
        sampleSize: 1200,
      });
    expect(baseRes.status).toBe(201);

    // Inspect Loop Detail timeline
    const detail = await request(app)
      .get(`/api/v1/projects/${projectId}/loops/${loopId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.executions).toHaveLength(1);
    expect(detail.body.data.events.length).toBeGreaterThanOrEqual(4);
    expect(detail.body.data.baselines).toHaveLength(1);

    // Tenant isolation check
    const crossTenant = await request(app)
      .get(`/api/v1/projects/${projectId}/loops`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossTenant.status).toBe(403);
  });
});
