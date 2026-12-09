const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';

export function getStoredTokens() {
  if (typeof window === 'undefined') return { accessToken: null, refreshToken: null, orgId: null };
  return {
    accessToken: localStorage.getItem('powerai_access_token'),
    refreshToken: localStorage.getItem('powerai_refresh_token'),
    orgId: localStorage.getItem('powerai_org_id'),
  };
}

export function setStoredTokens({ accessToken, refreshToken, orgId }) {
  if (typeof window === 'undefined') return;
  if (accessToken !== undefined) {
    accessToken
      ? localStorage.setItem('powerai_access_token', accessToken)
      : localStorage.removeItem('powerai_access_token');
  }
  if (refreshToken !== undefined) {
    refreshToken
      ? localStorage.setItem('powerai_refresh_token', refreshToken)
      : localStorage.removeItem('powerai_refresh_token');
  }
  if (orgId !== undefined) {
    orgId ? localStorage.setItem('powerai_org_id', orgId) : localStorage.removeItem('powerai_org_id');
  }
}

async function apiRequest(path, options = {}) {
  const { accessToken, orgId } = getStoredTokens();
  const headers = {
    'Content-Type': 'application/json',
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    ...(orgId ? { 'X-Organization-Id': orgId } : {}),
    ...(options.headers || {}),
  };

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload.success === false) {
    const errMsg = payload?.error?.message || payload?.message || `Request failed (${res.status})`;
    const error = new Error(errMsg);
    error.status = res.status;
    error.code = payload?.error?.code;
    throw error;
  }
  return payload.data;
}

