export const ROLES = Object.freeze({
  OWNER: 'OWNER',
  ADMIN: 'ADMIN',
  ENGINEER: 'ENGINEER',
  VIEWER: 'VIEWER',
});

export const ROLE_HIERARCHY = Object.freeze({
  VIEWER: 1,
  ENGINEER: 2,
  ADMIN: 3,
  OWNER: 4,
});

export const AUTONOMY_LEVELS = Object.freeze({
  1: { level: 1, label: 'Level 1 — Analysis Only', description: 'Read-only repository and runtime analysis.' },
  2: { level: 2, label: 'Level 2 — Recommendations', description: 'Generate plans and engineering recommendations.' },
  3: { level: 3, label: 'Level 3 — Sandbox + PR Gate (Default)', description: 'Implement and test in isolated sandbox; require human approval before PR/merge.' },
  4: { level: 4, label: 'Level 4 — Policy Auto-Merge', description: 'Policy-approved automatic merging and deployment.' },
});

export const SEVERITIES = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

export const CERTAINTY_LEVELS = Object.freeze(['CONFIRMED', 'PROBABLE', 'HYPOTHESIS']);

export const SOURCE_MODULES = Object.freeze([
  'CODE_INTELLIGENCE',
  'OBSERVABILITY',
  'SECURITY',
  'QUALITY',
  'PRODUCT_UX',
]);

export const INTEGRATION_PROVIDERS = Object.freeze([
  { id: 'GITHUB', name: 'GitHub', category: 'Source Control', description: 'Repository ingestion, branches, PRs, commits, releases, and repository webhooks.' },
  { id: 'SENTRY', name: 'Sentry', category: 'Error Monitoring', description: 'Issues, exception stacks, releases, error trends, and regression alerts.' },
  { id: 'POSTHOG', name: 'PostHog', category: 'Product Analytics', description: 'Aggregated product usage events, funnels, adoption, and retention signals.' },
  { id: 'VERCEL', name: 'Vercel', category: 'Deployment', description: 'Deployments, build status, environment attribution, and rollback events.' },
  { id: 'PROMETHEUS', name: 'Prometheus', category: 'Infrastructure Monitoring', description: 'PromQL infrastructure metrics, latency, error rates, throughput, and saturation.' },
  { id: 'SLACK', name: 'Slack', category: 'Communication', description: 'Alerts, reflection summaries, suggestions, and approval notifications.' },
  { id: 'MCP', name: 'MCP Servers', category: 'External Tool Ecosystem', description: 'Authenticated Model Context Protocol servers, tool discovery, and audited invocation.' },
  { id: 'OPENTELEMETRY', name: 'OpenTelemetry', category: 'Observability', description: 'Distributed traces, latency metrics, and service health telemetry.' },
  { id: 'DOCKER', name: 'Docker Sandbox', category: 'Execution', description: 'Isolated container execution for autonomous code changes and tests.' },
]);

export const INTEGRATION_STATUSES = Object.freeze([
  'NOT_CONFIGURED',
  'CONFIGURED',
  'CONNECTING',
  'CONNECTED',
  'DEGRADED',
  'ERROR',
  'DISCONNECTED',
]);

export const WEBHOOK_EVENT_STATUSES = Object.freeze([
  'RECEIVED',
  'SIGNATURE_VALIDATED',
  'VALIDATED',
  'NORMALIZED',
  'QUEUED',
  'PROCESSED',
  'INVALID_SIGNATURE',
  'INVALID_PAYLOAD',
  'UNSUPPORTED_EVENT',
  'FAILED',
  'RETRY_SCHEDULED',
  'PERMANENTLY_FAILED',
]);

export const SYNC_RUN_STATUSES = Object.freeze([
  'PENDING',
  'RUNNING',
  'COMPLETED',
  'PARTIAL',
  'RATE_LIMITED',
  'FAILED',
]);

