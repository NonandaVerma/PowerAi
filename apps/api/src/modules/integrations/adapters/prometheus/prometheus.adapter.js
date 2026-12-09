import {
  BaseProviderAdapter,
  errorResult,
  okResult,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent, verifyHmacSignature } from '../../contracts/normalized-event.contract.js';

const DEFAULT_PROM_QUERIES = [
  { metricName: 'cpu_utilization', promql: 'avg(rate(process_cpu_seconds_total[5m])) * 100', category: 'INFRASTRUCTURE', direction: 'TARGET_RANGE', unit: '%' },
  { metricName: 'memory_utilization', promql: '(node_memory_Active_bytes / node_memory_MemTotal_bytes) * 100', category: 'INFRASTRUCTURE', direction: 'LOWER_IS_BETTER', unit: '%' },
  { metricName: 'api_latency', promql: 'histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le)) * 1000', category: 'PERFORMANCE', direction: 'LOWER_IS_BETTER', unit: 'ms' },
  { metricName: 'error_rate', promql: 'sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) * 100', category: 'RELIABILITY', direction: 'LOWER_IS_BETTER', unit: '%' },
  { metricName: 'requests_per_second', promql: 'sum(rate(http_requests_total[5m]))', category: 'PERFORMANCE', direction: 'HIGHER_IS_BETTER', unit: 'rps' },
];

