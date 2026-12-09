import {
  BaseProviderAdapter,
  errorResult,
  okResult,
  redactSensitiveObject,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent, verifyHmacSignature } from '../../contracts/normalized-event.contract.js';

function mapVercelDeploymentState(rawTypeOrState = '') {
  const val = String(rawTypeOrState).toUpperCase();
  if (val.includes('READY') || val.includes('SUCCEEDED') || val === 'DEPLOYED') return 'DEPLOYED';
  if (val.includes('ERROR') || val.includes('FAILED')) return 'DEPLOYMENT_FAILED';
  if (val.includes('CANCELED') || val.includes('CANCELLED') || val.includes('ROLLED_BACK')) return 'ROLLED_BACK';
  if (val.includes('BUILDING') || val.includes('QUEUED') || val.includes('CREATED')) return 'PENDING';
  return 'NOT_DEPLOYED';
}

export class VercelAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'VERCEL',
      capabilities: [
        'validateConfiguration',
        'testConnection',
        'fetchInitialData',
        'fetchIncrementalData',
        'registerWebhook',
        'verifyWebhook',
        'normalizeEvent',
      ],
    });
  }

  validateConfiguration({ config = {}, credentials = {} }) {
    const isFixture = Boolean(config.fixtureMode);
    const token = credentials.token || credentials.accessToken;
    if (!isFixture && (!token || !config.projectId)) {
      return errorResult({
        provider: 'VERCEL',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'Vercel requires token and projectId unless fixtureMode is enabled.',
      });
    }
    return okResult({
      provider: 'VERCEL',
      operation: 'validateConfiguration',
      data: { valid: true, fixtureBacked: isFixture, projectId: config.projectId || 'vercel-demo' },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    if (config.fixtureMode) {
      return okResult({
        provider: 'VERCEL',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', vercelProjectId: config.projectId || 'prj_fixture_1' },
        metadata: { fixtureBacked: true },
      });
    }

    const token = credentials.token || credentials.accessToken;
    const extProjectId = config.projectId;
    if (!token || !extProjectId) {
      return errorResult({
        provider: 'VERCEL',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Vercel token and projectId must be configured before connecting.',
      });
    }

    const teamParam = config.teamId ? `?teamId=${encodeURIComponent(config.teamId)}` : '';
    try {
      const res = await fetchImpl(`https://api.vercel.com/v9/projects/${encodeURIComponent(extProjectId)}${teamParam}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 429 || res.status >= 500) {
        return errorResult({
          provider: 'VERCEL',
          operation: 'testConnection',
          errorCode: res.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE',
          errorMessage: `Vercel returned HTTP ${res.status}`,
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'VERCEL',
          operation: 'testConnection',
          errorCode: 'AUTH_FAILED',
          errorMessage: `Vercel verification failed (${res.status})`,
        });
      }
      const proj = await res.json();
      return okResult({
        provider: 'VERCEL',
        operation: 'testConnection',
        data: { connected: true, externalProjectId: proj.id, name: proj.name },
      });
    } catch (err) {
      return errorResult({
        provider: 'VERCEL',
        operation: 'testConnection',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  async fetchInitialData({ integration, config = {}, credentials = {}, projectId = null, fetchImpl = fetch }) {
    return this._sync({ mode: 'INITIAL', integration, config, credentials, projectId, cursor: null, fetchImpl });
  }

  async fetchIncrementalData({ integration, config = {}, credentials = {}, projectId = null, cursor = null, fetchImpl = fetch }) {
    return this._sync({ mode: 'INCREMENTAL', integration, config, credentials, projectId, cursor, fetchImpl });
  }

  async _sync({ mode, integration, config = {}, credentials = {}, projectId, cursor, fetchImpl }) {
    const env = config.environment || 'production';
    if (config.fixtureMode) {
      const depId = cursor?.lastDeploymentId ? 'dpl_fixture_2' : 'dpl_fixture_1';
      const depStatus = cursor?.lastDeploymentId ? 'DEPLOYED' : 'DEPLOYMENT_FAILED';
      const events = [
        createNormalizedEvent({
          eventId: depId,
          provider: 'VERCEL',
          eventType: depStatus === 'DEPLOYED' ? 'deployment.succeeded' : 'deployment.error',
          projectId,
          externalProjectId: config.projectId || 'prj_fixture_1',
          environment: env,
          resourceType: 'deployment',
          resourceId: depId,
          severity: depStatus === 'DEPLOYMENT_FAILED' ? 'HIGH' : 'INFO',
          integrationId: integration?.id || null,
          data: {
            deploymentId: depId,
            deploymentStatus: depStatus,
            environment: env,
            commitSha: cursor?.lastDeploymentId ? 'fix998877' : 'bad112233',
            url: 'https://fixture-preview.vercel.app',
            fixtureBacked: true,
          },
          metadata: { fixtureBacked: true, syncMode: mode },
        }),
      ];
      return okResult({
        provider: 'VERCEL',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics: [] },
        cursor: { lastSyncedAt: new Date().toISOString(), lastDeploymentId: depId },
        hasMore: false,
        metadata: { fixtureBacked: true },
      });
    }

    const token = credentials.token || credentials.accessToken;
    const extProjectId = config.projectId;
    if (!token || !extProjectId) {
      return errorResult({
        provider: 'VERCEL',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Vercel credentials missing; reporting NOT_CONFIGURED.',
      });
    }

    const qs = new URLSearchParams({ projectId: extProjectId, limit: '20' });
    if (config.teamId) qs.set('teamId', config.teamId);
    if (mode === 'INCREMENTAL' && cursor?.lastCreatedAt) qs.set('since', String(cursor.lastCreatedAt));

    try {
      const res = await fetchImpl(`https://api.vercel.com/v6/deployments?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 429) {
        return errorResult({
          provider: 'VERCEL',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'RATE_LIMITED',
          errorMessage: 'Vercel rate limit exceeded',
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'VERCEL',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'SYNC_FAILED',
          errorMessage: `Vercel API returned ${res.status}`,
          retryable: res.status >= 500,
        });
      }
      const body = await res.json();
      const deployments = body.deployments || [];
      const events = deployments.map((d) => {
        const depStatus = mapVercelDeploymentState(d.readyState || d.state);
        return createNormalizedEvent({
          eventId: `vercel-${d.uid}`,
          provider: 'VERCEL',
          eventType: depStatus === 'DEPLOYED' ? 'deployment.succeeded' : depStatus === 'DEPLOYMENT_FAILED' ? 'deployment.error' : 'deployment.created',
          projectId,
          externalProjectId: extProjectId,
          occurredAt: d.createdAt ? new Date(d.createdAt).toISOString() : new Date().toISOString(),
          environment: d.target || env,
          resourceType: 'deployment',
          resourceId: String(d.uid),
          severity: depStatus === 'DEPLOYMENT_FAILED' ? 'HIGH' : 'INFO',
          integrationId: integration?.id || null,
          data: redactSensitiveObject({
            deploymentId: d.uid,
            deploymentStatus: depStatus,
            url: d.url || null,
            commitSha: d.meta?.githubCommitSha || null,
            target: d.target || env,
          }),
        });
      });
      const latestCreated = deployments[0]?.createdAt || Date.now();
      return okResult({
        provider: 'VERCEL',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics: [] },
        cursor: { lastSyncedAt: new Date().toISOString(), lastCreatedAt: latestCreated },
        hasMore: false,
      });
    } catch (err) {
      return errorResult({
        provider: 'VERCEL',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  async registerWebhook({ config = {}, webhookUrl, events = ['deployment.created', 'deployment.succeeded', 'deployment.error', 'deployment.canceled'] }) {
    return okResult({
      provider: 'VERCEL',
      operation: 'registerWebhook',
      data: { registered: Boolean(config.fixtureMode), endpointUrl: webhookUrl, subscribedEvents: events },
      metadata: { fixtureBacked: Boolean(config.fixtureMode) },
    });
  }

  verifyWebhook({ headers = {}, rawBody, secret }) {
    const sig = headers['x-vercel-signature'] || headers['X-Vercel-Signature'];
    const valid = verifyHmacSignature({ rawBody, signatureHeader: sig, secret, algorithm: 'sha1' });
    return { valid, reason: valid ? null : 'Invalid x-vercel-signature header' };
  }

  normalizeEvent({ payload = {}, projectId = null, integrationId = null }) {
    const rawType = payload.type || payload.eventType || 'deployment.created';
    const dep = payload.payload?.deployment || payload.deployment || payload;
    const depStatus = mapVercelDeploymentState(rawType || dep.state || dep.readyState);

    return okResult({
      provider: 'VERCEL',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: payload.id || dep.id || dep.uid,
        provider: 'VERCEL',
        eventType: rawType,
        projectId,
        externalProjectId: payload.payload?.project?.id || dep.projectId || null,
        environment: payload.payload?.target || dep.target || payload.environment || 'production',
        resourceType: 'deployment',
        resourceId: String(dep.id || dep.uid || 'unknown'),
        severity: depStatus === 'DEPLOYMENT_FAILED' ? 'HIGH' : 'INFO',
        integrationId,
        data: redactSensitiveObject({
          deploymentId: dep.id || dep.uid || null,
          deploymentStatus: depStatus,
          commitSha: dep.meta?.githubCommitSha || payload.commitSha || null,
          url: dep.url || null,
          buildError: dep.errorMessage || null,
        }),
      }),
    });
  }
}