export const AGENT_CATALOG = Object.freeze([
  { key: 'supervisor', name: 'Supervisor Agent', tier: 'reasoning', role: 'Central Orchestrator', tools: ['context_read', 'agent_dispatch', 'evidence_verify', 'approval_request'] },
  { key: 'repo_intelligence', name: 'Repository Intelligence Agent', tier: 'fast', role: 'Codebase Ingestion & Stack Detection', tools: ['git_read', 'fs_read', 'manifest_parse'] },
  { key: 'architecture_analysis', name: 'Architecture Analysis Agent', tier: 'reasoning', role: 'AST & Knowledge Graph Builder', tools: ['ast_parse', 'graph_read_write', 'fs_read'] },
  { key: 'code_analysis', name: 'Code Analysis Agent', tier: 'reasoning', role: 'Static Analysis & Anti-Patterns', tools: ['fs_read', 'ast_parse', 'static_lint', 'finding_write'] },
  { key: 'observability', name: 'Observability Agent', tier: 'fast', role: 'Metrics, Traces & Anomaly Detection', tools: ['telemetry_query', 'trace_read', 'graph_read'] },
  { key: 'debugging', name: 'Debugging Agent', tier: 'reasoning', role: 'Root-Cause Investigation', tools: ['telemetry_query', 'fs_read', 'git_blame', 'finding_write'] },
  { key: 'testing', name: 'Testing Agent', tier: 'coding', role: 'Valid/Relevant/Executable Test Runner', tools: ['fs_read', 'sandbox_test_run', 'coverage_parse'] },
  { key: 'security', name: 'Security Agent', tier: 'reasoning', role: 'Vulnerabilities, Secrets & Auth Checks', tools: ['semgrep_scan', 'trivy_scan', 'osv_query', 'fs_read'] },
  { key: 'product_intelligence', name: 'Product Intelligence Agent', tier: 'fast', role: 'Funnels & UX Correlation', tools: ['posthog_query', 'telemetry_query', 'graph_read'] },
  { key: 'engineering', name: 'Engineering Agent', tier: 'coding', role: 'Isolated Sandbox Implementation', tools: ['sandbox_fs_write', 'sandbox_exec', 'diff_generate'] },
  { key: 'code_review', name: 'Code Review Agent', tier: 'coding', role: 'Diff Quality & Policy Verification', tools: ['diff_read', 'fs_read', 'static_lint'] },
  { key: 'reflection', name: 'Reflection Agent', tier: 'reasoning', role: 'Post-Deployment Outcome Evaluator', tools: ['telemetry_query', 'improvement_write'] },
]);

export const REALTIME_EVENTS = Object.freeze({
  ANALYSIS_STARTED: 'ANALYSIS_STARTED',
  ANALYSIS_COMPLETED: 'ANALYSIS_COMPLETED',
  ANALYSIS_FAILED: 'ANALYSIS_FAILED',
  AGENT_STEP: 'AGENT_STEP',
  FINDING_CREATED: 'FINDING_CREATED',
  TASK_UPDATED: 'TASK_UPDATED',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  APPROVAL_DECIDED: 'APPROVAL_DECIDED',
  PR_CREATED: 'PR_CREATED',
  LOOP_CREATED: 'LOOP_CREATED',
  LOOP_STATE_CHANGED: 'LOOP_STATE_CHANGED',
  SUGGESTION_CREATED: 'SUGGESTION_CREATED',
  SOLUTIONS_EXPLORED: 'SOLUTIONS_EXPLORED',
  SOLUTION_SELECTED: 'SOLUTION_SELECTED',
  SOLUTION_REJECTED: 'SOLUTION_REJECTED',
  CODING_STARTED: 'CODING_STARTED',
  CODING_COMPLETED: 'CODING_COMPLETED',
  CODING_FAILED: 'CODING_FAILED',
  BRANCH_PUBLISHED: 'BRANCH_PUBLISHED',
  METRIC_OBSERVATION_RECEIVED: 'metric.observation.received',
  METRIC_COLLECTION_STARTED: 'metric.collection.started',
  METRIC_COLLECTION_COMPLETED: 'metric.collection.completed',
  METRIC_BASELINE_CAPTURED: 'metric.baseline.captured',
  METRIC_COMPARISON_COMPLETED: 'metric.comparison.completed',
  METRIC_REGRESSION_DETECTED: 'metric.regression.detected',
  REFLECTION_STARTED: 'reflection.started',
  REFLECTION_COMPLETED: 'reflection.completed',
  REFLECTION_FAILED: 'reflection.failed',
  IMPROVEMENT_GOAL_ACHIEVED: 'improvement.goal.achieved',
  INTEGRATION_CONNECTED: 'integration.connected',
  INTEGRATION_DISCONNECTED: 'integration.disconnected',
  INTEGRATION_HEALTH_UPDATED: 'integration.health.updated',
  INTEGRATION_SYNC_STARTED: 'integration.sync.started',
  INTEGRATION_SYNC_COMPLETED: 'integration.sync.completed',
  INTEGRATION_SYNC_FAILED: 'integration.sync.failed',
  INTEGRATION_EVENT_RECEIVED: 'integration.event.received',
  INTEGRATION_EVENT_PROCESSED: 'integration.event.processed',
  MCP_TOOL_INVOKED: 'mcp.tool.invoked',
  LOOP_OBSERVATION_STARTED: 'loop.observation.started',
  LOOP_OBSERVATION_COMPLETED: 'loop.observation.completed',
  LOOP_BUDGET_EXCEEDED: 'loop.budget.exceeded',
  LOOP_EXECUTION_CANCELLED: 'loop.execution.cancelled',
  LOOP_ARCHIVED: 'loop.archived',
  LOOP_EVENT_COALESCED: 'loop.event.coalesced',
  PROJECT_DATA_SOURCES_UPDATED: 'project.data_sources.updated',
  PROJECT_CAPABILITY_ASSESSMENT_UPDATED: 'project.capability_assessment.updated',
  PROJECT_ONBOARDING_UPDATED: 'project.onboarding.updated',
  KNOWLEDGE_INDEX_COMPLETED: 'knowledge.index.completed',
  KNOWLEDGE_GRAPH_UPDATED: 'knowledge.graph.updated',
  MEMORY_RECORDED: 'memory.recorded',
  MEMORY_UPDATED: 'memory.updated',
});

