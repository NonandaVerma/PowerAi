import { Router } from 'express';
import { z } from 'zod';
import { INTEGRATION_PROVIDERS } from '@powerai/shared-schemas';
import { encryptCredentials, maskSecret } from '../../config/crypto.js';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';
import { redactSensitiveObject } from './contracts/integration.contract.js';

const ALL_PROVIDERS = [
  'GITHUB',
  'SENTRY',
  'POSTHOG',
  'VERCEL',
  'PROMETHEUS',
  'SLACK',
  'OPENTELEMETRY',
  'DOCKER',
  'MCP',
];

const createIntegrationSchema = z.object({
  provider: z.enum(ALL_PROVIDERS),
  displayName: z.string().min(2).max(100).trim(),
  projectId: z.string().uuid().optional().nullable(),
  externalProjectId: z.string().max(160).optional().nullable(),
  environment: z.string().max(64).default('production'),
  authMethod: z.string().max(64).optional(),
  credentialType: z.string().max(64).optional(),
  scopes: z.array(z.string()).default([]),
  credentials: z.record(z.string()).default({}),
  config: z.record(z.any()).default({}),
});

const patchIntegrationSchema = z.object({
  displayName: z.string().min(2).max(100).trim().optional(),
  projectId: z.string().uuid().optional().nullable(),
  credentials: z.record(z.string()).optional(),
  config: z.record(z.any()).optional(),
  scopes: z.array(z.string()).optional(),
});

const syncBodySchema = z.object({
  projectId: z.string().uuid().optional(),
  mode: z.enum(['INITIAL', 'INCREMENTAL']).default('INCREMENTAL'),
});

const registerWebhookSchema = z.object({
  projectId: z.string().uuid().optional(),
  endpointUrl: z.string().min(1),
  events: z.array(z.string()).default([]),
  secret: z.string().min(8).optional(),
});

const createMcpServerSchema = z.object({
  name: z.string().min(2).max(120).trim(),
  projectId: z.string().uuid().optional().nullable(),
  integrationId: z.string().uuid().optional().nullable(),
  transport: z.enum(['HTTP', 'SSE', 'STDIO', 'FIXTURE']).default('HTTP'),
  endpointUrl: z.string().optional().nullable(),
  authMetadata: z.record(z.any()).default({}),
  allowlistEnabled: z.boolean().default(true),
});

const patchMcpServerSchema = z.object({
  name: z.string().min(2).max(120).trim().optional(),
  endpointUrl: z.string().optional().nullable(),
  allowlistEnabled: z.boolean().optional(),
  status: z.string().optional(),
});

const invokeMcpToolSchema = z.object({
  projectId: z.string().uuid().optional(),
  input: z.record(z.any()).default({}),
  confirmed: z.boolean().default(false),
});

