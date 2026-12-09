import { redactSecrets } from '../../../config/crypto.js';

const SENSITIVE_KEY_RE = /(token|secret|password|apikey|api_key|authorization|auth_token|private_key|webhook_secret|signing_secret|credential|bearer)/i;

/**
 * Deeply redacts sensitive keys and known secret patterns before persisting or returning metadata.
 */
export function redactSensitiveObject(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value);
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveObject(item, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactSensitiveObject(val, seen);
    }
  }
  return out;
}

export function okResult({ provider, operation, data = null, cursor = null, hasMore = false, metadata = {} }) {
  return {
    success: true,
    provider,
    operation,
    data,
    errorCode: null,
    errorMessage: null,
    retryable: false,
    cursor,
    hasMore,
    metadata: {
      fixtureBacked: Boolean(metadata.fixtureBacked),
      ...metadata,
    },
  };
}

export function errorResult({
  provider,
  operation,
  errorCode = 'PROVIDER_ERROR',
  errorMessage = 'Provider operation failed',
  retryable = false,
  metadata = {},
}) {
  return {
    success: false,
    provider,
    operation,
    data: null,
    errorCode,
    errorMessage: redactSecrets(String(errorMessage || 'Provider operation failed')),
    retryable: Boolean(retryable),
    cursor: null,
    hasMore: false,
    metadata,
  };
}

export function unsupportedResult({ provider, operation, reason }) {
  return errorResult({
    provider,
    operation,
    errorCode: 'UNSUPPORTED_OPERATION',
    errorMessage: reason || `${provider} does not support operation '${operation}'.`,
    retryable: false,
  });
}

/**
 * Base contract implemented by every Phase H provider adapter.
 */
export class BaseProviderAdapter {
  constructor({ providerId, capabilities = [] }) {
    this.providerId = providerId;
    this.capabilities = capabilities;
  }

  validateConfiguration({ config = {}, credentials = {} }) {
    return okResult({
      provider: this.providerId,
      operation: 'validateConfiguration',
      data: { valid: true, configured: Object.keys(config).length > 0 || Object.keys(credentials).length > 0 },
    });
  }

  async testConnection() {
    return unsupportedResult({ provider: this.providerId, operation: 'testConnection' });
  }

  getCapabilities() {
    return okResult({
      provider: this.providerId,
      operation: 'getCapabilities',
      data: { providerId: this.providerId, capabilities: this.capabilities },
    });
  }

  async fetchInitialData() {
    return unsupportedResult({ provider: this.providerId, operation: 'fetchInitialData' });
  }

  async fetchIncrementalData() {
    return unsupportedResult({ provider: this.providerId, operation: 'fetchIncrementalData' });
  }

  async registerWebhook() {
    return unsupportedResult({ provider: this.providerId, operation: 'registerWebhook' });
  }

  verifyWebhook() {
    return unsupportedResult({ provider: this.providerId, operation: 'verifyWebhook' });
  }

  normalizeEvent() {
    return unsupportedResult({ provider: this.providerId, operation: 'normalizeEvent' });
  }

  async disconnect() {
    return okResult({
      provider: this.providerId,
      operation: 'disconnect',
      data: { disconnected: true },
    });
  }

  async getHealth({ integration }) {
    return okResult({
      provider: this.providerId,
      operation: 'getHealth',
      data: {
        status: integration?.status || 'NOT_CONFIGURED',
        healthStatus: integration?.healthStatus || integration?.status || 'NOT_CONFIGURED',
        lastCheckedAt: integration?.lastCheckedAt || null,
        lastSyncedAt: integration?.lastSyncedAt || null,
        lastErrorCode: integration?.lastErrorCode || null,
      },
    });
  }
}
