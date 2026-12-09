import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

function createStubEventBus() {
  const events = [];
  return {
    events,
    isRedisConnected: () => false,
    async publish(evt) {
      events.push(evt);
    },
  };
}

function createStubAiClient(recordedCalls = []) {
  return {
    async health() {
      return { status: 'ok' };
    },
    async generateSuggestions(payload) {
      recordedCalls.push({ op: 'suggestions', payload });
      return {
        suggestions: [
          {
            source_type: 'REPOSITORY_ANALYSIS',
            dedupe_key: `key_${crypto.randomUUID().slice(0, 8)}`,
            problem_statement: 'Potential static bottleneck without runtime telemetry.',
            supporting_evidence: { static: true },
            evidence_refs: [{ type: 'application_profile', id: 'prof-1' }],
            affected_components: ['checkout.js'],
            severity: 'MEDIUM',
            certainty_level: 'HYPOTHESIS',
            confidence: 0.78,
            expected_impact: 'Potential optimization; runtime measurements unavailable.',
            relevant_metric: 'api_p95_latency',
            priority_score: 65,
            recommended_action: 'Inspect loop queries.',
            source_provenance: 'REPOSITORY_SOURCE_CODE',
            missing_evidence_to_confirm: ['Connect Prometheus or OpenTelemetry'],
          },
        ],
        suppressed_noise_count: 0,
        deduplicated_count: 0,
        evidence_sources_inspected: 1,
      };
    },
    async exploreSolutions(payload) {
      recordedCalls.push({ op: 'solutions', payload });
      return {
        suggestion_id: payload.suggestion.id,
        proposals: [
          {
            solution_id: 'sol_test_1',
            suggestion_id: payload.suggestion.id,
            category: 'DATABASE_OPTIMIZATION',
            title: 'Solution A: Batch query lookup',
            approach: 'Batch query with WHERE IN',
            technical_explanation: 'Eliminates per-item query in loop.',
            root_cause_addressed: 'N+1 loop query',
            affected_components: ['checkout.js'],
            affected_files: ['checkout.js'],
            implementation_steps: ['Batch lookup'],
            dependencies: [],
            prerequisites: [],
            estimated_effort: 'LOW',
            technical_complexity: 'LOW',
            implementation_risk: 'LOW',
            regression_risk: 'LOW',
            maintainability_impact: 'POSITIVE',
            scalability_impact: 'POSITIVE',
            security_impact: 'NEUTRAL',
            expected_outcome: 'Lower DB load under concurrency (unverified in prod).',
            assumptions: ['Loop runs multiple items'],
            limitations: ['Runtime metrics unavailable'],
            supporting_evidence_refs: [],
            confidence_score: 0.78,
            validation_status: 'PROBABLE_APPROACH',
            validation_notes: ['Runtime hypothesis'],
            comparison_score: 82,
            advantages: ['Simple refactor'],
            disadvantages: [],
            trade_offs: 'Minimal risk',
            testing_strategy: 'Unit test batching',
            expected_metric_delta: {},
            evidence_breakdown: {
              code_verified: ['file:checkout.js'],
              runtime_verified: [],
              product_analytics: [],
              deployment_evidence: [],
              hypotheses: ['Lower DB load under concurrency'],
            },
          },
        ],
        recommended_solution_id: 'sol_test_1',
        recommendation_rationale: 'Cleanest fix',
        uncertainty_notes: ['SOURCE_CODE_ONLY mode'],
        weights_used: {},
      };
    },
    async computeBaseline(payload) {
      recordedCalls.push({ op: 'baseline', payload });
      return {
        metric_name: payload.metric_name,
        endpoint_or_service: payload.endpoint_or_service,
        environment: payload.environment,
        aggregation_type: payload.aggregation_type,
        status: 'BASELINE_UNAVAILABLE',
        baseline_value: null,
        sample_size: 0,
        unit: payload.unit,
        missing_evidence_explanation: 'Infrastructure telemetry not connected.',
        metadata: { reason: 'No observations' },
      };
    },
    async compareMetrics(payload) {
      recordedCalls.push({ op: 'compare', payload });
      return { comparisons: [], regressions: [], summary_status: 'BASELINE_UNAVAILABLE' };
    },
    async generateReflection(payload) {
      recordedCalls.push({ op: 'reflection', payload });
      return {
        status: 'COMPLETED',
        generation_mode: 'DETERMINISTIC',
        implementation_outcome: 'SUCCESSFUL',
        technical_outcome: 'PASSED',
        deployment_outcome: 'NOT_DEPLOYED',
        product_outcome: 'PRODUCT_IMPACT_UNVERIFIED',
        overall_outcome: 'TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED',
        goal_achieved: false,
        confidence: 0.6,
        summary: 'Code changes verified; product impact unverified without production metrics.',
        evidence: {},
        comparisons: [],
        regressions: [],
        findings: [],
        remaining_risks: [],
        recommendations: ['Connect Prometheus/Vercel to verify production outcome.'],
        limitations: payload.source_profile?.missingContext || [],
        follow_up_suggestions: [],
      };
    },
  };
}