export function createIntegrationsRouter({
  prisma,
  auth,
  audit,
  registry,
  service,
  syncService,
  mcpService,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  // Legacy & Registry catalog routes
  router.get(
    '/catalog',
    asyncHandler(async (_req, res) => {
      res.json({ success: true, data: INTEGRATION_PROVIDERS });
    })
  );

  router.get(
    '/catalogue',
    asyncHandler(async (_req, res) => {
      res.json({
        success: true,
        data: {
          categories: registry.listCategories(),
          providers: registry.listProviders(),
        },
      });
    })
  );

  router.get(
    '/providers',
    asyncHandler(async (req, res) => {
      const providers = registry.listProviders({ category: req.query.category });
      res.json({ success: true, data: providers });
    })
  );

  router.get(
    '/providers/:providerId',
    asyncHandler(async (req, res) => {
      const meta = registry.getProvider(req.params.providerId);
      if (!meta) throw new NotFoundError('Provider not found in registry');
      const { adapter: _adapter, ...cleanMeta } = meta;
      res.json({ success: true, data: cleanMeta });
    })
  );

  router.get(
    '/providers/:providerId/capabilities',
    asyncHandler(async (req, res) => {
      const adapter = registry.getAdapter(req.params.providerId);
      const meta = registry.getProvider(req.params.providerId);
      if (!adapter || !meta) throw new NotFoundError('Provider not found in registry');
      const caps = adapter.getCapabilities();
      res.json({
        success: true,
        data: {
          providerId: meta.providerId,
          displayName: meta.displayName,
          category: meta.category,
          capabilities: caps.data.capabilities,
          supportedWebhookEvents: meta.supportedWebhookEvents,
          supportedSyncOperations: meta.supportedSyncOperations,
          supportedAuthMethods: meta.supportedAuthMethods,
          configSchema: meta.configSchema,
        },
      });
    })
  );

  // ============================================================
  // MCP Server & Tool Routes (declared before /:integrationId)
  // ============================================================
  router.get(
    '/mcp/servers',
    asyncHandler(async (req, res) => {
      const servers = await prisma.mCPServer.findMany({
        where: {
          organizationId: req.orgId,
          ...(req.query.projectId ? { projectId: String(req.query.projectId) } : {}),
        },
        include: { tools: true, executions: { orderBy: { executedAt: 'desc' }, take: 10 } },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: servers });
    })
  );

  router.post(
    '/mcp/servers',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = createMcpServerSchema.parse(req.body || {});
      const server = await mcpService.registerServer({
        organizationId: req.orgId,
        projectId: body.projectId || null,
        integrationId: body.integrationId || null,
        payload: body,
        actorUserId: req.user.id,
      });
      res.status(201).json({ success: true, data: server });
    })
  );

  router.get(
    '/mcp/servers/:serverId',
    asyncHandler(async (req, res) => {
      const server = await prisma.mCPServer.findFirst({
        where: { id: req.params.serverId, organizationId: req.orgId },
        include: { tools: true, executions: { orderBy: { executedAt: 'desc' }, take: 25 } },
      });
      if (!server) throw new NotFoundError('MCP server not found');
      res.json({ success: true, data: server });
    })
  );

  router.patch(
    '/mcp/servers/:serverId',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = patchMcpServerSchema.parse(req.body || {});
      const existing = await prisma.mCPServer.findFirst({
        where: { id: req.params.serverId, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('MCP server not found');
      const updated = await prisma.mCPServer.update({
        where: { id: existing.id },
        data: body,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.delete(
    '/mcp/servers/:serverId',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const existing = await prisma.mCPServer.findFirst({
        where: { id: req.params.serverId, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('MCP server not found');
      await prisma.mCPServer.delete({ where: { id: existing.id } });
      res.json({ success: true, data: { deleted: true } });
    })
  );

  router.post(
    '/mcp/servers/:serverId/discover',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const tools = await mcpService.discoverTools({
        organizationId: req.orgId,
        serverId: req.params.serverId,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: { tools } });
    })
  );

  router.get(
    '/mcp/servers/:serverId/tools',
    asyncHandler(async (req, res) => {
      const server = await prisma.mCPServer.findFirst({
        where: { id: req.params.serverId, organizationId: req.orgId },
      });
      if (!server) throw new NotFoundError('MCP server not found');
      const tools = await prisma.mCPTool.findMany({
        where: { serverId: server.id, organizationId: req.orgId },
        orderBy: { name: 'asc' },
      });
      res.json({ success: true, data: tools });
    })
  );

  router.post(
    '/mcp/tools/:toolId/enable',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const updated = await mcpService.updateToolFlags({
        organizationId: req.orgId,
        toolId: req.params.toolId,
        updates: { isEnabled: true, isAllowed: req.body?.isAllowed !== false },
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.post(
    '/mcp/tools/:toolId/disable',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const updated = await mcpService.updateToolFlags({
        organizationId: req.orgId,
        toolId: req.params.toolId,
        updates: { isEnabled: false },
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.post(
    '/mcp/tools/:toolId/invoke',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = invokeMcpToolSchema.parse(req.body || {});
      const execution = await mcpService.invokeTool({
        organizationId: req.orgId,
        toolId: req.params.toolId,
        input: body.input,
        confirmed: body.confirmed,
        projectId: body.projectId || null,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: execution });
    })
  );

  // ============================================================
  // Org Integration CRUD & Lifecycle
  // ============================================================
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const rows = await prisma.integration.findMany({
        where: {
          organizationId: req.orgId,
          ...(req.query.projectId ? { projectId: String(req.query.projectId) } : {}),
          ...(req.query.provider ? { provider: String(req.query.provider).toUpperCase() } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: rows.map(service.sanitizeIntegration) });
    })
  );

  router.post(
    '/',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = createIntegrationSchema.parse(req.body || {});
      const created = await service.createIntegration({
        organizationId: req.orgId,
        projectId: body.projectId || null,
        body,
        actorUserId: req.user.id,
      });
      res.status(201).json({ success: true, data: created });
    })
  );

  router.get(
    '/:integrationId',
    asyncHandler(async (req, res) => {
      const row = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
        include: { projectBindings: true },
      });
      if (!row) throw new NotFoundError('Integration not found');
      res.json({
        success: true,
        data: {
          ...service.sanitizeIntegration(row),
          projectBindings: row.projectBindings || [],
        },
      });
    })
  );

  router.patch(
    '/:integrationId',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = patchIntegrationSchema.parse(req.body || {});
      const existing = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('Integration not found');

      let encryptedUpdate = {};
      if (body.credentials && Object.keys(body.credentials).length > 0) {
        encryptedUpdate = encryptCredentials(body.credentials);
      }
      const nextConfig = body.config ? { ...(existing.configJson || {}), ...body.config } : existing.configJson;
      const updated = await prisma.integration.update({
        where: { id: existing.id },
        data: {
          ...(body.displayName ? { displayName: body.displayName } : {}),
          ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
          ...(body.scopes ? { scopes: body.scopes } : {}),
          configJson: nextConfig,
          ...encryptedUpdate,
        },
      });
      res.json({ success: true, data: service.sanitizeIntegration(updated) });
    })
  );

  router.delete(
    '/:integrationId',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const existing = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('Integration not found');
      await prisma.integration.delete({ where: { id: existing.id } });
      await audit.log({
        organizationId: req.orgId,
        actorUserId: req.user.id,
        action: 'INTEGRATION_DELETED',
        resourceType: 'integration',
        resourceId: existing.id,
      });
      res.json({ success: true, data: { deleted: true } });
    })
  );

  // Connection verification & lifecycle
  router.post(
    '/:integrationId/verify',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const result = await service.testAndConnect({
        organizationId: req.orgId,
        integrationId: req.params.integrationId,
        markConnectedOnPass: true,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: result });
    })
  );

  router.post(
    '/:integrationId/test',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const result = await service.testAndConnect({
        organizationId: req.orgId,
        integrationId: req.params.integrationId,
        markConnectedOnPass: false,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: result });
    })
  );

  router.post(
    '/:integrationId/connect',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const result = await service.testAndConnect({
        organizationId: req.orgId,
        integrationId: req.params.integrationId,
        markConnectedOnPass: true,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: result });
    })
  );

  router.post(
    '/:integrationId/reconnect',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const result = await service.testAndConnect({
        organizationId: req.orgId,
        integrationId: req.params.integrationId,
        markConnectedOnPass: true,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: result });
    })
  );

  router.post(
    '/:integrationId/disconnect',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const updated = await service.disconnect({
        organizationId: req.orgId,
        integrationId: req.params.integrationId,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.get(
    '/:integrationId/health',
    asyncHandler(async (req, res) => {
      const row = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!row) throw new NotFoundError('Integration not found');
      const adapter = registry.getAdapter(row.provider);
      const health = adapter ? await adapter.getHealth({ integration: row }) : { data: { status: row.status } };
      res.json({ success: true, data: health.data });
    })
  );

  // Sync & History
  router.post(
    '/:integrationId/sync',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = syncBodySchema.parse(req.body || {});
      const out = await syncService.runSync({
        organizationId: req.orgId,
        integrationId: req.params.integrationId,
        projectId: body.projectId || null,
        mode: body.mode,
        actorUserId: req.user.id,
      });
      res.status(out.syncRun.status === 'COMPLETED' ? 200 : 202).json({
        success: true,
        data: { syncRun: out.syncRun, fixtureBacked: Boolean(out.result?.metadata?.fixtureBacked) },
      });
    })
  );

  router.get(
    '/:integrationId/sync-history',
    asyncHandler(async (req, res) => {
      const integration = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!integration) throw new NotFoundError('Integration not found');
      const runs = await prisma.integrationSyncRun.findMany({
        where: { integrationId: integration.id, organizationId: req.orgId },
        orderBy: { startedAt: 'desc' },
        take: 30,
      });
      res.json({ success: true, data: runs });
    })
  );

  router.get(
    '/:integrationId/sync-status',
    asyncHandler(async (req, res) => {
      const integration = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!integration) throw new NotFoundError('Integration not found');
      const latest = await prisma.integrationSyncRun.findFirst({
        where: { integrationId: integration.id, organizationId: req.orgId },
        orderBy: { startedAt: 'desc' },
      });
      res.json({
        success: true,
        data: {
          integrationStatus: integration.status,
          healthStatus: integration.healthStatus,
          lastSyncedAt: integration.lastSyncedAt,
          latestRun: latest || null,
        },
      });
    })
  );

  // Webhooks management per integration
  router.get(
    '/:integrationId/webhooks',
    asyncHandler(async (req, res) => {
      const integration = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!integration) throw new NotFoundError('Integration not found');
      const hooks = await prisma.integrationWebhook.findMany({
        where: { integrationId: integration.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({
        success: true,
        data: hooks.map(({ encryptedSecret: _e, secretIv: _i, secretTag: _t, ...safe }) => safe),
      });
    })
  );

  router.post(
    '/:integrationId/webhooks/register',
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = registerWebhookSchema.parse(req.body || {});
      const integration = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!integration) throw new NotFoundError('Integration not found');

      const adapter = registry.getAdapter(integration.provider);
      const regRes = adapter
        ? await adapter.registerWebhook({
            config: integration.configJson || {},
            webhookUrl: body.endpointUrl,
            events: body.events,
          })
        : { success: true, data: {} };

      const encrypted = body.secret ? encryptCredentials({ secret: body.secret }) : null;
      const hook = await prisma.integrationWebhook.create({
        data: {
          organizationId: req.orgId,
          projectId: body.projectId || integration.projectId || null,
          integrationId: integration.id,
          provider: integration.provider,
          endpointUrl: body.endpointUrl,
          subscribedEvents: body.events,
          secretHint: body.secret ? maskSecret(body.secret) : null,
          encryptedSecret: encrypted?.encryptedCredentials || null,
          secretIv: encrypted?.credentialsIv || null,
          secretTag: encrypted?.credentialsTag || null,
          status: 'ACTIVE',
        },
      });
      const { encryptedSecret: _e, secretIv: _i, secretTag: _t, ...safeHook } = hook;
      res.status(201).json({ success: true, data: { webhook: safeHook, providerResult: regRes.data } });
    })
  );

  // Events per integration
  router.get(
    '/:integrationId/events',
    asyncHandler(async (req, res) => {
      const integration = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!integration) throw new NotFoundError('Integration not found');
      const events = await prisma.integrationEvent.findMany({
        where: { integrationId: integration.id, organizationId: req.orgId },
        orderBy: { receivedAt: 'desc' },
        take: 50,
      });
      res.json({ success: true, data: events.map((e) => redactSensitiveObject(e)) });
    })
  );

  // Reusable Slack / Alert notification dispatch
  router.post(
    '/:integrationId/notify',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const integration = await prisma.integration.findFirst({
        where: { id: req.params.integrationId, organizationId: req.orgId },
      });
      if (!integration) throw new NotFoundError('Integration not found');
      const out = await service.sendSlackNotification({
        organizationId: req.orgId,
        projectId: integration.projectId,
        notification: req.body || {},
      });
      res.json({ success: true, data: out });
    })
  );

  return router;
}

