import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { decryptCredentials, encryptCredentials } from '../../config/crypto.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../middleware/errorHandler.js';
import { redactSensitiveObject } from './contracts/integration.contract.js';

export function createMcpService({ prisma, registry, audit, eventBus }) {
  async function registerServer({ organizationId, projectId = null, integrationId = null, payload, actorUserId }) {
    const server = await prisma.mCPServer.create({
      data: {
        organizationId,
        projectId,
        integrationId,
        name: payload.name,
        transport: payload.transport || 'HTTP',
        endpointUrl: payload.endpointUrl || null,
        status: payload.transport === 'FIXTURE' ? 'CONFIGURED' : payload.endpointUrl ? 'CONFIGURED' : 'NOT_CONFIGURED',
        authMetadata: redactSensitiveObject(payload.authMetadata || {}),
        allowlistEnabled: payload.allowlistEnabled !== false,
      },
    });

    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: 'MCP_SERVER_REGISTERED',
        resourceType: 'mcp_server',
        resourceId: server.id,
        metadata: { name: server.name, transport: server.transport },
      });
    }
    return server;
  }

  async function discoverTools({ organizationId, serverId, actorUserId }) {
    const server = await prisma.mCPServer.findFirst({
      where: { id: serverId, organizationId },
    });
    if (!server) throw new NotFoundError('MCP server not found');

    const adapter = registry.getAdapter('MCP');
    const integration = server.integrationId
      ? await prisma.integration.findFirst({ where: { id: server.integrationId, organizationId } })
      : null;
    const credentials = integration ? decryptCredentials(integration) || {} : {};

    const disc = await adapter.discoverTools({ server, credentials });
    if (!disc.success) {
      await prisma.mCPServer.update({
        where: { id: server.id },
        data: { status: disc.errorCode === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'ERROR', lastHealthCheckAt: new Date() },
      });
      throw new BadRequestError(disc.errorMessage);
    }

    const savedTools = [];
    for (const t of disc.data.tools || []) {
      const row = await prisma.mCPTool.upsert({
        where: { serverId_name: { serverId: server.id, name: t.name } },
        update: {
          displayName: t.displayName || t.name,
          description: t.description || '',
          inputSchema: t.inputSchema || {},
          permissionScope: t.permissionScope || 'READ',
          requiresConfirmation: t.requiresConfirmation !== false,
          metadata: { fixtureBacked: Boolean(disc.metadata?.fixtureBacked) },
        },
        create: {
          organizationId,
          serverId: server.id,
          name: t.name,
          displayName: t.displayName || t.name,
          description: t.description || '',
          inputSchema: t.inputSchema || {},
          isEnabled: true,
          isAllowed: true,
          requiresConfirmation: t.requiresConfirmation !== false,
          permissionScope: t.permissionScope || 'READ',
          metadata: { fixtureBacked: Boolean(disc.metadata?.fixtureBacked) },
        },
      });
      savedTools.push(row);
    }

    await prisma.mCPServer.update({
      where: { id: server.id },
      data: { status: 'CONNECTED', lastDiscoveredAt: new Date(), lastHealthCheckAt: new Date() },
    });

    if (audit) {
      await audit.log({
        organizationId,
        projectId: server.projectId,
        actorUserId,
        action: 'MCP_TOOLS_DISCOVERED',
        resourceType: 'mcp_server',
        resourceId: server.id,
        metadata: { toolCount: savedTools.length },
      });
    }

    return savedTools;
  }

  async function updateToolFlags({ organizationId, toolId, updates, actorUserId }) {
    const tool = await prisma.mCPTool.findFirst({
      where: { id: toolId, organizationId },
    });
    if (!tool) throw new NotFoundError('MCP tool not found');

    const updated = await prisma.mCPTool.update({
      where: { id: tool.id },
      data: updates,
    });

    if (audit) {
      await audit.log({
        organizationId,
        actorUserId,
        action: 'MCP_TOOL_POLICY_UPDATED',
        resourceType: 'mcp_tool',
        resourceId: tool.id,
        metadata: updates,
      });
    }
    return updated;
  }

  async function invokeTool({ organizationId, toolId, input = {}, confirmed = false, actorUserId, projectId = null }) {
    const tool = await prisma.mCPTool.findFirst({
      where: { id: toolId, organizationId },
    });
    if (!tool) throw new NotFoundError('MCP tool not found');

    const server = await prisma.mCPServer.findFirst({
      where: { id: tool.serverId, organizationId },
    });
    if (!server) throw new NotFoundError('MCP server not found');

    if (server.status === 'DISCONNECTED' || server.status === 'ERROR') {
      throw new BadRequestError(`MCP server '${server.name}' is ${server.status}`);
    }

    if (!tool.isEnabled || (server.allowlistEnabled && !tool.isAllowed)) {
      await prisma.mCPToolExecution.create({
        data: {
          organizationId,
          projectId: projectId || server.projectId,
          serverId: server.id,
          toolId: tool.id,
          actorUserId,
          status: 'BLOCKED',
          inputPayload: redactSensitiveObject(input),
          errorCode: 'TOOL_PERMISSION_DENIED',
          errorMessage: 'Tool is disabled or excluded from server allowlist.',
          confirmed: Boolean(confirmed),
        },
      });
      throw new ForbiddenError(`MCP tool '${tool.name}' is disabled or not in server allowlist.`);
    }

    if (tool.requiresConfirmation && !confirmed) {
      throw new BadRequestError(`MCP tool '${tool.name}' requires explicit confirmation before execution.`);
    }

    const adapter = registry.getAdapter('MCP');
    const integration = server.integrationId
      ? await prisma.integration.findFirst({ where: { id: server.integrationId, organizationId } })
      : null;
    const credentials = integration ? decryptCredentials(integration) || {} : {};

    const start = Date.now();
    const res = await adapter.invokeTool({ server, tool, input, credentials });
    const durationMs = Date.now() - start;

    const execution = await prisma.mCPToolExecution.create({
      data: {
        organizationId,
        projectId: projectId || server.projectId,
        serverId: server.id,
        toolId: tool.id,
        actorUserId,
        status: res.success ? 'COMPLETED' : 'FAILED',
        inputPayload: redactSensitiveObject(input),
        outputData: res.success ? res.data : null,
        errorCode: res.errorCode,
        errorMessage: res.errorMessage,
        durationMs,
        confirmed: Boolean(confirmed),
      },
    });

    if (audit) {
      await audit.log({
        organizationId,
        projectId: execution.projectId,
        actorUserId,
        action: 'MCP_TOOL_INVOKED',
        resourceType: 'mcp_tool_execution',
        resourceId: execution.id,
        metadata: { serverId: server.id, toolName: tool.name, status: execution.status, durationMs },
      });
    }

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.MCP_TOOL_INVOKED,
        organizationId,
        projectId: execution.projectId,
        payload: { executionId: execution.id, toolName: tool.name, status: execution.status },
      });
    }

    if (!res.success) {
      throw new BadRequestError(res.errorMessage);
    }

    return execution;
  }

  return { registerServer, discoverTools, updateToolFlags, invokeTool };
}

