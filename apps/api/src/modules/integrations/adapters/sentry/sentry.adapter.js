import {
  BaseProviderAdapter,
  errorResult,
  okResult,
  redactSensitiveObject,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent, verifyHmacSignature } from '../../contracts/normalized-event.contract.js';

export class SentryAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'SENTRY',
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
    const token = credentials.authToken || credentials.token || credentials.apiKey;
    const orgSlug = config.orgSlug;
    const projectSlug = config.projectSlug;
    if (!isFixture && (!token || !orgSlug || !projectSlug)) {
      return errorResult({
        provider: 'SENTRY',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'Sentry requires authToken, orgSlug, and projectSlug unless fixtureMode is enabled.',
      });
    }
    return okResult({
      provider: 'SENTRY',
      operation: 'validateConfiguration',
      data: { valid: true, fixtureBacked: isFixture, orgSlug: orgSlug || 'demo-org', projectSlug: projectSlug || 'demo-app' },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    if (config.fixtureMode) {
      return okResult({
        provider: 'SENTRY',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', orgSlug: config.orgSlug || 'demo-org', projectSlug: config.projectSlug || 'demo-app' },
        metadata: { fixtureBacked: true },
      });
    }

    const token = credentials.authToken || credentials.token || credentials.apiKey;
    const { orgSlug, projectSlug } = config;
    if (!token || !orgSlug || !projectSlug) {
      return errorResult({
        provider: 'SENTRY',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Sentry authToken, orgSlug, and projectSlug must be configured before connecting.',
      });
    }

    const baseUrl = String(config.baseUrl || 'https://sentry.io').replace(/\/$/, '');
    try {
      const res = await fetchImpl(`${baseUrl}/api/0/projects/${orgSlug}/${projectSlug}/`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 429 || res.status >= 500) {
        return errorResult({
          provider: 'SENTRY',
          operation: 'testConnection',
          errorCode: res.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE',
          errorMessage: `Sentry returned HTTP ${res.status}`,
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'SENTRY',
          operation: 'testConnection',
          errorCode: 'AUTH_FAILED',
          errorMessage: `Sentry project verification failed (${res.status})`,
        });
      }
      const proj = await res.json();
      return okResult({
        provider: 'SENTRY',
        operation: 'testConnection',
        data: { connected: true, externalProjectId: String(proj.id || projectSlug), slug: proj.slug },
      });
    } catch (err) {
      return errorResult({
        provider: 'SENTRY',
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
      const issues = [
        {
          id: cursor?.lastIssueId ? 'sentry-issue-902' : 'sentry-issue-901',
          title: 'TypeError: Cannot read properties of undefined (reading totalPrice)',
          culprit: 'src/services/checkout.js in calculateOrderTotal',
          level: 'error',
          status: cursor?.lastIssueId ? 'regressed' : 'unresolved',
          count: cursor?.lastIssueId ? 42 : 128,
          userCount: 19,
          release: '2026.12.08-rc1',
          environment: env,
          filePath: 'src/services/checkout.js',
          line: 48,
        },
      ];
      const events = issues.map((issue) =>
        createNormalizedEvent({
          eventId: issue.id,
          provider: 'SENTRY',
          eventType: issue.status === 'regressed' ? 'issue.regressed' : 'issue.created',
          projectId,
          externalProjectId: config.projectSlug || 'demo-app',
          environment: issue.environment,
          resourceType: 'issue',
          resourceId: issue.id,
          severity: issue.level === 'fatal' ? 'CRITICAL' : 'HIGH',
          integrationId: integration?.id || null,
          data: {
            ...issue,
            errorRatePct: 2.4,
            fixtureBacked: true,
          },
          metadata: { fixtureBacked: true, syncMode: mode },
        })
      );
      const metrics = [
        {
          name: 'sentry_error_events',
          category: 'RELIABILITY',
          direction: 'LOWER_IS_BETTER',
          unit: 'count',
          value: events.reduce((acc, e) => acc + Number(e.data.count || 1), 0),
          environment: env,
          source: 'SENTRY',
          dedupeKey: `sentry-sync-${events[0].eventId}-${mode}`,
          metadata: { fixtureBacked: true },
        },
      ];
      return okResult({
        provider: 'SENTRY',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics },
        cursor: { lastSyncedAt: new Date().toISOString(), lastIssueId: issues[0].id },
        hasMore: false,
        metadata: { fixtureBacked: true },
      });
    }

    const token = credentials.authToken || credentials.token || credentials.apiKey;
    const { orgSlug, projectSlug } = config;
    if (!token || !orgSlug || !projectSlug) {
      return errorResult({
        provider: 'SENTRY',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Sentry credentials missing; reporting NOT_CONFIGURED without fabricating live data.',
      });
    }

    const baseUrl = String(config.baseUrl || 'https://sentry.io').replace(/\/$/, '');
    const cursorParam = mode === 'INCREMENTAL' && cursor?.nextCursor ? `&cursor=${encodeURIComponent(cursor.nextCursor)}` : '';
    try {
      const res = await fetchImpl(`${baseUrl}/api/0/projects/${orgSlug}/${projectSlug}/issues/?query=is:unresolved${cursorParam}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 429) {
        return errorResult({
          provider: 'SENTRY',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'RATE_LIMITED',
          errorMessage: 'Sentry rate limit exceeded',
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'SENTRY',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'SYNC_FAILED',
          errorMessage: `Sentry API returned ${res.status}`,
          retryable: res.status >= 500,
        });
      }
      const issues = await res.json();
      const events = (Array.isArray(issues) ? issues : []).map((issue) =>
        createNormalizedEvent({
          eventId: `sentry-${issue.id}`,
          provider: 'SENTRY',
          eventType: issue.isRegression ? 'issue.regressed' : 'issue.created',
          projectId,
          externalProjectId: projectSlug,
          occurredAt: issue.lastSeen || new Date().toISOString(),
          environment: env,
          resourceType: 'issue',
          resourceId: String(issue.id),
          severity: issue.level === 'fatal' ? 'CRITICAL' : issue.level === 'error' ? 'HIGH' : 'MEDIUM',
          integrationId: integration?.id || null,
          data: redactSensitiveObject({
            title: issue.title,
            culprit: issue.culprit,
            level: issue.level,
            status: issue.status,
            count: Number(issue.count || 1),
            userCount: Number(issue.userCount || 0),
            permalink: issue.permalink,
          }),
        })
      );
      return okResult({
        provider: 'SENTRY',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics: [] },
        cursor: { lastSyncedAt: new Date().toISOString() },
        hasMore: false,
      });
    } catch (err) {
      return errorResult({
        provider: 'SENTRY',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  async registerWebhook({ config = {}, webhookUrl, events = ['issue.created', 'issue.resolved', 'issue.regressed'] }) {
    return okResult({
      provider: 'SENTRY',
      operation: 'registerWebhook',
      data: {
        registered: Boolean(config.fixtureMode),
        endpointUrl: webhookUrl,
        subscribedEvents: events,
      },
      metadata: { fixtureBacked: Boolean(config.fixtureMode) },
    });
  }

  verifyWebhook({ headers = {}, rawBody, secret }) {
    const sig = headers['sentry-hook-signature'] || headers['Sentry-Hook-Signature'];
    const valid = verifyHmacSignature({ rawBody, signatureHeader: sig, secret, algorithm: 'sha256' });
    return { valid, reason: valid ? null : 'Invalid sentry-hook-signature header' };
  }

  normalizeEvent({ headers = {}, payload = {}, projectId = null, integrationId = null }) {
    const resource = headers['sentry-hook-resource'] || 'issue';
    const action = payload.action || 'created';
    const issue = payload.data?.issue || payload.data?.event || payload;
    const eventType = `${resource}.${action}`;
    return okResult({
      provider: 'SENTRY',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: issue?.id || payload.event_id || payload.id,
        provider: 'SENTRY',
        eventType,
        projectId,
        externalProjectId: issue?.project?.slug || payload.project_slug || null,
        environment: issue?.environment || payload.environment || 'production',
        resourceType: resource,
        resourceId: String(issue?.id || payload.id || 'unknown'),
        severity: issue?.level === 'fatal' ? 'CRITICAL' : 'HIGH',
        integrationId,
        data: redactSensitiveObject({
          title: issue?.title || payload.message || 'Sentry error event',
          culprit: issue?.culprit || null,
          filePath: issue?.metadata?.filename || issue?.culprit || null,
          count: Number(issue?.count || 1),
          status: issue?.status || action,
          release: issue?.release?.version || payload.release || null,
        }),
      }),
    });
  }
}