describe('Project Data Source Discovery, Onboarding & Source-Aware Intelligence', () => {
  it('supports GitHub-only onboarding, skipped optional sources, separated selection/connection states, staleness, dynamic updates, AI source awareness, and strict tenant/secret boundaries', async () => {
    const prisma = createInMemoryPrisma();
    const eventBus = createStubEventBus();
    const aiCalls = [];
    const aiClient = createStubAiClient(aiCalls);
    const app = createApp({ prisma, eventBus, aiClient });

    // Register Org A & Org B
    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'alice-src@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice Sources',
      organizationName: 'OrgA Sources',
    });
    expect(regA.status).toBe(201);
    const tokenA = regA.body.data.accessToken;
    const orgA = regA.body.data.organization.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'bob-src@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob Other',
      organizationName: 'OrgB Other',
    });
    expect(regB.status).toBe(201);
    const tokenB = regB.body.data.accessToken;

    // 1. Create Project without blocking on any integration
    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ name: 'Checkout Monolith', autonomyLevel: 3 });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.data.id;

    // 2. Skip optional providers -> SOURCE_CODE_ONLY cleanly allowed
    const skipRes = await request(app)
      .post(`/api/v1/projects/${projectId}/data-sources/skip-optional`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA);
    expect(skipRes.status).toBe(200);
    expect(skipRes.body.data.analysisMode).toBe('SOURCE_CODE_ONLY');

    // Link repo (GitHub only)
    const repoRes = await request(app)
      .post(`/api/v1/projects/${projectId}/repositories`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ provider: 'GITHUB', cloneUrl: 'https://github.com/acme/checkout.git', defaultBranch: 'main' });
    expect(repoRes.status).toBe(201);

    const profileGH = await request(app)
      .get(`/api/v1/projects/${projectId}/data-sources`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA);
    expect(profileGH.status).toBe(200);
    expect(profileGH.body.data.analysisMode).toBe('SOURCE_CODE_ONLY');
    expect(profileGH.body.data.categoryAvailability.source_code.status).toBe('AVAILABLE');
    expect(profileGH.body.data.categoryAvailability.application_errors.status).toBe('NOT_SELECTED');
    expect(profileGH.body.data.categoryAvailability.product_analytics.status).toBe('NOT_SELECTED');
    expect(profileGH.body.data.recommendations.some((r) => r.provider === 'SENTRY')).toBe(true);

    // 3. Select multiple providers (SENTRY + PROMETHEUS) WITHOUT connecting credentials yet -> state SELECTED vs NOT_CONFIGURED
    const selRes = await request(app)
      .put(`/api/v1/projects/${projectId}/data-sources/selections`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ selectedProviders: ['GITHUB', 'SENTRY', 'PROMETHEUS'], skipOptionalProviders: false });
    expect(selRes.status).toBe(200);
    const sentrySel = selRes.body.data.providers.find((p) => p.provider === 'SENTRY');
    expect(sentrySel.isSelected).toBe(true);
    expect(sentrySel.displayState).toBe('SELECTED');
    expect(sentrySel.connectionStatus).toBe('NOT_CONFIGURED');
    expect(sentrySel.evidenceAvailability).toBe('NOT_CONFIGURED');

    // 4. Configure credentials with verifyNow=false -> remains CONFIGURED (never fake CONNECTED) & secret redacted
    const cfgUnverified = await request(app)
      .post(`/api/v1/projects/${projectId}/data-sources/connect`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({
        provider: 'PROMETHEUS',
        credentials: { token: 'super_secret_prom_token_99999' },
        config: { baseUrl: 'http://prometheus.internal:9090' },
        verifyNow: false,
      });
    expect(cfgUnverified.status).toBe(201);
    expect(cfgUnverified.body.data.integration.status).toBe('CONFIGURED');
    expect(JSON.stringify(cfgUnverified.body)).not.toContain('super_secret_prom_token_99999');

    // 5. Connect SENTRY in fixture mode -> FIXTURE_BACKED & upgrades analysisMode to HYBRID dynamically
    const connectSentry = await request(app)
      .post(`/api/v1/projects/${projectId}/data-sources/connect`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({
        provider: 'SENTRY',
        credentials: { token: 'sntry_live_secret_token_abcd' },
        config: { orgSlug: 'acme', projectSlug: 'checkout', fixtureMode: true },
        verifyNow: true,
        syncInitialNow: true,
      });
    expect(connectSentry.status).toBe(201);
    expect(connectSentry.body.data.verification.verified).toBe(true);
    expect(connectSentry.body.data.profile.analysisMode).toBe('HYBRID');
    const sentryConn = connectSentry.body.data.profile.providers.find((p) => p.provider === 'SENTRY');
    expect(sentryConn.displayState).toBe('FIXTURE_BACKED');
    expect(sentryConn.evidenceAvailability).toBe('AVAILABLE');
    expect(JSON.stringify(connectSentry.body)).not.toContain('sntry_live_secret_token_abcd');

    // 6. Failed connection does not block existing sources
    const badProm = await request(app)
      .post(`/api/v1/projects/${projectId}/data-sources/connect`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({
        provider: 'VERCEL',
        credentials: {},
        config: { projectId: '' },
        verifyNow: true,
      });
    expect(badProm.status).toBe(201);
    const vercelAfter = badProm.body.data.profile.providers.find((p) => p.provider === 'VERCEL');
    expect(['NOT_CONFIGURED', 'ERROR']).toContain(vercelAfter.displayState);
    expect(badProm.body.data.profile.categoryAvailability.application_errors.status).toBe('AVAILABLE');

    // 7. Stale synchronization detection (> 48 hours old)
    const sentryIntId = connectSentry.body.data.integration.id;
    await prisma.integration.update({
      where: { id: sentryIntId },
      data: { lastSyncedAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });
    const staleCheck = await request(app)
      .get(`/api/v1/projects/${projectId}/data-sources`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA);
    expect(staleCheck.body.data.categoryAvailability.application_errors.status).toBe('STALE');

    // Refresh stale timestamp back & verify AI Engines receive source_profile
    await prisma.integration.update({
      where: { id: sentryIntId },
      data: { lastSyncedAt: new Date() },
    });

    const suggRes = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({});
    expect(suggRes.status).toBe(201);
    expect(aiCalls.some((c) => c.op === 'suggestions' && c.payload.source_profile?.analysisMode === 'HYBRID')).toBe(true);

    const suggId = suggRes.body.data.suggestions[0].id;
    await request(app)
      .patch(`/api/v1/projects/${projectId}/suggestions/${suggId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ status: 'ACCEPTED' });

    const solRes = await request(app)
      .post(`/api/v1/projects/${projectId}/suggestions/${suggId}/solutions/explore`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({});
    expect(solRes.status).toBe(201);
    expect(aiCalls.some((c) => c.op === 'solutions' && c.payload.source_profile?.projectId === projectId)).toBe(true);

    const baseRes = await request(app)
      .post(`/api/v1/projects/${projectId}/baselines/capture`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ metricName: 'api_latency' });
    expect(baseRes.status).toBe(201);
    expect(baseRes.body.data.status).toBe('BASELINE_UNAVAILABLE');
    expect(aiCalls.some((c) => c.op === 'baseline' && c.payload.source_profile?.projectId === projectId)).toBe(true);

    const refRes = await request(app)
      .post(`/api/v1/projects/${projectId}/reflections/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({});
    expect(refRes.status).toBe(201);
    expect(refRes.body.data.productOutcome).toBe('PRODUCT_IMPACT_UNVERIFIED');

    // 8. Remove SENTRY dynamically -> analysisMode reverts to SOURCE_CODE_ONLY while preserving historical suggestions!
    const remRes = await request(app)
      .delete(`/api/v1/projects/${projectId}/data-sources/SENTRY?disconnect=true`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA);
    expect(remRes.status).toBe(200);
    expect(remRes.body.data.analysisMode).toBe('SOURCE_CODE_ONLY');

    const preservedSugg = await request(app)
      .get(`/api/v1/projects/${projectId}/suggestions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA);
    expect(preservedSugg.body.data.length).toBeGreaterThanOrEqual(1);

    // 9. Cross-organization isolation blocked
    const crossRead = await request(app)
      .get(`/api/v1/projects/${projectId}/data-sources`)
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Organization-Id', orgA);
    expect([403, 404]).toContain(crossRead.status);
  });
});
