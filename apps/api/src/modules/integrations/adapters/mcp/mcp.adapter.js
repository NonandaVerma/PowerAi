import {
  BaseProviderAdapter,
  errorResult,
  okResult,
  redactSensitiveObject,
} from '../../contracts/integration.contract.js';
import { createNormalizedEvent } from '../../contracts/normalized-event.contract.js';

const FIXTURE_MCP_TOOLS = [
  {
    name: 'repo_health_summary',
    displayName: 'Repository Health Summary',
    description: 'Read-only fixture MCP tool returning recent service health summary (untrusted external output).',
    permissionScope: 'READ',
    requiresConfirmation: false,
    inputSchema: {
      type: 'object',
      required: ['service'],
      properties: {
        service: { type: 'string', description: 'Service identifier' },
        environment: { type: 'string', default: 'production' },
      },
    },
  },
  {
    name: 'trigger_external_cache_flush',
    displayName: 'Trigger External Cache Flush',
    description: 'Consequential MCP tool requiring explicit confirmation and allowlist permission.',
    permissionScope: 'WRITE',
    requiresConfirmation: true,
    inputSchema: {
      type: 'object',
      required: ['namespace'],
      properties: {
        namespace: { type: 'string' },
      },
    },
  },
];

export function validateToolInputAgainstSchema(schema = {}, input = {}) {
  const errors = [];
  if (schema.type === 'object' && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    return { valid: false, errors: ['Input payload must be a JSON object'] };
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const field of required) {
    if (input[field] === undefined || input[field] === null || input[field] === '') {
      errors.push(`Missing required parameter: ${field}`);
    }
  }
  const props = schema.properties || {};
  for (const [key, def] of Object.entries(props)) {
    if (input[key] !== undefined && def?.type) {
      const actual = Array.isArray(input[key]) ? 'array' : typeof input[key];
      if (def.type !== actual) {
        errors.push(`Parameter '${key}' expected ${def.type} but received ${actual}`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

export class McpAdapter extends BaseProviderAdapter {
  constructor() {
    super({
      providerId: 'MCP',
      capabilities: ['validateConfiguration', 'testConnection', 'discoverTools', 'invokeTool', 'normalizeEvent'],
    });
  }

  validateConfiguration({ config = {} }) {
    const transport = String(config.transport || 'HTTP').toUpperCase();
    const isFixture = Boolean(config.fixtureMode || transport === 'FIXTURE');
    if (!isFixture && !config.endpointUrl && !config.serverUrl) {
      return errorResult({
        provider: 'MCP',
        operation: 'validateConfiguration',
        errorCode: 'MISSING_ENDPOINT',
        errorMessage: 'MCP server endpointUrl is required unless fixtureMode/FIXTURE transport is used.',
      });
    }
    return okResult({
      provider: 'MCP',
      operation: 'validateConfiguration',
      data: { valid: true, transport: isFixture ? 'FIXTURE' : transport, fixtureBacked: isFixture },
      metadata: { fixtureBacked: isFixture },
    });
  }

  async testConnection({ config = {}, credentials = {}, fetchImpl = fetch }) {
    const transport = String(config.transport || 'HTTP').toUpperCase();
    if (config.fixtureMode || transport === 'FIXTURE') {
      return okResult({
        provider: 'MCP',
        operation: 'testConnection',
        data: { connected: true, mode: 'FIXTURE', protocolVersion: '2025-03-26' },
        metadata: { fixtureBacked: true },
      });
    }

    const endpoint = config.endpointUrl || config.serverUrl;
    if (!endpoint) {
      return errorResult({
        provider: 'MCP',
        operation: 'testConnection',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'MCP server endpointUrl is missing.',
      });
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (credentials.bearerToken || credentials.token) {
        headers.Authorization = `Bearer ${credentials.bearerToken || credentials.token}`;
      }
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'PowerAI', version: '2.0' } } }),
      });
      if (!res.ok) {
        return errorResult({
          provider: 'MCP',
          operation: 'testConnection',
          errorCode: 'CONNECTION_FAILED',
          errorMessage: `MCP server returned HTTP ${res.status}`,
          retryable: res.status >= 500,
        });
      }
      return okResult({
        provider: 'MCP',
        operation: 'testConnection',
        data: { connected: true, endpointUrl: endpoint },
      });
    } catch (err) {
      return errorResult({
        provider: 'MCP',
        operation: 'testConnection',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  async discoverTools({ server, credentials = {}, fetchImpl = fetch }) {
    const isFixture = server.transport === 'FIXTURE';
    if (isFixture) {
      return okResult({
        provider: 'MCP',
        operation: 'discoverTools',
        data: { tools: FIXTURE_MCP_TOOLS },
        metadata: { fixtureBacked: true },
      });
    }

    if (!server.endpointUrl) {
      return errorResult({
        provider: 'MCP',
        operation: 'discoverTools',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'MCP endpointUrl is not configured.',
      });
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (credentials.bearerToken || credentials.token) {
        headers.Authorization = `Bearer ${credentials.bearerToken || credentials.token}`;
      }
      const res = await fetchImpl(server.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      if (!res.ok) {
        return errorResult({
          provider: 'MCP',
          operation: 'discoverTools',
          errorCode: 'DISCOVERY_FAILED',
          errorMessage: `MCP tools/list failed (${res.status})`,
          retryable: res.status >= 500,
        });
      }
      const json = await res.json();
      const tools = (json.result?.tools || []).map((t) => ({
        name: t.name,
        displayName: t.title || t.name,
        description: t.description || '',
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        permissionScope: 'READ',
        requiresConfirmation: true,
      }));
      return okResult({
        provider: 'MCP',
        operation: 'discoverTools',
        data: { tools },
      });
    } catch (err) {
      return errorResult({
        provider: 'MCP',
        operation: 'discoverTools',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  async invokeTool({ server, tool, input = {}, credentials = {}, fetchImpl = fetch }) {
    const check = validateToolInputAgainstSchema(tool.inputSchema || {}, input);
    if (!check.valid) {
      return errorResult({
        provider: 'MCP',
        operation: 'invokeTool',
        errorCode: 'INVALID_TOOL_INPUT',
        errorMessage: check.errors.join('; '),
      });
    }

    if (server.transport === 'FIXTURE') {
      return okResult({
        provider: 'MCP',
        operation: 'invokeTool',
        data: {
          untrustedExternalData: true,
          result: {
            tool: tool.name,
            input: redactSensitiveObject(input),
            summary: `Fixture output for ${tool.name}`,
            status: 'OK',
          },
        },
        metadata: { fixtureBacked: true },
      });
    }

    if (!server.endpointUrl) {
      return errorResult({
        provider: 'MCP',
        operation: 'invokeTool',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'MCP server endpointUrl is not configured.',
      });
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (credentials.bearerToken || credentials.token) {
        headers.Authorization = `Bearer ${credentials.bearerToken || credentials.token}`;
      }
      const res = await fetchImpl(server.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: tool.name, arguments: input },
        }),
      });
      if (!res.ok) {
        return errorResult({
          provider: 'MCP',
          operation: 'invokeTool',
          errorCode: 'INVOCATION_FAILED',
          errorMessage: `MCP tool invocation failed (${res.status})`,
          retryable: res.status === 429 || res.status >= 500,
        });
      }
      const json = await res.json();
      return okResult({
        provider: 'MCP',
        operation: 'invokeTool',
        data: {
          untrustedExternalData: true,
          result: redactSensitiveObject(json.result || json),
        },
      });
    } catch (err) {
      return errorResult({
        provider: 'MCP',
        operation: 'invokeTool',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err.message,
        retryable: true,
      });
    }
  }

  normalizeEvent({ payload = {}, projectId = null, integrationId = null }) {
    return okResult({
      provider: 'MCP',
      operation: 'normalizeEvent',
      data: createNormalizedEvent({
        eventId: payload.executionId || payload.id,
        provider: 'MCP',
        eventType: 'mcp.tool.executed',
        projectId,
        environment: 'external-tool',
        resourceType: 'mcp_tool',
        resourceId: String(payload.toolName || 'unknown'),
        severity: 'INFO',
        integrationId,
        data: redactSensitiveObject({ ...payload, untrustedExternalData: true }),
      }),
    });
  }
}