export const SOLUTION_STATUSES = Object.freeze([
  'GENERATED',
  'VALIDATING',
  'READY_FOR_REVIEW',
  'RECOMMENDED',
  'PROPOSED',
  'SELECTED',
  'REJECTED',
  'SUPERSEDED',
  'IMPLEMENTED',
]);

export const SOLUTION_VALIDATION_STATUSES = Object.freeze([
  'VERIFIED_APPROACH',
  'PROBABLE_APPROACH',
  'HYPOTHETICAL_APPROACH',
]);

export const EVENT_SCHEMA_VERSION = '2.0';

export const LOOP_STATUSES = Object.freeze([
  'DRAFT',
  'ACTIVE',
  'MONITORING',
  'ISSUE_DETECTED',
  'INVESTIGATING',
  'SOLUTION_PENDING',
  'BUILDING',
  'TESTING',
  'AWAITING_APPROVAL',
  'PR_OPEN',
  'DEPLOYMENT_PENDING',
  'DEPLOYMENT_TRACKING',
  'REFLECTION_PENDING',
  'REFLECTING',
  'REFLECTION_COMPLETED',
  'SUCCESSFUL',
  'PAUSED',
  'FAILED',
  'ARCHIVED',
]);

export const LOOP_EXECUTION_STAGES = Object.freeze([
  'OBSERVATION',
  'DETECTION',
  'SUGGESTIONS',
  'SOLUTIONS',
  'CODING',
  'VALIDATION',
  'APPROVAL',
  'PUBLISHING',
  'DEPLOYMENT',
  'MEASUREMENT',
  'REFLECTION',
]);

export const METRIC_CATEGORIES = Object.freeze([
  'PERFORMANCE',
  'RELIABILITY',
  'PRODUCT_UX',
  'ENGINEERING_QUALITY',
  'INFRASTRUCTURE',
]);

export const METRIC_DIRECTIONS = Object.freeze([
  'LOWER_IS_BETTER',
  'HIGHER_IS_BETTER',
  'TARGET_RANGE',
  'INFORMATIONAL',
]);

export const METRIC_COMPARISON_STATUSES = Object.freeze([
  'IMPROVED',
  'REGRESSED',
  'UNCHANGED',
  'MIXED',
  'INCONCLUSIVE',
  'INSUFFICIENT_DATA',
  'BASELINE_UNAVAILABLE',
  'POST_DEPLOYMENT_DATA_PENDING',
]);

