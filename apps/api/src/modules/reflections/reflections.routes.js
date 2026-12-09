import { Router } from 'express';
import { z } from 'zod';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const generateReflectionBodySchema = z.object({
  goalId: z.string().uuid().optional(),
  loopId: z.string().uuid().optional(),
  executionId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  solutionId: z.string().uuid().optional(),
  deploymentInfo: z.record(z.any()).optional(),
  forceRegenerate: z.boolean().default(false),
});

const deploymentUpdateSchema = z.object({
  executionId: z.string().uuid().optional(),
  status: z.enum(['DEPLOYED', 'NOT_DEPLOYED', 'DEPLOYMENT_FAILED', 'ROLLED_BACK', 'PENDING']),
  environment: z.string().max(64).default('production'),
  deploymentRef: z.string().max(200).optional(),
  deployedAt: z.string().datetime().optional(),
});

export function createReflectionsRouter({
  prisma,
  auth,
  audit,
  aiClient,
  eventBus,
  temporalClient = null,
  projectSourcesService = null,
  knowledgeService = null,
  memoryService = null,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/reflections',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(req.query.loopId ? { improvementLoopId: String(req.query.loopId) } : {}),
        ...(req.query.goalId ? { improvementGoalId: String(req.query.goalId) } : {}),
        ...(req.query.overallOutcome ? { overallOutcome: String(req.query.overallOutcome) } : {}),
      };

      const [items, total] = await Promise.all([
        prisma.reflectionReport.findMany({
          where,
          include: {
            improvementGoal: true,
            improvementLoop: true,
            engineeringTask: { select: { id: true, title: true, branchName: true, resultingCommitSha: true, status: true } },
            solutionProposal: { select: { id: true, title: true, category: true } },
            findings: true,
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        }),
        prisma.reflectionReport.count({ where }),
      ]);

      res.json({ success: true, data: { items, total, limit, offset } });
    })
  );

  router.get(
    '/projects/:projectId/reflections/:reflectionId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const report = await prisma.reflectionReport.findFirst({
        where: { id: req.params.reflectionId, projectId: req.project.id, organizationId: req.orgId },
        include: {
          improvementGoal: true,
          improvementLoop: true,
          loopExecution: true,
          engineeringTask: {
            include: { codeChanges: true, testExecutions: true, approvalRequests: true, pullRequests: true },
          },
          solutionProposal: true,
          findings: true,
        },
      });
      if (!report) throw new NotFoundError('Reflection report not found');

      const compIds = Array.isArray(report.metricComparisonIds) ? report.metricComparisonIds : [];
      const comparisons = compIds.length
        ? await prisma.metricComparison.findMany({
            where: { id: { in: compIds }, projectId: req.project.id, organizationId: req.orgId },
            include: { metricDefinition: true, baseline: true },
          })
        : [];

      res.json({ success: true, data: { ...report, comparisons } });
    })
  );

  router.get(
    '/projects/:projectId/loops/:loopId/reflection',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const reports = await prisma.reflectionReport.findMany({
        where: { improvementLoopId: loop.id, projectId: req.project.id, organizationId: req.orgId },
        include: { findings: true, engineeringTask: true, solutionProposal: true },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      res.json({
        success: true,
        data: { latest: reports[0] || null, history: reports },
      });
    })
  );

  router.post(
    '/projects/:projectId/loops/:loopId/deployment',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = deploymentUpdateSchema.parse(req.body);
      const loop = await prisma.improvementLoop.findFirst({
        where: { id: req.params.loopId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!loop) throw new NotFoundError('Improvement loop not found');

      const payload = {
        status: body.status,
        environment: body.environment,
        deploymentRef: body.deploymentRef || null,
        deployedAt: body.deployedAt || new Date().toISOString(),
        executionId: body.executionId || null,
      };

      if (body.executionId) {
        await prisma.loopExecution.updateMany({
          where: { id: body.executionId, loopId: loop.id, projectId: req.project.id },
          data: {
            observedMetrics: { deploymentInfo: payload },
          },
        });
      }

      await prisma.loopEvent.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          loopId: loop.id,
          executionId: body.executionId || null,
          eventType: 'DEPLOYMENT_STATUS_UPDATED',
          actorType: 'USER',
          actorId: req.user.id,
          summary: `Deployment reported as ${body.status} (${body.environment})`,
          payload: { schemaVersion: EVENT_SCHEMA_VERSION, ...payload },
        },
      });

      if (temporalClient) {
        await temporalClient.signalDeploymentUpdated?.(loop.id, payload).catch(() => {});
      }

      res.status(200).json({ success: true, data: payload });
    })
  );

  router.post(
    '/projects/:projectId/reflections/generate',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = generateReflectionBodySchema.parse(req.body || {});

      // Duplicate reflection guard per LoopExecution unless explicitly regenerated
      if (body.executionId && !body.forceRegenerate) {
        const existing = await prisma.reflectionReport.findFirst({
          where: {
            loopExecutionId: body.executionId,
            projectId: req.project.id,
            organizationId: req.orgId,
          },
          include: { findings: true },
          orderBy: { createdAt: 'desc' },
        });
        if (existing) {
          return res.status(200).json({ success: true, data: { ...existing, alreadyGenerated: true } });
        }
      }

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.REFLECTION_STARTED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { loopId: body.loopId || null, executionId: body.executionId || null, taskId: body.taskId || null },
      });

      const [loop, execution, directTask] = await Promise.all([
        body.loopId
          ? prisma.improvementLoop.findFirst({
              where: { id: body.loopId, projectId: req.project.id, organizationId: req.orgId },
              include: { goal: true },
            })
          : Promise.resolve(null),
        body.executionId
          ? prisma.loopExecution.findFirst({
              where: { id: body.executionId, projectId: req.project.id, organizationId: req.orgId },
            })
          : Promise.resolve(null),
        body.taskId
          ? prisma.engineeringTask.findFirst({
              where: { id: body.taskId, projectId: req.project.id, organizationId: req.orgId },
              include: {
                solutionProposal: { include: { suggestion: true } },
                suggestion: true,
                codeChanges: true,
                testExecutions: true,
                approvalRequests: true,
                pullRequests: true,
              },
            })
          : Promise.resolve(null),
      ]);

      const resolvedTaskId = directTask?.id || execution?.taskId || null;
      const task =
        directTask ||
        (resolvedTaskId
          ? await prisma.engineeringTask.findFirst({
              where: { id: resolvedTaskId, projectId: req.project.id, organizationId: req.orgId },
              include: {
                solutionProposal: { include: { suggestion: true } },
                suggestion: true,
                codeChanges: true,
                testExecutions: true,
                approvalRequests: true,
                pullRequests: true,
              },
            })
          : null);

      const resolvedSolId = body.solutionId || task?.solutionProposalId || execution?.selectedSolutionId || null;
      const solution =
        task?.solutionProposal ||
        (resolvedSolId
          ? await prisma.solutionProposal.findFirst({
              where: { id: resolvedSolId, projectId: req.project.id, organizationId: req.orgId },
              include: { suggestion: true },
            })
          : null);

      const resolvedGoalId = body.goalId || loop?.goalId || solution?.suggestion?.goalId || null;
      const goal =
        loop?.goal ||
        (resolvedGoalId
          ? await prisma.improvementGoal.findFirst({
              where: { id: resolvedGoalId, projectId: req.project.id, organizationId: req.orgId },
            })
          : null);

      const deploymentInfo =
        body.deploymentInfo ||
        execution?.observedMetrics?.deploymentInfo ||
        null;

      const [definitions, baselines, allObservations, newFindings] = await Promise.all([
        prisma.metricDefinition.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
        }),
        prisma.metricBaseline.findMany({
          where: {
            projectId: req.project.id,
            organizationId: req.orgId,
            ...(body.executionId ? { executionId: body.executionId } : body.loopId ? { loopId: body.loopId } : {}),
          },
          orderBy: { capturedAt: 'desc' },
          take: 25,
        }),
        prisma.metricObservation.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          include: { metricDefinition: true },
          orderBy: { timestamp: 'asc' },
          take: 1000,
        }),
        prisma.engineeringFinding.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId, status: 'OPEN' },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
      ]);

      // Split observations around deployment time, baseline capture, or task update
      const splitPivotMs = deploymentInfo?.deployedAt
        ? new Date(deploymentInfo.deployedAt).getTime()
        : baselines[0]?.capturedAt
          ? new Date(baselines[0].capturedAt).getTime()
          : task?.updatedAt
            ? new Date(task.updatedAt).getTime()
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
        if (splitPivotMs && new Date(obs.timestamp).getTime() <= splitPivotMs) beforeObs.push(entry);
        else afterObs.push(entry);
      }

      const taskCreatedMs = task?.createdAt ? new Date(task.createdAt).getTime() : 0;
      const postChangeFindings = taskCreatedMs
        ? newFindings.filter((f) => new Date(f.createdAt).getTime() >= taskCreatedMs)
        : [];

      const sourceProfile = projectSourcesService
        ? await projectSourcesService
            .getProjectDataSourceProfile({ projectId: req.project.id, organizationId: req.orgId })
            .catch(() => null)
        : null;

      const engineeringContext = knowledgeService
        ? await knowledgeService
            .buildEngineeringContext({
              projectId: req.project.id,
              organizationId: req.orgId,
              queryText: goal?.name || goal?.title || task?.title || solution?.title || '',
              filePaths: (task?.codeChanges || []).map((c) => c.filePath).filter(Boolean),
              taskId: task?.id || null,
            })
            .catch(() => null)
        : null;

      const refRes = await aiClient.generateReflection({
        organization_id: req.orgId,
        project_id: req.project.id,
        improvement_goal: goal || null,
        improvement_loop: loop || null,
        loop_execution: execution || null,
        suggestion: task?.suggestion || solution?.suggestion || null,
        solution_proposal: solution || null,
        engineering_task: task || null,
        code_changes: task?.codeChanges || [],
        test_executions: task?.testExecutions || [],
        approval_requests: task?.approvalRequests || [],
        pull_requests: task?.pullRequests || [],
        deployment_info: deploymentInfo,
        baselines,
        before_observations: beforeObs,
        after_observations: afterObs,
        metric_definitions: definitions,
        new_findings: postChangeFindings,
        source_profile: sourceProfile,
        engineering_context: engineeringContext,
        allow_external_llm: req.organization?.allowExternalLlm ?? true,
      });

      // Persist comparisons generated during reflection
      const defByName = new Map(definitions.map((d) => [d.name, d]));
      const comparisonIds = [];
      for (const comp of refRes.comparisons || []) {
        let def = defByName.get(comp.metric_name);
        if (!def) {
          def = await prisma.metricDefinition.upsert({
            where: { projectId_name: { projectId: req.project.id, name: comp.metric_name } },
            update: {},
            create: {
              organizationId: req.orgId,
              projectId: req.project.id,
              name: comp.metric_name,
              displayName: comp.metric_name,
              category: comp.category,
              direction: comp.direction,
              unit: comp.unit,
            },
          });
          defByName.set(comp.metric_name, def);
        }
        const savedComp = await prisma.metricComparison.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            metricDefinitionId: def.id,
            baselineId: comp.baseline_id || null,
            improvementLoopId: loop?.id || null,
            loopExecutionId: execution?.id || null,
            beforeValue: comp.before_value ?? null,
            afterValue: comp.after_value ?? null,
            beforeSampleSize: comp.before_sample_size || 0,
            afterSampleSize: comp.after_sample_size || 0,
            absoluteChange: comp.absolute_change ?? null,
            percentageChange: comp.percentage_change ?? null,
            percentagePointChange: comp.percentage_point_change ?? null,
            direction: comp.direction,
            comparisonStatus: comp.comparison_status,
            confidence: comp.confidence || 0.0,
            statisticalNotes: comp.statistical_notes || {},
            measurementWindow: comp.measurement_window,
            environment: comp.environment,
            evidenceRefs: comp.evidence_refs || [],
          },
        });
        comparisonIds.push(savedComp.id);
      }

      const report = await prisma.reflectionReport.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          improvementGoalId: goal?.id || null,
          improvementLoopId: loop?.id || null,
          loopExecutionId: execution?.id || null,
          engineeringTaskId: task?.id || null,
          solutionProposalId: solution?.id || null,
          status: refRes.status,
          generationMode: refRes.generation_mode,
          implementationOutcome: refRes.implementation_outcome,
          technicalOutcome: refRes.technical_outcome,
          deploymentOutcome: refRes.deployment_outcome,
          productOutcome: refRes.product_outcome,
          overallOutcome: refRes.overall_outcome,
          confidence: refRes.confidence,
          summary: refRes.summary,
          evidence: refRes.evidence || {},
          metricComparisonIds: comparisonIds,
          identifiedRegressions: refRes.regressions || [],
          remainingRisks: refRes.remaining_risks || [],
          recommendations: refRes.recommendations || [],
          limitations: refRes.limitations || [],
        },
      });

      if (memoryService) {
        await memoryService
          .recordReflectionOutcome({
            organizationId: req.orgId,
            projectId: req.project.id,
            report,
            actorUserId: req.user.id,
          })
          .catch(() => {});
      }

      const createdFindings = [];
      for (const rf of refRes.findings || []) {
        const savedRf = await prisma.reflectionFinding.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            reflectionReportId: report.id,
            findingType: rf.finding_type,
            severity: rf.severity,
            title: rf.title,
            description: rf.description,
            metricName: rf.metric_name || null,
            beforeValue: rf.before_value ?? null,
            afterValue: rf.after_value ?? null,
            observedChange: rf.observed_change || null,
            expectedThreshold: rf.expected_threshold || null,
            evidenceSource: rf.evidence_source || null,
            evidenceRefs: rf.evidence_refs || [],
            confidence: rf.confidence || 0.0,
            recommendation: rf.recommendation || null,
          },
        });
        createdFindings.push(savedRf);
      }

      // Persist follow-up Phase D suggestions cleanly (deduplicated via projectId_dedupeKey)
      for (const fsugg of refRes.follow_up_suggestions || []) {
        await prisma.suggestion.upsert({
          where: {
            projectId_dedupeKey: {
              projectId: req.project.id,
              dedupeKey: fsugg.dedupe_key || `followup-${report.id}-${fsugg.source_type}`,
            },
          },
          update: {
            priorityScore: fsugg.priority_score,
            confidence: fsugg.confidence,
            supportingEvidence: fsugg.supporting_evidence,
            evidenceRefs: fsugg.evidence_refs || [],
          },
          create: {
            organizationId: req.orgId,
            projectId: req.project.id,
            goalId: goal?.id || null,
            loopId: loop?.id || null,
            executionId: execution?.id || null,
            sourceType: fsugg.source_type,
            dedupeKey: fsugg.dedupe_key || `followup-${report.id}-${fsugg.source_type}`,
            problemStatement: fsugg.problem_statement,
            supportingEvidence: fsugg.supporting_evidence,
            evidenceRefs: fsugg.evidence_refs || [],
            affectedComponents: fsugg.affected_components || [],
            severity: fsugg.severity,
            certaintyLevel: fsugg.certainty_level,
            confidence: fsugg.confidence,
            expectedImpact: fsugg.expected_impact,
            relevantMetric: fsugg.relevant_metric,
            priorityScore: fsugg.priority_score,
            recommendedAction: fsugg.recommended_action,
          },
        });
      }

      // If goal achieved, update ImprovementGoal timestamp and publish goal achieved event
      if (refRes.goal_achieved && goal) {
        await prisma.improvementGoal.update({
          where: { id: goal.id },
          data: { achievedAt: new Date(), achievedSummary: refRes.summary },
        });
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.IMPROVEMENT_GOAL_ACHIEVED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: { goalId: goal.id, reflectionReportId: report.id },
        });
      }

      if ((refRes.regressions || []).length > 0) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.METRIC_REGRESSION_DETECTED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: { reflectionReportId: report.id, count: refRes.regressions.length },
        });
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'REFLECTION_REPORT_GENERATED',
        resourceType: 'reflection_report',
        resourceId: report.id,
        metadata: { overallOutcome: report.overallOutcome, generationMode: report.generationMode },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.REFLECTION_COMPLETED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: {
          reflectionReportId: report.id,
          overallOutcome: report.overallOutcome,
          goalAchieved: refRes.goal_achieved,
        },
      });

      res.status(201).json({
        success: true,
        data: {
          ...report,
          findings: createdFindings,
          goalAchieved: refRes.goal_achieved,
          followUpSuggestionsCount: (refRes.follow_up_suggestions || []).length,
        },
      });
    })
  );

  // Regressions
  router.get(
    '/projects/:projectId/regressions',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        findingType: 'REGRESSION',
        ...(req.query.severity ? { severity: String(req.query.severity) } : {}),
      };
      const [items, total] = await Promise.all([
        prisma.reflectionFinding.findMany({
          where,
          include: { reflectionReport: { select: { id: true, overallOutcome: true, createdAt: true } } },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        }),
        prisma.reflectionFinding.count({ where }),
      ]);
      res.json({ success: true, data: { items, total, limit, offset } });
    })
  );

  router.get(
    '/projects/:projectId/regressions/:findingId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const finding = await prisma.reflectionFinding.findFirst({
        where: {
          id: req.params.findingId,
          projectId: req.project.id,
          organizationId: req.orgId,
          findingType: 'REGRESSION',
        },
        include: { reflectionReport: true },
      });
      if (!finding) throw new NotFoundError('Regression finding not found');
      res.json({ success: true, data: finding });
    })
  );

  return router;
}
