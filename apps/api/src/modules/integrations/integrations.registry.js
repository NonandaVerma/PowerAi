import { DATA_SOURCE_CATEGORIES } from '@powerai/shared-schemas';
import { BaseProviderAdapter } from './contracts/integration.contract.js';
import { GitHubAdapter } from './adapters/github/github.adapter.js';
import { SentryAdapter } from './adapters/sentry/sentry.adapter.js';
import { PostHogAdapter } from './adapters/posthog/posthog.adapter.js';
import { VercelAdapter } from './adapters/vercel/vercel.adapter.js';
import { PrometheusAdapter } from './adapters/prometheus/prometheus.adapter.js';
import { SlackAdapter } from './adapters/slack/slack.adapter.js';
import { McpAdapter } from './adapters/mcp/mcp.adapter.js';

export function createIntegrationRegistry() {
  const providers = new Map();

  function registerProvider(definition) {
    const providerId = String(definition.providerId).toUpperCase();
    providers.set(providerId, {
      isOptional: true,
      supportedDataTypes: [],
      availableSyncMethods: [],
      documentationGuidance: '',
      requiresProjectBinding: true,
      ...definition,
      providerId,
    });
  }

  registerProvider({
    providerId: 'GITHUB',
    displayName: 'GitHub',
    category: 'Source Control',
    categoryKey: 'SOURCE_CONTROL',
    evidenceCategory: 'source_code',
    isOptional: false,
    requiresProjectBinding: true,
    description: 'Repository metadata, branches, commits, pull requests, reviews, releases, and webhooks.',
    icon: 'github',
    supportedDataTypes: ['Repository files', 'Branches', 'Commits', 'Pull requests', 'Reviews', 'Releases', 'Change history'],
    availableSyncMethods: ['Repository Clone & AST Analysis', 'Incremental Sync', 'HMAC-SHA256 Webhooks'],
    documentationGuidance: 'Connect a GitHub PAT or GitHub App with repo read/write scopes, or link a local/public repository URL.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'fetchInitialData',
      'fetchIncrementalData',
      'registerWebhook',
      'verifyWebhook',
      'normalizeEvent',
      'repoSync',
      'branchAndPrEvents',
    ],
    requiredCredentialTypes: ['PAT_OR_OAUTH_TOKEN'],
    supportedAuthMethods: ['PERSONAL_ACCESS_TOKEN', 'GITHUB_APP', 'OAUTH2'],
    supportedWebhookEvents: ['push', 'pull_request', 'pull_request_review', 'release'],
    supportedSyncOperations: ['repositories', 'commits', 'pullRequests', 'releases'],
    configSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'GitHub organization or username' },
        repo: { type: 'string', description: 'Target repository slug' },
        apiBaseUrl: { type: 'string', default: 'https://api.github.com' },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new GitHubAdapter(),
  });

  registerProvider({
    providerId: 'SENTRY',
    displayName: 'Sentry',
    category: 'Error Monitoring',
    categoryKey: 'ERROR_MONITORING',
    evidenceCategory: 'application_errors',
    isOptional: true,
    description: 'Issues, exception stacktraces, error frequency, releases, and regressions.',
    icon: 'bug',
    supportedDataTypes: ['Exceptions', 'Error groups', 'Regressions', 'Error frequency', 'Affected releases', 'Stack traces'],
    availableSyncMethods: ['Cursor Incremental Issue Sync', 'Signed Sentry Webhooks'],
    documentationGuidance: 'Requires a Sentry Auth Token with project:read & event:read plus organization and project slugs.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'fetchInitialData',
      'fetchIncrementalData',
      'registerWebhook',
      'verifyWebhook',
      'normalizeEvent',
      'issueToFindingBridge',
    ],
    requiredCredentialTypes: ['SENTRY_AUTH_TOKEN'],
    supportedAuthMethods: ['BEARER_TOKEN', 'WEBHOOK_SECRET'],
    supportedWebhookEvents: ['issue.created', 'issue.resolved', 'issue.regressed', 'error'],
    supportedSyncOperations: ['issues', 'releases', 'errorTrends'],
    configSchema: {
      type: 'object',
      required: ['orgSlug', 'projectSlug'],
      properties: {
        orgSlug: { type: 'string', description: 'Sentry organization slug' },
        projectSlug: { type: 'string', description: 'Sentry project slug' },
        baseUrl: { type: 'string', default: 'https://sentry.io' },
        environment: { type: 'string', default: 'production' },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new SentryAdapter(),
  });

  registerProvider({
    providerId: 'POSTHOG',
    displayName: 'PostHog',
    category: 'Product Analytics',
    categoryKey: 'PRODUCT_ANALYTICS',
    evidenceCategory: 'product_analytics',
    isOptional: true,
    description: 'Aggregated product usage events, trends, funnel conversions, and retention metrics.',
    icon: 'sparkles',
    supportedDataTypes: ['Aggregated events', 'Funnels', 'Conversion rates', 'User behaviour trends', 'Usage patterns'],
    availableSyncMethods: ['Privacy-Filtered Trend & Funnel Sync', 'Webhook Insight Alerts'],
    documentationGuidance: 'Requires a PostHog Personal API Key and Project ID. Raw PII and user properties are stripped by default.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'fetchInitialData',
      'fetchIncrementalData',
      'verifyWebhook',
      'normalizeEvent',
      'privacyPiiRedaction',
      'productSignalBridge',
    ],
    requiredCredentialTypes: ['POSTHOG_PERSONAL_API_KEY'],
    supportedAuthMethods: ['API_KEY', 'PROJECT_TOKEN'],
    supportedWebhookEvents: ['action.performed', 'insight.threshold', 'funnel.drop_off'],
    supportedSyncOperations: ['trends', 'funnels', 'featureAdoption'],
    configSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string', description: 'PostHog project ID' },
        host: { type: 'string', default: 'https://app.posthog.com' },
        allowedCategories: {
          type: 'array',
          default: ['trends', 'funnels', 'retention'],
        },
        stripUserProperties: { type: 'boolean', default: true },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new PostHogAdapter(),
  });

  registerProvider({
    providerId: 'VERCEL',
    displayName: 'Vercel',
    category: 'Deployment',
    categoryKey: 'DEPLOYMENT',
    evidenceCategory: 'deployment_outcomes',
    isOptional: true,
    description: 'Deployment lifecycle, build status, environment attribution, and rollback tracking.',
    icon: 'rocket',
    supportedDataTypes: ['Deployment history', 'Build status', 'Deployment failures', 'Deployment metadata', 'Production & preview environments'],
    availableSyncMethods: ['Deployment Polling Sync', 'Signature-Verified Deployment Webhooks'],
    documentationGuidance: 'Requires a Vercel Access Token and Project ID (plus optional Team ID) to separate commits from live deployments.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'fetchInitialData',
      'fetchIncrementalData',
      'registerWebhook',
      'verifyWebhook',
      'normalizeEvent',
      'deploymentReflectionBridge',
    ],
    requiredCredentialTypes: ['VERCEL_ACCESS_TOKEN'],
    supportedAuthMethods: ['BEARER_TOKEN', 'WEBHOOK_SECRET'],
    supportedWebhookEvents: [
      'deployment.created',
      'deployment.succeeded',
      'deployment.error',
      'deployment.canceled',
    ],
    supportedSyncOperations: ['deployments', 'projects'],
    configSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string', description: 'Vercel project ID or name' },
        teamId: { type: 'string', description: 'Optional Vercel team ID' },
        environment: { type: 'string', default: 'production' },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new VercelAdapter(),
  });

  registerProvider({
    providerId: 'PROMETHEUS',
    displayName: 'Prometheus',
    category: 'Infrastructure Monitoring',
    categoryKey: 'INFRASTRUCTURE_MONITORING',
    evidenceCategory: 'infrastructure_metrics',
    isOptional: true,
    description: 'Configurable PromQL queries normalized into MetricDefinition and MetricObservation.',
    icon: 'activity',
    supportedDataTypes: ['CPU & memory metrics', 'Request latency', 'Throughput', 'Availability', 'Custom PromQL metrics', 'Alertmanager events'],
    availableSyncMethods: ['PromQL Instant & Range Polling', 'Alertmanager Webhooks'],
    documentationGuidance: 'Provide the Prometheus base URL and optional Bearer/Basic credentials plus PromQL metric mappings.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'fetchInitialData',
      'fetchIncrementalData',
      'normalizeEvent',
      'promqlQueries',
      'metricsEngineBridge',
    ],
    requiredCredentialTypes: ['ENDPOINT_URL_OPTIONAL_BEARER'],
    supportedAuthMethods: ['NONE', 'BEARER_TOKEN', 'BASIC_AUTH'],
    supportedWebhookEvents: ['alertmanager.firing', 'alertmanager.resolved'],
    supportedSyncOperations: ['instantQueries', 'rangeQueries', 'targets'],
    configSchema: {
      type: 'object',
      required: ['baseUrl'],
      properties: {
        baseUrl: { type: 'string', description: 'Prometheus server base URL' },
        queries: {
          type: 'array',
          description: 'Configured PromQL queries mapped to PowerAI metric names',
        },
        environment: { type: 'string', default: 'production' },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new PrometheusAdapter(),
  });

  registerProvider({
    providerId: 'SLACK',
    displayName: 'Slack',
    category: 'Communication',
    categoryKey: 'COMMUNICATION',
    evidenceCategory: 'team_communication',
    isOptional: true,
    description: 'Alerts for regressions, deployments, reflections, suggestions, and approval notifications.',
    icon: 'message-square',
    supportedDataTypes: ['Authorized channel context', 'Operational discussions', 'Incident notifications', 'Engineering alerts'],
    availableSyncMethods: ['Outbound Webhooks & Bot Messages', 'Verified Slack Event Callbacks (No Auto-Approval)'],
    documentationGuidance: 'Requires a Slack Bot Token or Incoming Webhook plus target channel ID. Never auto-approves privileged actions.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'verifyWebhook',
      'normalizeEvent',
      'sendNotification',
    ],
    requiredCredentialTypes: ['SLACK_BOT_OR_WEBHOOK_TOKEN'],
    supportedAuthMethods: ['BOT_TOKEN', 'INCOMING_WEBHOOK', 'SIGNING_SECRET'],
    supportedWebhookEvents: ['app_mention', 'message.channels', 'interaction.blocked_auto_approve'],
    supportedSyncOperations: [],
    configSchema: {
      type: 'object',
      properties: {
        defaultChannel: { type: 'string', description: 'Default Slack channel ID or #channel' },
        notifyOn: {
          type: 'array',
          default: ['REGRESSION', 'DEPLOYMENT', 'REFLECTION', 'APPROVAL_REQUIRED'],
        },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new SlackAdapter(),
  });

  registerProvider({
    providerId: 'MCP',
    displayName: 'MCP Servers',
    category: 'External Tool Ecosystem',
    categoryKey: 'EXTENSIBLE_TOOLS',
    evidenceCategory: 'extensible_tools',
    isOptional: true,
    description: 'Model Context Protocol server registration, schema discovery, allowlists, and audited invocation.',
    icon: 'cpu',
    supportedDataTypes: ['Custom tool schemas', 'Governed read/write tool outputs'],
    availableSyncMethods: ['MCP Tool Discovery', 'Allowlist & Confirmation-Gated Tool Invocation'],
    documentationGuidance: 'Register HTTP/SSE/Fixture MCP endpoints with explicit tool allowlists and confirmation rules.',
    capabilities: [
      'validateConfiguration',
      'testConnection',
      'discoverTools',
      'invokeTool',
      'normalizeEvent',
    ],
    requiredCredentialTypes: ['OPTIONAL_MCP_AUTH_HEADER'],
    supportedAuthMethods: ['NONE', 'BEARER_TOKEN', 'API_KEY_HEADER'],
    supportedWebhookEvents: ['mcp.tool.executed'],
    supportedSyncOperations: ['discoverTools'],
    configSchema: {
      type: 'object',
      properties: {
        serverUrl: { type: 'string', description: 'MCP HTTP/SSE endpoint URL' },
        transport: { type: 'string', enum: ['HTTP', 'SSE', 'STDIO', 'FIXTURE'], default: 'HTTP' },
        fixtureMode: { type: 'boolean', default: false },
      },
    },
    adapter: new McpAdapter(),
  });

  // Preserve metadata visibility for legacy platform catalog items without duplicate systems
  registerProvider({
    providerId: 'OPENTELEMETRY',
    displayName: 'OpenTelemetry',
    category: 'Observability',
    categoryKey: 'INFRASTRUCTURE_MONITORING',
    evidenceCategory: 'infrastructure_metrics',
    isOptional: true,
    description: 'OTLP traces & telemetry ingestion via /api/v1/telemetry/ingest/:sourceSlug.',
    icon: 'radar',
    supportedDataTypes: ['OTLP metrics', 'Distributed trace spans', 'Endpoint latency histograms'],
    availableSyncMethods: ['OTLP Push Ingestion Endpoint'],
    documentationGuidance: 'Configure OpenTelemetry collectors to push metrics/traces to your project ingest slug.',
    capabilities: ['validateConfiguration', 'normalizeEvent'],
    requiredCredentialTypes: ['ENDPOINT_SLUG'],
    supportedAuthMethods: ['INGEST_SLUG'],
    supportedWebhookEvents: ['otlp.metrics', 'otlp.traces'],
    supportedSyncOperations: [],
    configSchema: { type: 'object', properties: { endpointSlug: { type: 'string' } } },
    adapter: new BaseProviderAdapter({ providerId: 'OPENTELEMETRY', capabilities: ['validateConfiguration'] }),
  });

  registerProvider({
    providerId: 'DOCKER',
    displayName: 'Docker Sandbox',
    category: 'Execution',
    categoryKey: 'EXTENSIBLE_TOOLS',
    evidenceCategory: 'execution_sandbox',
    isOptional: true,
    requiresProjectBinding: false,
    description: 'Local isolated execution containers (powerai-sandbox-runner:latest).',
    icon: 'box',
    supportedDataTypes: ['Sandbox build logs', 'Isolated test execution reports'],
    availableSyncMethods: ['Local Container Runtime'],
    documentationGuidance: 'Built-in local sandbox runner for autonomous engineering tasks and test verification.',
    capabilities: ['validateConfiguration'],
    requiredCredentialTypes: ['NONE'],
    supportedAuthMethods: ['LOCAL_DAEMON'],
    supportedWebhookEvents: [],
    supportedSyncOperations: [],
    configSchema: { type: 'object', properties: { image: { type: 'string', default: 'powerai-sandbox-runner:latest' } } },
    adapter: new BaseProviderAdapter({ providerId: 'DOCKER', capabilities: ['validateConfiguration'] }),
  });

  return {
    registerProvider,
    listCategories() {
      return DATA_SOURCE_CATEGORIES;
    },
    listProviders({ category, categoryKey } = {}) {
      const items = [];
      for (const entry of providers.values()) {
        if (category && entry.category.toLowerCase() !== String(category).toLowerCase()) continue;
        if (categoryKey && String(entry.categoryKey || '').toUpperCase() !== String(categoryKey).toUpperCase()) continue;
        const { adapter: _adapter, ...meta } = entry;
        items.push(meta);
      }
      return items;
    },
    getProvider(providerId) {
      return providers.get(String(providerId || '').toUpperCase()) || null;
    },
    getAdapter(providerId) {
      return providers.get(String(providerId || '').toUpperCase())?.adapter || null;
    },
  };
}
