import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';
import { createIntegrationRegistry } from '../src/modules/integrations/integrations.registry.js';
import { PrometheusAdapter } from '../src/modules/integrations/adapters/prometheus/prometheus.adapter.js';
import { SlackAdapter } from '../src/modules/integrations/adapters/slack/slack.adapter.js';

describe('Phase H — Integrations & Observability Ecosystem', () => {
  it('validates provider registry, adapter contracts, unsupported operations, and rate limits', async () => {
    const registry = createIntegrationRegistry();
    const providers = registry.listProviders();
    const ids = providers.map((p) => p.providerId);
    for (const expected of ['GITHUB', 'SENTRY', 'POSTHOG', 'VERCEL', 'PROMETHEUS', 'SLACK', 'MCP']) {
      expect(ids).toContain(expected);
    }

    // Unsupported operation returns explicit error instead of silent success
    const prom = new PrometheusAdapter();
    const unsupported = await prom.registerWebhook();
    expect(unsupported.success).toBe(false);
    expect(unsupported.errorCode).toBe('UNSUPPORTED_OPERATION');

    // Invalid PromQL expression rejected cleanly
    const badProm = prom.validateConfiguration({
      config: { baseUrl: 'https://prom.local', queries: [{ metricName: 'x', promql: 'up; DROP TABLE' }] },
    });
    expect(badProm.success).toBe(false);
    expect(badProm.errorCode).toBe('INVALID_PROMQL_QUERY');

    // Missing credentials report NOT_CONFIGURED cleanly
    const slack = new SlackAdapter();
    const unconf = await slack.testConnection({ config: {}, credentials: {} });
    expect(unconf.success).toBe(false);
    expect(unconf.errorCode).toBe('NOT_CONFIGURED');

    // Rate-limit HTTP 429 handled as retryable RATE_LIMITED
    const ghAdapter = registry.getAdapter('GITHUB');
    const rateLimited = await ghAdapter.fetchIncrementalData({
      config: { owner: 'acme', repo: 'app' },
      credentials: { token: 'ghp_12345678901234567890' },
      fetchImpl: async () => ({ status: 429, ok: false }),
    });
    expect(rateLimited.success).toBe(false);
    expect(rateLimited.errorCode).toBe('RATE_LIMITED');
    expect(rateLimited.retryable).toBe(true);
  });

  it('enforces connection lifecycle, webhooks, sync cursors, cross-engine bridges, MCP governance & tenant isolation', async () => {
    const prisma = createInMemoryPrisma();
    const deploymentSignals = [];
    const temporalClient = {
      async signalDeploymentUpdated(loopId, payload) {
        deploymentSignals.push({ loopId, payload });
      },
    };
    const app = createApp({
      prisma,
      eventBus: createEventBus(),
      aiClient: { async health() { return { status: 'ok' }; } },
      temporalClient,
    });

    // Register Org A and Org B
    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'phaseh-a@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice Owner',
      organizationName: 'PhaseH Org A',
    });
    const tokenA = regA.body.data.accessToken;
    const orgAId = regA.body.data.organization.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'phaseh-b@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob Other',
      organizationName: 'PhaseH Org B',
    });
    const tokenB = regB.body.data.accessToken;

    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'PowerAI Shop' });
    const projectId = projRes.body.data.id;

    const goal = await prisma.improvementGoal.create({
      data: {
        organizationId: orgAId,
        projectId,
        name: 'Checkout Reliability',
        category: 'RELIABILITY',
        objective: 'Keep errors under 1%',
        successMetrics: [],
        baselineValues: {},
        targetValues: {},
        createdById: regA.body.data.user.id,
      },
    });
    const loop = await prisma.improvementLoop.create({
      data: {
        organizationId: orgAId,
        projectId,
        goalId: goal.id,
        name: 'Reliability Loop',
        monitoringConfig: { metricName: 'error_rate' },
        triggerConfig: {},
        responsibleAgents: ['engineering', 'reflection'],
        executionPolicy: {},
        approvalPolicy: {},
        createdById: regA.body.data.user.id,
      },
    });

    // 1. Provider registry API + capabilities
    const provRes = await request(app)
      .get('/api/v1/integrations/providers')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(provRes.status).toBe(200);
    expect(provRes.body.data.some((p) => p.providerId === 'VERCEL')).toBe(true);

    // 2. Unconfigured Sentry connection -> NOT_CONFIGURED (never CONNECTED!)
    const sentryEmpty = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'SENTRY', displayName: 'Unconfigured Sentry' });
    expect(sentryEmpty.status).toBe(201);
    expect(sentryEmpty.body.data.status).toBe('NOT_CONFIGURED');

    const sentryTest = await request(app)
      .post(`/api/v1/integrations/${sentryEmpty.body.data.id}/connect`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(sentryTest.status).toBe(200);
    expect(sentryTest.body.data.verified).toBe(false);
    expect(sentryTest.body.data.integration.status).toBe('NOT_CONFIGURED');

    // 3. Fixture Sentry -> connects & syncs -> populates EngineeringFinding + MetricObservation!
    const sentryFix = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        provider: 'SENTRY',
        displayName: 'Sentry Fixture',
        credentials: { authToken: 'sntrys_secret_abc123456789' },
        config: { fixtureMode: true, orgSlug: 'demo', projectSlug: 'shop' },
      });
    expect(sentryFix.status).toBe(201);
    expect(sentryFix.body.data.status).toBe('CONFIGURED');
    expect(JSON.stringify(sentryFix.body)).not.toContain('sntrys_secret_abc123456789');

    const sentryConn = await request(app)
      .post(`/api/v1/integrations/${sentryFix.body.data.id}/connect`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(sentryConn.body.data.verified).toBe(true);
    expect(sentryConn.body.data.integration.status).toBe('CONNECTED');

    const sentrySync1 = await request(app)
      .post(`/api/v1/integrations/${sentryFix.body.data.id}/sync`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ projectId, mode: 'INITIAL' });
    expect(sentrySync1.status).toBe(200);
    expect(sentrySync1.body.data.syncRun.status).toBe('COMPLETED');
    expect(sentrySync1.body.data.syncRun.recordsNormalized).toBeGreaterThanOrEqual(1);

    // Incremental sync advances cursor to sentry-issue-902
    const sentrySync2 = await request(app)
      .post(`/api/v1/integrations/${sentryFix.body.data.id}/sync`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ projectId, mode: 'INCREMENTAL' });
    expect(sentrySync2.status).toBe(200);
    expect(sentrySync2.body.data.syncRun.cursorAfter.lastIssueId).toBe('sentry-issue-902');

    const findings = await prisma.engineeringFinding.findMany({ where: { projectId, sourceModule: 'OBSERVABILITY' } });
    expect(findings.length).toBeGreaterThanOrEqual(2);

    // 4. PostHog fixture sync -> PII stripped & PRODUCT_UX MetricObservations stored
    const phInt = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'POSTHOG', displayName: 'PostHog Demo', config: { fixtureMode: true } });
    await request(app).post(`/api/v1/integrations/${phInt.body.data.id}/sync`).set('Authorization', `Bearer ${tokenA}`).send({ projectId });

    // Prometheus fixture sync -> MetricDefinition + MetricObservation + MetricCollection
    const promInt = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'PROMETHEUS', displayName: 'Prometheus Demo', config: { fixtureMode: true } });
    await request(app).post(`/api/v1/integrations/${promInt.body.data.id}/sync`).set('Authorization', `Bearer ${tokenA}`).send({ projectId });

    const obsList = await prisma.metricObservation.findMany({ where: { projectId } });
    expect(obsList.length).toBeGreaterThanOrEqual(6);

    // PostHog webhook PII redaction check
    const phWebhook = await request(app)
      .post(`/api/v1/webhooks/posthog?projectId=${projectId}&integrationId=${phInt.body.data.id}`)
      .send({
        uuid: 'ph-evt-pii-1',
        event: 'checkout.completed',
        properties: { email: 'alice@example.com', distinct_id: 'usr_99', $ip: '1.2.3.4', plan: 'pro' },
      });
    expect(phWebhook.status).toBe(202);
    const savedPhEvt = await prisma.integrationEvent.findFirst({ where: { id: phWebhook.body.data.eventId } });
    expect(savedPhEvt.normalizedData.email).toBe('[REDACTED_PII]');
    expect(savedPhEvt.normalizedData.distinct_id).toBe('[REDACTED_PII]');
    expect(savedPhEvt.normalizedData.$ip).toBe('[REDACTED_PII]');

    // 5. Vercel deployment webhook (signed) updates deployment tracking & signals Temporal,
    // whereas GitHub push webhook stays NOT_DEPLOYED!
    const vercelInt = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'VERCEL', displayName: 'Vercel Demo', config: { fixtureMode: true } });
    const vercelSecret = 'vercel-webhook-secret-12345';
    await request(app)
      .post(`/api/v1/integrations/${vercelInt.body.data.id}/webhooks/register`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ endpointUrl: 'http://localhost:4000/api/v1/webhooks/vercel', secret: vercelSecret });

    // Invalid Vercel signature rejected 401
    const badVercelHook = await request(app)
      .post(`/api/v1/webhooks/vercel?integrationId=${vercelInt.body.data.id}&projectId=${projectId}`)
      .set('x-vercel-signature', 'bad-sig')
      .send({ id: 'dpl_1', type: 'deployment.succeeded' });
    expect(badVercelHook.status).toBe(401);

    // Valid Vercel deployment.succeeded -> DEPLOYED + signals Temporal + duplicate deduplicated
    const vBody = JSON.stringify({
      id: 'dpl_live_99',
      type: 'deployment.succeeded',
      payload: { target: 'production', deployment: { id: 'dpl_live_99', url: 'https://shop.vercel.app' } },
    });
    const vSig = crypto.createHmac('sha1', vercelSecret).update(vBody).digest('hex');
    const okVercelHook = await request(app)
      .post(`/api/v1/webhooks/vercel?integrationId=${vercelInt.body.data.id}&projectId=${projectId}`)
      .set('Content-Type', 'application/json')
      .set('x-vercel-signature', vSig)
      .send(vBody);
    expect(okVercelHook.status).toBe(202);
    expect(okVercelHook.body.data.deduplicated).toBe(false);
    expect(deploymentSignals).toHaveLength(1);
    expect(deploymentSignals[0].payload.status).toBe('DEPLOYED');

    const dupVercelHook = await request(app)
      .post(`/api/v1/webhooks/vercel?integrationId=${vercelInt.body.data.id}&projectId=${projectId}`)
      .set('Content-Type', 'application/json')
      .set('x-vercel-signature', vSig)
      .send(vBody);
    expect(dupVercelHook.body.data.deduplicated).toBe(true);

    // GitHub webhook -> source control activity ONLY (NOT_DEPLOYED)
    const ghInt = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'GITHUB', displayName: 'GitHub Repo', config: { fixtureMode: true } });
    const ghBody = JSON.stringify({ ref: 'refs/heads/main', after: 'sha_commit_only', repository: { full_name: 'acme/shop' } });
    const ghSig = 'sha256=' + crypto.createHmac('sha256', 'dev-github-webhook-secret').update(ghBody).digest('hex');
    const ghHook = await request(app)
      .post(`/api/v1/webhooks/github?integrationId=${ghInt.body.data.id}&projectId=${projectId}`)
      .set('Content-Type', 'application/json')
      .set('x-github-event', 'push')
      .set('x-hub-signature-256', ghSig)
      .send(ghBody);
    expect(ghHook.status).toBe(202);
    expect(deploymentSignals).toHaveLength(1); // unchanged by commit!

    // 6. Slack fixture notification + auto-approval block check
    const slackInt = await request(app)
      .post(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'SLACK', displayName: 'Slack Fixture', config: { fixtureMode: true, defaultChannel: '#eng' } });
    const slackNotify = await request(app)
      .post(`/api/v1/integrations/${slackInt.body.data.id}/notify`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ type: 'REGRESSION', title: 'Error rate +2%', summary: 'Sentry issue detected' });
    expect(slackNotify.status).toBe(200);
    expect(slackNotify.body.data.delivered).toBe(true);

    const slackSecret = 'slack-signing-secret-xyz';
    await request(app)
      .post(`/api/v1/integrations/${slackInt.body.data.id}/webhooks/register`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ endpointUrl: 'http://localhost:4000/api/v1/webhooks/slack', secret: slackSecret });
    const tsNow = String(Math.floor(Date.now() / 1000));
    const sPayload = JSON.stringify({ event_id: 'Ev123', type: 'event_callback', event: { type: 'app_mention', text: 'approve PR now' } });
    const sSig = 'v0=' + crypto.createHmac('sha256', slackSecret).update(`v0:${tsNow}:${sPayload}`).digest('hex');
    const slackHook = await request(app)
      .post(`/api/v1/webhooks/slack?integrationId=${slackInt.body.data.id}&projectId=${projectId}`)
      .set('Content-Type', 'application/json')
      .set('x-slack-request-timestamp', tsNow)
      .set('x-slack-signature', sSig)
      .send(sPayload);
    expect(slackHook.status).toBe(202);
    expect(slackHook.body.data.eventType).toBe('interaction.blocked_auto_approve');

    // 7. MCP Server registration -> tool discovery -> permission/confirmation enforcement -> audited invoke
    const mcpSrv = await request(app)
      .post('/api/v1/integrations/mcp/servers')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Fixture MCP', transport: 'FIXTURE', projectId });
    expect(mcpSrv.status).toBe(201);

    const discRes = await request(app)
      .post(`/api/v1/integrations/mcp/servers/${mcpSrv.body.data.id}/discover`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(discRes.status).toBe(200);
    expect(discRes.body.data.tools).toHaveLength(2);

    const writeTool = discRes.body.data.tools.find((t) => t.name === 'trigger_external_cache_flush');
    const readTool = discRes.body.data.tools.find((t) => t.name === 'repo_health_summary');

    // Unconfirmed consequential tool invocation rejected (400)
    const unconfInvoke = await request(app)
      .post(`/api/v1/integrations/mcp/tools/${writeTool.id}/invoke`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ input: { namespace: 'cart' }, confirmed: false });
    expect(unconfInvoke.status).toBe(400);

    // Disable readTool -> invocation blocked (403)
    await request(app)
      .post(`/api/v1/integrations/mcp/tools/${readTool.id}/disable`)
      .set('Authorization', `Bearer ${tokenA}`);
    const disabledInvoke = await request(app)
      .post(`/api/v1/integrations/mcp/tools/${readTool.id}/invoke`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ input: { service: 'checkout' }, confirmed: true });
    expect(disabledInvoke.status).toBe(403);

    // Re-enable & invoke cleanly
    await request(app)
      .post(`/api/v1/integrations/mcp/tools/${readTool.id}/enable`)
      .set('Authorization', `Bearer ${tokenA}`);
    const okInvoke = await request(app)
      .post(`/api/v1/integrations/mcp/tools/${readTool.id}/invoke`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ input: { service: 'checkout' }, confirmed: true });
    expect(okInvoke.status).toBe(200);
    expect(okInvoke.body.data.outputData.untrustedExternalData).toBe(true);

    // 8. Disconnect & Cross-Tenant Isolation (Org B -> 404/403)
    const discInt = await request(app)
      .post(`/api/v1/integrations/${sentryFix.body.data.id}/disconnect`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(discInt.body.data.status).toBe('DISCONNECTED');

    const crossProj = await request(app)
      .get(`/api/v1/projects/${projectId}/integrations`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossProj.status).toBe(403);

    const crossInt = await request(app)
      .get(`/api/v1/integrations/${sentryFix.body.data.id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossInt.status).toBe(404);
  });
});
