import { env } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

export function createAiClient(baseUrl = env.AI_ENGINE_URL, serviceToken = env.INTERNAL_SERVICE_TOKEN) {
  async function request(path, method = 'GET', body = null, timeoutMs = 120000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${serviceToken}`,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new AppError(
          data.detail || data.message || `AI Engine request failed (${response.status})`,
          response.status >= 500 ? 502 : response.status,
          'AI_ENGINE_ERROR'
        );
      }
      return data;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        `AI Intelligence Engine unavailable at ${baseUrl}: ${err.message}`,
        503,
        'AI_ENGINE_UNAVAILABLE'
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    health: () => request('/internal/v1/health', 'GET', null, 5000),
    analyzeRepository: (payload) => request('/internal/v1/intelligence/analyze', 'POST', payload, 180000),
    runSupervisor: (payload) => request('/internal/v1/agents/supervisor/run', 'POST', payload, 180000),
    executeEngineeringTask: (payload) => request('/internal/v1/engineering/execute', 'POST', payload, 180000),
    publishBranch: (payload) => request('/internal/v1/engineering/publish-branch', 'POST', payload, 60000),
    createPullRequest: (payload) => request('/internal/v1/engineering/create-pr', 'POST', payload, 60000),
    runTests: (payload) => request('/internal/v1/testing/run', 'POST', payload, 180000),
    runSecurityScan: (payload) => request('/internal/v1/security/scan', 'POST', payload, 120000),
    generateSuggestions: (payload) => request('/internal/v1/suggestions/generate', 'POST', payload, 60000),
    exploreSolutions: (payload) => request('/internal/v1/solutions/explore', 'POST', payload, 90000),
    normalizeMetrics: (payload) => request('/internal/v1/metrics/normalize', 'POST', payload, 30000),
    collectMetrics: (payload) => request('/internal/v1/metrics/collect', 'POST', payload, 60000),
    computeBaseline: (payload) => request('/internal/v1/baselines/compute', 'POST', payload, 30000),
    compareMetrics: (payload) => request('/internal/v1/metrics/compare', 'POST', payload, 60000),
    generateReflection: (payload) => request('/internal/v1/reflections/generate', 'POST', payload, 90000),
    indexKnowledgeGraph: (payload) => request('/internal/v1/knowledge/index', 'POST', payload, 180000),
  };
}
