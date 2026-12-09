import { Router } from 'express';
import { z } from 'zod';
import { EVENT_SCHEMA_VERSION, GOAL_CATEGORIES, LOOP_STATUSES, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { asyncHandler, BadRequestError, NotFoundError } from '../../middleware/errorHandler.js';
import { assertValidLoopTransition } from './loopStateMachine.js';
import {
  DEFAULT_BUDGET_CONFIG,
  computeNextScheduledAt,
  createInitialStageCheckpoints,
  evaluateAndConsumeLoopBudget,
  evaluateGoalProgress,
  mergeStageCheckpoint,
  resolveScheduleCron,
} from './loopOrchestrator.js';

const createGoalSchema = z.object({
  name: z.string().min(3).max(160).trim(),
  description: z.string().max(1000).optional(),
  category: z.enum(GOAL_CATEGORIES).default('LATENCY'),
  objective: z.string().min(5).max(1000),
  metricName: z.string().max(120).optional(),
  direction: z.enum(['LOWER_IS_BETTER', 'HIGHER_IS_BETTER', 'TARGET_RANGE', 'INFORMATIONAL']).optional(),
  successMetrics: z.array(z.record(z.any())).min(1),
  baselineValues: z.record(z.any()).default({}),
  targetValues: z.record(z.any()),
});

const patchGoalSchema = z.object({
  name: z.string().min(3).max(160).trim().optional(),
  description: z.string().max(1000).optional().nullable(),
  objective: z.string().min(5).max(1000).optional(),
  metricName: z.string().max(120).optional().nullable(),
  direction: z.enum(['LOWER_IS_BETTER', 'HIGHER_IS_BETTER', 'TARGET_RANGE', 'INFORMATIONAL']).optional(),
  successMetrics: z.array(z.record(z.any())).optional(),
  targetValues: z.record(z.any()).optional(),
  isActive: z.boolean().optional(),
});

const createLoopSchema = z.object({
  goalId: z.string().uuid(),
  name: z.string().min(3).max(160).trim(),
  description: z.string().max(1000).optional(),
  monitoringConfig: z.record(z.any()).default({ metricName: 'api_latency', windowMinutes: 15 }),
  triggerConfig: z.record(z.any()).default({ mode: 'EVENT_AND_SCHEDULE', thresholdBreachCount: 1 }),
  scheduleCron: z.string().min(2).max(100).default('*/15 * * * *'),
  scheduleEnabled: z.boolean().default(true),
  responsibleAgents: z
    .array(z.string())
    .default(['observability', 'debugging', 'engineering', 'testing', 'reflection']),
  executionPolicy: z
    .record(z.any())
    .default({
      maxRetries: 2,
      timeoutSeconds: 300,
      allowAutoSolutionExplore: true,
      allowSandboxCoding: true,
      requireSolutionSelection: true,
    }),
  approvalPolicy: z
    .record(z.any())
    .default({ requireHumanApprovalForPr: true, autoMerge: false, autoDeploy: false }),
  budgetConfig: z.record(z.any()).default({}),
  activateImmediately: z.boolean().default(false),
});

const patchLoopSchema = z.object({
  name: z.string().min(3).max(160).trim().optional(),
  description: z.string().max(1000).optional().nullable(),
  monitoringConfig: z.record(z.any()).optional(),
  triggerConfig: z.record(z.any()).optional(),
  scheduleCron: z.string().min(2).max(100).optional(),
  scheduleEnabled: z.boolean().optional(),
  executionPolicy: z.record(z.any()).optional(),
  approvalPolicy: z.record(z.any()).optional(),
  budgetConfig: z.record(z.any()).optional(),
});

const budgetPatchSchema = z.object({
  maxExecutionsPerDay: z.number().int().positive().max(200).optional(),
  maxCodingTasksPerDay: z.number().int().positive().max(100).optional(),
  maxRepairAttempts: z.number().int().nonnegative().max(10).optional(),
  maxRepeatedFailures: z.number().int().positive().max(20).optional(),
  maxConcurrentExecutions: z.number().int().positive().max(10).optional(),
  maxEventsPerWindow: z.number().int().positive().max(500).optional(),
  cooldownMinutes: z.number().int().nonnegative().max(1440).optional(),
  executionWindowStartHour: z.number().int().min(0).max(23).nullable().optional(),
  executionWindowEndHour: z.number().int().min(0).max(23).nullable().optional(),
  resetCooldown: z.boolean().optional(),
});

const transitionLoopSchema = z.object({
  toStatus: z.enum(LOOP_STATUSES),
  summary: z.string().min(3).max(500).optional(),
  actorType: z.enum(['SYSTEM', 'USER', 'AGENT', 'TEMPORAL']).default('USER'),
  triggerSource: z.enum(['SCHEDULE', 'TELEMETRY_ANOMALY', 'MANUAL', 'REGRESSION']).optional(),
  payload: z.record(z.any()).default({}),
});

const createBaselineSchema = z.object({
  metricName: z.string().min(1),
  endpointOrService: z.string().min(1),
  baselineValue: z.number(),
  unit: z.string().default('ms'),
  sampleSize: z.number().int().positive().default(1),
  windowStart: z.string().datetime().optional(),
  windowEnd: z.string().datetime().optional(),
});

const updateScheduleSchema = z.object({
  scheduleCron: z.string().min(2).max(100),
  scheduleEnabled: z.boolean().optional(),
  requiresApproval: z.boolean().optional(),
});

const loopApprovalSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  approvalId: z.string().uuid().optional(),
  note: z.string().max(500).optional(),
});

