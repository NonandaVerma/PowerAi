import crypto from 'node:crypto';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { redactSensitiveObject } from './contracts/integration.contract.js';

/**
 * Persists normalized metrics into Phase G MetricDefinition / MetricObservation tables cleanly.
 */
async function persistMetricsToMetricsEngine({ prisma, eventBus, organizationId, projectId, metrics = [] }) {
  if (!projectId || !Array.isArray(metrics) || metrics.length === 0) {
    return { persisted: 0, deduplicated: 0 };
  }

  let persisted = 0;
  let deduplicated = 0;

  for (const m of metrics) {
    const val = Number(m.value);
    if (!m.name || Number.isNaN(val)) continue;

    let def = await prisma.metricDefinition.findFirst({
      where: { projectId, name: m.name },
    });
    if (!def) {
      def = await prisma.metricDefinition.create({
        data: {
          organizationId,
          projectId,
          name: m.name,
          displayName: m.displayName || m.name.replace(/_/g, ' '),
          category: m.category || 'PERFORMANCE',
          direction: m.direction || 'LOWER_IS_BETTER',
          unit: m.unit || 'count',
          metadata: m.metadata || {},
        },
      });
    }

    const dedupeKey = m.dedupeKey || null;
    if (dedupeKey) {
      const existing = await prisma.metricObservation.findFirst({
        where: { projectId, dedupeKey },
      });
      if (existing) {
        deduplicated += 1;
        continue;
      }
    }

    const obs = await prisma.metricObservation.create({
      data: {
        organizationId,
        projectId,
        metricDefinitionId: def.id,
        value: val,
        timestamp: m.timestamp ? new Date(m.timestamp) : new Date(),
        source: m.source || 'INTERNAL',
        environment: m.environment || 'production',
        tags: m.tags || null,
        dimensions: m.dimensions || null,
        dedupeKey,
        metadata: m.metadata || null,
      },
    });
    persisted += 1;

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.METRIC_OBSERVATION_RECEIVED,
        organizationId,
        projectId,
        payload: { observationId: obs.id, metricName: def.name, source: obs.source, value: obs.value },
      });
    }
  }

  return { persisted, deduplicated };
}

/**
 * Connects normalized external events into PowerAI's existing domain stores
 * (EngineeringFinding, MetricObservation, ImprovementLoop deployment state, LoopEvent, AuditLog).
 */
