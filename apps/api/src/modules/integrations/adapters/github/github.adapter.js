import {
  BaseProviderAdapter,
  errorResult,
  okResult,
  redactSensitiveObject,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent } from '../../contracts/normalized-event.contract.js';
import { verifyGitHubSignature } from '../../../../config/crypto.js';

export class GitHubAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'GITHUB',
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
    const token = credentials.token || credentials.accessToken;
    const isFixture = Boolean(config.fixtureMode);
    if (!token && !isFixture) {
      return errorResult({
        provider: 'GITHUB',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'GitHub token or accessToken is required unless fixtureMode is enabled.',
      });
    }
    return okResult({
      provider: 'GITHUB',
      operation: 'validateConfiguration',
      data: { valid: true, fixtureBacked: isFixture, owner: config.owner || null, repo: config.repo || null },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    if (config.fixtureMode) {
      return okResult({
        provider: 'GITHUB',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', login: 'fixture-github-bot', scopes: ['repo'] },
        metadata: { fixtureBacked: true },
      });
    }

    const token = credentials.token || credentials.accessToken;
    if (!token) {
      return errorResult({
        provider: 'GITHUB',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'GitHub integration requires an encrypted PAT or OAuth token.',
      });
    }

    const apiBase = String(config.apiBaseUrl || 'https://api.github.com').replace(/\/$/, '');
    try {
      const res = await fetchImpl(`${apiBase}/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PowerAI-Platform',
        },
      });
      if (res.status === 429 || res.status >= 500) {
        return errorResult({
          provider: 'GITHUB',
          operation: 'testConnection',
          errorCode: res.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE',
          errorMessage: `GitHub API returned ${res.status}`,
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'GITHUB',
          operation: 'testConnection',
          errorCode: 'AUTH_FAILED',
          errorMessage: `GitHub authentication failed (${res.status})`,
        });
      }
      const user = await res.json();
      const scopeHeader = res.headers?.get?.('x-oauth-scopes') || '';
      const scopes = scopeHeader ? scopeHeader.split(',').map((s) => s.trim()).filter(Boolean) : [];
      return okResult({
        provider: 'GITHUB',
        operation: 'testConnection',
        data: { connected: true, login: user.login, name: user.name, scopes },
      });
    } catch (err) {
      return errorResult({
        provider: 'GITHUB',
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
    if (config.fixtureMode) {
      const repoSlug = `${config.owner || 'acme'}/${config.repo || 'powerai-app'}`;
      const since = cursor?.lastSyncedAt || null;
      const items = [
        createNormalizedEvent({
          eventId: `gh-commit-${since ? 'inc' : 'init'}-1`,
          provider: 'GITHUB',
          eventType: 'push',
          projectId,
          externalProjectId: repoSlug,
          resourceType: 'commit',
          resourceId: since ? 'def987654321' : 'abc123456789',
          severity: 'INFO',
          integrationId: integration?.id || null,
          data: {
            repository: repoSlug,
            branch: 'main',
            commitSha: since ? 'def987654321' : 'abc123456789',
            message: since ? 'fix: bound retry timeout on worker queue' : 'feat: initial checkout route',
            deploymentState: 'NOT_DEPLOYED',
            fixtureBacked: true,
          },
          metadata: { fixtureBacked: true, syncMode: mode },
        }),
        createNormalizedEvent({
          eventId: `gh-pr-${since ? 'inc' : 'init'}-101`,
          provider: 'GITHUB',
          eventType: 'pull_request.merged',
          projectId,
          externalProjectId: repoSlug,
          resourceType: 'pull_request',
          resourceId: '101',
          severity: 'INFO',
          integrationId: integration?.id || null,
          data: {
            repository: repoSlug,
            prNumber: 101,
            title: 'Optimize DB pooling configuration',
            merged: true,
            mergeCommitSha: 'feed1234beef',
            deploymentState: 'NOT_DEPLOYED',
            fixtureBacked: true,
          },
          metadata: { fixtureBacked: true, syncMode: mode },
        }),
      ];
      return okResult({
        provider: 'GITHUB',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events: items, metrics: [] },
        cursor: { lastSyncedAt: new Date().toISOString(), page: 1 },
        hasMore: false,
        metadata: { fixtureBacked: true },
      });
    }

    const token = credentials.token || credentials.accessToken;
    if (!token) {
      return errorResult({
        provider: 'GITHUB',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'GitHub token is missing; cannot sync live repository events.',
      });
    }

    const owner = config.owner;
    const repo = config.repo;
    if (!owner || !repo) {
      return errorResult({
        provider: 'GITHUB',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'INVALID_CONFIGURATION',
        errorMessage: 'GitHub owner and repo configuration are required for live sync.',
      });
    }

    const apiBase = String(config.apiBaseUrl || 'https://api.github.com').replace(/\/$/, '');
    const sinceQuery = mode === 'INCREMENTAL' && cursor?.lastSyncedAt ? `&since=${encodeURIComponent(cursor.lastSyncedAt)}` : '';
    try {
      const res = await fetchImpl(`${apiBase}/repos/${owner}/${repo}/commits?per_page=20${sinceQuery}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PowerAI-Platform',
        },
      });
      if (res.status === 429 || res.status === 403) {
        return errorResult({
          provider: 'GITHUB',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'RATE_LIMITED',
          errorMessage: `GitHub API returned ${res.status}`,
          retryable: true,
        });
      }
      if (!res.ok) {
        return errorResult({
          provider: 'GITHUB',
          operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
          errorCode: 'SYNC_FAILED',
          errorMessage: `GitHub commits request failed (${res.status})`,
          retryable: res.status >= 500,
        });
      }
      const commits = await res.json();
      const events = (Array.isArray(commits) ? commits : []).map((c) =>
        createNormalizedEvent({
          eventId: `gh-commit-${c.sha}`,
          provider: 'GITHUB',
          eventType: 'push',
          projectId,
          externalProjectId: `${owner}/${repo}`,
          occurredAt: c.commit?.author?.date || new Date().toISOString(),
          resourceType: 'commit',
          resourceId: c.sha,
          severity: 'INFO',
          integrationId: integration?.id || null,
          data: {
            repository: `${owner}/${repo}`,
            commitSha: c.sha,
            message: c.commit?.message || '',
            author: c.commit?.author?.name || null,
            deploymentState: 'NOT_DEPLOYED',
          },
        })
      );
      return okResult({
        provider: 'GITHUB',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        data: { events, metrics: [] },
        cursor: { lastSyncedAt: new Date().toISOString() },
        hasMore: false,
      });
    } catch (err) {
      return errorResult({
        provider: 'GITHUB',
        operation: mode === 'INITIAL' ? 'fetchInitialData' : 'fetchIncrementalData',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  async registerWebhook({ config = {}, webhookUrl, events = ['push', 'pull_request', 'pull_request_review', 'release'] }) {
    return okResult({
      provider: 'GITHUB',
      operation: 'registerWebhook',
      data: {
        registered: Boolean(config.fixtureMode),
        endpointUrl: webhookUrl,
        subscribedEvents: events,
        instructions: config.fixtureMode
          ? 'Fixture webhook subscription recorded locally.'
          : 'Configure this endpoint in GitHub Repository Settings -> Webhooks with HMAC-SHA256.',
      },
      metadata: { fixtureBacked: Boolean(config.fixtureMode) },
    });
  }

  verifyWebhook({ headers = {}, rawBody, secret }) {
    const sig = headers['x-hub-signature-256'] || headers['X-Hub-Signature-256'];
    const valid = secret ? verifyGitHubSignature(rawBody, sig, secret) : verifyGitHubSignature(rawBody, sig);
    return { valid, reason: valid ? null : 'Invalid GitHub X-Hub-Signature-256 header' };
  }

  normalizeEvent({ headers = {}, payload = {}, projectId = null, integrationId = null }) {
    const ghEvent = String(headers['x-github-event'] || headers['X-GitHub-Event'] || payload.eventType || 'push');
    const repoName = payload.repository?.full_name || payload.repository || null;
    const action = payload.action ? `${ghEvent}.${payload.action}` : ghEvent;
    const pr = payload.pull_request || null;
    const release = payload.release || null;

    let normalizedType = action;
    if (ghEvent === 'pull_request' && payload.action === 'closed' && pr?.merged) {
      normalizedType = 'pull_request.merged';
    }

    return okResult({
      provider: 'GITHUB',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: headers['x-github-delivery'] || payload.deliveryId || payload.after || pr?.id || release?.id,
        provider: 'GITHUB',
        eventType: normalizedType,
        projectId,
        externalProjectId: repoName,
        environment: 'repository',
        resourceType: pr ? 'pull_request' : release ? 'release' : 'commit',
        resourceId: pr ? String(pr.number) : release ? String(release.tag_name) : payload.after || null,
        severity: 'INFO',
        integrationId,
        data: redactSensitiveObject({
          repository: repoName,
          ref: payload.ref || null,
          commitSha: payload.after || pr?.merge_commit_sha || null,
          prNumber: pr?.number || null,
          prMerged: Boolean(pr?.merged),
          releaseTag: release?.tag_name || null,
          reviewState: payload.review?.state || null,
          deploymentState: 'NOT_DEPLOYED',
          autoMergeAllowed: false,
        }),
      }),
    });
  }
}
