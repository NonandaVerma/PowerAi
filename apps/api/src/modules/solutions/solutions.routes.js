import { Router } from 'express';
import { z } from 'zod';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import {
  asyncHandler,
  BadRequestError,
  NotFoundError,
} from '../../middleware/errorHandler.js';

const exploreBodySchema = z.object({
  forceRegenerate: z.boolean().default(false),
  comparisonWeights: z.record(z.number().nonnegative()).optional(),
});

const rejectBodySchema = z.object({
  reason: z.string().min(2).max(500).optional(),
});

export function createSolutionsRouter({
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

  router.post(
    '/projects/:projectId/suggestions/:suggestionId/solutions/explore',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = exploreBodySchema.parse(req.body || {});
      const suggestion = await prisma.suggestion.findFirst({
        where: {
          id: req.params.suggestionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        include: { goal: true, loop: true },
      });
      if (!suggestion) {
        throw new NotFoundError('Suggestion not found');
      }
      if (suggestion.status !== 'ACCEPTED') {
        throw new BadRequestError(
          `Suggestion must be ACCEPTED before exploring solutions (current status: ${suggestion.status})`
        );
      }

      const existingProposals = await prisma.solutionProposal.findMany({
        where: {
          suggestionId: suggestion.id,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        orderBy: [{ version: 'desc' }, { comparisonScore: 'desc' }],
      });

      const activeExisting = existingProposals.filter((p) =>
        ['GENERATED', 'VALIDATING', 'READY_FOR_REVIEW', 'RECOMMENDED', 'PROPOSED'].includes(p.status)
      );
      if (activeExisting.length > 0 && !body.forceRegenerate) {
        return res.status(200).json({
          success: true,
          data: {
            alreadyExplored: true,
            version: activeExisting[0].version,
            proposals: activeExisting,
            recommended: activeExisting.find((p) => p.isRecommended) || activeExisting[0],
          },
        });
      }

      const nextVersion = existingProposals.length > 0
        ? Math.max(...existingProposals.map((p) => p.version || 1)) + 1
        : 1;

      if (activeExisting.length > 0 && body.forceRegenerate) {
        await prisma.solutionProposal.updateMany({
          where: {
            suggestionId: suggestion.id,
            projectId: req.project.id,
            status: { in: ['GENERATED', 'VALIDATING', 'READY_FOR_REVIEW', 'RECOMMENDED', 'PROPOSED'] },
          },
          data: { status: 'SUPERSEDED' },
        });
      }

      const [latestProfile, findings, baselines] = await Promise.all([
        prisma.applicationProfile.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { analyzedAt: 'desc' },
        }),
        prisma.engineeringFinding.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
          take: 30,
        }),
        prisma.metricBaseline.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { capturedAt: 'desc' },
          take: 15,
        }),
      ]);

      let knowledgeGraph = null;
      if (latestProfile) {
        const [nodes, edges] = await Promise.all([
          prisma.architectureComponent.findMany({
            where: { profileId: latestProfile.id, organizationId: req.orgId },
          }),
          prisma.architectureRelationship.findMany({
            where: { profileId: latestProfile.id, organizationId: req.orgId },
          }),
        ]);
        knowledgeGraph = { nodes, edges };
      }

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
              queryText: suggestion.problemStatement,
              filePaths: Array.isArray(suggestion.affectedComponents) ? suggestion.affectedComponents : [],
            })
            .catch(() => null)
        : null;

      const explored = await aiClient.exploreSolutions({
        organization_id: req.orgId,
        project_id: req.project.id,
        suggestion,
        goal: suggestion.goal || null,
        loop: suggestion.loop || null,
        application_profile: latestProfile || null,
        knowledge_graph: knowledgeGraph,
        engineering_findings: findings,
        previous_solutions: existingProposals,
        telemetry_baselines: baselines,
        source_profile: sourceProfile,
        engineering_context: engineeringContext,
        comparison_weights: body.comparisonWeights,
        allow_external_llm: req.organization?.allowExternalLlm ?? true,
      });

      const persisted = [];
      for (const prop of explored.proposals || []) {
        const isRec = prop.solution_id === explored.recommended_solution_id;
        const created = await prisma.solutionProposal.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            suggestionId: suggestion.id,
            loopId: suggestion.loopId || null,
            executionId: suggestion.executionId || null,
            version: nextVersion,
            category: prop.category,
            title: prop.title,
            proposedImplementation: prop.approach,
            expectedOutcome: prop.expected_outcome,
            technicalApproach: prop.technical_explanation,
            rootCauseAddressed: prop.root_cause_addressed || '',
            affectedComponents: prop.affected_components || [],
            affectedFiles: prop.affected_files || [],
            implementationSteps: prop.implementation_steps || [],
            implementationScope: prop.approach,
            estimatedEffort: prop.estimated_effort,
            complexity: prop.technical_complexity,
            implementationRisk: prop.implementation_risk,
            regressionRisk: prop.regression_risk,
            maintainabilityImpact: prop.maintainability_impact,
            scalabilityImpact: prop.scalability_impact,
            securityImpact: prop.security_impact,
            risks: {
              implementationRisk: prop.implementation_risk,
              regressionRisk: prop.regression_risk,
              disadvantages: prop.disadvantages || [],
              tradeOffs: prop.trade_offs || '',
            },
            dependencies: prop.dependencies || [],
            prerequisites: prop.prerequisites || [],
            assumptions: prop.assumptions || [],
            limitations: prop.limitations || [],
            supportingEvidenceRefs: prop.supporting_evidence_refs || [],
            testingStrategy: prop.testing_strategy || '',
            expectedMetricDelta: prop.expected_metric_delta || {},
            confidenceScore: prop.confidence_score,
            validationStatus: prop.validation_status,
            validationNotes: prop.validation_notes || [],
            comparisonScore: prop.comparison_score,
            comparisonMetadata: {
              advantages: prop.advantages || [],
              disadvantages: prop.disadvantages || [],
              tradeOffs: prop.trade_offs || '',
              weightsUsed: explored.weights_used || {},
              uncertaintyNotes: explored.uncertainty_notes || [],
              evidenceBreakdown: prop.evidence_breakdown || {},
            },
            isRecommended: isRec,
            recommendationRationale: isRec ? explored.recommendation_rationale : null,
            singleSolutionReason: explored.single_solution_reason || null,
            status: isRec ? 'RECOMMENDED' : 'READY_FOR_REVIEW',
          },
        });
        persisted.push(created);
      }

      if (suggestion.loopId) {
        await prisma.loopEvent.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            loopId: suggestion.loopId,
            executionId: suggestion.executionId || null,
            eventType: 'SOLUTIONS_EXPLORED',
            actorType: 'AGENT',
            actorId: req.user.id,
            summary: `Explored ${persisted.length} solution proposal(s) (v${nextVersion}) for suggestion`,
            payload: {
              schemaVersion: EVENT_SCHEMA_VERSION,
              suggestionId: suggestion.id,
              version: nextVersion,
              recommendedId: persisted.find((p) => p.isRecommended)?.id || null,
            },
          },
        });
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'SOLUTIONS_EXPLORED',
        resourceType: 'solution_proposal',
        resourceId: suggestion.id,
        metadata: { version: nextVersion, count: persisted.length },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.SOLUTIONS_EXPLORED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { suggestionId: suggestion.id, version: nextVersion, count: persisted.length },
      });

      res.status(201).json({
        success: true,
        data: {
          alreadyExplored: false,
          version: nextVersion,
          contextSummary: explored.context_summary,
          proposals: persisted,
          comparisonMatrix: explored.comparison_matrix,
          recommended: persisted.find((p) => p.isRecommended) || persisted[0] || null,
          recommendationRationale: explored.recommendation_rationale,
          uncertaintyNotes: explored.uncertainty_notes,
          singleSolutionReason: explored.single_solution_reason,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/suggestions/:suggestionId/solutions',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const suggestion = await prisma.suggestion.findFirst({
        where: { id: req.params.suggestionId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!suggestion) throw new NotFoundError('Suggestion not found');

      const includeHistory = req.query.includeHistory === 'true';
      const all = await prisma.solutionProposal.findMany({
        where: {
          suggestionId: suggestion.id,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        orderBy: [{ version: 'desc' }, { comparisonScore: 'desc' }],
      });

      if (includeHistory || all.length === 0) {
        return res.json({ success: true, data: all });
      }
      const latestVersion = Math.max(...all.map((p) => p.version || 1));
      res.json({
        success: true,
        data: all.filter((p) => (p.version || 1) === latestVersion),
      });
    })
  );

  router.get(
    '/projects/:projectId/suggestions/:suggestionId/solutions/compare',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const all = await prisma.solutionProposal.findMany({
        where: {
          suggestionId: req.params.suggestionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        orderBy: [{ version: 'desc' }, { comparisonScore: 'desc' }],
      });
      if (!all.length) {
        throw new NotFoundError('No solution proposals found for this suggestion');
      }
      const latestVersion = Math.max(...all.map((p) => p.version || 1));
      const latest = all.filter((p) => (p.version || 1) === latestVersion);
      const recommended = latest.find((p) => p.isRecommended) || latest[0];

      res.json({
        success: true,
        data: {
          suggestionId: req.params.suggestionId,
          version: latestVersion,
          matrix: latest.map((p) => ({
            id: p.id,
            title: p.title,
            category: p.category,
            validationStatus: p.validationStatus,
            estimatedEffort: p.estimatedEffort,
            complexity: p.complexity,
            implementationRisk: p.implementationRisk,
            regressionRisk: p.regressionRisk,
            maintainabilityImpact: p.maintainabilityImpact,
            scalabilityImpact: p.scalabilityImpact,
            securityImpact: p.securityImpact,
            dependenciesCount: Array.isArray(p.dependencies) ? p.dependencies.length : 0,
            confidenceScore: p.confidenceScore,
            comparisonScore: p.comparisonScore,
            isRecommended: p.isRecommended,
            status: p.status,
            advantages: p.comparisonMetadata?.advantages || [],
            disadvantages: p.comparisonMetadata?.disadvantages || [],
            tradeOffs: p.comparisonMetadata?.tradeOffs || '',
          })),
          recommendedId: recommended?.id || null,
          recommendationRationale: recommended?.recommendationRationale || '',
          uncertaintyNotes: recommended?.comparisonMetadata?.uncertaintyNotes || [],
          singleSolutionReason: recommended?.singleSolutionReason || null,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/suggestions/:suggestionId/solutions/recommended',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const all = await prisma.solutionProposal.findMany({
        where: {
          suggestionId: req.params.suggestionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        orderBy: [{ version: 'desc' }, { comparisonScore: 'desc' }],
      });
      const rec = all.find((p) => p.isRecommended) || all[0];
      if (!rec) throw new NotFoundError('No recommended solution proposal found');
      res.json({ success: true, data: rec });
    })
  );

  router.get(
    '/projects/:projectId/solutions/history',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const history = await prisma.solutionProposal.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        include: { suggestion: { select: { id: true, problemStatement: true, sourceType: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({ success: true, data: history });
    })
  );

  router.get(
    '/projects/:projectId/solutions/:solutionId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const solution = await prisma.solutionProposal.findFirst({
        where: { id: req.params.solutionId, projectId: req.project.id, organizationId: req.orgId },
        include: { suggestion: true },
      });
      if (!solution) throw new NotFoundError('Solution proposal not found');
      res.json({ success: true, data: solution });
    })
  );

  router.post(
    '/projects/:projectId/solutions/:solutionId/select',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const solution = await prisma.solutionProposal.findFirst({
        where: { id: req.params.solutionId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!solution) throw new NotFoundError('Solution proposal not found');
      if (solution.status === 'REJECTED') {
        throw new BadRequestError('Cannot select a rejected solution proposal');
      }

      // Supersede sibling proposals in the same version (without touching historical versions)
      await prisma.solutionProposal.updateMany({
        where: {
          suggestionId: solution.suggestionId,
          projectId: req.project.id,
          version: solution.version,
          id: { not: solution.id },
          status: { in: ['GENERATED', 'VALIDATING', 'READY_FOR_REVIEW', 'RECOMMENDED', 'PROPOSED', 'SELECTED'] },
        },
        data: { status: 'SUPERSEDED' },
      });

      const selected = await prisma.solutionProposal.update({
        where: { id: solution.id },
        data: {
          status: 'SELECTED',
          selectedById: req.user.id,
          selectedAt: new Date(),
        },
      });

      if (solution.executionId && prisma.loopExecution) {
        await prisma.loopExecution.updateMany({
          where: { id: solution.executionId, projectId: req.project.id },
          data: { selectedSolutionId: solution.id },
        });
      }

      if (solution.loopId) {
        await prisma.loopEvent.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            loopId: solution.loopId,
            executionId: solution.executionId || null,
            eventType: 'SOLUTION_SELECTED',
            actorType: 'USER',
            actorId: req.user.id,
            summary: `Selected solution "${selected.title}" (no autonomous code execution triggered)`,
            payload: {
              schemaVersion: EVENT_SCHEMA_VERSION,
              suggestionId: solution.suggestionId,
              solutionId: selected.id,
            },
          },
        });
        if (temporalClient) {
          await temporalClient
            .signalSolutionDecision?.(solution.loopId, true, {
              solutionId: selected.id,
              suggestionId: solution.suggestionId,
              decidedById: req.user.id,
            })
            .catch(() => {});
        }
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'SOLUTION_SELECTED',
        resourceType: 'solution_proposal',
        resourceId: selected.id,
        metadata: { suggestionId: solution.suggestionId, version: selected.version },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.SOLUTION_SELECTED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { suggestionId: solution.suggestionId, solutionId: selected.id },
      });

      if (memoryService) {
        await memoryService
          .recordSolutionDecision({
            organizationId: req.orgId,
            projectId: req.project.id,
            solution: selected,
            decision: 'SELECTED',
            actorUserId: req.user.id,
          })
          .catch(() => {});
      }

      res.json({ success: true, data: selected });
    })
  );

  router.post(
    '/projects/:projectId/solutions/:solutionId/reject',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = rejectBodySchema.parse(req.body || {});
      const solution = await prisma.solutionProposal.findFirst({
        where: { id: req.params.solutionId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!solution) throw new NotFoundError('Solution proposal not found');

      const rejected = await prisma.solutionProposal.update({
        where: { id: solution.id },
        data: {
          status: 'REJECTED',
          rejectedReason: body.reason || 'Rejected during engineering review',
        },
      });

      if (solution.loopId) {
        await prisma.loopEvent.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            loopId: solution.loopId,
            executionId: solution.executionId || null,
            eventType: 'SOLUTION_REJECTED',
            actorType: 'USER',
            actorId: req.user.id,
            summary: `Rejected solution "${rejected.title}"`,
            payload: {
              schemaVersion: EVENT_SCHEMA_VERSION,
              solutionId: rejected.id,
              reason: rejected.rejectedReason,
            },
          },
        });
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'SOLUTION_REJECTED',
        resourceType: 'solution_proposal',
        resourceId: rejected.id,
        metadata: { reason: rejected.rejectedReason },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.SOLUTION_REJECTED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { suggestionId: solution.suggestionId, solutionId: rejected.id },
      });

      if (memoryService) {
        await memoryService
          .recordSolutionDecision({
            organizationId: req.orgId,
            projectId: req.project.id,
            solution: rejected,
            decision: 'REJECTED',
            reason: rejected.rejectedReason,
            actorUserId: req.user.id,
          })
          .catch(() => {});
      }

      res.json({ success: true, data: rejected });
    })
  );

  return router;
}