export const api = {
  // Auth
  register: (body) => apiRequest('/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  login: (body) => apiRequest('/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  me: () => apiRequest('/auth/me'),

  // Organizations
  getOrganizations: () => apiRequest('/organizations'),
  createOrganization: (body) => apiRequest('/organizations', { method: 'POST', body: JSON.stringify(body) }),
  updateOrganization: (orgId, body) =>
    apiRequest(`/organizations/${orgId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getOrgMembers: (orgId) => apiRequest(`/organizations/${orgId}/members`),
  addOrgMember: (orgId, body) =>
    apiRequest(`/organizations/${orgId}/members`, { method: 'POST', body: JSON.stringify(body) }),
  getAuditLogs: (orgId) => apiRequest(`/organizations/${orgId}/audit-logs`),

  // Projects & Overview
  getOverview: () => apiRequest('/projects/overview'),
  getProjects: () => apiRequest('/projects'),
  createProject: (body) => apiRequest('/projects', { method: 'POST', body: JSON.stringify(body) }),
  getProject: (projectId) => apiRequest(`/projects/${projectId}`),
  updateProject: (projectId, body) =>
    apiRequest(`/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(body) }),

  // Integrations & MCP Ecosystem (Phase H)
  getIntegrationCatalog: () => apiRequest('/integrations/catalog'),
  getIntegrationProviders: (category = '') =>
    apiRequest(`/integrations/providers${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  getProviderCapabilities: (providerId) => apiRequest(`/integrations/providers/${providerId}/capabilities`),
  getIntegrations: (query = '') => apiRequest(`/integrations${query ? `?${query}` : ''}`),
  getProjectIntegrations: (projectId) => apiRequest(`/projects/${projectId}/integrations`),
  createProjectIntegration: (projectId, body) =>
    apiRequest(`/projects/${projectId}/integrations`, { method: 'POST', body: JSON.stringify(body) }),
  getIntegrationDetail: (id) => apiRequest(`/integrations/${id}`),
  updateIntegration: (id, body) => apiRequest(`/integrations/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  connectIntegration: (body) => apiRequest('/integrations', { method: 'POST', body: JSON.stringify(body) }),
  verifyIntegration: (id) => apiRequest(`/integrations/${id}/verify`, { method: 'POST' }),
  testIntegrationConnection: (id) => apiRequest(`/integrations/${id}/test`, { method: 'POST' }),
  activateIntegrationConnection: (id) => apiRequest(`/integrations/${id}/connect`, { method: 'POST' }),
  disconnectIntegration: (id) => apiRequest(`/integrations/${id}/disconnect`, { method: 'POST' }),
  reconnectIntegration: (id) => apiRequest(`/integrations/${id}/reconnect`, { method: 'POST' }),
  getIntegrationHealth: (id) => apiRequest(`/integrations/${id}/health`),
  syncIntegration: (id, body = {}) => apiRequest(`/integrations/${id}/sync`, { method: 'POST', body: JSON.stringify(body) }),
  getIntegrationSyncHistory: (id) => apiRequest(`/integrations/${id}/sync-history`),
  getIntegrationSyncStatus: (id) => apiRequest(`/integrations/${id}/sync-status`),
  getIntegrationWebhooks: (id) => apiRequest(`/integrations/${id}/webhooks`),
  registerIntegrationWebhook: (id, body) =>
    apiRequest(`/integrations/${id}/webhooks/register`, { method: 'POST', body: JSON.stringify(body) }),
  getIntegrationEvents: (id) => apiRequest(`/integrations/${id}/events`),
  getProjectIntegrationEvents: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/integration-events${query ? `?${query}` : ''}`),
  retryIntegrationEvent: (eventId) => apiRequest(`/integration-events/${eventId}/retry`, { method: 'POST' }),
  deleteIntegration: (id) => apiRequest(`/integrations/${id}`, { method: 'DELETE' }),

  // MCP Server & Tool Governance
  getMcpServers: (projectId = '') =>
    apiRequest(`/integrations/mcp/servers${projectId ? `?projectId=${projectId}` : ''}`),
  createMcpServer: (body) =>
    apiRequest('/integrations/mcp/servers', { method: 'POST', body: JSON.stringify(body) }),
  deleteMcpServer: (serverId) =>
    apiRequest(`/integrations/mcp/servers/${serverId}`, { method: 'DELETE' }),
  discoverMcpTools: (serverId) =>
    apiRequest(`/integrations/mcp/servers/${serverId}/discover`, { method: 'POST' }),
  enableMcpTool: (toolId, body = {}) =>
    apiRequest(`/integrations/mcp/tools/${toolId}/enable`, { method: 'POST', body: JSON.stringify(body) }),
  disableMcpTool: (toolId) =>
    apiRequest(`/integrations/mcp/tools/${toolId}/disable`, { method: 'POST' }),
  invokeMcpTool: (toolId, body) =>
    apiRequest(`/integrations/mcp/tools/${toolId}/invoke`, { method: 'POST', body: JSON.stringify(body) }),

  // Application Intelligence & Repositories
  browseGithubRepos: (projectId) => apiRequest(`/projects/${projectId}/repositories/github-browse`),
  linkRepository: (projectId, body) =>
    apiRequest(`/projects/${projectId}/repositories`, { method: 'POST', body: JSON.stringify(body) }),
  analyzeProject: (projectId) => apiRequest(`/projects/${projectId}/analyze`, { method: 'POST' }),
  getProfile: (projectId) => apiRequest(`/projects/${projectId}/profile`),
  getKnowledgeGraph: (projectId) => apiRequest(`/projects/${projectId}/knowledge-graph`),

  // Findings
  getFindings: (projectId, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return apiRequest(`/projects/${projectId}/findings${qs ? `?${qs}` : ''}`);
  },
  updateFinding: (projectId, findingId, body) =>
    apiRequest(`/projects/${projectId}/findings/${findingId}`, { method: 'PATCH', body: JSON.stringify(body) }),

  // Agents
  getAgentCatalog: () => apiRequest('/agents/catalog'),
  getAgentSessions: (projectId) => apiRequest(`/projects/${projectId}/agents/sessions`),
  startAgentSession: (projectId, body) =>
    apiRequest(`/projects/${projectId}/agents/sessions`, { method: 'POST', body: JSON.stringify(body) }),

  // Engineering Tasks & Approvals (Phases B–F)
  getTasks: (projectId) => apiRequest(`/projects/${projectId}/tasks`),
  createTask: (projectId, body) =>
    apiRequest(`/projects/${projectId}/tasks`, { method: 'POST', body: JSON.stringify(body) }),
  executeTask: (projectId, taskId, body = {}) =>
    apiRequest(`/projects/${projectId}/tasks/${taskId}/execute`, { method: 'POST', body: JSON.stringify(body) }),
  retryTask: (projectId, taskId, body = {}) =>
    apiRequest(`/projects/${projectId}/tasks/${taskId}/retry`, { method: 'POST', body: JSON.stringify(body) }),
  getTaskExecution: (projectId, taskId) => apiRequest(`/projects/${projectId}/tasks/${taskId}/execution`),
  getTaskPlan: (projectId, taskId) => apiRequest(`/projects/${projectId}/tasks/${taskId}/plan`),
  getTaskDiff: (projectId, taskId) => apiRequest(`/projects/${projectId}/tasks/${taskId}/diff`),
  getTaskFiles: (projectId, taskId) => apiRequest(`/projects/${projectId}/tasks/${taskId}/files`),
  getTaskLogs: (projectId, taskId) => apiRequest(`/projects/${projectId}/tasks/${taskId}/logs`),
  publishTaskBranch: (projectId, taskId) =>
    apiRequest(`/projects/${projectId}/tasks/${taskId}/publish`, { method: 'POST' }),
  createTaskPullRequest: (projectId, taskId) =>
    apiRequest(`/projects/${projectId}/tasks/${taskId}/pull-request`, { method: 'POST' }),
  implementSolution: (projectId, solutionId, body = { executeNow: true }) =>
    apiRequest(`/projects/${projectId}/solutions/${solutionId}/implement`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getApprovals: () => apiRequest('/approvals'),
  decideApproval: (approvalId, body) =>
    apiRequest(`/approvals/${approvalId}/decide`, { method: 'POST', body: JSON.stringify(body) }),
  getPullRequests: (projectId) => apiRequest(`/projects/${projectId}/pull-requests`),

  // Lifecycle modules
  getObservabilityMetrics: (projectId) => apiRequest(`/projects/${projectId}/observability/metrics`),
  createTelemetrySource: (projectId, body) =>
    apiRequest(`/projects/${projectId}/observability/sources`, { method: 'POST', body: JSON.stringify(body) }),
  getTests: (projectId) => apiRequest(`/projects/${projectId}/tests`),
  runTests: (projectId) => apiRequest(`/projects/${projectId}/tests/run`, { method: 'POST' }),
  getSecurityFindings: (projectId) => apiRequest(`/projects/${projectId}/security/findings`),
  runSecurityScan: (projectId) => apiRequest(`/projects/${projectId}/security/scan`, { method: 'POST' }),
  getImprovements: (projectId) => apiRequest(`/projects/${projectId}/improvements`),

  // Suggestions & Solutions (Phases D & E)
  getSuggestions: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/suggestions${query ? `?${query}` : ''}`),
  generateSuggestions: (projectId, body = {}) =>
    apiRequest(`/projects/${projectId}/suggestions/generate`, { method: 'POST', body: JSON.stringify(body) }),
  updateSuggestionStatus: (projectId, suggestionId, body) =>
    apiRequest(`/projects/${projectId}/suggestions/${suggestionId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  exploreSolutions: (projectId, suggestionId, body = {}) =>
    apiRequest(`/projects/${projectId}/suggestions/${suggestionId}/solutions/explore`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getSuggestionSolutions: (projectId, suggestionId, query = '') =>
    apiRequest(`/projects/${projectId}/suggestions/${suggestionId}/solutions${query ? `?${query}` : ''}`),
  compareSolutions: (projectId, suggestionId, query = '') =>
    apiRequest(`/projects/${projectId}/suggestions/${suggestionId}/solutions/compare${query ? `?${query}` : ''}`),
  getRecommendedSolution: (projectId, suggestionId) =>
    apiRequest(`/projects/${projectId}/suggestions/${suggestionId}/solutions/recommended`),
  getSolutionHistory: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/solutions/history${query ? `?${query}` : ''}`),
  selectSolution: (projectId, solutionId, body = {}) =>
    apiRequest(`/projects/${projectId}/solutions/${solutionId}/select`, { method: 'POST', body: JSON.stringify(body) }),
  rejectSolution: (projectId, solutionId, body = {}) =>
    apiRequest(`/projects/${projectId}/solutions/${solutionId}/reject`, { method: 'POST', body: JSON.stringify(body) }),

  // Production Metrics & Reflection Engine (Phase G)
  getMetricsOverview: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/metrics${query ? `?${query}` : ''}`),
  getMetricDefinitions: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/metrics/definitions${query ? `?${query}` : ''}`),
  createMetricDefinition: (projectId, body) =>
    apiRequest(`/projects/${projectId}/metrics/definitions`, { method: 'POST', body: JSON.stringify(body) }),
  ingestMetricObservations: (projectId, body) =>
    apiRequest(`/projects/${projectId}/metrics/observations`, { method: 'POST', body: JSON.stringify(body) }),
  getMetricHistory: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/metrics/history${query ? `?${query}` : ''}`),
  getMetricCollections: (projectId) => apiRequest(`/projects/${projectId}/metrics/collections`),
  collectMetrics: (projectId, body = {}) =>
    apiRequest(`/projects/${projectId}/metrics/collect`, { method: 'POST', body: JSON.stringify(body) }),
  getBaselines: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/baselines${query ? `?${query}` : ''}`),
  captureBaseline: (projectId, body) =>
    apiRequest(`/projects/${projectId}/baselines/capture`, { method: 'POST', body: JSON.stringify(body) }),
  getComparisons: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/metrics/comparisons${query ? `?${query}` : ''}`),
  compareMetrics: (projectId, body = {}) =>
    apiRequest(`/projects/${projectId}/metrics/compare`, { method: 'POST', body: JSON.stringify(body) }),
  getReflections: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/reflections${query ? `?${query}` : ''}`),
  getReflectionDetail: (projectId, reflectionId) =>
    apiRequest(`/projects/${projectId}/reflections/${reflectionId}`),
  generateReflection: (projectId, body = {}) =>
    apiRequest(`/projects/${projectId}/reflections/generate`, { method: 'POST', body: JSON.stringify(body) }),
  getRegressions: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/regressions${query ? `?${query}` : ''}`),
  reportLoopDeployment: (projectId, loopId, body) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/deployment`, { method: 'POST', body: JSON.stringify(body) }),

  // Continuous Improvement Orchestrator (Phase I)
  getOrgLoops: (query = '') => apiRequest(`/loops${query ? `?${query}` : ''}`),
  getGoals: (projectId) => apiRequest(`/projects/${projectId}/goals`),
  createGoal: (projectId, body) =>
    apiRequest(`/projects/${projectId}/goals`, { method: 'POST', body: JSON.stringify(body) }),
  updateGoal: (projectId, goalId, body) =>
    apiRequest(`/projects/${projectId}/goals/${goalId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getGoalProgress: (projectId, goalId) => apiRequest(`/projects/${projectId}/goals/${goalId}/progress`),
  getProjectLoops: (projectId) => apiRequest(`/projects/${projectId}/loops`),
  createLoop: (projectId, body) =>
    apiRequest(`/projects/${projectId}/loops`, { method: 'POST', body: JSON.stringify(body) }),
  getLoopDetail: (projectId, loopId) => apiRequest(`/projects/${projectId}/loops/${loopId}`),
  updateLoop: (projectId, loopId, body) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  activateLoop: (projectId, loopId) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/activate`, { method: 'POST' }),
  pauseLoop: (projectId, loopId) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/pause`, { method: 'POST' }),
  resumeLoop: (projectId, loopId) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/resume`, { method: 'POST' }),
  archiveLoop: (projectId, loopId) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/archive`, { method: 'POST' }),
  updateLoopSchedule: (projectId, loopId, body) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/schedule`, { method: 'PATCH', body: JSON.stringify(body) }),
  getLoopWorkflow: (projectId, loopId) => apiRequest(`/projects/${projectId}/loops/${loopId}/workflow`),
  getLoopBudget: (projectId, loopId) => apiRequest(`/projects/${projectId}/loops/${loopId}/budget`),
  updateLoopBudget: (projectId, loopId, body) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/budget`, { method: 'PATCH', body: JSON.stringify(body) }),
  runLoopExecution: (projectId, loopId, body = {}) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/run`, { method: 'POST', body: JSON.stringify(body) }),
  getLoopExecutions: (projectId, loopId) => apiRequest(`/projects/${projectId}/loops/${loopId}/executions`),
  getExecutionDetail: (executionId) => apiRequest(`/loops/executions/${executionId}`),
  cancelLoopExecution: (projectId, loopId, executionId, body = {}) =>
    apiRequest(`/projects/${projectId}/loops/${loopId}/executions/${executionId}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  retryLoopExecution: (executionId) =>
    apiRequest(`/loops/executions/${executionId}/retry`, { method: 'POST' }),

  // Project Data Source Discovery, Onboarding & Capability Profile
  getDataSourceCatalogue: () => apiRequest('/integrations/catalogue'),
  getProjectSourceCatalogue: (projectId) => apiRequest(`/projects/${projectId}/sources/catalogue`),
  getProjectDataSources: (projectId) => apiRequest(`/projects/${projectId}/data-sources`),
  saveProjectSourceSelections: (projectId, body) =>
    apiRequest(`/projects/${projectId}/data-sources/selections`, { method: 'PUT', body: JSON.stringify(body) }),
  skipOptionalProjectSources: (projectId) =>
    apiRequest(`/projects/${projectId}/data-sources/skip-optional`, { method: 'POST' }),
  connectProjectDataSource: (projectId, body) =>
    apiRequest(`/projects/${projectId}/data-sources/connect`, { method: 'POST', body: JSON.stringify(body) }),
  removeProjectDataSource: (projectId, provider, disconnect = false) =>
    apiRequest(`/projects/${projectId}/data-sources/${provider}?disconnect=${disconnect ? 'true' : 'false'}`, {
      method: 'DELETE',
    }),
  toggleProjectSourceSync: (projectId, body) =>
    apiRequest(`/projects/${projectId}/data-sources/sync-toggle`, { method: 'PATCH', body: JSON.stringify(body) }),
  completeProjectOnboarding: (projectId, body = { step: 7 }) =>
    apiRequest(`/projects/${projectId}/onboarding/complete`, { method: 'POST', body: JSON.stringify(body) }),

  // Knowledge Graph & Long-Term Engineering Memory (Phase J)
  getKnowledgeOverview: (projectId) => apiRequest(`/projects/${projectId}/knowledge/overview`),
  triggerKnowledgeIndex: (projectId, body = { mode: 'INCREMENTAL' }) =>
    apiRequest(`/projects/${projectId}/knowledge/index`, { method: 'POST', body: JSON.stringify(body) }),
  getKnowledgeIndexStatus: (projectId) => apiRequest(`/projects/${projectId}/knowledge/index-status`),
  getKnowledgeEntities: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/knowledge/entities${query ? `?${query}` : ''}`),
  getKnowledgeEntityDetail: (projectId, entityId) =>
    apiRequest(`/projects/${projectId}/knowledge/entities/${entityId}`),
  getKnowledgeRelationships: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/knowledge/relationships${query ? `?${query}` : ''}`),
  searchKnowledge: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/knowledge/search${query ? `?${query}` : ''}`),
  getEngineeringMemory: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/memory${query ? `?${query}` : ''}`),
  getMemoryDetail: (projectId, memoryId) => apiRequest(`/projects/${projectId}/memory/${memoryId}`),
  createEngineeringMemory: (projectId, body) =>
    apiRequest(`/projects/${projectId}/memory`, { method: 'POST', body: JSON.stringify(body) }),
  correctEngineeringMemory: (projectId, memoryId, body) =>
    apiRequest(`/projects/${projectId}/memory/${memoryId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getEngineeringContext: (projectId, query = '') =>
    apiRequest(`/projects/${projectId}/knowledge/context${query ? `?${query}` : ''}`),
};
