import {
  BaseProviderAdapter,
  errorResult,
  okResult,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent, verifyHmacSignature } from '../../contracts/normalized-event.contract.js';

const PII_KEYS = new Set([
  'email',
  'ip',
  '$ip',
  'distinct_id',
  'user_id',
  'userId',
  'phone',
  'phoneNumber',
  'address',
  'ssn',
  'person',
  'name',
  'firstName',
  'lastName',
]);

function stripPiiFields(input) {
  if (!input || typeof input !== 'object') return input;
  if (Array.isArray(input)) return input.map(stripPiiFields);
  const clean = {};
  for (const [k, v] of Object.entries(input)) {
    if (PII_KEYS.has(k) || k.startsWith('$geoip_')) {
      clean[k] = '[REDACTED_PII]';
    } else {
      clean[k] = typeof v === 'object' ? stripPiiFields(v) : v;
    }
  }
  return clean;
}

export class PostHogAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'POSTHOG',
      capabilities: [
        'validateConfiguration',
        'testConnection',
        'fetchInitialData',
        'fetchIncrementalData',
        'verifyWebhook',
        'normalizeEvent',
      ],
    });
  }

  validateConfiguration({ config = {}, credentials = {} }) {
    const isFixture = Boolean(config.fixtureMode);
    const apiKey = credentials.apiKey || credentials.personalApiKey || credentials.token;
    const projectId = config.projectId;
    if (!isFixture && (!apiKey || !projectId)) {
      return errorResult({
        provider: 'POSTHOG',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'PostHog requires apiKey and projectId unless fixtureMode is enabled.',
      });
    }
    return okResult({
      provider: 'POSTHOG',
      operation: 'validateConfiguration',
      data: {
        valid: true,
        fixtureBacked: isFixture,
        stripUserProperties: config.stripUserProperties !== false,
        allowedCategories: config.allowedCategories || ['trends', 'funnels', 'retention'],
      },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    if (config.fixtureMode) {
      return okResult({
        provider: 'POSTHOG',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', projectId: config.projectId || 'ph-demo-1' },
        metadata: { fixtureBacked: true },
      });
    }

    const apiKey = credentials.apiKey || credentials.personalApiKey || credentials.token;
    const externalProjectId = config.projectId;
    if (!apiKey || !externalProjectId) {
      return errorResult({
        provider: 'POSTHOG',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'PostHog apiKey and projectId must be configured before connecting.',
      });
    }

    const host = String(config.host || 'https://app.posthog.com').replace(/\/$/, '');
    try {
      const res = await fetchImpl(`${host}/api/projects/${externalProjectId}/`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (res.status === 429 || res.status >= 500) {
        return errorResult({
          provider: 'POSTHOG',
          operation: 'testConnection',
          errorCode: res.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE',
          errorMessage: `PostHog returned HTTP ${res.status}`,
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'POSTHOG',
          operation: 'testConnection',
          errorCode: 'AUTH_FAILED',
          errorMessage: `PostHog authentication failed (${res.status})`,
        });
      }
      const data = await res.json();
      return okResult({
        provider: 'POSTHOG',
        operation: 'testConnection',
        data: { connected: true, externalProjectId: String(data.id || externalProjectId), name: data.name },
      });
    } catch (err) {
      return errorResult({
        provider: 'POSTHOG',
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
      const conversion = cursor?.lastSyncedAt ? 74.5 : 68.2;
      const abandonment = 100 - conversion;
      const events = [
        createNormalizedEvent({
          eventId: `ph-funnel-${mode.toLowerCase()}-1`,
          provider: 'POSTHOG',
          eventType: 'funnel.drop_off',
          projectId,
          externalProjectId: config.projectId || 'ph-demo-1',
          environment: env,
          resourceType: 'funnel_aggregate',
          resourceId: 'checkout_funnel',
          severity: abandonment > 30 ? 'MEDIUM' : 'INFO',
          integrationId: integration?.id || null,
          data: {
            funnelName: 'checkout_funnel',
            checkoutCompletionRatePct: conversion,
            funnelAbandonmentRatePct: abandonment,
            dropOffStep: 'payment_submit',
            sampleSize: 1240,
            piiRedacted: true,
            fixtureBacked: true,
          },
          metadata: { fixtureBacked: true, syncMode: mode },
        }),
      ];
      const metrics = [
        {
          name: 'checkout_completion_rate',
          category: 'PRODUCT_UX',
          direction: 'HIGHER_IS_BETTER',
          unit: '%',
          value: conversion,
          environment: env,
          source: 'POSTHOG',
          dedupeKey: `posthog-checkout-completion-${mode}-${Date.now()}`,
          metadata: { fixtureBacked: true },
        },
        {
          name: 'funnel_abandonment_rate',
          category: 'PRODUCT_UX',
          direction: 'LOWER_IS_BETTER',
          unit: '%',
          value: abandonment,
          environment: env,
          source: 'POSTHOG',
          dedupeKey: `posthog-abandonment-${mode}-${Date.now()}`,
          metadata: { fixtureBacked: true },
        },
      ];
      return okResult({
        provider: 'POSTHOG',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics },
        cursor: { lastSyncedAt: new Date().toISOString() },
        hasMore: false,
        metadata: { fixtureBacked: true },
      });
    }

    const apiKey = credentials.apiKey || credentials.personalApiKey || credentials.token;
    const externalProjectId = config.projectId;
    if (!apiKey || !externalProjectId) {
      return errorResult({
        provider: 'POSTHOG',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'PostHog credentials missing; reporting NOT_CONFIGURED.',
      });
    }

    const host = String(config.host || 'https://app.posthog.com').replace(/\/$/, '');
    try {
      const res = await fetchImpl(`${host}/api/projects/${externalProjectId}/insights/?limit=10`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (res.status === 429) {
        return errorResult({
          provider: 'POSTHOG',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'RATE_LIMITED',
          errorMessage: 'PostHog rate limit exceeded',
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'POSTHOG',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'SYNC_FAILED',
          errorMessage: `PostHog insights request failed (${res.status})`,
          retryable: res.status >= 500,
        });
      }
      const body = await res.json();
      const events = (body.results || []).map((insight) =>
        createNormalizedEvent({
          eventId: `ph-insight-${insight.id}`,
          provider: 'POSTHOG',
          eventType: 'insight.aggregate',
          projectId,
          externalProjectId: String(externalProjectId),
          environment: env,
          resourceType: 'insight',
          resourceId: String(insight.id),
          severity: 'INFO',
          integrationId: integration?.id || null,
          data: stripPiiFields({
            name: insight.name || insight.derived_name,
            filters: insight.filters || {},
            lastRefresh: insight.last_refresh || null,
          }),
        })
      );
      return okResult({
        provider: 'POSTHOG',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics: [] },
        cursor: { lastSyncedAt: new Date().toISOString() },
        hasMore: false,
      });
    } catch (err) {
      return errorResult({
        provider: 'POSTHOG',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  verifyWebhook({ headers = {}, rawBody, secret }) {
    const sig = headers['x-posthog-signature'] || headers['X-PostHog-Signature'];
    if (!secret && !sig) {
      return { valid: true, reason: 'No webhook secret configured on PostHog endpoint' };
    }
    const valid = verifyHmacSignature({ rawBody, signatureHeader: sig, secret, algorithm: 'sha256' });
    return { valid, reason: valid ? null : 'Invalid x-posthog-signature header' };
  }

  normalizeEvent({ payload = {}, projectId = null, integrationId = null }) {
    const cleanData = stripPiiFields(payload.properties || payload.data || payload);
    return okResult({
      provider: 'POSTHOG',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: payload.uuid || payload.eventId || payload.id,
        provider: 'POSTHOG',
        eventType: payload.event || payload.eventType || 'product.signal',
        projectId,
        externalProjectId: payload.project_id ? String(payload.project_id) : null,
        environment: payload.environment || 'production',
        resourceType: 'product_signal',
        resourceId: String(payload.event || payload.uuid || 'signal'),
        severity: Number(cleanData.abandonmentRate || 0) > 35 ? 'HIGH' : 'INFO',
        integrationId,
        data: cleanData,
      }),
    });
  }
}
