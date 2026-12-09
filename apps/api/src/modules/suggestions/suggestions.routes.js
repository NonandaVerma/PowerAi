import { Router } from 'express';
import { z } from 'zod';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const generateBodySchema = z.object({
  goalId: z.string().uuid().optional(),
  loopId: z.string().uuid().optional(),
  executionId: z.string().uuid().optional(),
  errorEvents: z.array(z.record(z.any())).default([]),
  productSignals: z.array(z.record(z.any())).default([]),
  feedbackItems: z.array(z.record(z.any())).default([]),
});

const updateStatusSchema = z.object({
  status: z.enum(['OPEN', 'ACCEPTED', 'DISMISSED', 'IMPLEMENTED']),
});

export function createSuggestionsRouter({
  prisma,
  auth,
  audit,
  aiClient,
  eventBus,
  projectSourcesService = null,
  knowledgeService = null,
  memoryService = null,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/suggestions',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const { status, sourceType, severity, certaintyLevel, goalId, loopId } = req.query;
      const suggestions = await prisma.suggestion.findMany({
        where: {
          organizationId: req.orgId,
          projectId: req.project.id,
          ...(status ? { status: String(status) } : {}),
          ...(sourceType ? { sourceType: String(sourceType) } : {}),
          ...(severity ? { severity: String(severity) } : {}),
          ...(certaintyLevel ? { certaintyLevel: String(certaintyLevel) } : {}),
          ...(goalId ? { goalId: String(goalId) } : {}),
          ...(loopId ? { loopId: String(loopId) } : {}),
        },
        include: { solutions: true, goal: true },
        orderBy: [{ priorityScore: 'desc' }, { createdAt: 'desc' }],
      });
      res.json({ success: true, data: suggestions });
    })
  );

  router.get(
    '/projects/:projectId/suggestions/:suggestionId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const suggestion = await prisma.suggestion.findFirst({
        where: {
          id: req.params.suggestionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        include: { goal: true, loop: true, execution: true, solutions: true },
      });
      if (!suggestion) {
        throw new NotFoundError('Suggestion not found');
      }
      res.json({ success: true, data: suggestion });
    })
  );

  router.post(
    '/projects/:projectId/suggestions/generate',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = generateBodySchema.parse(req.body || {});

      const [
        latestProfile,
        recentMetrics,
        securityFindings,
        testExecutions,
        engineeringFindings,
        activeGoals,
        activeLoops,
        loopEvents,
        loop,
      ] = await Promise.all([
        prisma.applicationProfile.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { analyzedAt: 'desc' },
        }),
        prisma.performanceMetric.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { windowStart: 'desc' },
          take: 50,
        }),
        prisma.securityFinding.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        prisma.testExecution.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { executedAt: 'desc' },
          take: 20,
        }),
        prisma.engineeringFinding.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        prisma.improvementGoal.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId, isActive: true },
        }),
        prisma.improvementLoop.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
        }),
        prisma.loopEvent.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
          take: 30,
        }),
        body.loopId
          ? prisma.improvementLoop.findFirst({
              where: { id: body.loopId, projectId: req.project.id, organizationId: req.orgId },
              include: { goal: true },
            })
          : Promise.resolve(null),
      ]);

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
              queryText: loop?.goal?.name || loop?.goal?.title || activeGoals?.[0]?.name || activeGoals?.[0]?.title || '',
            })
            .catch(() => null)
        : null;

      const aiRes = await aiClient.generateSuggestions({
        organization_id: req.orgId,
        project_id: req.project.id,
        goal_id: body.goalId || loop?.goalId || null,
        loop_id: body.loopId || null,
        execution_id: body.executionId || null,
        goal: loop?.goal || null,
        active_goals: activeGoals,
        active_loops: activeLoops,
        loop_events: loopEvents,
        application_profile: latestProfile || null,
        recent_metrics: recentMetrics,
        error_events: body.errorEvents,
        security_findings: securityFindings,
        test_executions: testExecutions,
        engineering_findings: engineeringFindings,
        product_signals: body.productSignals,
        feedback_items: body.feedbackItems,
        source_profile: sourceProfile,
        engineering_context: engineeringContext,
        allow_external_llm: req.organization?.allowExternalLlm ?? true,
      });

      const persisted = [];
      let skippedDismissed = 0;

      for (const cand of aiRes.suggestions || []) {
        const existing = await prisma.suggestion.findUnique({
          where: {
            projectId_dedupeKey: {
              projectId: req.project.id,
              dedupeKey: cand.dedupe_key,
            },
          },
        });

        const isReappeared = cand.reappeared === true || cand.novelty_status === 'REAPPEARED';
        if (existing && existing.status === 'DISMISSED' && cand.severity !== 'CRITICAL' && !isReappeared) {
          skippedDismissed += 1;
          continue;
        }

        const resolvedGoalId = cand.goal_id || body.goalId || loop?.goalId || existing?.goalId || null;
        const resolvedLoopId = cand.loop_id || body.loopId || existing?.loopId || null;

        const enrichedEvidence = {
          ...(cand.supporting_evidence || {}),
          ...(cand.source_provenance ? { sourceProvenance: cand.source_provenance } : {}),
          ...(cand.novelty_status ? { noveltyStatus: cand.novelty_status } : {}),
          ...(cand.recurrence_count ? { recurrenceCount: cand.recurrence_count } : {}),
          ...(cand.memory_refs ? { memoryRefs: cand.memory_refs } : {}),
          ...(cand.missing_evidence_to_confirm?.length
            ? { missingEvidenceToConfirm: cand.missing_evidence_to_confirm }
            : {}),
        };

        const record = await prisma.suggestion.upsert({
          where: {
            projectId_dedupeKey: {
              projectId: req.project.id,
              dedupeKey: cand.dedupe_key,
            },
          },
          update: {
            goalId: resolvedGoalId,
            loopId: resolvedLoopId,
            executionId: body.executionId || existing?.executionId || null,
            supportingEvidence: enrichedEvidence,
            evidenceRefs: cand.evidence_refs || [],
            affectedComponents: cand.affected_components,
            severity: cand.severity,
            certaintyLevel: cand.certainty_level || 'PROBABLE',
            confidence: cand.confidence,
            expectedImpact: cand.expected_impact,
            priorityScore: cand.priority_score,
            recommendedAction: cand.recommended_action,
            ...(existing?.status === 'DISMISSED' && (cand.severity === 'CRITICAL' || isReappeared)
              ? { status: 'OPEN' }
              : {}),
          },
          create: {
            organizationId: req.orgId,
            projectId: req.project.id,
            goalId: resolvedGoalId,
            loopId: resolvedLoopId,
            executionId: body.executionId || null,
            sourceType: cand.source_type,
            dedupeKey: cand.dedupe_key,
            problemStatement: cand.problem_statement,
            supportingEvidence: enrichedEvidence,
            evidenceRefs: cand.evidence_refs || [],
            affectedComponents: cand.affected_components,
            severity: cand.severity,
            certaintyLevel: cand.certainty_level || 'PROBABLE',
            confidence: cand.confidence,
            expectedImpact: cand.expected_impact,
            relevantMetric: cand.relevant_metric,
            priorityScore: cand.priority_score,
            recommendedAction: cand.recommended_action,
          },
        });

        persisted.push(record);
      }

      if (persisted.length > 0) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.SUGGESTION_CREATED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: {
            count: persisted.length,
            topSuggestionId: persisted[0].id,
            topPriorityScore: persisted[0].priorityScore,
          },
        });
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'SUGGESTIONS_GENERATED',
        resourceType: 'suggestion',
        metadata: {
          generated: persisted.length,
          suppressedNoise: aiRes.suppressed_noise_count || 0,
          deduplicated: (aiRes.deduplicated_count || 0) + skippedDismissed,
          evidenceSourcesInspected: aiRes.evidence_sources_inspected || 0,
        },
      });

      res.status(201).json({
        success: true,
        data: {
          suggestions: persisted,
          suppressedNoiseCount: aiRes.suppressed_noise_count || 0,
          deduplicatedCount: (aiRes.deduplicated_count || 0) + skippedDismissed,
          evidenceSourcesInspected: aiRes.evidence_sources_inspected || 0,
        },
      });
    })
  );

  router.patch(
    '/projects/:projectId/suggestions/:suggestionId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const { status } = updateStatusSchema.parse(req.body);
      const existing = await prisma.suggestion.findFirst({
        where: {
          id: req.params.suggestionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
      });
      if (!existing) {
        throw new NotFoundError('Suggestion not found');
      }
      const updated = await prisma.suggestion.update({
        where: { id: existing.id },
        data: { status },
      });

      if (memoryService && ['ACCEPTED', 'DISMISSED', 'IMPLEMENTED'].includes(status)) {
        await memoryService
          .recordSuggestionDecision({
            organizationId: req.orgId,
            projectId: req.project.id,
            suggestion: updated,
            actorUserId: req.user.id,
          })
          .catch(() => {});
      }

      if (existing.loopId) {
        await prisma.loopEvent.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            loopId: existing.loopId,
            executionId: existing.executionId || null,
            eventType: `SUGGESTION_${status}`,
            actorType: 'USER',
            actorId: req.user.id,
            summary: `Suggestion "${existing.problemStatement.slice(0, 80)}" marked ${status}`,
            payload: { schemaVersion: EVENT_SCHEMA_VERSION, suggestionId: existing.id },
          },
        });
      }

      res.json({ success: true, data: updated });
    })
  );

  return router;
}
