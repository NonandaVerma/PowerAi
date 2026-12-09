import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { errorHandler } from './middleware/errorHandler.js';
import { apiRateLimiter } from './middleware/rateLimit.js';
import { createAuditService } from './services/audit.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createOrganizationsRouter } from './modules/organizations/organizations.routes.js';
import { createProjectsRouter } from './modules/projects/projects.routes.js';
import { createProjectSourcesService } from './modules/projects/projectSources.service.js';
import { createProjectSourcesRouter } from './modules/projects/projectSources.routes.js';
import {
  createIntegrationsProjectAndEventsRouter,
  createIntegrationsRouter,
} from './modules/integrations/integrations.routes.js';
import { createIntegrationRegistry } from './modules/integrations/integrations.registry.js';
import { createIntegrationEventsService } from './modules/integrations/integrations.events.js';
import { createIntegrationSyncService } from './modules/integrations/integrations.sync.js';
import { createUnifiedWebhooksRouter } from './modules/integrations/integrations.webhooks.js';
import {
  createIntegrationsService,
  createMcpService,
} from './modules/integrations/integrations.service.js';
import { createIntelligenceRouter } from './modules/intelligence/intelligence.routes.js';
import { createFindingsRouter } from './modules/findings/findings.routes.js';
import { createAgentsRouter } from './modules/agents/agents.routes.js';
import { createTasksRouter } from './modules/tasks/tasks.routes.js';
import { createLifecycleRouter, createTelemetryIngestRouter } from './modules/lifecycle/lifecycle.routes.js';
import { createLoopsRouter } from './modules/loops/loops.routes.js';
import { createLoopEventRouter } from './modules/loops/loopOrchestrator.js';
import { createSuggestionsRouter } from './modules/suggestions/suggestions.routes.js';
import { createSolutionsRouter } from './modules/solutions/solutions.routes.js';
import { createMetricsRouter } from './modules/metrics/metrics.routes.js';
import { createReflectionsRouter } from './modules/reflections/reflections.routes.js';
import { createEngineeringMemoryService } from './modules/knowledge/memory.service.js';
import { createKnowledgeGraphService } from './modules/knowledge/knowledge.service.js';
import { createKnowledgeRouter } from './modules/knowledge/knowledge.routes.js';

export function createApp({ prisma, eventBus, aiClient, temporalClient = null }) {
  const app = express();
  const auth = createAuthMiddleware(prisma);
  const audit = createAuditService(prisma);
  const registry = createIntegrationRegistry();
  const loopEventRouter = createLoopEventRouter({ prisma, temporalClient, eventBus });
  const integrationEvents = createIntegrationEventsService({
    prisma,
    audit,
    eventBus,
    temporalClient,
    loopEventRouter,
  });
  const integrationSync = createIntegrationSyncService({
    prisma,
    registry,
    eventsService: integrationEvents,
    audit,
    eventBus,
  });
  const integrationService = createIntegrationsService({
    prisma,
    registry,
    audit,
    eventBus,
  });
  const mcpService = createMcpService({
    prisma,
    registry,
    audit,
    eventBus,
  });
  const projectSourcesService = createProjectSourcesService({
    prisma,
    registry,
    integrationService,
    audit,
    eventBus,
  });
  const memoryService = createEngineeringMemoryService({
    prisma,
    audit,
    eventBus,
  });
  const knowledgeService = createKnowledgeGraphService({
    prisma,
    aiClient,
    memoryService,
    projectSourcesService,
    audit,
    eventBus,
  });

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    })
  );
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/health', async (_req, res) => {
    let dbOk = true;
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      dbOk = false;
    }
    let aiHealth = { status: 'unreachable' };
    try {
      aiHealth = await aiClient.health();
    } catch {
      aiHealth = { status: 'unreachable' };
    }
    let temporalHealth = { status: 'not_configured' };
    if (temporalClient) {
      try {
        temporalHealth = await temporalClient.health();
      } catch {
        temporalHealth = { status: 'unreachable' };
      }
    }
    res.json({
      success: true,
      data: {
        service: 'powerai-api',
        status: dbOk ? 'ok' : 'degraded',
        database: dbOk ? 'connected' : 'unavailable',
        redis: eventBus.isRedisConnected() ? 'connected' : 'in-memory-fallback',
        aiEngine: aiHealth,
        temporal: temporalHealth,
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.use('/api/v1', apiRateLimiter);
  app.use(
    '/api/v1/webhooks',
    createUnifiedWebhooksRouter({ prisma, registry, eventsService: integrationEvents, eventBus })
  );
  app.use('/api/v1/telemetry', createTelemetryIngestRouter({ prisma, temporalClient, eventBus }));
  app.use('/api/v1/auth', createAuthRouter({ prisma, auth, audit }));
  app.use('/api/v1/organizations', createOrganizationsRouter({ prisma, auth, audit }));
  app.use('/api/v1/projects', createProjectsRouter({ prisma, auth, audit }));
  app.use(
    '/api/v1',
    createProjectSourcesRouter({
      prisma,
      auth,
      registry,
      integrationService,
      syncService: integrationSync,
      projectSourcesService,
    })
  );
  app.use(
    '/api/v1/integrations',
    createIntegrationsRouter({
      prisma,
      auth,
      audit,
      registry,
      service: integrationService,
      syncService: integrationSync,
      mcpService,
    })
  );
  app.use(
    '/api/v1',
    createIntegrationsProjectAndEventsRouter({
      prisma,
      auth,
      service: integrationService,
      eventsService: integrationEvents,
    })
  );
  app.use('/api/v1', createIntelligenceRouter({ prisma, auth, audit, aiClient, eventBus, knowledgeService }));
  app.use('/api/v1', createFindingsRouter({ prisma, auth }));
  app.use('/api/v1', createAgentsRouter({ prisma, auth, audit, aiClient, eventBus }));
  app.use(
    '/api/v1',
    createTasksRouter({
      prisma,
      auth,
      audit,
      aiClient,
      eventBus,
      temporalClient,
      knowledgeService,
      memoryService,
    })
  );
  app.use('/api/v1', createLoopsRouter({ prisma, auth, audit, eventBus, temporalClient }));
  app.use(
    '/api/v1',
    createSuggestionsRouter({
      prisma,
      auth,
      audit,
      aiClient,
      eventBus,
      projectSourcesService,
      knowledgeService,
      memoryService,
    })
  );
  app.use(
    '/api/v1',
    createSolutionsRouter({
      prisma,
      auth,
      audit,
      aiClient,
      eventBus,
      temporalClient,
      projectSourcesService,
      knowledgeService,
      memoryService,
    })
  );
  app.use('/api/v1', createMetricsRouter({ prisma, auth, audit, aiClient, eventBus, projectSourcesService }));
  app.use(
    '/api/v1',
    createReflectionsRouter({
      prisma,
      auth,
      audit,
      aiClient,
      eventBus,
      temporalClient,
      projectSourcesService,
      knowledgeService,
      memoryService,
    })
  );
  app.use(
    '/api/v1',
    createKnowledgeRouter({
      prisma,
      auth,
      audit,
      eventBus,
      knowledgeService,
      memoryService,
    })
  );
  app.use('/api/v1', createLifecycleRouter({ prisma, auth, aiClient }));

  app.use((_req, res) => {
    res.status(404).json({
      success: false,
      error: { code: 'ROUTE_NOT_FOUND', message: 'Endpoint not found', details: [] },
    });
  });

  app.use(errorHandler);
  return app;
}
