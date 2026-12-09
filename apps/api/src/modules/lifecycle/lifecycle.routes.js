import { Router } from 'express';
import { z } from 'zod';
import { EVENT_SCHEMA_VERSION } from '@powerai/shared-schemas';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const ingestTelemetrySchema = z.object({
  eventId: z.string().min(1).max(128).optional(),
  metricName: z.string().min(1),
  endpointOrService: z.string().min(1),
  p50Ms: z.number().nonnegative().optional(),
  p95Ms: z.number().nonnegative().optional(),
  p99Ms: z.number().nonnegative().optional(),
  errorRate: z.number().min(0).max(1).optional(),
  requestCount: z.number().int().nonnegative().default(1),
  windowStart: z.string().datetime().optional(),
  windowEnd: z.string().datetime().optional(),
});

const createImprovementSchema = z.object({
  taskId: z.string().uuid().optional(),
  findingId: z.string().uuid().optional(),
  originalProblem: z.string().min(5),
  baselineMetrics: z.record(z.any()),
  proposedSolution: z.string().min(5),
  implementedChanges: z.record(z.any()).default({}),
  testingEvidence: z.record(z.any()).default({}),
  deploymentRef: z.string().optional(),
});

export function createTelemetryIngestRouter({ prisma, temporalClient = null, eventBus = null }) {
  const router = Router();
  const recentEventIds = new Set();

  // Telemetry ingestion via unique source slug (OpenTelemetry / custom webhook)
  router.post(
    '/ingest/:sourceSlug',
    asyncHandler(async (req, res) => {
      const source = await prisma.telemetrySource.findUnique({
        where: { endpointSlug: req.params.sourceSlug },
      });
      if (!source) {
        throw new NotFoundError('Telemetry source not found');
      }
      const body = ingestTelemetrySchema.parse(req.body);
      const dedupeKey = body.eventId ? `${source.id}:${body.eventId}` : null;
      if (dedupeKey && recentEventIds.has(dedupeKey)) {
        return res.status(200).json({
          success: true,
          data: { deduplicated: true, eventId: body.eventId },
        });
      }
      if (dedupeKey) {
        recentEventIds.add(dedupeKey);
        if (recentEventIds.size > 2000) {
          const first = recentEventIds.values().next().value;
          recentEventIds.delete(first);
        }
      }

      const thresholdMs = source.anomalyThresholds?.p95Ms ?? 1500;
      const thresholdErr = source.anomalyThresholds?.errorRate ?? 0.05;
      const isAnomalous =
        (body.p95Ms !== undefined && body.p95Ms > thresholdMs) ||
        (body.errorRate !== undefined && body.errorRate > thresholdErr);

      const metric = await prisma.performanceMetric.create({
        data: {
          organizationId: source.organizationId,
          projectId: source.projectId,
          sourceId: source.id,
          metricName: body.metricName,
          endpointOrService: body.endpointOrService,
          p50Ms: body.p50Ms ?? null,
          p95Ms: body.p95Ms ?? null,
          p99Ms: body.p99Ms ?? null,
          errorRate: body.errorRate ?? null,
          requestCount: body.requestCount,
          windowStart: body.windowStart ? new Date(body.windowStart) : new Date(),
          windowEnd: body.windowEnd ? new Date(body.windowEnd) : new Date(),
          isAnomalous,
        },
      });

      await prisma.telemetrySource.update({
        where: { id: source.id },
        data: { lastIngestedAt: new Date() },
      });

      // Dispatch async Temporal signals to subscribed active loops without blocking HTTP ingestion
      let triggeredLoops = 0;
      if (temporalClient) {
        const candidateLoops = await prisma.improvementLoop.findMany({
          where: {
            projectId: source.projectId,
            organizationId: source.organizationId,
            status: { in: ['ACTIVE', 'MONITORING'] },
          },
          include: { goal: true },
        });

        const matchingLoops = candidateLoops.filter((loop) => {
          const subscribedMetric = loop.monitoringConfig?.metricName;
          const targetP95 = loop.goal?.targetValues?.p95_ms;
          const targetErr = loop.goal?.targetValues?.error_rate;
          const metricMatches = !subscribedMetric || subscribedMetric === body.metricName;
          const goalBreached =
            (typeof targetP95 === 'number' && body.p95Ms !== undefined && body.p95Ms > targetP95) ||
            (typeof targetErr === 'number' && body.errorRate !== undefined && body.errorRate > targetErr);
          return metricMatches && (isAnomalous || goalBreached);
        });

        triggeredLoops = matchingLoops.length;
        if (matchingLoops.length > 0) {
          const signalPayload = {
            eventId: body.eventId || metric.id,
            metricName: body.metricName,
            endpointOrService: body.endpointOrService,
            p50Ms: body.p50Ms ?? null,
            p95Ms: body.p95Ms ?? null,
            p99Ms: body.p99Ms ?? null,
            errorRate: body.errorRate ?? null,
            isAnomalous: true,
            observedAt: new Date().toISOString(),
          };

          setImmediate(async () => {
            for (const loop of matchingLoops) {
              try {
                await temporalClient.signalTelemetry(loop.id, signalPayload);
                await prisma.loopEvent.create({
                  data: {
                    organizationId: loop.organizationId,
                    projectId: loop.projectId,
                    loopId: loop.id,
                    eventType: 'TELEMETRY_TRIGGER_SENT',
                    actorType: 'SYSTEM',
                    summary: `Signaled workflow for ${body.metricName} on ${body.endpointOrService}`,
                    payload: { schemaVersion: EVENT_SCHEMA_VERSION, ...signalPayload },
                  },
                });
              } catch (err) {
                console.error(`[TelemetrySignal Error] loop=${loop.id}:`, err.message);
              }
            }
          });
        }
      }

      if (eventBus && isAnomalous) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: 'TELEMETRY_ANOMALY_INGESTED',
          organizationId: source.organizationId,
          projectId: source.projectId,
          payload: { metricId: metric.id, metricName: body.metricName, triggeredLoops },
        });
      }

      res.status(201).json({ success: true, data: { ...metric, triggeredLoops } });
    })
  );

  return router;
}