export const GOAL_CATEGORIES = Object.freeze([
  'LATENCY',
  'ERROR_RATE',
  'SECURITY',
  'TEST_COVERAGE',
  'CONVERSION',
  'ACCESSIBILITY',
  'RELIABILITY',
  'CODE_QUALITY',
]);

export const ANALYSIS_MODES = Object.freeze([
  'SOURCE_CODE_ONLY',
  'CONNECTED_DATA',
  'HYBRID',
]);

export const EVIDENCE_AVAILABILITY_STATES = Object.freeze([
  'AVAILABLE',
  'PARTIALLY_AVAILABLE',
  'STALE',
  'NOT_CONFIGURED',
  'NOT_SELECTED',
  'UNSUPPORTED',
  'FAILED',
]);

export const PROJECT_SOURCE_DISPLAY_STATES = Object.freeze([
  'NOT_SELECTED',
  'SELECTED',
  'NOT_CONFIGURED',
  'CONFIGURED',
  'CONNECTING',
  'CONNECTED',
  'DEGRADED',
  'ERROR',
  'FIXTURE_BACKED',
  'DISCONNECTED',
]);

export const DATA_SOURCE_CATEGORIES = Object.freeze([
  { key: 'SOURCE_CONTROL', name: 'Source Code & Version Control', order: 1, description: 'Repository files, branches, commits, pull requests, reviews, releases, and change history.' },
  { key: 'ERROR_MONITORING', name: 'Application Monitoring & Error Tracking', order: 2, description: 'Exceptions, error groups, regressions, error frequency, affected releases, and stack traces.' },
  { key: 'PRODUCT_ANALYTICS', name: 'Product Analytics & User Behaviour', order: 3, description: 'Events, funnels, conversion rates, user behaviour trends, and usage patterns with PII filtering.' },
  { key: 'INFRASTRUCTURE_MONITORING', name: 'Infrastructure & Performance Monitoring', order: 4, description: 'CPU, memory, request latency, throughput, availability, PromQL metrics, and Alertmanager events.' },
  { key: 'DEPLOYMENT', name: 'Deployment & Hosting', order: 5, description: 'Deployment history, build status, deployment failures, and production/preview environments.' },
  { key: 'COMMUNICATION', name: 'Team Communication & Operational Context', order: 6, description: 'Authorized channel discussions, operational context, and engineering notifications.' },
  { key: 'EXTENSIBLE_TOOLS', name: 'Extensible Tools & Custom Providers', order: 7, description: 'Governed MCP servers and extensible observability connectors.' },
]);

export const KNOWLEDGE_ENTITY_TYPES = Object.freeze([
  'PROJECT',
  'MODULE',
  'SOURCE_FILE',
  'FUNCTION',
  'API_ENDPOINT',
  'DATABASE_ENTITY',
  'DEPENDENCY',
  'INFRASTRUCTURE',
  'TEST',
  'FINDING',
  'SUGGESTION',
  'SOLUTION',
  'EXECUTION',
  'DEPLOYMENT',
  'METRIC',
]);

export const KNOWLEDGE_RELATION_TYPES = Object.freeze([
  'CONTAINS',
  'BELONGS_TO',
  'IMPORTS',
  'DEPENDS_ON',
  'CALLS',
  'EXPOSES',
  'USES',
  'READS_FROM',
  'WRITES_TO',
  'TESTED_BY',
  'AFFECTS',
  'RELATED_TO',
  'INTRODUCED_BY',
  'RESOLVED_BY',
  'DEPLOYED_IN',
  'SUPPORTED_BY',
]);

export const KNOWLEDGE_PROVENANCES = Object.freeze([
  'SOURCE_VERIFIED',
  'INFERRED',
  'AI_SUGGESTED',
  'INTEGRATION_IMPORTED',
  'HUMAN_CONFIRMED',
]);

export const KNOWLEDGE_VALIDITY_STATUSES = Object.freeze([
  'CURRENT',
  'HISTORICAL',
  'SUPERSEDED',
  'UNVERIFIED',
  'INVALIDATED',
]);

export const MEMORY_CATEGORIES = Object.freeze([
  'ARCHITECTURE',
  'ENGINEERING',
  'DECISION',
  'EXECUTION',
  'OPERATIONAL',
  'UNRESOLVED',
]);
