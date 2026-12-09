import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

describe('Suggestions Engine API (Phase D)', () => {
  it('generates traceable suggestions with certainty levels, goal/loop links, deduplication, and no auto-code changes', async () => {
    const prisma = createInMemoryPrisma();
    let aiCallCount = 0;
    let capturedPayload = null;

    const aiClient = {
      async health() { return { status: 'ok' }; },
      async generateSuggestions(payload) {
        aiCallCount += 1;
        capturedPayload = payload;
        const goalId = payload.active_goals?.[0]?.id || null;
        const loopId = payload.active_loops?.[0]?.id || null;
        return {
          suppressed_noise_count: 2,
          deduplicated_count: 1,
          evidence_sources_inspected: 4,
          suggestions: [
            {
              source_type: 'SECURITY_SCAN',
              dedupe_key: 'sec-config-1',
              goal_id: null,
              loop_id: null,
              problem_statement: 'Hardcoded secret in config.js:12',
              supporting_evidence: { primary: { file: 'config.js', line: 12 } },
              evidence_refs: [{ type: 'security_finding', id: 'sf-1', file: 'config.js', line: 12 }],
              affected_components: ['config.js'],
              severity: 'CRITICAL',
              certainty_level: 'CONFIRMED',
              confidence: 0.94,
              expected_impact: 'Eliminate credential leak risk',
              relevant_metric: 'security_vulnerabilities',
              priority_score: 98.5,
              recommended_action: 'Move secret to environment variable',
            },
            {
              source_type: 'APPLICATION_METRICS',
              dedupe_key: 'lat-checkout-1',
              goal_id: goalId,
              loop_id: loopId,
              problem_statement: 'p95 latency degraded to 950ms on /api/checkout',
              supporting_evidence: { primary: { p95Ms: 950 } },
              evidence_refs: [{ type: 'performance_metric', id: 'pm-1', p95Ms: 950 }],
              affected_components: ['/api/checkout'],
              severity: 'HIGH',
              certainty_level: 'CONFIRMED',
              confidence: 0.88,
              expected_impact: 'Bring /api/checkout toward target p95 <= 300ms',
              relevant_metric: 'api_latency',
              priority_score: 82.0,
              recommended_action: 'Optimize DB query and add cache',
            },
            {
              source_type: 'PRODUCT_FEEDBACK',
              dedupe_key: 'fb-checkout-1',
              goal_id: goalId,
              loop_id: null,
              problem_statement: 'User feedback cluster (4 reports) on checkout flow',
              supporting_evidence: { primary: { mentions: 4 } },
              evidence_refs: [{ type: 'feedback_cluster', mentions: 4 }],
              affected_components: ['checkout_ui'],
              severity: 'MEDIUM',
              certainty_level: 'HYPOTHESIS',
              confidence: 0.72,
              expected_impact: 'Address reported checkout friction',
              relevant_metric: 'user_satisfaction',
              priority_score: 58.0,
              recommended_action: 'Validate feedback reports against UI logs',
            },
          ],
        };
      },
    };

    const app = createApp({
      prisma,
      eventBus: createEventBus(),
      aiClient,
    });

    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'sugg-a@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice',
      organizationName: 'Org A',
    });
    const tokenA = regA.body.data.accessToken;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'sugg-b@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob',
      organizationName: 'Org B',
    });
    const tokenB = regB.body.data.accessToken;

    const proj = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Storefront' });
    const projectId = proj.body.data.id;

    const goalRes = await request(app)
      .post(`/api/v1/projects/${projectId}/goals`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Checkout Latency Goal',
        category: 'LATENCY',
        objective: 'Keep p95 <= 300ms',
        successMetrics: [{ metric: 'p95_ms', target: 300 }],
        targetValues: { p95_ms: 300 },
      });
    const goalId = goalRes.body.data.id;

    const loopRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        goalId,
        name: 'Checkout Loop',
        monitoringConfig: { metricName: 'api_latency' },
      });
    const loopId = loopRes.body.data.id;

    // 1. Generate suggestions first time
    const gen1 = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(gen1.status).toBe(201);
    expect(gen1.body.data.suggestions).toHaveLength(3);
    expect(gen1.body.data.evidenceSourcesInspected).toBe(4);
    expect(capturedPayload.active_goals).toHaveLength(1);
    expect(capturedPayload.active_loops).toHaveLength(1);

    // Ensure no EngineeringTask or PullRequest was auto-created by Suggestions Engine
    const tasksAfter = await request(app)
      .get(`/api/v1/projects/${projectId}/tasks`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(tasksAfter.body.data).toHaveLength(0);

    // 2. Re-run generation -> upsert deduplication keeps 3 rows total
    const gen2 = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(gen2.status).toBe(201);
    expect(aiCallCount).toBe(2);

    // Filter by certaintyLevel=HYPOTHESIS and by goalId
    const hypList = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions?certaintyLevel=HYPOTHESIS`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(hypList.status).toBe(200);
    expect(hypList.body.data).toHaveLength(1);
    expect(hypList.body.data[0].certaintyLevel).toBe('HYPOTHESIS');

    const goalList = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions?goalId=${goalId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(goalList.body.data).toHaveLength(2);

    const list = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(list.body.data).toHaveLength(3);
    expect(list.body.data[0].priorityScore).toBeGreaterThan(list.body.data[1].priorityScore);

    // 3. Accept top suggestion & dismiss second
    const topId = list.body.data[0].id;
    const secondId = list.body.data[1].id;

    const acceptRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/suggestions/${topId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'ACCEPTED' });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.status).toBe('ACCEPTED');

    const dismissRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/suggestions/${secondId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'DISMISSED' });
    expect(dismissRes.status).toBe(200);

    // 4. Re-running generation skips non-CRITICAL dismissed suggestion
    const gen3 = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(gen3.status).toBe(201);
    expect(gen3.body.data.suggestions).toHaveLength(2);
    expect(gen3.body.data.deduplicatedCount).toBeGreaterThanOrEqual(2);

    // 5. Cross-tenant isolation check
    const cross = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(cross.status).toBe(403);
  });
});
