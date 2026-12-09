import crypto from 'node:crypto';
import {
  BaseProviderAdapter,
  errorResult,
  okResult,
  redactSensitiveObject,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent, verifyTimestampWindow } from '../../contracts/normalized-event.contract.js';

export function formatSlackNotificationPayload({
  type = 'INFO',
  title,
  summary,
  projectName = null,
  environment = null,
  linkUrl = null,
  metadata = {},
}) {
  return {
    text: `[PowerAI · ${type}] ${title}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `[${type}] ${title}` },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${summary}${projectName ? `\n*Project:* ${projectName}` : ''}${environment ? `\n*Environment:* ${environment}` : ''}${linkUrl ? `\n<${linkUrl}|Open in PowerAI>` : ''}`,
        },
      },
    ],
    metadata: redactSensitiveObject(metadata),
  };
}

export class SlackAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'SLACK',
      capabilities: [
        'validateConfiguration',
        'testConnection',
        'verifyWebhook',
        'normalizeEvent',
        'sendNotification',
      ],
    });
  }

  validateConfiguration({ config = {}, credentials = {} }) {
    const isFixture = Boolean(config.fixtureMode);
    const hasCreds = Boolean(credentials.botToken || credentials.webhookUrl || credentials.token);
    if (!isFixture && !hasCreds) {
      return errorResult({
        provider: 'SLACK',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'Slack requires botToken or webhookUrl unless fixtureMode is enabled.',
      });
    }
    return okResult({
      provider: 'SLACK',
      operation: 'validateConfiguration',
      data: { valid: true, fixtureBacked: isFixture, defaultChannel: config.defaultChannel || '#engineering-alerts' },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    if (config.fixtureMode) {
      return okResult({
        provider: 'SLACK',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', workspace: 'PowerAI Fixture Workspace', channel: config.defaultChannel || '#engineering' },
        metadata: { fixtureBacked: true },
      });
    }

    const botToken = credentials.botToken || credentials.token;
    const webhookUrl = credentials.webhookUrl;
    if (!botToken && !webhookUrl) {
      return errorResult({
        provider: 'SLACK',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Slack botToken or webhookUrl missing; reporting NOT_CONFIGURED.',
      });
    }

    if (botToken) {
      try {
        const res = await fetchImpl('https://slack.com/api/auth.test', {
          method: 'POST',
          headers: { Authorization: `Bearer ${botToken}`, 'Content-Type': 'application/json' },
        });
        const body = await res.json();
        if (!res.ok || !body.ok) {
          return errorResult({
            provider: 'SLACK',
            operation: 'testConnection',
            errorCode: 'AUTH_FAILED',
            errorMessage: `Slack auth.test failed (${body.error || res.status})`,
          });
        }
        return okResult({
          provider: 'SLACK',
          operation: 'testConnection',
          data: { connected: true, team: body.team, user: body.user },
        });
      } catch (err) {
        return errorResult({
          provider: 'SLACK',
          operation: 'testConnection',
          errorCode: 'NETWORK_ERROR',
          errorMessage: err.message,
          retryable: true,
        });
      }
    }

    return okResult({
      provider: 'SLACK',
      operation: 'testConnection',
      data: { connected: true, mode: 'INCOMING_WEBHOOK', channel: config.defaultChannel || 'configured' },
    });
  }

  async sendNotification({ config = {}, credentials = {}, notification = {}, fetchImpl = fetch }) {
    const formatted = formatSlackNotificationPayload(notification);
    if (config.fixtureMode) {
      return okResult({
        provider: 'SLACK',
        operation: 'sendNotification',
        data: {
          delivered: true,
          mode: 'FIXTURE',
          channel: config.defaultChannel || '#powerai-alerts',
          messagePreview: formatted.text,
          blocksCount: formatted.blocks.length,
        },
        metadata: { fixtureBacked: true },
      });
    }

    const botToken = credentials.botToken || credentials.token;
    const webhookUrl = credentials.webhookUrl;
    if (!botToken && !webhookUrl) {
      return errorResult({
        provider: 'SLACK',
        operation: 'sendNotification',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'Slack credentials not configured.',
      });
    }

    try {
      if (webhookUrl) {
        const res = await fetchImpl(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formatted),
        });
        if (!res.ok) {
          return errorResult({
            provider: 'SLACK',
            operation: 'sendNotification',
            errorCode: 'DELIVERY_FAILED',
            errorMessage: `Slack webhook returned HTTP ${res.status}`,
            retryable: res.status === 429 || res.status >= 500,
          });
        }
        return okResult({
          provider: 'SLACK',
          operation: 'sendNotification',
          data: { delivered: true, transport: 'webhook' },
        });
      }

      const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: { Authorization: `Bearer ${botToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: notification.channel || config.defaultChannel,
          text: formatted.text,
          blocks: formatted.blocks,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        return errorResult({
          provider: 'SLACK',
          operation: 'sendNotification',
          errorCode: 'DELIVERY_FAILED',
          errorMessage: `Slack postMessage failed (${json.error || res.status})`,
          retryable: res.status === 429 || res.status >= 500,
        });
      }
      return okResult({
        provider: 'SLACK',
        operation: 'sendNotification',
        data: { delivered: true, transport: 'bot', ts: json.ts, channel: json.channel },
      });
    } catch (err) {
      return errorResult({
        provider: 'SLACK',
        operation: 'sendNotification',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  verifyWebhook({ headers = {}, rawBody, secret }) {
    const sig = headers['x-slack-signature'] || headers['X-Slack-Signature'];
    const ts = headers['x-slack-request-timestamp'] || headers['X-Slack-Request-Timestamp'];
    if (!secret || !sig || !ts) {
      return { valid: false, reason: 'Missing Slack signing secret, x-slack-signature, or timestamp' };
    }
    if (!verifyTimestampWindow(ts, 300)) {
      return { valid: false, reason: 'Slack request timestamp expired (replay protection)' };
    }
    const baseString = `v0:${ts}:${typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody)}`;
    const expected = 'v0=' + crypto.createHmac('sha256', secret).update(baseString).digest('hex');
    const a = Buffer.from(String(sig));
    const b = Buffer.from(expected);
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    return { valid, reason: valid ? null : 'Invalid Slack HMAC signature' };
  }

  normalizeEvent({ payload = {}, projectId = null, integrationId = null }) {
    const eventType = payload.event?.type || payload.type || 'slack.message';
    const text = String(payload.event?.text || payload.text || '');
    const attemptsApproval = /\b(approve|merge|ship)\b/i.test(text) || Boolean(payload.actions);

    return okResult({
      provider: 'SLACK',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: payload.event_id || payload.trigger_id || payload.id,
        provider: 'SLACK',
        eventType: attemptsApproval ? 'interaction.blocked_auto_approve' : eventType,
        projectId,
        environment: 'slack',
        resourceType: 'slack_message',
        resourceId: String(payload.event?.ts || payload.channel?.id || 'message'),
        severity: attemptsApproval ? 'MEDIUM' : 'INFO',
        integrationId,
        data: redactSensitiveObject({
          channel: payload.event?.channel || payload.channel?.id || null,
          text,
          autoApprovalBlocked: attemptsApproval,
          securityNote: attemptsApproval
            ? 'Slack messages cannot bypass PowerAI explicit human approval gates.'
            : null,
        }),
      }),
    });
  }
}
