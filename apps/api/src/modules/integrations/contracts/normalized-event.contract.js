import crypto from 'node:crypto';
import { EVENT_SCHEMA_VERSION } from '@powerai/shared-schemas';
import { redactSensitiveObject } from './integration.contract.js';

/**
 * Builds a canonical provider-independent NormalizedIntegrationEvent payload.
 */
export function createNormalizedEvent({
  eventId,
  provider,
  eventType,
  projectId = null,
  externalProjectId = null,
  occurredAt = new Date().toISOString(),
  receivedAt = new Date().toISOString(),
  environment = 'production',
  resourceType = 'event',
  resourceId = null,
  severity = 'INFO',
  data = {},
  integrationId = null,
  metadata = {},
}) {
  const safeId = eventId || crypto.randomUUID();
  return {
    schemaVersion: EVENT_SCHEMA_VERSION,
    eventId: String(safeId),
    provider: String(provider).toUpperCase(),
    eventType: String(eventType),
    projectId,
    externalProjectId: externalProjectId ? String(externalProjectId) : null,
    occurredAt: new Date(occurredAt).toISOString(),
    receivedAt: new Date(receivedAt).toISOString(),
    environment: String(environment || 'production'),
    resourceType: String(resourceType || 'event'),
    resourceId: resourceId ? String(resourceId) : null,
    severity: String(severity || 'INFO').toUpperCase(),
    data: redactSensitiveObject(data || {}),
    source: {
      provider: String(provider).toUpperCase(),
      integrationId,
      ...metadata,
    },
  };
}

/**
 * Constant-time HMAC verification helper supporting optional prefix ('sha256=' etc.).
 */
export function verifyHmacSignature({
  rawBody,
  signatureHeader,
  secret,
  algorithm = 'sha256',
  prefix = '',
}) {
  if (!secret || !signatureHeader) return false;
  const normalizedSig = String(signatureHeader).trim();
  const payload = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody || {});
  const digest = crypto.createHmac(algorithm, secret).update(payload).digest('hex');
  const expected = prefix ? `${prefix}${digest}` : digest;

  const sigBuf = Buffer.from(normalizedSig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Rejects stale/replayed webhook timestamps outside maxSkewSeconds (default 5 minutes).
 */
export function verifyTimestampWindow(epochSecondsOrIso, maxSkewSeconds = 300) {
  if (!epochSecondsOrIso) return true;
  let tsMs = Number(epochSecondsOrIso);
  if (!Number.isNaN(tsMs) && tsMs < 1e12) {
    tsMs *= 1000;
  } else if (Number.isNaN(tsMs)) {
    tsMs = Date.parse(String(epochSecondsOrIso));
  }
  if (Number.isNaN(tsMs)) return false;
  return Math.abs(Date.now() - tsMs) <= maxSkewSeconds * 1000;
}
