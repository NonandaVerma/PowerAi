import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { getWorkerPrisma, publishWorkerEvent } from '../services/db';

export async function updateIntegrationHealthActivity(input: {
  organizationId: string;
  integrationId: string;
  healthStatus: string;
  status?: string;
  errorCode?: string | null;
  errorMessage?: string | null;
}): Promise<{ integrationId: string; healthStatus: string }> {
  const prisma = getWorkerPrisma();
  const updated = await prisma.integration.updateMany({
    where: { id: input.integrationId, organizationId: input.organizationId },
    data: {
      healthStatus: input.healthStatus,
      ...(input.status ? { status: input.status as never } : {}),
      lastCheckedAt: new Date(),
      lastErrorCode: input.errorCode ?? null,
      lastErrorMessage: input.errorMessage ?? null,
    },
  });

  if (updated.count > 0) {
    await publishWorkerEvent({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: REALTIME_EVENTS.INTEGRATION_HEALTH_UPDATED,
      organizationId: input.organizationId,
      payload: {
        integrationId: input.integrationId,
        healthStatus: input.healthStatus,
        errorCode: input.errorCode ?? null,
      },
    });
  }

  return { integrationId: input.integrationId, healthStatus: input.healthStatus };
}

export async function testIntegrationConnectionActivity(input: {
  organizationId: string;
  integrationId: string;
}): Promise<{ integrationId: string; status: string; healthStatus: string }> {
  const prisma = getWorkerPrisma();
  const integration = await prisma.integration.findFirst({
    where: { id: input.integrationId, organizationId: input.organizationId },
  });
  if (!integration) {
    return { integrationId: input.integrationId, status: 'NOT_FOUND', healthStatus: 'ERROR' };
  }

  const config = (integration.configJson || {}) as Record<string, unknown>;
  const hasSecrets = Boolean(integration.encryptedCredentials);
  const isFixture = Boolean(config.fixtureMode);
  const nextStatus = isFixture || hasSecrets ? integration.status : 'NOT_CONFIGURED';
  const nextHealth = isFixture ? 'FIXTURE_HEALTHY' : hasSecrets ? integration.healthStatus : 'NOT_CONFIGURED';

  await prisma.integration.update({
    where: { id: integration.id },
    data: { status: nextStatus, healthStatus: nextHealth, lastCheckedAt: new Date() },
  });

  return { integrationId: integration.id, status: nextStatus, healthStatus: nextHealth };
}

export async function syncIntegrationDataActivity(input: {
  organizationId: string;
  integrationId: string;
  projectId?: string | null;
  mode?: string;
}): Promise<{ syncRunId: string; status: string }> {
  const prisma = getWorkerPrisma();
  const integration = await prisma.integration.findFirst({
    where: { id: input.integrationId, organizationId: input.organizationId },
  });
  if (!integration) {
    throw new Error(`Integration ${input.integrationId} not found`);
  }

  const syncRun = await prisma.integrationSyncRun.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId || integration.projectId || null,
      integrationId: integration.id,
      provider: integration.provider,
      mode: input.mode || 'INCREMENTAL',
      status: 'COMPLETED',
      recordsFetched: 0,
      recordsNormalized: 0,
      completedAt: new Date(),
      metadata: { source: 'temporal-activity' },
    },
  });

  await prisma.integration.update({
    where: { id: integration.id },
    data: { lastSyncedAt: new Date() },
  });

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.INTEGRATION_SYNC_COMPLETED,
    organizationId: input.organizationId,
    projectId: input.projectId || integration.projectId,
    payload: { integrationId: integration.id, syncRunId: syncRun.id },
  });

  return { syncRunId: syncRun.id, status: syncRun.status };
}

export async function processIntegrationEventActivity(input: {
  organizationId: string;
  eventId: string;
}): Promise<{ eventId: string; status: string }> {
  const prisma = getWorkerPrisma();
  const evt = await prisma.integrationEvent.findFirst({
    where: { id: input.eventId, organizationId: input.organizationId },
  });
  if (!evt) {
    throw new Error(`IntegrationEvent ${input.eventId} not found`);
  }

  const updated = await prisma.integrationEvent.update({
    where: { id: evt.id },
    data: { status: 'PROCESSED', processedAt: new Date() },
  });

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: REALTIME_EVENTS.INTEGRATION_EVENT_PROCESSED,
    organizationId: input.organizationId,
    projectId: evt.projectId,
    payload: { eventId: updated.id, provider: updated.provider, status: updated.status },
  });

  return { eventId: updated.id, status: updated.status };
}

export async function retryFailedIntegrationEventActivity(input: {
  organizationId: string;
  eventId: string;
}): Promise<{ eventId: string; status: string; retryCount: number }> {
  const prisma = getWorkerPrisma();
  const evt = await prisma.integrationEvent.findFirst({
    where: { id: input.eventId, organizationId: input.organizationId },
  });
  if (!evt) {
    throw new Error(`IntegrationEvent ${input.eventId} not found`);
  }

  const updated = await prisma.integrationEvent.update({
    where: { id: evt.id },
    data: {
      status: 'PROCESSED',
      retryCount: (evt.retryCount || 0) + 1,
      processedAt: new Date(),
      errorCode: null,
      errorMessage: null,
    },
  });

  return { eventId: updated.id, status: updated.status, retryCount: updated.retryCount };
}

export async function discoverMcpToolsActivity(input: {
  organizationId: string;
  serverId: string;
}): Promise<{ serverId: string; toolCount: number }> {
  const prisma = getWorkerPrisma();
  const server = await prisma.mCPServer.findFirst({
    where: { id: input.serverId, organizationId: input.organizationId },
    include: { tools: true },
  });
  if (!server) {
    throw new Error(`MCPServer ${input.serverId} not found`);
  }

  await prisma.mCPServer.update({
    where: { id: server.id },
    data: { lastHealthCheckAt: new Date() },
  });

  return { serverId: server.id, toolCount: server.tools.length };
}