export function createIntegrationsProjectAndEventsRouter({
  prisma,
  auth,
  service,
  eventsService,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/integrations',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const bindings = await prisma.integrationProjectBinding.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        include: { integration: true },
        orderBy: { createdAt: 'desc' },
      });
      const direct = await prisma.integration.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      const byId = new Map();
      for (const row of direct) {
        byId.set(row.id, { ...service.sanitizeIntegration(row), binding: null });
      }
      for (const b of bindings) {
        if (b.integration) {
          byId.set(b.integration.id, {
            ...service.sanitizeIntegration(b.integration),
            binding: {
              id: b.id,
              externalProjectId: b.externalProjectId,
              environment: b.environment,
              isEnabled: b.isEnabled,
              lastSyncedAt: b.lastSyncedAt,
            },
          });
        }
      }
      res.json({ success: true, data: Array.from(byId.values()) });
    })
  );

  router.post(
    '/projects/:projectId/integrations',
    auth.requireProject,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = createIntegrationSchema.parse({ ...(req.body || {}), projectId: req.project.id });
      const created = await service.createIntegration({
        organizationId: req.orgId,
        projectId: req.project.id,
        body,
        actorUserId: req.user.id,
      });
      res.status(201).json({ success: true, data: created });
    })
  );

  router.get(
    '/projects/:projectId/integration-events',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const events = await prisma.integrationEvent.findMany({
        where: {
          organizationId: req.orgId,
          projectId: req.project.id,
          ...(req.query.provider ? { provider: String(req.query.provider).toUpperCase() } : {}),
          ...(req.query.status ? { status: String(req.query.status) } : {}),
        },
        orderBy: { receivedAt: 'desc' },
        take: 100,
      });
      res.json({ success: true, data: events });
    })
  );

  router.get(
    '/integration-events/:eventId',
    asyncHandler(async (req, res) => {
      const event = await prisma.integrationEvent.findFirst({
        where: { id: req.params.eventId, organizationId: req.orgId },
      });
      if (!event) throw new NotFoundError('Integration event not found');
      res.json({ success: true, data: event });
    })
  );

  router.post(
    '/integration-events/:eventId/retry',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const retried = await eventsService.retryEvent({
        organizationId: req.orgId,
        eventId: req.params.eventId,
      });
      if (!retried) throw new NotFoundError('Integration event not found');
      res.json({ success: true, data: retried });
    })
  );

  return router;
}
