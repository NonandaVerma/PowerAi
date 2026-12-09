import { Router } from 'express';
import { z } from 'zod';
import {
  EVENT_SCHEMA_VERSION,
  METRIC_CATEGORIES,
  METRIC_DIRECTIONS,
  REALTIME_EVENTS,
} from '@powerai/shared-schemas';
import { asyncHandler, BadRequestError, NotFoundError } from '../../middleware/errorHandler.js';

const createDefinitionSchema = z.object({
  name: z.string().min(1).max(120).trim(),
  displayName: z.string().min(1).max(160).trim().optional(),
  description: z.string().max(1000).optional(),
  category: z.enum(METRIC_CATEGORIES).default('PERFORMANCE'),
  unit: z.string().min(1).max(32).default('ms'),
  dataType: z.enum(['FLOAT', 'INTEGER', 'PERCENTAGE']).default('FLOAT'),
  aggregationType: z
    .enum(['SINGLE_POINT', 'AVG', 'WINDOW_AVERAGE', 'ROLLING_AVERAGE', 'MEDIAN', 'PERCENTILE'])
    .default('AVG'),
  direction: z.enum(METRIC_DIRECTIONS).default('LOWER_IS_BETTER'),
  thresholdConfig: z.record(z.any()).optional(),
  metadata: z.record(z.any()).optional(),
});

const rawObservationItemSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  metricName: z.string().min(1).max(120).optional(),
  value: z.number().finite().nullable().optional(),
  timestamp: z.string().datetime().optional(),
  unit: z.string().max(32).optional(),
  category: z.enum(METRIC_CATEGORIES).optional(),
  direction: z.enum(METRIC_DIRECTIONS).optional(),
  source: z.string().max(80).default('INTERNAL'),
  environment: z.string().max(64).default('production'),
  tags: z.record(z.any()).optional(),
  dimensions: z.record(z.any()).optional(),
  dedupeKey: z.string().max(200).optional(),
  metadata: z.record(z.any()).optional(),
  p50Ms: z.number().nonnegative().optional(),
  p95Ms: z.number().nonnegative().optional(),
  p99Ms: z.number().nonnegative().optional(),
  errorRate: z.number().min(0).max(1).optional(),
  endpointOrService: z.string().optional(),
});

const ingestObservationsBodySchema = z.object({
  source: z.string().max(80).default('INTERNAL'),
  environment: z.string().max(64).default('production'),
  observations: z.array(rawObservationItemSchema).min(1).max(500).optional(),
  observation: rawObservationItemSchema.optional(),
});

const collectBodySchema = z.object({
  provider: z
    .enum(['INTERNAL', 'REST_JSON', 'WEBHOOK', 'SENTRY', 'POSTHOG', 'VERCEL', 'PROMETHEUS'])
    .default('INTERNAL'),
  environment: z.string().max(64).default('production'),
  config: z.record(z.any()).default({}),
  rawPayloads: z.array(z.record(z.any())).default([]),
});

const captureBaselineSchema = z.object({
  metricName: z.string().min(1).max(120),
  endpointOrService: z.string().max(160).default('default'),
  goalId: z.string().uuid().optional(),
  loopId: z.string().uuid().optional(),
  executionId: z.string().uuid().optional(),
  environment: z.string().max(64).default('production'),
  aggregationType: z
    .enum(['SINGLE_POINT', 'WINDOW_AVERAGE', 'ROLLING_AVERAGE', 'MEDIAN', 'PERCENTILE'])
    .default('WINDOW_AVERAGE'),
  percentile: z.number().int().min(1).max(99).default(95),
  minSamples: z.number().int().min(1).default(3),
  windowMinutes: z.number().int().min(1).max(43200).optional(),
  unit: z.string().max(32).default('ms'),
  force: z.boolean().default(false),
});

const compareBodySchema = z.object({
  targetMetricNames: z.array(z.string()).default([]),
  loopId: z.string().uuid().optional(),
  executionId: z.string().uuid().optional(),
  baselineIds: z.array(z.string().uuid()).optional(),
  environment: z.string().max(64).default('production'),
  measurementWindow: z.string().max(64).default('post_change'),
  afterSince: z.string().datetime().optional(),
  minSamples: z.number().int().min(1).default(3),
});

