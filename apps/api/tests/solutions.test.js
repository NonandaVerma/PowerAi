import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

describe('Solutions Exploration Engine API (Phase E)', () => {
  it('enforces ACCEPTED gate, versions proposals, compares, selects safely without auto-tasks, rejects, and isolates tenants', async () => {
    const prisma = createInMemoryPrisma();
    let aiExploreCalls = 0;
    const temporalSignals = [];

    const aiClient = {
      async health() { return { status: 'ok' }; },
      async exploreSolutions(payload) {
        aiExploreCalls += 1;
        return {
          suggestion_id: payload.suggestion.id,
          context_summary: { repo_present: true, verified_files: ['src/checkout.js'] },
          recommended_solution_id: 'sol-a',
          recommendation_rationale: 'Balanced performance and low regression risk.',
          uncertainty_notes: [],
          single_solution_reason: null,
          weights_used: { goal_alignment: 0.25, confidence: 0.25 },
          comparison_matrix: [
            { solution_id: 'sol-a', title: 'Solution A: Targeted Query Indexing', comparison_score: 86.5 },
            { solution_id: 'sol-b', title: 'Solution B: Redis Read-Through Cache', comparison_score: 79.2 },
          ],
          proposals: [
            {
              solution_id: 'sol-a',
              suggestion_id: payload.suggestion.id,
              category: 'DATABASE_OPTIMIZATION',
              title: 'Solution A: Targeted Query Indexing',
              approach: 'Add composite index and paginate orders query',
              technical_explanation: 'Eliminates sequential scan in src/checkout.js.',
              root_cause_addressed: 'Unindexed query scan',
              affected_components: ['checkout-service'],
              affected_files: ['src/checkout.js'],
              implementation_steps: ['Add Prisma index', 'Add limit/offset pagination'],
              dependencies: [],
              prerequisites: [],
              estimated_effort: 'LOW',
              technical_complexity: 'LOW',
              implementation_risk: 'LOW',
              regression_risk: 'LOW',
              maintainability_impact: 'POSITIVE',
              scalability_impact: 'POSITIVE',
              security_impact: 'NEUTRAL',
              expected_outcome: 'Reduces p95 database latency',
              assumptions: ['Read heavy query pattern'],
              limitations: ['Requires migration on orders table'],
              supporting_evidence_refs: [{ type: 'performance_metric', file: 'src/checkout.js' }],
              confidence_score: 0.91,
              validation_status: 'VERIFIED_APPROACH',
              validation_notes: ['Verified src/checkout.js exists'],
              comparison_score: 86.5,
              advantages: ['Zero new infra dependencies'],
              disadvantages: ['Schema migration needed'],
              trade_offs: 'Minimal operational footprint vs schema migration lock check',
              testing_strategy: 'Run EXPLAIN ANALYZE and checkout integration tests',
              expected_metric_delta: { api_latency: 'qualitative_improvement_band_high' },
            },
            {
              solution_id: 'sol-b',
              suggestion_id: payload.suggestion.id,
              category: 'PERFORMANCE_OPTIMIZATION',
              title: 'Solution B: Redis Read-Through Cache',
              approach: 'Cache frequent checkout reads in Redis',
              technical_explanation: 'Caches immutable catalog lookups in Redis.',
              root_cause_addressed: 'Repeated database round-trips',
              affected_components: ['checkout-service'],
              affected_files: ['src/checkout.js'],
              implementation_steps: ['Add Redis cache helper', 'Invalidate on writes'],
              dependencies: ['redis'],
              prerequisites: ['Redis cluster healthy'],
              estimated_effort: 'MEDIUM',
              technical_complexity: 'MEDIUM',
              implementation_risk: 'MEDIUM',
              regression_risk: 'MEDIUM',
              maintainability_impact: 'NEUTRAL',
              scalability_impact: 'POSITIVE',
              security_impact: 'NEUTRAL',
              expected_outcome: 'Offloads repeated reads from PostgreSQL',
              assumptions: ['Short TTL consistency acceptable'],
              limitations: ['Cache invalidation complexity'],
              supporting_evidence_refs: [{ type: 'performance_metric', file: 'src/checkout.js' }],
              confidence_score: 0.84,
              validation_status: 'VERIFIED_APPROACH',
              validation_notes: ['Verified src/checkout.js exists'],
              comparison_score: 79.2,
              advantages: ['High read throughput'],
              disadvantages: ['Cache invalidation surface'],
              trade_offs: 'Better read scalability at higher implementation complexity',
              testing_strategy: 'Integration tests for cache hit/miss and invalidation',
              expected_metric_delta: { api_latency: 'qualitative_improvement_band_medium' },
            },
          ],
        };
      },
    };

    const temporalClient = {
      async signalSolutionDecision(loopId, selected, payload) {
        temporalSignals.push({ loopId, selected, payload });
      },
    };

    const app = createApp({
      prisma,
      eventBus: createEventBus(),
      aiClient,
      temporalClient,
    });

    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'sol-a@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice',
      organizationName: 'Org A',
    });
    const tokenA = regA.body.data.accessToken;
    const orgAId = regA.body.data.organization.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'sol-b@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob',
      organizationName: 'Org B',
    });
    const tokenB = regB.body.data.accessToken;

    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Checkout App' });
    const projectId = projRes.body.data.id;

    const goal = await prisma.improvementGoal.create({
      data: {
        organizationId: orgAId,
        projectId,
        name: 'Checkout p95',
        category: 'LATENCY',
        objective: 'p95 <= 300ms',
        successMetrics: [],
        targetValues: { p95_ms: 300 },
      },
    });
    const loop = await prisma.improvementLoop.create({
      data: {
        organizationId: orgAId,
        projectId,
        goalId: goal.id,
        name: 'Latency Loop',
        monitoringConfig: {},
      },
    });
    const suggestion = await prisma.suggestion.create({
      data: {
        organizationId: orgAId,
        projectId,
        goalId: goal.id,
        loopId: loop.id,
        dedupeKey: 'lat-checkout-e2e',
        sourceType: 'APPLICATION_METRICS',
        problemStatement: 'High latency in /api/checkout',
        supportingEvidence: { p95Ms: 950 },
        evidenceRefs: [{ type: 'performance_metric', file: 'src/checkout.js' }],
        affectedComponents: ['src/checkout.js'],
        severity: 'HIGH',
        certaintyLevel: 'CONFIRMED',
        confidence: 0.91,
        expectedImpact: 'Lower p95 latency',
        priorityScore: 90,
        recommendedAction: 'Explore DB & cache improvements',
        status: 'PENDING',
      },
    });

    // 1. Exploring before ACCEPTED must fail with 400
    const blocked = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/${suggestion.id}/solutions/explore`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(blocked.status).toBe(400);

    // Accept suggestion
    await prisma.suggestion.update({ where: { id: suggestion.id }, data: { status: 'ACCEPTED' } });

    // 2. Explore solutions -> 201, version 1, 2 proposals, recommended flagged
    const exp1 = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/${suggestion.id}/solutions/explore`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(exp1.status).toBe(201);
    expect(exp1.body.data.alreadyExplored).toBe(false);
    expect(exp1.body.data.version).toBe(1);
    expect(exp1.body.data.proposals).toHaveLength(2);
    expect(exp1.body.data.recommended.title).toContain('Solution A');
    expect(aiExploreCalls).toBe(1);

    // 3. Duplicate prevention (alreadyExplored: true, does not call AI engine again)
    const expDup = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/${suggestion.id}/solutions/explore`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(expDup.status).toBe(200);
    expect(expDup.body.data.alreadyExplored).toBe(true);
    expect(aiExploreCalls).toBe(1);

    // 4. forceRegenerate creates version 2 and supersedes version 1
    const expRegen = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/${suggestion.id}/solutions/explore`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ forceRegenerate: true });
    expect(expRegen.status).toBe(201);
    expect(expRegen.body.data.version).toBe(2);
    expect(aiExploreCalls).toBe(2);

    const v2Proposals = expRegen.body.data.proposals;
    const solA = v2Proposals.find((p) => p.title.includes('Solution A'));
    const solB = v2Proposals.find((p) => p.title.includes('Solution B'));

    // 5. Compare & Recommended endpoints
    const cmpRes = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions/${suggestion.id}/solutions/compare`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.data.version).toBe(2);
    expect(cmpRes.body.data.matrix).toHaveLength(2);

    const recRes = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions/${suggestion.id}/solutions/recommended`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.id).toBe(solA.id);

    // 6. Reject Sol B, then Select Sol A
    const rejRes = await request(app)
      .post(`/api/v1/projects/${projectId}/solutions/${solB.id}/reject`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Avoid extra Redis invalidation complexity for now' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.data.status).toBe('REJECTED');

    // Selecting rejected solution fails with 400
    const badSel = await request(app)
      .post(`/api/v1/projects/${projectId}/solutions/${solB.id}/select`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(badSel.status).toBe(400);

    const selRes = await request(app)
      .post(`/api/v1/projects/${projectId}/solutions/${solA.id}/select`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(selRes.status).toBe(200);
    expect(selRes.body.data.status).toBe('SELECTED');
    expect(temporalSignals).toHaveLength(1);
    expect(temporalSignals[0].selected).toBe(true);

    // Verify NO EngineeringTask or PullRequest created (Phase E boundary)
    const tasksAfter = await request(app)
      .get(`/api/v1/projects/${projectId}/tasks`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(tasksAfter.body.data).toHaveLength(0);

    // Verify history includes v1 (SUPERSEDED) + v2 (SELECTED, REJECTED)
    const histRes = await request(app)
      .get(`/api/v1/projects/${projectId}/solutions/history`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.data).toHaveLength(4);

    // 7. Tenant isolation: Org B user cannot access Org A's project solutions
    const crossTenant = await request(app)
      .get(`/api/v1/projects/${projectId}/solutions/history`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossTenant.status).toBe(403);
  });
});