export function validatePromqlExpression(expr) {
  if (!expr || typeof expr !== 'string' || !expr.trim()) return false;
  if (expr.length > 512) return false;
  if (/[\n\r;]/.test(expr)) return false;
  return /^[a-zA-Z0-9_:{}()[\]=!~"',.*/+\-\s<>]+$/.test(expr);
}

export class PrometheusAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'PROMETHEUS',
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

  validateConfiguration({ config = {} }) {
    const isFixture = Boolean(config.fixtureMode);
    if (!isFixture && !config.baseUrl) {
      return errorResult({
        provider: 'PROMETHEUS',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'Prometheus baseUrl is required unless fixtureMode is enabled.',
      });
    }
    const queries = Array.isArray(config.queries) && config.queries.length > 0 ? config.queries : DEFAULT_PROM_QUERIES;
    for (const q of queries) {
      const expr = typeof q === 'string' ? q : q.promql || q.query;
      if (!validatePromqlExpression(expr)) {
        return errorResult({
          provider: 'PROMETHEUS',
          operation: 'validateConfiguration',
          errorCode: 'INVALID_PROMQL_QUERY',
          errorMessage: `Invalid or unsafe PromQL expression for metric '${q?.metricName || 'unknown'}'.`,
        });
      }
    }
    return okResult({
      provider: 'PROMETHEUS',
      operation: 'validateConfiguration',
      data: { valid: true, fixtureBacked: isFixture, queryCount: queries.length },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    if (config.fixtureMode) {
      return okResult({
        provider: 'PROMETHEUS',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', version: '2.53.0-fixture' },
        metadata: { fixtureBacked: true },
      });
    }
    if (!config.baseUrl) {
      return errorResult({
        provider: 'PROMETHEUS',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Prometheus baseUrl is missing; reporting NOT_CONFIGURED.',
      });
    }

    const headers = {};
    if (credentials.bearerToken || credentials.token) {
      headers.Authorization = `Bearer ${credentials.bearerToken || credentials.token}`;
    }

    const baseUrl = String(config.baseUrl).replace(/\/$/, '');
    try {
      const res = await fetchImpl(`${baseUrl}/api/v1/status/buildinfo`, { headers });
      if (res.status === 429 || res.status >= 500) {
        return errorResult({
          provider: 'PROMETHEUS',
          operation: 'testConnection',
          errorCode: res.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE',
          errorMessage: `Prometheus returned HTTP ${res.status}`,
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'PROMETHEUS',
          operation: 'testConnection',
          errorCode: 'AUTH_FAILED',
          errorMessage: `Prometheus status check failed (${res.status})`,
        });
      }
      const json = await res.json();
      return okResult({
        provider: 'PROMETHEUS',
        operation: 'testConnection',
        data: { connected: true, version: json.data?.version || 'unknown' },
      });
    } catch (err) {
      return errorResult({
        provider: 'PROMETHEUS',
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
    const configuredQueries = Array.isArray(config.queries) && config.queries.length > 0 ? config.queries : DEFAULT_PROM_QUERIES;

    if (config.fixtureMode) {
      const nowIso = new Date().toISOString();
      const fixtureValues = {
        cpu_utilization: cursor?.lastSyncedAt ? 41.2 : 44.8,
        memory_utilization: cursor?.lastSyncedAt ? 56.1 : 58.4,
        api_latency: cursor?.lastSyncedAt ? 235.0 : 285.0,
        error_rate: cursor?.lastSyncedAt ? 0.35 : 0.42,
        requests_per_second: cursor?.lastSyncedAt ? 148.0 : 132.5,
      };
      const metrics = [];
      const events = [];
      for (const q of configuredQueries) {
        const name = q.metricName || q.name || 'custom_prom_metric';
        const val = fixtureValues[name] ?? 1.0;
        metrics.push({
          name,
          category: q.category || 'INFRASTRUCTURE',
          direction: q.direction || 'LOWER_IS_BETTER',
          unit: q.unit || 'count',
          value: val,
          timestamp: nowIso,
          environment: env,
          source: 'PROMETHEUS',
          dedupeKey: `prom-${name}-${mode}-${Date.now()}`,
          metadata: { promql: q.promql || q.query, fixtureBacked: true },
        });
        events.push(
          createNormalizedEvent({
            eventId: `prom-sample-${name}-${Date.now()}`,
            provider: 'PROMETHEUS',
            eventType: 'prometheus.metric.sample',
            projectId,
            environment: env,
            resourceType: 'metric_series',
            resourceId: name,
            severity: 'INFO',
            integrationId: integration?.id || null,
            data: { metricName: name, value: val, unit: q.unit || 'count', promql: q.promql || q.query, fixtureBacked: true },
            metadata: { fixtureBacked: true },
          })
        );
      }
      return okResult({
        provider: 'PROMETHEUS',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics },
        cursor: { lastSyncedAt: nowIso },
        hasMore: false,
        metadata: { fixtureBacked: true },
      });
    }

    if (!config.baseUrl) {
      return errorResult({
        provider: 'PROMETHEUS',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Prometheus baseUrl missing; reporting NOT_CONFIGURED.',
      });
    }

    const baseUrl = String(config.baseUrl).replace(/\/$/, '');
    const headers = {};
    if (credentials.bearerToken || credentials.token) {
      headers.Authorization = `Bearer ${credentials.bearerToken || credentials.token}`;
    }

    const metrics = [];
    const events = [];
    for (const q of configuredQueries) {
      const expr = q.promql || q.query;
      if (!validatePromqlExpression(expr)) {
        return errorResult({
          provider: 'PROMETHEUS',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'INVALID_PROMQL_QUERY',
          errorMessage: `Invalid PromQL query for ${q.metricName}`,
        });
      }
      try {
        const res = await fetchImpl(`${baseUrl}/api/v1/query?query=${encodeURIComponent(expr)}`, { headers });
        if (!res.ok) continue;
        const json = await res.json();
        const firstVec = json.data?.result?.[0];
        const rawNum = firstVec ? Number(firstVec.value?.[1]) : null;
        if (rawNum === null || Number.isNaN(rawNum)) continue;
        const tsIso = new Date().toISOString();
        metrics.push({
          name: q.metricName,
          category: q.category || 'INFRASTRUCTURE',
          direction: q.direction || 'LOWER_IS_BETTER',
          unit: q.unit || 'count',
          value: rawNum,
          timestamp: tsIso,
          environment: env,
          source: 'PROMETHEUS',
          dedupeKey: `prom-${q.metricName}-${tsIso}`,
          tags: firstVec.metric || {},
        });
        events.push(
          createNormalizedEvent({
            eventId: `prom-${q.metricName}-${tsIso}`,
            provider: 'PROMETHEUS',
            eventType: 'prometheus.metric.sample',
            projectId,
            environment: env,
            resourceType: 'metric_series',
            resourceId: q.metricName,
            severity: 'INFO',
            integrationId: integration?.id || null,
            data: { metricName: q.metricName, value: rawNum, labels: firstVec.metric || {} },
          })
        );
      } catch {
        // continue other configured queries cleanly
      }
    }

    return okResult({
      provider: 'PROMETHEUS',
      operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
      data: { events, metrics },
      cursor: { lastSyncedAt: new Date().toISOString() },
      hasMore: false,
    });
  }

  verifyWebhook({ headers = {}, rawBody, secret }) {
    const sig = headers['x-prometheus-signature'] || headers['X-Alertmanager-Signature'];
    if (!secret && !sig) return { valid: true, reason: 'Alertmanager unsigned local endpoint' };
    const valid = verifyHmacSignature({ rawBody, signatureHeader: sig, secret, algorithm: 'sha256' });
    return { valid, reason: valid ? null : 'Invalid Alertmanager signature header' };
  }

  normalizeEvent({ payload = {}, projectId = null, integrationId = null }) {
    const alert = payload.alerts?.[0] || payload;
    return okResult({
      provider: 'PROMETHEUS',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: alert.fingerprint || payload.groupKey || payload.id,
        provider: 'PROMETHEUS',
        eventType: payload.status === 'resolved' ? 'alertmanager.resolved' : 'alertmanager.firing',
        projectId,
        environment: alert.labels?.environment || 'production',
        resourceType: 'alert',
        resourceId: String(alert.labels?.alertname || alert.fingerprint || 'prometheus_alert'),
        severity: String(alert.labels?.severity || 'HIGH').toUpperCase(),
        integrationId,
        data: {
          alertName: alert.labels?.alertname || 'PrometheusAlert',
          status: payload.status || alert.status || 'firing',
          summary: alert.annotations?.summary || null,
          labels: alert.labels || {},
        },
      }),
    });
  }
}