export function createLoopsRouter({ prisma, auth, audit, eventBus, temporalClient = null }) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/goals',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const goals = await prisma.improvementGoal.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        include: { loops: true },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: goals });
    })
  );

  router.post(
    '/projects/:projectId/goals',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createGoalSchema.parse(req.body);
      const goal = await prisma.improvementGoal.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          name: body.name,
          description: body.description || null,
          category: body.category,
          objective: body.objective,
          metricName: body.metricName || body.successMetrics?.[0]?.metric || null,
          direction: body.direction || null,
          successMetrics: body.successMetrics,
          baselineValues: body.baselineValues,
          targetValues: body.targetValues,
          createdById: req.user.id,
        },
      });
      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'IMPROVEMENT_GOAL_CREATED',
        resourceType: 'improvement_goal',
        resourceId: goal.id,
      });
      res.status(201).json({ success: true, data: goal });
    })
  );

  router.patch(
    '/projects/:projectId/goals/:goalId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = patchGoalSchema.parse(req.body || {});
      const existing = await prisma.improvementGoal.findFirst({
        where: { id: req.params.goalId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('Improvement goal not found');

      const updated = await prisma.improvementGoal.update({
        where: { id: existing.id },
        data: body,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.get(
    '/projects/:projectId/goals/:goalId/progress',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const goal = await prisma.improvementGoal.findFirst({
        where: { id: req.params.goalId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!goal) throw new NotFoundError('Improvement goal not found');

      const [progress, suggestions, reflections] = await Promise.all([
        evaluateGoalProgress({ prisma, goal }),
        prisma.suggestion.findMany({
          where: { goalId: goal.id, projectId: req.project.id, organizationId: req.orgId },
          orderBy: { priorityScore: 'desc' },
          take: 20,
        }),
        prisma.reflectionReport.findMany({
          where: { improvementGoalId: goal.id, projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
      ]);

      res.json({ success: true, data: { goal, progress, suggestions, reflections } });
    })
  );

  // Org-wide Loop Overview (/loops Command Center)
  router.get(
    '/loops',
    asyncHandler(async (req, res) => {
      const loops = await prisma.improvementLoop.findMany({
        where: {
          organizationId: req.orgId,
          ...(req.query.projectId ? { projectId: String(req.query.projectId) } : {}),
          ...(req.query.status ? { status: String(req.query.status).toUpperCase() } : {}),
        },
        include: {
          goal: true,
          project: { select: { id: true, name: true, slug: true } },
          executions: { orderBy: { createdAt: 'desc' }, take: 5 },
        },
        orderBy: { createdAt: 'desc' },
      });

      const pendingApprovals = await prisma.approvalRequest.findMany({
        where: { organizationId: req.orgId, status: 'PENDING' },
      });

      res.json({
        success: true,
        data: {
          loops,
          summary: {
            total: loops.length,
            active: loops.filter((l) => !['DRAFT', 'PAUSED', 'FAILED', 'ARCHIVED'].includes(l.status)).length,
            paused: loops.filter((l) => l.status === 'PAUSED').length,
            failed: loops.filter((l) => l.status === 'FAILED').length,
            archived: loops.filter((l) => l.status === 'ARCHIVED').length,
            pendingApprovals: pendingApprovals.length,
          },
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/loops',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const loops = await prisma.improvementLoop.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        include: {
          goal: true,
          executions: { orderBy: { createdAt: 'desc' }, take: 5 },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: loops });
    })
  );

  router.post(
    '/projects/:projectId/loops',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createLoopSchema.parse(req.body);
      const goal = await prisma.improvementGoal.findFirst({
        where: { id: body.goalId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!goal) {
        throw new NotFoundError('Improvement goal not found in project');
      }

      const resolvedCron = resolveScheduleCron(body.scheduleCron);
      const initialStatus = body.activateImmediately ? 'MONITORING' : 'DRAFT';
      const loop = await prisma.improvementLoop.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          goalId: goal.id,
          name: body.name,
          description: body.description || null,
          status: initialStatus,
          monitoringConfig: body.monitoringConfig,
          triggerConfig: body.triggerConfig,
          scheduleCron: resolvedCron,
          scheduleEnabled: body.scheduleEnabled,
          nextScheduledAt: body.scheduleEnabled ? computeNextScheduledAt(resolvedCron) : null,
          responsibleAgents: body.responsibleAgents,
          executionPolicy: body.executionPolicy,
          approvalPolicy: body.approvalPolicy,
          budgetConfig: { ...DEFAULT_BUDGET_CONFIG, ...body.budgetConfig },
          budgetUsage: { date: new Date().toISOString().slice(0, 10), executionsToday: 0, codingTasksToday: 0, eventsInWindow: 0, consecutiveFailures: 0 },
          healthStatus: 'HEALTHY',
          createdById: req.user.id,
        },
      });

      await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          eventType: 'LOOP_CREATED',
          fromStatus: null,
          toStatus: initialStatus,
          actorType: 'USER',
          actorId: req.user.id,
          summary: `Loop "${loop.name}" created in ${initialStatus} state`,
          payload: { schemaVersion: EVENT_SCHEMA_VERSION, goalId: goal.id },
        },
      });

      let workflowBinding = null;
      if (body.activateImmediately && temporalClient) {
        workflowBinding = await temporalClient.startImprovementLoopWorkflow(loop);
        await prisma.improvementLoop.update({
          where: { id: loop.id },
          data: { temporalWorkflowId: workflowBinding.workflowId },
        });
      }

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.LOOP_CREATED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { loopId: loop.id, status: initialStatus, name: loop.name },
      });

      res.status(201).json({ success: true, data: { ...loop, workflowBinding } });
    })
  );

  router.get(
    '/projects/:projectId/loops/:loopId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
        include: {
          goal: true,
          executions: { orderBy: { createdAt: 'desc' }, take: 20 },
          events: { orderBy: { createdAt: 'desc' }, take: 50 },
          baselines: { orderBy: { capturedAt: 'desc' }, take: 20 },
        },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const [suggestions, reflections, tasks, approvals, integrations] = await Promise.all([
        prisma.suggestion.findMany({
          where: { loopId: loop.id, projectId: req.project.id, organizationId: req.orgId },
          include: { solutions: true },
          orderBy: { priorityScore: 'desc' },
          take: 15,
        }),
        prisma.reflectionReport.findMany({
          where: { improvementLoopId: loop.id, projectId: req.project.id, organizationId: req.orgId },
          include: { findings: true },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
        prisma.engineeringTask.findMany({
          where: { loopId: loop.id, projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
          take: 15,
        }),
        prisma.approvalRequest.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          include: { task: { select: { id: true, title: true, loopId: true, loopExecutionId: true } } },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        prisma.integration.findMany({
          where: { organizationId: req.orgId, OR: [{ projectId: req.project.id }, { projectId: null }] },
          select: { id: true, provider: true, displayName: true, status: true, healthStatus: true, lastSyncedAt: true },
        }),
      ]);

      const loopApprovals = approvals.filter((a) => a.task?.loopId === loop.id || a.status === 'PENDING');
      res.json({
        success: true,
        data: {
          ...loop,
          suggestions,
          reflections,
          tasks,
          approvals: loopApprovals,
          integrations,
        },
      });
    })
  );

  router.patch(
    '/projects/:projectId/loops/:loopId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = patchLoopSchema.parse(req.body || {});
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const nextCron = body.scheduleCron ? resolveScheduleCron(body.scheduleCron) : loop.scheduleCron;
      const nextEnabled = body.scheduleEnabled !== undefined ? body.scheduleEnabled : loop.scheduleEnabled;
      const updated = await prisma.improvementLoop.update({
        where: { id: loop.id },
        data: {
          ...(body.name ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.monitoringConfig ? { monitoringConfig: { ...(loop.monitoringConfig || {}), ...body.monitoringConfig } } : {}),
          ...(body.triggerConfig ? { triggerConfig: { ...(loop.triggerConfig || {}), ...body.triggerConfig } } : {}),
          ...(body.executionPolicy ? { executionPolicy: { ...(loop.executionPolicy || {}), ...body.executionPolicy } } : {}),
          ...(body.approvalPolicy ? { approvalPolicy: { ...(loop.approvalPolicy || {}), ...body.approvalPolicy } } : {}),
          ...(body.budgetConfig ? { budgetConfig: { ...DEFAULT_BUDGET_CONFIG, ...(loop.budgetConfig || {}), ...body.budgetConfig } } : {}),
          scheduleCron: nextCron,
          scheduleEnabled: nextEnabled,
          nextScheduledAt: nextEnabled ? computeNextScheduledAt(nextCron) : null,
        },
      });

      if (temporalClient && updated.temporalWorkflowId) {
        await temporalClient
          .updateLoopSchedule(updated.id, nextCron, updated.approvalPolicy?.requireHumanApprovalForPr, nextEnabled)
          .catch(() => {});
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'LOOP_CONFIG_UPDATED',
        resourceType: 'improvement_loop',
        resourceId: loop.id,
        metadata: { scheduleCron: nextCron, scheduleEnabled: nextEnabled },
      });

      res.json({ success: true, data: updated });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/archive',
    auth.requireProject,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      assertValidLoopTransition(loop.status, 'ARCHIVED');
      if (temporalClient && loop.temporalWorkflowId) {
        await temporalClient.cancelLoopWorkflow(loop.id, 'Archived by administrator').catch(() => {});
      }

      const updated = await prisma.improvementLoop.update({
        where: { id: loop.id },
        data: { status: 'ARCHIVED', scheduleEnabled: false, archivedAt: new Date(), nextScheduledAt: null },
      });
      await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          eventType: 'LOOP_ARCHIVED',
          fromStatus: loop.status,
          toStatus: 'ARCHIVED',
          actorType: 'USER',
          actorId: req.user.id,
          summary: `Loop "${loop.name}" archived cleanly`,
        },
      });
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.LOOP_ARCHIVED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { loopId: loop.id },
      });

      res.json({ success: true, data: updated });
    })
  );

  async function performTransition(req, loop, toStatus, { summary, actorType, triggerSource, payload }) {
    assertValidLoopTransition(loop.status, toStatus);
    const prevStatus = loop.status;

    let execution = null;
    if (toStatus === 'ISSUE_DETECTED') {
      execution = await prisma.loopExecution.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          triggerSource: triggerSource || 'MANUAL',
          status: toStatus,
          observedMetrics: payload || {},
        },
      });
    }

    const updated = await prisma.improvementLoop.update({
      where: { id: loop.id },
      data: {
        status: toStatus,
        lastCheckedAt: new Date(),
        ...(toStatus === 'ISSUE_DETECTED' ? { lastTriggeredAt: new Date() } : {}),
      },
    });

    const event = await prisma.loopEvent.create({
      data: {
        organizationId: req.orgId,
        projectId: req.project.id,
        loopId: loop.id,
        executionId: execution?.id || null,
        eventType: 'LOOP_STATE_CHANGED',
        fromStatus: prevStatus,
        toStatus,
        actorType: actorType || 'USER',
        actorId: req.user.id,
        summary: summary || `Transitioned from ${prevStatus} to ${toStatus}`,
        payload: { schemaVersion: EVENT_SCHEMA_VERSION, ...payload },
      },
    });

    await eventBus.publish({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: REALTIME_EVENTS.LOOP_STATE_CHANGED,
      organizationId: req.orgId,
      projectId: req.project.id,
      payload: {
        loopId: loop.id,
        fromStatus: prevStatus,
        toStatus,
        executionId: execution?.id || null,
      },
    });

    return { loop: updated, execution, event };
  }

  router.post(
    '/projects/:projectId/loops/:loopId/activate',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const target = loop.status === 'DRAFT' ? 'ACTIVE' : 'MONITORING';
      assertValidLoopTransition(loop.status, target);

      let workflowBinding = null;
      if (temporalClient) {
        workflowBinding = await temporalClient.startImprovementLoopWorkflow(loop);
        await prisma.improvementLoop.update({
          where: { id: loop.id },
          data: { temporalWorkflowId: workflowBinding.workflowId },
        });

        const existingWf = await prisma.workflowExecution?.findFirst?.({
          where: { temporalWorkflowId: workflowBinding.workflowId, projectId: req.project.id },
        });
        if (!existingWf && prisma.workflowExecution) {
          await prisma.workflowExecution.create({
            data: {
              organizationId: req.orgId,
              projectId: req.project.id,
              workflowType: 'IMPROVEMENT_EVAL',
              temporalWorkflowId: workflowBinding.workflowId,
              temporalRunId: workflowBinding.runId || null,
              status: 'RUNNING',
              currentStep: 'IMPROVEMENT_LOOP',
              startedAt: new Date(),
            },
          });
        }
      }

      const result = await performTransition(req, loop, target, {
        summary: `Loop activated to ${target}`,
        actorType: 'USER',
        payload: workflowBinding ? { temporalWorkflowId: workflowBinding.workflowId } : {},
      });

      res.json({ success: true, data: { ...result, workflowBinding } });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/pause',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      if (temporalClient && loop.temporalWorkflowId) {
        await temporalClient.pauseLoopWorkflow(loop.id, 'Paused by operator');
      }

      const result = await performTransition(req, loop, 'PAUSED', {
        summary: 'Loop paused by operator',
        actorType: 'USER',
        payload: {},
      });
      res.json({ success: true, data: result });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/resume',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      if (temporalClient) {
        if (loop.temporalWorkflowId) {
          await temporalClient.resumeLoopWorkflow(loop.id, 'Resumed by operator');
        } else {
          await temporalClient.startImprovementLoopWorkflow(loop);
        }
      }

      const result = await performTransition(req, loop, 'MONITORING', {
        summary: 'Loop resumed to MONITORING by operator',
        actorType: 'USER',
        payload: {},
      });
      res.json({ success: true, data: result });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/cancel',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      if (temporalClient && loop.temporalWorkflowId) {
        await temporalClient.cancelLoopWorkflow(loop.id, 'Cancelled by operator');
      }

      if (prisma.workflowExecution && loop.temporalWorkflowId) {
        await prisma.workflowExecution.updateMany({
          where: { temporalWorkflowId: loop.temporalWorkflowId, projectId: req.project.id },
          data: { status: 'CANCELLED', completedAt: new Date() },
        });
      }

      const prevStatus = loop.status;
      const updated = await prisma.improvementLoop.update({
        where: { id: loop.id },
        data: { status: 'PAUSED' },
      });

      const event = await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          eventType: 'LOOP_CANCELLED',
          fromStatus: prevStatus,
          toStatus: 'PAUSED',
          actorType: 'USER',
          actorId: req.user.id,
          summary: 'Temporal workflow cancelled by operator',
          payload: { schemaVersion: EVENT_SCHEMA_VERSION, temporalWorkflowId: loop.temporalWorkflowId },
        },
      });

      res.json({ success: true, data: { loop: updated, event, cancelled: true } });
    })
  );

  router.patch(
    '/projects/:projectId/loops/:loopId/schedule',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = updateScheduleSchema.parse(req.body);
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const resolvedCron = resolveScheduleCron(body.scheduleCron);
      const scheduleEnabled = body.scheduleEnabled !== undefined ? body.scheduleEnabled : loop.scheduleEnabled;
      const nextApprovalPolicy =
        body.requiresApproval !== undefined
          ? { ...(loop.approvalPolicy || {}), requireHumanApprovalForPr: body.requiresApproval }
          : loop.approvalPolicy;

      const updated = await prisma.improvementLoop.update({
        where: { id: loop.id },
        data: {
          scheduleCron: resolvedCron,
          scheduleEnabled,
          nextScheduledAt: scheduleEnabled ? computeNextScheduledAt(resolvedCron) : null,
          approvalPolicy: nextApprovalPolicy,
        },
      });

      let scheduleUpdate = null;
      if (temporalClient && loop.temporalWorkflowId) {
        scheduleUpdate =
          body.scheduleEnabled !== undefined
            ? await temporalClient.updateLoopSchedule(
                loop.id,
                resolvedCron,
                body.requiresApproval,
                scheduleEnabled
              )
            : await temporalClient.updateLoopSchedule(loop.id, resolvedCron, body.requiresApproval);
      }

      await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          eventType: 'LOOP_SCHEDULE_UPDATED',
          actorType: 'USER',
          actorId: req.user.id,
          summary: `Monitoring schedule updated to "${resolvedCron}" (enabled: ${scheduleEnabled})`,
          payload: { schemaVersion: EVENT_SCHEMA_VERSION, scheduleCron: resolvedCron, scheduleEnabled },
        },
      });

      res.json({ success: true, data: { loop: updated, scheduleUpdate } });
    })
  );

  // Budget inspection & update
  router.get(
    '/projects/:projectId/loops/:loopId/budget',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');
      res.json({
        success: true,
        data: {
          budgetConfig: { ...DEFAULT_BUDGET_CONFIG, ...(loop.budgetConfig || {}) },
          budgetUsage: loop.budgetUsage || {},
          healthStatus: loop.healthStatus || 'HEALTHY',
        },
      });
    })
  );

  router.patch(
    '/projects/:projectId/loops/:loopId/budget',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = budgetPatchSchema.parse(req.body || {});
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const { resetCooldown, ...cfgUpdates } = body;
      const nextCfg = { ...DEFAULT_BUDGET_CONFIG, ...(loop.budgetConfig || {}), ...cfgUpdates };
      const nextUsage = resetCooldown
        ? { ...(loop.budgetUsage || {}), consecutiveFailures: 0, cooldownUntil: null, lastBlockedReason: null }
        : loop.budgetUsage || {};

      const updated = await prisma.improvementLoop.update({
        where: { id: loop.id },
        data: {
          budgetConfig: nextCfg,
          budgetUsage: nextUsage,
          ...(resetCooldown ? { healthStatus: 'HEALTHY' } : {}),
        },
      });
      res.json({ success: true, data: { budgetConfig: updated.budgetConfig, budgetUsage: updated.budgetUsage, healthStatus: updated.healthStatus } });
    })
  );

  // Manual Execution Start, Listing, Detail, Cancel Execution & Safe Retry
  router.post(
    '/projects/:projectId/loops/:loopId/run',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const budget = await evaluateAndConsumeLoopBudget({ prisma, loop, kind: 'execution', eventBus });
      if (!budget.allowed) {
        return res.status(429).json({
          success: false,
          error: { code: budget.code, message: budget.reason },
        });
      }

      let checkpoints = mergeStageCheckpoint(createInitialStageCheckpoints(), 'OBSERVATION', { status: 'COMPLETED', refs: { trigger: 'MANUAL' } });
      checkpoints = mergeStageCheckpoint(checkpoints, 'DETECTION', { status: 'RUNNING' });

      const execution = await prisma.loopExecution.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          triggerSource: req.body?.triggerSource || 'MANUAL',
          status: 'ISSUE_DETECTED',
          currentStage: 'DETECTION',
          stageCheckpoints: checkpoints,
          triggerPayload: req.body?.context || {},
        },
      });

      await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          executionId: execution.id,
          eventType: 'EXECUTION_STARTED',
          fromStatus: loop.status,
          toStatus: 'ISSUE_DETECTED',
          actorType: 'USER',
          actorId: req.user.id,
          summary: 'Manual improvement cycle execution started',
          payload: { schemaVersion: EVENT_SCHEMA_VERSION, executionId: execution.id },
        },
      });

      if (temporalClient) {
        if (!loop.temporalWorkflowId) {
          const started = await temporalClient.startImprovementLoopWorkflow(loop);
          await prisma.improvementLoop.update({ where: { id: loop.id }, data: { temporalWorkflowId: started.workflowId } });
        }
        await temporalClient.signalManualRun(loop.id, {
          executionId: execution.id,
          requestedById: req.user.id,
          reason: req.body?.reason || 'Manual trigger',
        }).catch(() => {});
      }

      res.status(201).json({ success: true, data: { execution, budgetUsage: budget.usage } });
    })
  );

  router.get(
    '/projects/:projectId/loops/:loopId/executions',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const executions = await prisma.loopExecution.findMany({
        where: { loopId: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      res.json({ success: true, data: executions });
    })
  );

  router.get(
    '/loops/executions/:executionId',
    asyncHandler(async (req, res) => {
      const execution = await prisma.loopExecution.findFirst({
        where: { id: req.params.executionId, organizationId: req.orgId },
      });
      if (!execution) throw new NotFoundError('Loop execution not found');

      const [loop, project, events, suggestions, baselines, comparisons, reflections, task] = await Promise.all([
        prisma.improvementLoop.findFirst({ where: { id: execution.loopId, organizationId: req.orgId }, include: { goal: true } }),
        prisma.project.findFirst({ where: { id: execution.projectId, organizationId: req.orgId }, select: { id: true, name: true } }),
        prisma.loopEvent.findMany({ where: { executionId: execution.id, organizationId: req.orgId }, orderBy: { createdAt: 'asc' } }),
        prisma.suggestion.findMany({ where: { executionId: execution.id, organizationId: req.orgId }, include: { solutions: true } }),
        prisma.metricBaseline.findMany({ where: { executionId: execution.id, organizationId: req.orgId } }),
        prisma.metricComparison.findMany({ where: { loopExecutionId: execution.id, organizationId: req.orgId }, include: { metricDefinition: true } }),
        prisma.reflectionReport.findMany({ where: { loopExecutionId: execution.id, organizationId: req.orgId }, include: { findings: true } }),
        execution.taskId
          ? prisma.engineeringTask.findFirst({
              where: { id: execution.taskId, organizationId: req.orgId },
              include: { codeChanges: true, testExecutions: true, approvalRequests: true, pullRequests: true },
            })
          : Promise.resolve(null),
      ]);

      const normalizedCheckpoints = { ...createInitialStageCheckpoints(), ...(execution.stageCheckpoints || {}) };

      res.json({
        success: true,
        data: {
          ...execution,
          stageCheckpoints: normalizedCheckpoints,
          loop,
          project,
          events,
          suggestions,
          baselines,
          comparisons,
          reflections,
          task,
        },
      });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/executions/:executionId/cancel',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const execution = await prisma.loopExecution.findFirst({
        where: { id: req.params.executionId, loopId: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!execution) throw new NotFoundError('Loop execution not found');

      if (temporalClient) {
        await temporalClient.signalCancelExecution(req.params.loopId, {
          executionId: execution.id,
          reason: req.body?.reason || 'Cancelled by operator',
        }).catch(() => {});
      }

      const updated = await prisma.loopExecution.update({
        where: { id: execution.id },
        data: {
          cancelledAt: new Date(),
          completedAt: new Date(),
          errorMessage: req.body?.reason || 'Execution cancelled by user',
        },
      });

      await prisma.improvementLoop.update({
        where: { id: req.params.loopId },
        data: { status: 'MONITORING' },
      });

      await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: req.params.loopId,
          executionId: execution.id,
          eventType: 'EXECUTION_CANCELLED',
          actorType: 'USER',
          actorId: req.user.id,
          summary: req.body?.reason || 'Cancelled active execution without archiving loop',
        },
      });

      res.json({ success: true, data: updated });
    })
  );

  router.post(
    '/loops/executions/:executionId/retry',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const prior = await prisma.loopExecution.findFirst({
        where: { id: req.params.executionId, organizationId: req.orgId },
      });
      if (!prior) throw new NotFoundError('Loop execution not found');
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: prior.loopId, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const budget = await evaluateAndConsumeLoopBudget({ prisma, loop, kind: 'execution', eventBus });
      if (!budget.allowed) {
        return res.status(429).json({
          success: false,
          error: { code: budget.code, message: budget.reason },
        });
      }

      // Preserve prior failed execution history intact by creating a fresh retry execution!
      const retried = await prisma.loopExecution.create({
        data: {
          organizationId: req.orgId,
          projectId: prior.projectId,
          loopId: loop.id,
          triggerSource: 'RETRY',
          status: 'ISSUE_DETECTED',
          currentStage: 'DETECTION',
          stageCheckpoints: mergeStageCheckpoint(createInitialStageCheckpoints(), 'DETECTION', {
            status: 'RUNNING',
            refs: { retriedFromExecutionId: prior.id },
          }),
          triggerPayload: { retriedFromExecutionId: prior.id },
        },
      });

      if (temporalClient) {
        await temporalClient.signalManualRun(loop.id, {
          executionId: retried.id,
          requestedById: req.user.id,
          reason: `Retry of execution ${prior.id}`,
        }).catch(() => {});
      }

      res.status(201).json({ success: true, data: { execution: retried, retriedFromExecutionId: prior.id } });
    })
  );

  router.get(
    '/projects/:projectId/loops/:loopId/workflow',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const dbExecutions = prisma.workflowExecution
        ? await prisma.workflowExecution.findMany({
            where: { projectId: req.project.id, temporalWorkflowId: loop.temporalWorkflowId || '__none__' },
            orderBy: { createdAt: 'desc' },
          })
        : [];

      const live = temporalClient ? await temporalClient.getLoopWorkflowStatus(loop.id) : null;

      res.json({
        success: true,
        data: {
          loopId: loop.id,
          loopStatus: loop.status,
          temporalWorkflowId: loop.temporalWorkflowId,
          live,
          records: dbExecutions,
        },
      });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/approvals',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = loopApprovalSchema.parse(req.body);
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');
      if (!temporalClient || !loop.temporalWorkflowId) {
        throw new BadRequestError('Loop does not have an active Temporal workflow');
      }

      const approved = body.decision === 'APPROVED';
      await temporalClient.signalApprovalDecision(loop.id, approved, {
        approvalId: body.approvalId,
        decidedById: req.user.id,
        note: body.note,
      });

      res.json({ success: true, data: { signaled: true, decision: body.decision } });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/transition',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = transitionLoopSchema.parse(req.body);
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');
      const result = await performTransition(req, loop, body.toStatus, body);
      res.json({ success: true, data: result });
    })
  );

  router.get(
    '/projects/:projectId/loops/:loopId/baselines',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const baselines = await prisma.metricBaseline.findMany({
        where: { loopId: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
        orderBy: { capturedAt: 'desc' },
      });
      res.json({ success: true, data: baselines });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/baselines',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');
      const body = createBaselineSchema.parse(req.body);
      const now = new Date();
      const baseline = await prisma.metricBaseline.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          metricName: body.metricName,
          endpointOrService: body.endpointOrService,
          baselineValue: body.baselineValue,
          unit: body.unit,
          sampleSize: body.sampleSize,
          windowStart: body.windowStart ? new Date(body.windowStart) : now,
          windowEnd: body.windowEnd ? new Date(body.windowEnd) : now,
        },
      });
      res.status(201).json({ success: true, data: baseline });
    })
  );

  return router;
}