export function createIntegrationsService({ prisma, registry, audit, eventBus }) {
  function sanitizeIntegration(row) {
    let maskedHint = null;
    try {
      const decrypted = decryptCredentials(row);
      if (decrypted) {
        const firstKey = Object.keys(decrypted)[0];
        if (firstKey && decrypted[firstKey]) {
          const val = String(decrypted[firstKey]);
          maskedHint = val.length <= 8 ? '****' : `${val.slice(0, 4)}****${val.slice(-4)}`;
        }
      }
    } catch {
      maskedHint = '****';
    }
    return {
      id: row.id,
      organizationId: row.organizationId,
      projectId: row.projectId,
      provider: row.provider,
      displayName: row.displayName,
      status: row.status,
      authMethod: row.authMethod || 'API_TOKEN',
      credentialType: row.credentialType || 'TOKEN',
      scopes: row.scopes || [],
      configJson: row.configJson || {},
      healthStatus: row.healthStatus || row.status,
      healthDetails: row.healthDetails || null,
      maskedCredential: maskedHint,
      lastVerifiedAt: row.lastVerifiedAt,
      lastCheckedAt: row.lastCheckedAt || null,
      lastSyncedAt: row.lastSyncedAt || null,
      lastErrorCode: row.lastErrorCode || null,
      lastErrorMessage: row.lastErrorMessage || null,
      fixtureBacked: Boolean(row.configJson?.fixtureMode || row.metadata?.fixtureBacked),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async function createIntegration({ organizationId, projectId = null, body, actorUserId }) {
    const providerId = String(body.provider).toUpperCase();
    const adapter = registry.getAdapter(providerId);
    const hasSecrets = Object.keys(body.credentials || {}).length > 0;
    const hasConfig = Object.keys(body.config || {}).length > 0;

    if (adapter) {
      const val = adapter.validateConfiguration({ config: body.config || {}, credentials: body.credentials || {} });
      // Allow saving NOT_CONFIGURED shell unless explicitly invalid query/config (e.g. invalid PromQL)
      if (!val.success && val.errorCode === 'INVALID_PROMQL_QUERY') {
        throw new BadRequestError(val.errorMessage);
      }
    }

    const encrypted = hasSecrets
      ? encryptCredentials(body.credentials)
      : { encryptedCredentials: null, credentialsIv: null, credentialsTag: null };

    // Crucial Phase H rule: NEVER mark CONNECTED at creation until an explicit testConnection succeeds!
    const initialStatus = hasSecrets || hasConfig ? 'CONFIGURED' : 'NOT_CONFIGURED';

    const created = await prisma.integration.create({
      data: {
        organizationId,
        projectId,
        provider: providerId,
        displayName: body.displayName,
        status: initialStatus,
        authMethod: body.authMethod || 'API_TOKEN',
        credentialType: body.credentialType || 'TOKEN',
        scopes: body.scopes || [],
        healthStatus: initialStatus,
        ...encrypted,
        configJson: body.config || {},
        metadata: { fixtureBacked: Boolean(body.config?.fixtureMode) },
      },
    });

    if (projectId) {
      await prisma.integrationProjectBinding.upsert({
        where: { integrationId_projectId: { integrationId: created.id, projectId } },
        update: {
          externalProjectId: body.externalProjectId || body.config?.projectId || null,
          environment: body.environment || body.config?.environment || 'production',
        },
        create: {
          organizationId,
          projectId,
          integrationId: created.id,
          externalProjectId: body.externalProjectId || body.config?.projectId || null,
          environment: body.environment || body.config?.environment || 'production',
        },
      });
    }

    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: 'INTEGRATION_CONFIGURED',
        resourceType: 'integration',
        resourceId: created.id,
        metadata: { provider: providerId, status: initialStatus },
      });
    }

    return sanitizeIntegration(created);
  }

  async function testAndConnect({ organizationId, integrationId, markConnectedOnPass = true, actorUserId }) {
    const integration = await prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
    });
    if (!integration) throw new NotFoundError('Integration not found');

    const adapter = registry.getAdapter(integration.provider);
    if (!adapter) {
      throw new BadRequestError(`No adapter registered for ${integration.provider}`);
    }

    const credentials = decryptCredentials(integration) || {};
    const config = integration.configJson || {};
    const testRes = await adapter.testConnection({ config, credentials, integration });

    const now = new Date();
    const isNotConfigured = testRes.errorCode === 'NOT_CONFIGURED' || testRes.errorCode === 'MISSING_CREDENTIALS';
    const nextStatus = testRes.success
      ? markConnectedOnPass
        ? 'CONNECTED'
        : integration.status
      : isNotConfigured
        ? 'NOT_CONFIGURED'
        : 'ERROR';

    const nextHealth = testRes.success
      ? testRes.metadata?.fixtureBacked
        ? 'FIXTURE_HEALTHY'
        : 'HEALTHY'
      : isNotConfigured
        ? 'NOT_CONFIGURED'
        : 'ERROR';

    const updated = await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: nextStatus,
        healthStatus: nextHealth,
        healthDetails: testRes.data ? redactSensitiveObject(testRes.data) : null,
        lastVerifiedAt: testRes.success ? now : integration.lastVerifiedAt,
        lastCheckedAt: now,
        lastErrorCode: testRes.success ? null : testRes.errorCode,
        lastErrorMessage: testRes.success ? null : testRes.errorMessage,
        scopes: Array.isArray(testRes.data?.scopes) ? testRes.data.scopes : integration.scopes,
      },
    });

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: testRes.success ? REALTIME_EVENTS.INTEGRATION_CONNECTED : REALTIME_EVENTS.INTEGRATION_HEALTH_UPDATED,
        organizationId,
        projectId: updated.projectId,
        payload: { integrationId: updated.id, provider: updated.provider, status: updated.status, healthStatus: nextHealth },
      });
    }

    if (audit) {
      await audit.log({
        organizationId,
        projectId: updated.projectId,
        actorUserId,
        action: testRes.success ? 'INTEGRATION_CONNECTION_VERIFIED' : 'INTEGRATION_CONNECTION_FAILED',
        resourceType: 'integration',
        resourceId: updated.id,
        metadata: { provider: updated.provider, status: updated.status, errorCode: testRes.errorCode || null },
      });
    }

    return {
      verified: testRes.success,
      details: testRes.success ? testRes.data : { errorCode: testRes.errorCode, error: testRes.errorMessage },
      integration: sanitizeIntegration(updated),
    };
  }

  async function disconnect({ organizationId, integrationId, actorUserId }) {
    const integration = await prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
    });
    if (!integration) throw new NotFoundError('Integration not found');

    const adapter = registry.getAdapter(integration.provider);
    if (adapter) {
      await adapter.disconnect({ integration }).catch(() => {});
    }

    const updated = await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: 'DISCONNECTED',
        healthStatus: 'DISCONNECTED',
        lastCheckedAt: new Date(),
      },
    });

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.INTEGRATION_DISCONNECTED,
        organizationId,
        projectId: updated.projectId,
        payload: { integrationId: updated.id, provider: updated.provider },
      });
    }

    if (audit) {
      await audit.log({
        organizationId,
        projectId: updated.projectId,
        actorUserId,
        action: 'INTEGRATION_DISCONNECTED',
        resourceType: 'integration',
        resourceId: updated.id,
        metadata: { provider: updated.provider },
      });
    }

    return sanitizeIntegration(updated);
  }

  async function sendSlackNotification({ organizationId, projectId = null, notification }) {
    const slackInt = await prisma.integration.findFirst({
      where: {
        organizationId,
        provider: 'SLACK',
        status: { in: ['CONNECTED', 'CONFIGURED'] },
        ...(projectId ? { OR: [{ projectId }, { projectId: null }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!slackInt) {
      return { delivered: false, status: 'NOT_CONFIGURED', message: 'No SLACK integration configured.' };
    }
    const adapter = registry.getAdapter('SLACK');
    const credentials = decryptCredentials(slackInt) || {};
    const res = await adapter.sendNotification({
      config: slackInt.configJson || {},
      credentials,
      notification,
    });
    return { delivered: res.success, status: res.success ? 'DELIVERED' : res.errorCode, details: res.data || res.errorMessage };
  }

  return {
    sanitizeIntegration,
    createIntegration,
    testAndConnect,
    disconnect,
    sendSlackNotification,
  };
}