export function createMetricsRouter({ prisma, auth, audit, aiClient, eventBus, projectSourcesService = null }) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  async function persistNormalizedSamples({ orgId, projectId, samples }) {
    const persisted = [];
    let deduplicatedCount = 0;
    const defCache = new Map();

    for (const s of samples) {
      let def = defCache.get(s.name);
      if (!def) {
        def = await prisma.metricDefinition.upsert({
          where: { projectId_name: { projectId, name: s.name } },
          update: {},
          create: {
            organizationId: orgId,
            projectId,
            name: s.name,
            displayName: s.display_name || s.name,
            category: s.category,
            direction: s.direction,
            unit: s.unit,
            thresholdConfig: s.threshold_config || null,
          },
        });
        defCache.set(s.name, def);
      }

      if (s.dedupe_key) {
        const dup = await prisma.metricObservation.findUnique({
          where: { projectId_dedupeKey: { projectId, dedupeKey: s.dedupe_key } },
        });
        if (dup) {
          deduplicatedCount += 1;
          continue;
        }
      }

      const obs = await prisma.metricObservation.create({
        data: {
          organizationId: orgId,
          projectId,
          metricDefinitionId: def.id,
          value: s.value,
          timestamp: s.timestamp ? new Date(s.timestamp) : new Date(),
          source: s.source || 'INTERNAL',
          environment: s.environment || 'production',
          tags: s.tags || {},
          dimensions: s.dimensions || {},
          dedupeKey: s.dedupe_key || null,
        },
      });
      persisted.push({ ...obs, metricName: def.name, category: def.category, unit: def.unit });
    }
    return { persisted, deduplicatedCount };
  }

  // Overview endpoint
  router.get(
    '/projects/:projectId/metrics',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const envFilter = req.query.environment ? String(req.query.environment) : undefined;
      const [definitions, recentCollections, comparisons, baselines, activeLoops, latestReflections] =
        await Promise.all([
          prisma.metricDefinition.findMany({
            where: { projectId: req.project.id, organizationId: req.orgId },
            orderBy: { name: 'asc' },
          }),
          prisma.metricCollection.findMany({
            where: { projectId: req.project.id, organizationId: req.orgId },
            orderBy: { createdAt: 'desc' },
            take: 10,
          }),
          prisma.metricComparison.findMany({
            where: {
              projectId: req.project.id,
              organizationId: req.orgId,
              ...(envFilter ? { environment: envFilter } : {}),
            },
            include: { metricDefinition: true },
            orderBy: { createdAt: 'desc' },
            take: 50,
          }),
          prisma.metricBaseline.findMany({
            where: { projectId: req.project.id, organizationId: req.orgId },
            orderBy: { capturedAt: 'desc' },
            take: 25,
          }),
          prisma.improvementLoop.findMany({
            where: { projectId: req.project.id, organizationId: req.orgId },
            orderBy: { updatedAt: 'desc' },
            take: 10,
          }),
          prisma.reflectionReport.findMany({
            where: { projectId: req.project.id, organizationId: req.orgId },
            orderBy: { createdAt: 'desc' },
            take: 10,
          }),
        ]);

      const latestByMetric = new Map();
      for (const c of comparisons) {
        if (!latestByMetric.has(c.metricDefinitionId)) {
          latestByMetric.set(c.metricDefinitionId, c);
        }
      }

      let healthyCount = 0;
      let regressedCount = 0;
      let pendingCount = 0;
      for (const comp of latestByMetric.values()) {
        if (comp.comparisonStatus === 'IMPROVED' || comp.comparisonStatus === 'UNCHANGED') healthyCount += 1;
        else if (comp.comparisonStatus === 'REGRESSED' || comp.comparisonStatus === 'MIXED') regressedCount += 1;
        else pendingCount += 1;
      }

      res.json({
        success: true,
        data: {
          summary: {
            totalDefinitions: definitions.length,
            healthyMetrics: healthyCount,
            regressedMetrics: regressedCount,
            pendingOrInsufficientMetrics: pendingCount,
            totalBaselines: baselines.length,
            latestCollection: recentCollections[0] || null,
          },
          definitions,
          comparisons,
          baselines,
          activeLoops,
          latestReflections,
          recentCollections,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/metrics/definitions',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const category = req.query.category ? String(req.query.category) : undefined;
      const defs = await prisma.metricDefinition.findMany({
        where: {
          projectId: req.project.id,
          organizationId: req.orgId,
          ...(category ? { category } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: defs });
    })
  );

  router.post(
    '/projects/:projectId/metrics/definitions',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createDefinitionSchema.parse(req.body);
      const def = await prisma.metricDefinition.upsert({
        where: { projectId_name: { projectId: req.project.id, name: body.name } },
        update: {
          displayName: body.displayName || body.name,
          description: body.description || null,
          category: body.category,
          unit: body.unit,
          dataType: body.dataType,
          aggregationType: body.aggregationType,
          direction: body.direction,
          thresholdConfig: body.thresholdConfig || null,
          metadata: body.metadata || null,
        },
        create: {
          organizationId: req.orgId,
          projectId: req.project.id,
          name: body.name,
          displayName: body.displayName || body.name,
          description: body.description || null,
          category: body.category,
          unit: body.unit,
          dataType: body.dataType,
          aggregationType: body.aggregationType,
          direction: body.direction,
          thresholdConfig: body.thresholdConfig || null,
          metadata: body.metadata || null,
        },
      });
      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'METRIC_DEFINITION_UPSERTED',
        resourceType: 'metric_definition',
        resourceId: def.id,
      });
      res.status(201).json({ success: true, data: def });
    })
  );

  router.post(
    '/projects/:projectId/metrics/observations',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = ingestObservationsBodySchema.parse(req.body);
      const rawItems = body.observations || (body.observation ? [body.observation] : []);
      if (!rawItems.length) {
        throw new BadRequestError('Provide observation or observations[] payload');
      }

      const normRes = await aiClient.normalizeMetrics({
        raw_payloads: rawItems,
        source: body.source,
        environment: body.environment,
      });

      const { persisted, deduplicatedCount } = await persistNormalizedSamples({
        orgId: req.orgId,
        projectId: req.project.id,
        samples: normRes.normalized_samples || [],
      });

      if (persisted.length > 0) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.METRIC_OBSERVATION_RECEIVED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: { count: persisted.length, deduplicatedCount, environment: body.environment },
        });
      }

      res.status(201).json({
        success: true,
        data: {
          ingestedCount: persisted.length,
          deduplicatedCount,
          skippedInvalid: normRes.skipped_invalid || 0,
          observations: persisted,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/metrics/history',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const environment = req.query.environment ? String(req.query.environment) : undefined;
      const metricName = req.query.metricName ? String(req.query.metricName) : undefined;
      let metricDefinitionId = req.query.metricDefinitionId ? String(req.query.metricDefinitionId) : undefined;

      if (metricName && !metricDefinitionId) {
        const def = await prisma.metricDefinition.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId, name: metricName },
        });
        if (!def) {
          return res.json({ success: true, data: { items: [], total: 0, limit, offset } });
        }
        metricDefinitionId = def.id;
      }

      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(metricDefinitionId ? { metricDefinitionId } : {}),
        ...(environment ? { environment } : {}),
      };

      const [items, total] = await Promise.all([
        prisma.metricObservation.findMany({
          where,
          include: { metricDefinition: true },
          orderBy: { timestamp: 'desc' },
          take: limit,
          skip: offset,
        }),
        prisma.metricObservation.count({ where }),
      ]);

      res.json({ success: true, data: { items, total, limit, offset } });
    })
  );

  router.get(
    '/projects/:projectId/metrics/collections',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const collections = await prisma.metricCollection.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      res.json({ success: true, data: collections });
    })
  );

  router.post(
    '/projects/:projectId/metrics/collect',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = collectBodySchema.parse(req.body || {});
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.METRIC_COLLECTION_STARTED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { provider: body.provider, environment: body.environment },
      });

      let payloads = body.rawPayloads;
      if (body.provider === 'INTERNAL' && payloads.length === 0) {
        const recentPerf = await prisma.performanceMetric.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { windowStart: 'desc' },
          take: 50,
        });
        payloads = recentPerf;
      }

      const collectRes = await aiClient.collectMetrics({
        organization_id: req.orgId,
        project_id: req.project.id,
        provider: body.provider,
        environment: body.environment,
        config: body.config,
        raw_payloads: payloads,
      });

      const { persisted } = await persistNormalizedSamples({
        orgId: req.orgId,
        projectId: req.project.id,
        samples: collectRes.normalized_samples || [],
      });

      const collection = await prisma.metricCollection.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          provider: body.provider,
          environment: body.environment,
          status: collectRes.status,
          completedAt: new Date(),
          recordsCollected: persisted.length,
          errorMessage: collectRes.status === 'FAILED' ? collectRes.message : null,
          metadata: { message: collectRes.message, skippedInvalid: collectRes.skipped_invalid || 0 },
        },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.METRIC_COLLECTION_COMPLETED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { collectionId: collection.id, status: collection.status, recordsCollected: persisted.length },
      });

      res.status(201).json({ success: true, data: { collection, observations: persisted } });
    })
  );

  // Baselines
  router.get(
    '/projects/:projectId/baselines',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(req.query.goalId ? { goalId: String(req.query.goalId) } : {}),
        ...(req.query.loopId ? { loopId: String(req.query.loopId) } : {}),
        ...(req.query.executionId ? { executionId: String(req.query.executionId) } : {}),
        ...(req.query.metricName ? { metricName: String(req.query.metricName) } : {}),
        ...(req.query.environment ? { environment: String(req.query.environment) } : {}),
      };
      const baselines = await prisma.metricBaseline.findMany({
        where,
        include: { goal: true, metricDefinition: true },
        orderBy: { capturedAt: 'desc' },
      });
      res.json({ success: true, data: baselines });
    })
  );

  router.get(
    '/projects/:projectId/baselines/:baselineId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const baseline = await prisma.metricBaseline.findFirst({
        where: { id: req.params.baselineId, projectId: req.project.id, organizationId: req.orgId },
        include: { goal: true, metricDefinition: true, comparisons: true },
      });
      if (!baseline) throw new NotFoundError('Metric baseline not found');
      res.json({ success: true, data: baseline });
    })
  );

  router.post(
    '/projects/:projectId/baselines/capture',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = captureBaselineSchema.parse(req.body);

      // Prevent duplicate baseline capture for the same execution + metric unless forced
      if (body.executionId && !body.force) {
        const existing = await prisma.metricBaseline.findFirst({
          where: {
            projectId: req.project.id,
            organizationId: req.orgId,
            executionId: body.executionId,
            metricName: body.metricName,
            environment: body.environment,
          },
        });
        if (existing) {
          return res.status(200).json({ success: true, data: { ...existing, alreadyCaptured: true } });
        }
      }

      const def = await prisma.metricDefinition.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId, name: body.metricName },
      });

      const obsWhere = {
        projectId: req.project.id,
        organizationId: req.orgId,
        environment: body.environment,
        ...(def ? { metricDefinitionId: def.id } : {}),
      };
      let rawObs = def
        ? await prisma.metricObservation.findMany({
            where: obsWhere,
            orderBy: { timestamp: 'asc' },
            take: 500,
          })
        : [];

      // Filter by historical window if specified
      if (body.windowMinutes && rawObs.length > 0) {
        const cutoff = Date.now() - body.windowMinutes * 60 * 1000;
        rawObs = rawObs.filter((o) => new Date(o.timestamp).getTime() >= cutoff);
      }

      const obsForCompute = rawObs.map((o) => ({
        value: o.value,
        timestamp: new Date(o.timestamp).toISOString(),
        environment: o.environment,
      }));

      const sourceProfile = projectSourcesService
        ? await projectSourcesService
            .getProjectDataSourceProfile({ projectId: req.project.id, organizationId: req.orgId })
            .catch(() => null)
        : null;

      const computed = await aiClient.computeBaseline({
        organization_id: req.orgId,
        project_id: req.project.id,
        metric_name: body.metricName,
        endpoint_or_service: body.endpointOrService,
        environment: body.environment,
        aggregation_type: body.aggregationType,
        percentile: body.percentile,
        min_samples: body.minSamples,
        observations: obsForCompute,
        unit: def?.unit || body.unit,
        source_profile: sourceProfile,
      });

      const now = new Date();
      const created = await prisma.metricBaseline.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          goalId: body.goalId || null,
          loopId: body.loopId || null,
          executionId: body.executionId || null,
          metricDefinitionId: def?.id || null,
          metricName: body.metricName,
          endpointOrService: body.endpointOrService,
          baselineValue: computed.baseline_value ?? null,
          unit: computed.unit || body.unit,
          sampleSize: computed.sample_size || 0,
          aggregationType: computed.aggregation_type || body.aggregationType,
          percentile: computed.percentile ?? null,
          source: rawObs[0]?.source || 'INTERNAL',
          environment: body.environment,
          status: computed.status,
          metadata: computed.metadata || {},
          windowStart: computed.window_start ? new Date(computed.window_start) : now,
          windowEnd: computed.window_end ? new Date(computed.window_end) : now,
        },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'METRIC_BASELINE_CAPTURED',
        resourceType: 'metric_baseline',
        resourceId: created.id,
        metadata: { metricName: body.metricName, status: created.status, sampleSize: created.sampleSize },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.METRIC_BASELINE_CAPTURED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { baselineId: created.id, metricName: created.metricName, status: created.status },
      });

      res.status(201).json({ success: true, data: created });
    })
  );

  // Comparisons
  router.get(
    '/projects/:projectId/metrics/comparisons',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(req.query.executionId ? { loopExecutionId: String(req.query.executionId) } : {}),
        ...(req.query.loopId ? { improvementLoopId: String(req.query.loopId) } : {}),
      };
      const [items, total] = await Promise.all([
        prisma.metricComparison.findMany({
          where,
          include: { metricDefinition: true, baseline: true },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        }),
        prisma.metricComparison.count({ where }),
      ]);
      res.json({ success: true, data: { items, total, limit, offset } });
    })
  );

  router.get(
    '/projects/:projectId/metrics/comparisons/:comparisonId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const comp = await prisma.metricComparison.findFirst({
        where: { id: req.params.comparisonId, projectId: req.project.id, organizationId: req.orgId },
        include: { metricDefinition: true, baseline: true },
      });
      if (!comp) throw new NotFoundError('Metric comparison not found');
      res.json({ success: true, data: comp });
    })
  );

  router.post(
    '/projects/:projectId/metrics/compare',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = compareBodySchema.parse(req.body || {});
      const [definitions, baselines, allObservations] = await Promise.all([
        prisma.metricDefinition.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
        }),
        prisma.metricBaseline.findMany({
          where: {
            projectId: req.project.id,
            organizationId: req.orgId,
            ...(body.executionId ? { executionId: body.executionId } : {}),
          },
          orderBy: { capturedAt: 'desc' },
          take: 25,
        }),
        prisma.metricObservation.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId, environment: body.environment },
          include: { metricDefinition: true },
          orderBy: { timestamp: 'asc' },
          take: 1000,
        }),
      ]);

      const splitTime = body.afterSince
        ? new Date(body.afterSince).getTime()
        : baselines[0]?.capturedAt
          ? new Date(baselines[0].capturedAt).getTime()
          : null;

      const beforeObs = [];
      const afterObs = [];
      for (const obs of allObservations) {
        const entry = {
          metricName: obs.metricDefinition?.name,
          value: obs.value,
          timestamp: new Date(obs.timestamp).toISOString(),
          environment: obs.environment,
        };
        if (splitTime && new Date(obs.timestamp).getTime() <= splitTime) beforeObs.push(entry);
        else afterObs.push(entry);
      }

      const sourceProfile = projectSourcesService
        ? await projectSourcesService
            .getProjectDataSourceProfile({ projectId: req.project.id, organizationId: req.orgId })
            .catch(() => null)
        : null;

      const cmpRes = await aiClient.compareMetrics({
        organization_id: req.orgId,
        project_id: req.project.id,
        target_metric_names: body.targetMetricNames,
        baselines,
        before_observations: beforeObs,
        after_observations: afterObs,
        metric_definitions: definitions,
        environment: body.environment,
        measurement_window: body.measurementWindow,
        min_samples: body.minSamples,
        source_profile: sourceProfile,
      });

      const defByName = new Map(definitions.map((d) => [d.name, d]));
      const persisted = [];
      for (const item of cmpRes.comparisons || []) {
        let def = defByName.get(item.metric_name);
        if (!def) {
          def = await prisma.metricDefinition.upsert({
            where: { projectId_name: { projectId: req.project.id, name: item.metric_name } },
            update: {},
            create: {
              organizationId: req.orgId,
              projectId: req.project.id,
              name: item.metric_name,
              displayName: item.metric_name,
              category: item.category,
              direction: item.direction,
              unit: item.unit,
            },
          });
          defByName.set(item.metric_name, def);
        }

        const saved = await prisma.metricComparison.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            metricDefinitionId: def.id,
            baselineId: item.baseline_id || null,
            improvementLoopId: body.loopId || null,
            loopExecutionId: body.executionId || null,
            beforeValue: item.before_value ?? null,
            afterValue: item.after_value ?? null,
            beforeSampleSize: item.before_sample_size || 0,
            afterSampleSize: item.after_sample_size || 0,
            absoluteChange: item.absolute_change ?? null,
            percentageChange: item.percentage_change ?? null,
            percentagePointChange: item.percentage_point_change ?? null,
            direction: item.direction,
            comparisonStatus: item.comparison_status,
            confidence: item.confidence || 0.0,
            statisticalNotes: item.statistical_notes || {},
            measurementWindow: item.measurement_window,
            environment: item.environment,
            evidenceRefs: item.evidence_refs || [],
          },
          include: { metricDefinition: true },
        });
        persisted.push(saved);
      }

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.METRIC_COMPARISON_COMPLETED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { count: persisted.length, summaryStatus: cmpRes.summary_status },
      });

      if ((cmpRes.regressions || []).length > 0) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.METRIC_REGRESSION_DETECTED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: { regressionsCount: cmpRes.regressions.length },
        });
      }

      res.status(201).json({
        success: true,
        data: {
          comparisons: persisted,
          regressions: cmpRes.regressions || [],
          summaryStatus: cmpRes.summary_status,
        },
      });
    })
  );

  return router;
}