export function createIntegrationEventsService({
  prisma,
  audit,
  eventBus,
  temporalClient = null,
  loopEventRouter = null,
}) {
  async function applyDownstreamEffects(eventRecord, normalized) {
    const provider = String(normalized.provider || eventRecord.provider).toUpperCase();
    const projectId = normalized.projectId || eventRecord.projectId;
    const organizationId = eventRecord.organizationId;
    const data = normalized.data || {};
    const effects = { findingsCreated: 0, metricsPersisted: 0, deploymentsUpdated: 0, loopEventsCreated: 0 };

    // 1. Sentry -> EngineeringFinding + MetricObservation (usable by Suggestions Engine)
    if (provider === 'SENTRY' && projectId) {
      if (normalized.resourceType === 'issue' || normalized.eventType.startsWith('issue.')) {
        await prisma.engineeringFinding.create({
          data: {
            organizationId,
            projectId,
            sourceModule: 'OBSERVABILITY',
            category: normalized.eventType === 'issue.regressed' ? 'REGRESSION' : 'RUNTIME_EXCEPTION',
            severity: normalized.severity || 'HIGH',
            status: normalized.eventType === 'issue.resolved' ? 'RESOLVED' : 'OPEN',
            title: String(data.title || `Sentry ${normalized.eventType}`).slice(0, 240),
            description: `Sentry issue ${normalized.resourceId || ''} in ${normalized.environment}: ${data.culprit || data.title || ''}`,
            technicalExplanation: `Ingested via Sentry (${normalized.eventType}). Release: ${data.release || 'unknown'}. Occurrences: ${data.count || 1}.`,
            affectedFile: data.filePath || null,
            evidence: {
              provider: 'SENTRY',
              integrationEventId: eventRecord.id,
              externalIssueId: normalized.resourceId,
              release: data.release || null,
              count: data.count || 1,
              fixtureBacked: Boolean(data.fixtureBacked),
            },
            confidenceScore: 0.85,
            certaintyLevel: 'PROBABLE',
            recommendedResolution: `Inspect exception in ${data.filePath || data.culprit || 'affected handler'} and add defensive guard/test.`,
          },
        });
        effects.findingsCreated += 1;
      }

      if (typeof data.errorRatePct === 'number') {
        const res = await persistMetricsToMetricsEngine({
          prisma,
          eventBus,
          organizationId,
          projectId,
          metrics: [
            {
              name: 'error_rate',
              category: 'RELIABILITY',
              direction: 'LOWER_IS_BETTER',
              unit: '%',
              value: data.errorRatePct,
              source: 'SENTRY',
              environment: normalized.environment,
              dedupeKey: `evt-sentry-${eventRecord.id}`,
              metadata: { fixtureBacked: Boolean(data.fixtureBacked) },
            },
          ],
        });
        effects.metricsPersisted += res.persisted;
      }
    }

    // 2. PostHog -> Product UX metrics (aggregated, PII stripped)
    if (provider === 'POSTHOG' && projectId) {
      const productMetrics = [];
      if (typeof data.checkoutCompletionRatePct === 'number') {
        productMetrics.push({
          name: 'checkout_completion_rate',
          category: 'PRODUCT_UX',
          direction: 'HIGHER_IS_BETTER',
          unit: '%',
          value: data.checkoutCompletionRatePct,
          source: 'POSTHOG',
          environment: normalized.environment,
          dedupeKey: `evt-ph-comp-${eventRecord.id}`,
          metadata: { funnelName: data.funnelName || null, fixtureBacked: Boolean(data.fixtureBacked) },
        });
      }
      if (typeof data.funnelAbandonmentRatePct === 'number') {
        productMetrics.push({
          name: 'funnel_abandonment_rate',
          category: 'PRODUCT_UX',
          direction: 'LOWER_IS_BETTER',
          unit: '%',
          value: data.funnelAbandonmentRatePct,
          source: 'POSTHOG',
          environment: normalized.environment,
          dedupeKey: `evt-ph-abnd-${eventRecord.id}`,
          metadata: { dropOffStep: data.dropOffStep || null, fixtureBacked: Boolean(data.fixtureBacked) },
        });
      }
      if (productMetrics.length > 0) {
        const res = await persistMetricsToMetricsEngine({
          prisma,
          eventBus,
          organizationId,
          projectId,
          metrics: productMetrics,
        });
        effects.metricsPersisted += res.persisted;
      }
    }

    // 3. Prometheus -> MetricObservation + Firing Alert Finding
    if (provider === 'PROMETHEUS' && projectId) {
      if (typeof data.value === 'number' && data.metricName) {
        const res = await persistMetricsToMetricsEngine({
          prisma,
          eventBus,
          organizationId,
          projectId,
          metrics: [
            {
              name: data.metricName,
              value: data.value,
              unit: data.unit || 'count',
              source: 'PROMETHEUS',
              environment: normalized.environment,
              dedupeKey: `evt-prom-${eventRecord.id}`,
              metadata: { promql: data.promql || null, fixtureBacked: Boolean(data.fixtureBacked) },
            },
          ],
        });
        effects.metricsPersisted += res.persisted;
      }
      if (normalized.eventType === 'alertmanager.firing') {
        await prisma.engineeringFinding.create({
          data: {
            organizationId,
            projectId,
            sourceModule: 'OBSERVABILITY',
            category: 'INFRASTRUCTURE_ALERT',
            severity: normalized.severity || 'HIGH',
            status: 'OPEN',
            title: String(data.alertName || 'Prometheus Alert Firing'),
            description: data.summary || `Prometheus alert firing in ${normalized.environment}`,
            technicalExplanation: `Alertmanager webhook event ${normalized.resourceId || ''}`,
            evidence: { provider: 'PROMETHEUS', labels: data.labels || {}, integrationEventId: eventRecord.id },
            confidenceScore: 0.9,
            certaintyLevel: 'CONFIRMED',
            recommendedResolution: 'Inspect Prometheus metrics and verify resource saturation/regressions.',
          },
        });
        effects.findingsCreated += 1;
      }
    }

    // 4. Vercel -> Deployment context on LoopExecution & Temporal signal (never commits!)
    if (provider === 'VERCEL' && projectId) {
      const deploymentStatus = data.deploymentStatus || 'PENDING';
      const activeLoops = await prisma.improvementLoop.findMany({
        where: { projectId, organizationId },
        take: 10,
      });
      for (const loop of activeLoops) {
        await prisma.loopEvent.create({
          data: {
            organizationId,
            projectId,
            loopId: loop.id,
            eventType: 'DEPLOYMENT_STATUS_UPDATED',
            actorType: 'INTEGRATION',
            actorId: eventRecord.integrationId || null,
            summary: `Vercel deployment ${data.deploymentId || normalized.resourceId} -> ${deploymentStatus} (${normalized.environment})`,
            payload: {
              schemaVersion: EVENT_SCHEMA_VERSION,
              provider: 'VERCEL',
              status: deploymentStatus,
              environment: normalized.environment,
              deploymentRef: data.deploymentId || normalized.resourceId,
              commitSha: data.commitSha || null,
              deployedAt: normalized.occurredAt,
            },
          },
        });
        effects.loopEventsCreated += 1;

        if (temporalClient && ['DEPLOYED', 'DEPLOYMENT_FAILED', 'ROLLED_BACK'].includes(deploymentStatus)) {
          await temporalClient
            .signalDeploymentUpdated?.(loop.id, {
              status: deploymentStatus,
              environment: normalized.environment,
              deploymentRef: data.deploymentId || normalized.resourceId,
              deployedAt: normalized.occurredAt,
            })
            .catch(() => {});
        }
      }
      effects.deploymentsUpdated = activeLoops.length;
    }

    // 5. GitHub -> Source-control context ONLY (explicitly NOT treated as deployment or auto-merge)
    if (provider === 'GITHUB' && projectId) {
      const activeLoops = await prisma.improvementLoop.findMany({
        where: { projectId, organizationId },
        take: 5,
      });
      for (const loop of activeLoops) {
        await prisma.loopEvent.create({
          data: {
            organizationId,
            projectId,
            loopId: loop.id,
            eventType: 'GITHUB_ACTIVITY',
            actorType: 'INTEGRATION',
            actorId: eventRecord.integrationId || null,
            summary: `GitHub ${normalized.eventType} on ${data.repository || normalized.externalProjectId || 'repository'} (NOT_DEPLOYED)`,
            payload: {
              schemaVersion: EVENT_SCHEMA_VERSION,
              provider: 'GITHUB',
              eventType: normalized.eventType,
              commitSha: data.commitSha || null,
              prNumber: data.prNumber || null,
              deploymentState: 'NOT_DEPLOYED',
            },
          },
        });
        effects.loopEventsCreated += 1;
      }
    }

    // 6. Slack -> Audit security warning if an inbound Slack event attempted approval bypass
    if (provider === 'SLACK' && data.autoApprovalBlocked && audit) {
      await audit.log({
        organizationId,
        projectId: projectId || null,
        action: 'SLACK_AUTO_APPROVAL_BLOCKED',
        resourceType: 'integration_event',
        resourceId: eventRecord.id,
        metadata: { eventType: normalized.eventType, reason: 'Slack messages cannot bypass PowerAI approval gates.' },
      });
    }

    return effects;
  }

  async function ingestNormalizedEvent({
    organizationId,
    projectId = null,
    integrationId = null,
    webhookId = null,
    normalized,
    rawPayload = null,
    signatureValid = true,
  }) {
    const dedupeKey = `${normalized.eventType}:${normalized.eventId || crypto.randomUUID()}`;
    const existing = await prisma.integrationEvent.findFirst({
      where: {
        organizationId,
        provider: normalized.provider,
        dedupeKey,
      },
    });
    if (existing) {
      return { event: existing, deduplicated: true, effects: null };
    }

    const created = await prisma.integrationEvent.create({
      data: {
        organizationId,
        projectId: projectId || normalized.projectId || null,
        integrationId,
        webhookId,
        provider: normalized.provider,
        eventType: normalized.eventType,
        externalEventId: normalized.eventId,
        dedupeKey,
        environment: normalized.environment || 'production',
        resourceType: normalized.resourceType || null,
        resourceId: normalized.resourceId || null,
        severity: normalized.severity || 'INFO',
        status: 'QUEUED',
        signatureValid,
        normalizedData: normalized.data || {},
        redactedPayload: rawPayload ? redactSensitiveObject(rawPayload) : null,
        occurredAt: new Date(normalized.occurredAt || Date.now()),
        receivedAt: new Date(normalized.receivedAt || Date.now()),
      },
    });

    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.INTEGRATION_EVENT_RECEIVED,
        organizationId,
        projectId: created.projectId,
        payload: { eventId: created.id, provider: created.provider, eventType: created.eventType },
      });
    }

    try {
      const effects = await applyDownstreamEffects(created, normalized);
      const processed = await prisma.integrationEvent.update({
        where: { id: created.id },
        data: { status: 'PROCESSED', processedAt: new Date() },
      });

      if (eventBus) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.INTEGRATION_EVENT_PROCESSED,
          organizationId,
          projectId: processed.projectId,
          payload: { eventId: processed.id, provider: processed.provider, effects },
        });
      }
      if (loopEventRouter) {
        await loopEventRouter.routeIntegrationEvent(processed).catch(() => {});
      }
      return { event: processed, deduplicated: false, effects };
    } catch (err) {
      const failed = await prisma.integrationEvent.update({
        where: { id: created.id },
        data: {
          status: 'RETRY_SCHEDULED',
          retryCount: 1,
          nextRetryAt: new Date(Date.now() + 30_000),
          errorCode: 'PROCESSING_ERROR',
          errorMessage: err.message,
        },
      });
      return { event: failed, deduplicated: false, effects: null, error: err.message };
    }
  }

  async function retryEvent({ organizationId, eventId }) {
    const existing = await prisma.integrationEvent.findFirst({
      where: { id: eventId, organizationId },
    });
    if (!existing) return null;

    const nextRetryCount = (existing.retryCount || 0) + 1;
    try {
      const effects = await applyDownstreamEffects(existing, {
        provider: existing.provider,
        eventType: existing.eventType,
        projectId: existing.projectId,
        externalProjectId: null,
        environment: existing.environment,
        resourceType: existing.resourceType,
        resourceId: existing.resourceId,
        severity: existing.severity,
        occurredAt: existing.occurredAt.toISOString(),
        data: existing.normalizedData || {},
      });
      const updated = await prisma.integrationEvent.update({
        where: { id: existing.id },
        data: {
          status: 'PROCESSED',
          retryCount: nextRetryCount,
          processedAt: new Date(),
          errorCode: null,
          errorMessage: null,
        },
      });
      return { event: updated, effects };
    } catch (err) {
      const permanent = nextRetryCount >= 5;
      const updated = await prisma.integrationEvent.update({
        where: { id: existing.id },
        data: {
          status: permanent ? 'PERMANENTLY_FAILED' : 'RETRY_SCHEDULED',
          retryCount: nextRetryCount,
          nextRetryAt: permanent ? null : new Date(Date.now() + Math.pow(2, nextRetryCount) * 15_000),
          errorCode: 'RETRY_FAILED',
          errorMessage: err.message,
        },
      });
      return { event: updated, effects: null, error: err.message };
    }
  }

  return {
    ingestNormalizedEvent,
    retryEvent,
    persistMetricsBatch: (args) => persistMetricsToMetricsEngine({ prisma, eventBus, ...args }),
  };
}
