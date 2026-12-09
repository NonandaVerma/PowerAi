import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

describe('Metrics & Reflection Engine API (Phase G)', () => {
  it('ingests deduplicated metrics, captures baselines, compares, generates reflections & regressions, and isolates tenants', async () => {
    const prisma = createInMemoryPrisma();
    const deploymentSignals = [];

    const aiClient = {
      async health() { return { status: 'ok' }; },
      async normalizeMetrics(payload) {
        const samples = [];
        let skipped = 0;
        for (const item of payload.raw_payloads || []) {
          if (typeof item.value !== 'number') { skipped += 1; continue; }
          samples.push({
            name: item.name || item.metricName || 'api_latency',
            display_name: item.name || 'API Latency',
            category: item.category || 'PERFORMANCE',
            direction: item.direction || 'LOWER_IS_BETTER',
            unit: item.unit || 'ms',
            value: item.value,
            timestamp: item.timestamp || new Date().toISOString(),
            environment: item.environment || payload.environment || 'production',
            source: item.source || payload.source || 'INTERNAL',
            dedupe_key: item.dedupeKey || null,
          });
        }
        return { normalized_samples: samples, skipped_invalid: skipped };
      },
      async collectMetrics(payload) {
        if (payload.provider === 'SENTRY') {
          return {
            provider: 'SENTRY',
            environment: payload.environment,
            status: 'NOT_CONFIGURED',
            records_collected: 0,
            skipped_invalid: 0,
            normalized_samples: [],
            message: 'Sentry credentials missing',
          };
        }
        return {
          provider: payload.provider,
          environment: payload.environment,
          status: 'COMPLETED',
          records_collected: 0,
          skipped_invalid: 0,
          normalized_samples: [],
          message: 'No pending raw payloads',
        };
      },
      async computeBaseline(payload) {
        const vals = (payload.observations || []).map((o) => o.value);
        if (!vals.length) {
          return {
            metric_name: payload.metric_name,
            endpoint_or_service: payload.endpoint_or_service,
            environment: payload.environment,
            aggregation_type: payload.aggregation_type,
            status: 'BASELINE_UNAVAILABLE',
            baseline_value: null,
            sample_size: 0,
            unit: payload.unit || 'ms',
            metadata: {},
          };
        }
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
        return {
          metric_name: payload.metric_name,
          endpoint_or_service: payload.endpoint_or_service,
          environment: payload.environment,
          aggregation_type: payload.aggregation_type,
          status: vals.length >= (payload.min_samples || 3) ? 'CAPTURED' : 'INSUFFICIENT_DATA',
          baseline_value: Math.round(avg * 100) / 100,
          sample_size: vals.length,
          unit: payload.unit || 'ms',
          metadata: { mean: avg },
        };
      },
      async compareMetrics(payload) {
        const comparisons = [
          {
            metric_name: 'api_latency',
            category: 'PERFORMANCE',
            direction: 'LOWER_IS_BETTER',
            unit: 'ms',
            baseline_id: payload.baselines?.[0]?.id || null,
            before_value: 850,
            after_value: 510,
            before_sample_size: 3,
            after_sample_size: 3,
            absolute_change: -340,
            percentage_change: -40.0,
            percentage_point_change: null,
            comparison_status: 'IMPROVED',
            confidence: 0.72,
            statistical_notes: { statistical_tier: 'LIKELY_CHANGE' },
            measurement_window: payload.measurement_window,
            environment: payload.environment,
            is_target_metric: true,
            evidence_refs: [],
          },
          {
            metric_name: 'memory_utilization',
            category: 'INFRASTRUCTURE',
            direction: 'LOWER_IS_BETTER',
            unit: '%',
            baseline_id: null,
            before_value: 40,
            after_value: 60,
            before_sample_size: 3,
            after_sample_size: 3,
            absolute_change: 20,
            percentage_change: 50.0,
            percentage_point_change: 20.0,
            comparison_status: 'REGRESSED',
            confidence: 0.72,
            statistical_notes: { statistical_tier: 'LIKELY_CHANGE' },
            measurement_window: payload.measurement_window,
            environment: payload.environment,
            is_target_metric: false,
            evidence_refs: [],
          },
        ];
        return {
          comparisons,
          regressions: [
            {
              severity: 'HIGH',
              metric_name: 'memory_utilization',
              title: 'Memory regression +50%',
              description: 'Memory increased post-change.',
              before_value: 40,
              after_value: 60,
              observed_change: '+20 % (+50.0%)',
              expected_threshold: '<= 55 %',
              evidence_source: 'metric_comparison',
              confidence: 0.72,
              recommendation: 'Investigate memory allocation',
              evidence_refs: [],
            },
          ],
          summary_status: 'MIXED',
        };
      },
      async generateReflection(payload) {
        const deployed = payload.deployment_info?.status === 'DEPLOYED';
        return {
          status: deployed ? 'COMPLETED' : 'AWAITING_DEPLOYMENT',
          generation_mode: 'DETERMINISTIC',
          implementation_outcome: 'SUCCESSFUL',
          technical_outcome: 'PASSED',
          deployment_outcome: deployed ? 'DEPLOYED' : 'NOT_DEPLOYED',
          product_outcome: deployed ? 'MIXED' : 'PENDING_DATA',
          overall_outcome: deployed ? 'REGRESSION_DETECTED' : 'TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED',
          goal_achieved: false,
          confidence: 0.81,
          summary: deployed
            ? 'Latency improved -40%, but secondary memory regressed +50%.'
            : 'Implemented cleanly; awaiting production deployment.',
          evidence: { target_metrics: ['api_latency'] },
          comparisons: [
            {
              metric_name: 'api_latency',
              category: 'PERFORMANCE',
              direction: 'LOWER_IS_BETTER',
              unit: 'ms',
              before_value: 850,
              after_value: 510,
              before_sample_size: 3,
              after_sample_size: 3,
              absolute_change: -340,
              percentage_change: -40.0,
              percentage_point_change: null,
              comparison_status: 'IMPROVED',
              confidence: 0.72,
              statistical_notes: {},
              measurement_window: 'post_change',
              environment: 'production',
              is_target_metric: true,
              evidence_refs: [],
            },
          ],
          regressions: deployed ? [{ severity: 'HIGH', metric_name: 'memory_utilization', title: 'Memory spike +50%' }] : [],
          findings: deployed
            ? [
                {
                  finding_type: 'REGRESSION',
                  severity: 'HIGH',
                  title: 'Memory spike +50%',
                  description: 'Memory utilization increased from 40% to 60%',
                  metric_name: 'memory_utilization',
                  before_value: 40,
                  after_value: 60,
                  observed_change: '+20 % (+50%)',
                  expected_threshold: '<= 55 %',
                  evidence_source: 'metric_comparison',
                  evidence_refs: [],
                  confidence: 0.72,
                  recommendation: 'Profile cache allocation',
                },
              ]
            : [],
          remaining_risks: ['Monitor memory growth'],
          recommendations: ['Inspect memory usage before next rollout'],
          limitations: [],
          follow_up_suggestions: deployed
            ? [
                {
                  source_type: 'APPLICATION_METRICS',
                  dedupe_key: 'followup-mem-1',
                  problem_statement: 'Memory regression detected after caching change',
                  supporting_evidence: { memoryPct: 60 },
                  evidence_refs: [],
                  affected_components: ['cache'],
                  severity: 'HIGH',
                  certainty_level: 'CONFIRMED',
                  confidence: 0.85,
                  expected_impact: 'Stabilize memory usage',
                  relevant_metric: 'memory_utilization',
                  priority_score: 88,
                  recommended_action: 'Bound cache size',
                },
              ]
            : [],
        };
      },
    };

    const temporalClient = {
      async signalDeploymentUpdated(loopId, payload) {
        deploymentSignals.push({ loopId, payload });
      },
    };

    const app = createApp({ prisma, eventBus: createEventBus(), aiClient, temporalClient });

    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'metrics-a@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice',
      organizationName: 'Org A',
    });
    const tokenA = regA.body.data.accessToken;
    const orgAId = regA.body.data.organization.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'metrics-b@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob',
      organizationName: 'Org B',
    });
    const tokenB = regB.body.data.accessToken;

    const proj = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Perf Store' });
    const projectId = proj.body.data.id;

    const goal = await prisma.improvementGoal.create({
      data: { organizationId: orgAId, projectId, name: 'Fast Checkout', category: 'LATENCY', objective: 'p95 <= 300ms', successMetrics: [{ metric: 'api_latency' }], targetValues: { p95_ms: 300 } },
    });
    const loop = await prisma.improvementLoop.create({
      data: { organizationId: orgAId, projectId, goalId: goal.id, name: 'Latency Loop', monitoringConfig: { metricName: 'api_latency' } },
    });
    const exec = await prisma.loopExecution.create({
      data: { organizationId: orgAId, projectId, loopId: loop.id, triggerSource: 'MANUAL' },
    });

    // 1. Sentry collect without creds -> NOT_CONFIGURED
    const sentryCol = await request(app)
      .post(`/api/v1/projects/${projectId}/metrics/collect`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'SENTRY' });
    expect(sentryCol.status).toBe(201);
    expect(sentryCol.body.data.collection.status).toBe('NOT_CONFIGURED');

    // 2. Capture baseline before observations -> BASELINE_UNAVAILABLE
    const unavailBase = await request(app)
      .post(`/api/v1/projects/${projectId}/baselines/capture`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ metricName: 'api_latency', goalId: goal.id, loopId: loop.id });
    expect(unavailBase.status).toBe(201);
    expect(unavailBase.body.data.status).toBe('BASELINE_UNAVAILABLE');
    expect(unavailBase.body.data.baselineValue).toBeNull();

    // 3. Ingest 3 deduplicated observations -> 3 persisted; replay same dedupeKey -> deduplicatedCount = 1
    const ingestRes = await request(app)
      .post(`/api/v1/projects/${projectId}/metrics/observations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        observations: [
          { name: 'api_latency', value: 840, dedupeKey: 'obs-1' },
          { name: 'api_latency', value: 850, dedupeKey: 'obs-2' },
          { name: 'api_latency', value: 860, dedupeKey: 'obs-3' },
        ],
      });
    expect(ingestRes.status).toBe(201);
    expect(ingestRes.body.data.ingestedCount).toBe(3);

    const dupIngest = await request(app)
      .post(`/api/v1/projects/${projectId}/metrics/observations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ observations: [{ name: 'api_latency', value: 840, dedupeKey: 'obs-1' }] });
    expect(dupIngest.body.data.ingestedCount).toBe(0);
    expect(dupIngest.body.data.deduplicatedCount).toBe(1);

    // 4. Capture execution baseline & confirm duplicate baseline guard returns alreadyCaptured=true
    const capBase = await request(app)
      .post(`/api/v1/projects/${projectId}/baselines/capture`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ metricName: 'api_latency', goalId: goal.id, loopId: loop.id, executionId: exec.id });
    expect(capBase.status).toBe(201);
    expect(capBase.body.data.status).toBe('CAPTURED');
    expect(capBase.body.data.baselineValue).toBe(850);

    const dupBase = await request(app)
      .post(`/api/v1/projects/${projectId}/baselines/capture`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ metricName: 'api_latency', goalId: goal.id, loopId: loop.id, executionId: exec.id });
    expect(dupBase.status).toBe(200);
    expect(dupBase.body.data.alreadyCaptured).toBe(true);

    // 5. Compare metrics
    const cmpRes = await request(app)
      .post(`/api/v1/projects/${projectId}/metrics/compare`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ loopId: loop.id, executionId: exec.id });
    expect(cmpRes.status).toBe(201);
    expect(cmpRes.body.data.summaryStatus).toBe('MIXED');
    expect(cmpRes.body.data.regressions).toHaveLength(1);

    // 6. Report deployment -> signals Temporal
    const depRes = await request(app)
      .post(`/api/v1/projects/${projectId}/loops/${loop.id}/deployment`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ executionId: exec.id, status: 'DEPLOYED', environment: 'production' });
    expect(depRes.status).toBe(200);
    expect(deploymentSignals).toHaveLength(1);

    // 7. Generate ReflectionReport -> persists findings + Phase D follow-up suggestion; second call deduplicates
    const refRes = await request(app)
      .post(`/api/v1/projects/${projectId}/reflections/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ loopId: loop.id, executionId: exec.id, deploymentInfo: { status: 'DEPLOYED', environment: 'production' } });
    expect(refRes.status).toBe(201);
    expect(refRes.body.data.overallOutcome).toBe('REGRESSION_DETECTED');
    expect(refRes.body.data.followUpSuggestionsCount).toBe(1);

    const dupRef = await request(app)
      .post(`/api/v1/projects/${projectId}/reflections/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ loopId: loop.id, executionId: exec.id });
    expect(dupRef.status).toBe(200);
    expect(dupRef.body.data.alreadyGenerated).toBe(true);

    // Regressions & Reflection detail endpoints
    const regs = await request(app)
      .get(`/api/v1/projects/${projectId}/regressions`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(regs.status).toBe(200);
    expect(regs.body.data.items).toHaveLength(1);

    // 8. Tenant isolation check (Org B -> 403)
    const crossRef = await request(app)
      .get(`/api/v1/projects/${projectId}/reflections`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossRef.status).toBe(403);
  });
});
