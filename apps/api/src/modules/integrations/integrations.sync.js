import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { decryptCredentials } from '../../config/crypto.js';
import { NotFoundError, BadRequestError } from '../../middleware/errorHandler.js';

export function createIntegrationSyncService({ prisma, registry, eventsService, audit, eventBus }) {
  async function runSync({
    organizationId,
    integrationId,
    projectId = null,
    mode = 'INCREMENTAL',
    actorUserId = null,
  }) {
    const integration = await prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
    });
    if (!integration) {
      throw new NotFoundError('Integration not found');
    }

    const adapter = registry.getAdapter(integration.provider);
    if (!adapter) {
      throw new BadRequestError(`No adapter registered for provider ${integration.provider}`);
    }

    const targetProjectId = projectId || integration.projectId || null;
    const binding = targetProjectId
      ? await prisma.integrationProjectBinding.findFirst({
          where: { integrationId: integration.id, projectId: targetProjectId, organizationId },
        })
      : null;

    const cursorBefore = binding?.cursorState || integration.metadata?.cursorState || null;
    const effectiveMode = mode === 'INITIAL' || !cursorBefore ? 'INITIAL' : 'INCREMENTAL';

    const syncRun = await prisma.integrationSyncRun.create({
      data: {
        organizationId,
        projectId: targetProjectId,
        integrationId: integration.id,
        provider: integration.provider,
        mode: effectiveMode,
        status: 'RUNNING',
        cursorBefore,
        attemptCount: 1,
      },
    });

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.INTEGRATION_SYNC_STARTED,
        organizationId,
        projectId: targetProjectId,
        payload: { integrationId: integration.id, syncRunId: syncRun.id, provider: integration.provider, mode: effectiveMode },
      });
    }

    const config = {
      ...(integration.configJson || {}),
      ...(binding?.syncConfig || {}),
      ...(binding?.externalProjectId ? { externalProjectId: binding.externalProjectId } : {}),
    };
    const credentials = decryptCredentials(integration) || {};

    const syncResult =
      effectiveMode === 'INITIAL'
        ? await adapter.fetchInitialData({ integration, config, credentials, projectId: targetProjectId })
        : await adapter.fetchIncrementalData({ integration, config, credentials, projectId: targetProjectId, cursor: cursorBefore });

    if (!syncResult.success) {
      const isRateLimited = syncResult.errorCode === 'RATE_LIMITED';
      const failedRun = await prisma.integrationSyncRun.update({
        where: { id: syncRun.id },
        data: {
          status: isRateLimited ? 'RATE_LIMITED' : 'FAILED',
          errorCode: syncResult.errorCode,
          errorMessage: syncResult.errorMessage,
          nextRetryAt: syncResult.retryable ? new Date(Date.now() + 60_000) : null,
          rateLimitResetAt: isRateLimited ? new Date(Date.now() + 120_000) : null,
          completedAt: new Date(),
          metadata: { fixtureBacked: Boolean(syncResult.metadata?.fixtureBacked) },
        },
      });

      await prisma.integration.update({
        where: { id: integration.id },
        data: {
          healthStatus: syncResult.errorCode === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'DEGRADED',
          lastErrorCode: syncResult.errorCode,
          lastErrorMessage: syncResult.errorMessage,
          lastCheckedAt: new Date(),
        },
      });

      if (eventBus) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.INTEGRATION_SYNC_FAILED,
          organizationId,
          projectId: targetProjectId,
          payload: {
            integrationId: integration.id,
            syncRunId: failedRun.id,
            errorCode: syncResult.errorCode,
            errorMessage: syncResult.errorMessage,
          },
        });
      }

      return { syncRun: failedRun, result: syncResult };
    }

    const events = syncResult.data?.events || [];
    const metrics = syncResult.data?.metrics || [];
    let normalizedCount = 0;
    let deduplicatedCount = 0;

    for (const evt of events) {
      const res = await eventsService.ingestNormalizedEvent({
        organizationId,
        projectId: targetProjectId,
        integrationId: integration.id,
        normalized: evt,
        signatureValid: true,
      });
      if (res.deduplicated) deduplicatedCount += 1;
      else normalizedCount += 1;
    }

    if (metrics.length > 0 && targetProjectId) {
      const mRes = await eventsService.persistMetricsBatch({
        organizationId,
        projectId: targetProjectId,
        metrics,
      });
      normalizedCount += mRes.persisted;
      deduplicatedCount += mRes.deduplicated;
      await prisma.metricCollection.create({
        data: {
          organizationId,
          projectId: targetProjectId,
          provider: integration.provider,
          environment: config.environment || 'production',
          status: 'COMPLETED',
          completedAt: new Date(),
          recordsCollected: mRes.persisted,
          metadata: { integrationId: integration.id, syncRunId: syncRun.id, fixtureBacked: Boolean(syncResult.metadata?.fixtureBacked) },
        },
      });
    }

    const now = new Date();
    const completedRun = await prisma.integrationSyncRun.update({
      where: { id: syncRun.id },
      data: {
        status: 'COMPLETED',
        cursorAfter: syncResult.cursor || { lastSyncedAt: now.toISOString() },
        recordsFetched: events.length + metrics.length,
        recordsNormalized: normalizedCount,
        recordsDeduplicated: deduplicatedCount,
        completedAt: now,
        metadata: { fixtureBacked: Boolean(syncResult.metadata?.fixtureBacked) },
      },
    });

    if (binding && syncResult.cursor) {
      await prisma.integrationProjectBinding.update({
        where: { id: binding.id },
        data: { cursorState: syncResult.cursor, lastSyncedAt: now },
      });
    }

    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        lastSyncedAt: now,
        lastCheckedAt: now,
        healthStatus: syncResult.metadata?.fixtureBacked ? 'FIXTURE_HEALTHY' : 'HEALTHY',
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: {
          ...(integration.metadata || {}),
          cursorState: syncResult.cursor || null,
          fixtureBacked: Boolean(syncResult.metadata?.fixtureBacked),
        },
      },
    });

    if (audit) {
      await audit.log({
        organizationId,
        projectId: targetProjectId,
        actorUserId,
        action: 'INTEGRATION_SYNC_COMPLETED',
        resourceType: 'integration_sync_run',
        resourceId: completedRun.id,
        metadata: {
          integrationId: integration.id,
          provider: integration.provider,
          mode: effectiveMode,
          recordsFetched: completedRun.recordsFetched,
          recordsNormalized: completedRun.recordsNormalized,
          recordsDeduplicated: completedRun.recordsDeduplicated,
        },
      });
    }

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.INTEGRATION_SYNC_COMPLETED,
        organizationId,
        projectId: targetProjectId,
        payload: {
          integrationId: integration.id,
          syncRunId: completedRun.id,
          recordsNormalized: completedRun.recordsNormalized,
          recordsDeduplicated: completedRun.recordsDeduplicated,
        },
      });
    }

    return { syncRun: completedRun, result: syncResult };
  }

  return { runSync };
}