export function createLifecycleRouter({ prisma, auth, aiClient }) {
  const router = Router();

  // Authenticated project lifecycle routes
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/observability/metrics',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const [sources, metrics] = await Promise.all([
        prisma.telemetrySource.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
        }),
        prisma.performanceMetric.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { windowStart: 'desc' },
          take: 100,
        }),
      ]);
      res.json({ success: true, data: { sources, metrics } });
    })
  );

  router.post(
    '/projects/:projectId/observability/sources',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const sourceType = z
        .enum(['OPENTELEMETRY', 'SENTRY', 'POSTHOG', 'CUSTOM_API'])
        .parse(req.body.sourceType || 'OPENTELEMETRY');
      const slug = `src-${req.project.id.slice(0, 8)}-${Math.random().toString(36).slice(2, 8)}`;
      const source = await prisma.telemetrySource.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          sourceType,
          endpointSlug: slug,
          anomalyThresholds: req.body.anomalyThresholds || { p95Ms: 1500, errorRate: 0.05 },
        },
      });
      res.status(201).json({ success: true, data: source });
    })
  );

  router.get(
    '/projects/:projectId/tests',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const [suites, executions] = await Promise.all([
        prisma.testSuite.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          include: { testCases: true },
        }),
        prisma.testExecution.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { executedAt: 'desc' },
          take: 25,
        }),
      ]);
      res.json({ success: true, data: { suites, executions } });
    })
  );

  router.post(
    '/projects/:projectId/tests/run',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const repo = await prisma.repository.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      const result = await aiClient.runTests({
        project_id: req.project.id,
        organization_id: req.orgId,
        clone_url: repo?.cloneUrl || null,
        branch: repo?.defaultBranch || 'main',
      });
      const exec = await prisma.testExecution.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          status: result.passed ? 'PASSED' : 'FAILED',
          totalTests: result.total_tests || 0,
          passedTests: result.passed_tests || 0,
          failedTests: result.failed_tests || 0,
          skippedTests: result.skipped_tests || 0,
          coveragePercent: result.coverage_percent ?? null,
          failureAnalysis: result.failure_analysis || null,
          durationMs: result.duration_ms || null,
        },
      });
      res.status(201).json({ success: true, data: exec });
    })
  );

  router.get(
    '/projects/:projectId/security/findings',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const findings = await prisma.securityFinding.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: findings });
    })
  );

  router.post(
    '/projects/:projectId/security/scan',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const repo = await prisma.repository.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      const result = await aiClient.runSecurityScan({
        project_id: req.project.id,
        organization_id: req.orgId,
        clone_url: repo?.cloneUrl || null,
        branch: repo?.defaultBranch || 'main',
      });
      const created = [];
      for (const item of result.findings || []) {
        const rec = await prisma.securityFinding.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            scanner: item.scanner || 'AI_AUTH_ANALYZER',
            ruleId: item.rule_id || null,
            cveId: item.cve_id || null,
            severity: item.severity || 'MEDIUM',
            title: item.title,
            description: item.description,
            affectedComponent: item.affected_component,
            filePath: item.file_path || null,
            lineNumber: item.line_number || null,
            evidence: item.evidence || {},
            remediation: item.remediation,
          },
        });
        created.push(rec);
      }
      res.status(201).json({ success: true, data: created });
    })
  );

  router.get(
    '/projects/:projectId/improvements',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const cycles = await prisma.improvementCycle.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: cycles });
    })
  );

  router.post(
    '/projects/:projectId/improvements',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createImprovementSchema.parse(req.body);
      const cycle = await prisma.improvementCycle.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          taskId: body.taskId || null,
          findingId: body.findingId || null,
          originalProblem: body.originalProblem,
          baselineMetrics: body.baselineMetrics,
          proposedSolution: body.proposedSolution,
          implementedChanges: body.implementedChanges,
          testingEvidence: body.testingEvidence,
          deploymentRef: body.deploymentRef || null,
        },
      });
      res.status(201).json({ success: true, data: cycle });
    })
  );

  return router;
}
