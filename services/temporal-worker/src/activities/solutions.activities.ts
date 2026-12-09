import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { temporalConfig } from '../config/temporal.config';
import { getProjectEngineeringContext, getWorkerPrisma, publishWorkerEvent } from '../services/db';

export async function exploreSolutionsActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
  executionId: string | null;
  suggestionId: string;
}): Promise<{
  proposalsCount: number;
  recommendedSolutionId: string | null;
  alreadyExplored: boolean;
}> {
  const prisma = getWorkerPrisma();

  const existing = await prisma.solutionProposal.findMany({
    where: {
      suggestionId: input.suggestionId,
      projectId: input.projectId,
      organizationId: input.organizationId,
      status: { in: ['GENERATED', 'VALIDATING', 'READY_FOR_REVIEW', 'RECOMMENDED', 'PROPOSED', 'SELECTED'] },
    },
  });

  if (existing.length > 0) {
    const rec = existing.find((p) => p.isRecommended) || existing[0];
    return {
      proposalsCount: existing.length,
      recommendedSolutionId: rec?.id || null,
      alreadyExplored: true,
    };
  }

  const [suggestion, goal, loop, latestProfile, findings, baselines, project] = await Promise.all([
    prisma.suggestion.findFirst({
      where: { id: input.suggestionId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.improvementGoal.findFirst({
      where: { id: input.goalId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.improvementLoop.findFirst({
      where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.applicationProfile.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { analyzedAt: 'desc' },
    }),
    prisma.engineeringFinding.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    prisma.metricBaseline.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { capturedAt: 'desc' },
      take: 10,
    }),
    prisma.project.findFirst({
      where: { id: input.projectId, organizationId: input.organizationId },
      include: { organization: true },
    }),
  ]);

  if (!suggestion || !project) {
    return { proposalsCount: 0, recommendedSolutionId: null, alreadyExplored: false };
  }

  let knowledgeGraph = null;
  if (latestProfile) {
    const [nodes, edges] = await Promise.all([
      prisma.architectureComponent.findMany({
        where: { profileId: latestProfile.id, organizationId: input.organizationId },
      }),
      prisma.architectureRelationship.findMany({
        where: { profileId: latestProfile.id, organizationId: input.organizationId },
      }),
    ]);
    knowledgeGraph = { nodes, edges };
  }

  // Record sub-stage lifecycle events inside SOLUTION_PENDING
  for (const [evType, summary] of [
    ['SOLUTION_GENERATION', 'Generating candidate solution approaches from repository & telemetry context'],
    ['SOLUTION_VALIDATION', 'Validating candidate solutions against workspace files and architecture'],
    ['SOLUTION_COMPARISON', 'Comparing trade-offs across effort, risk, complexity, and goal alignment'],
  ]) {
    await prisma.loopEvent.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopId: input.loopId,
        executionId: input.executionId,
        eventType: evType,
        actorType: 'TEMPORAL',
        summary,
        payload: { schemaVersion: EVENT_SCHEMA_VERSION, suggestionId: suggestion.id },
      },
    });
  }

  const engineeringContext = await getProjectEngineeringContext(prisma, input.organizationId, input.projectId, {
    stage: 'solutions',
    query: suggestion.problemStatement,
    affectedFiles: Array.isArray(suggestion.affectedComponents) ? (suggestion.affectedComponents as string[]) : [],
  }).catch(() => null);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);

  try {
    const response = await fetch(`${temporalConfig.AI_ENGINE_URL}/internal/v1/solutions/explore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${temporalConfig.INTERNAL_SERVICE_TOKEN}`,
      },
      body: JSON.stringify({
        organization_id: input.organizationId,
        project_id: input.projectId,
        suggestion,
        goal: goal || null,
        loop: loop || null,
        application_profile: latestProfile || null,
        knowledge_graph: knowledgeGraph,
        engineering_findings: findings,
        previous_solutions: [],
        telemetry_baselines: baselines,
        engineering_context: engineeringContext,
        allow_external_llm: project.organization.allowExternalLlm,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Solutions Engine returned HTTP ${response.status}`);
    }

    const explored = (await response.json()) as {
      proposals?: Array<Record<string, any>>;
      recommended_solution_id?: string | null;
      recommendation_rationale?: string;
      single_solution_reason?: string | null;
      weights_used?: Record<string, number>;
      uncertainty_notes?: string[];
    };

    const persisted: Array<{ id: string; isRecommended: boolean }> = [];
    for (const prop of explored.proposals || []) {
      const isRec = prop.solution_id === explored.recommended_solution_id;
      const rec = await prisma.solutionProposal.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          suggestionId: suggestion.id,
          loopId: input.loopId,
          executionId: input.executionId,
          version: 1,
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
          },
          isRecommended: isRec,
          recommendationRationale: isRec ? explored.recommendation_rationale || null : null,
          singleSolutionReason: explored.single_solution_reason || null,
          status: isRec ? 'RECOMMENDED' : 'READY_FOR_REVIEW',
        },
      });
      persisted.push({ id: rec.id, isRecommended: isRec });
    }

    const recommended = persisted.find((p) => p.isRecommended) || persisted[0] || null;
    await prisma.loopEvent.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopId: input.loopId,
        executionId: input.executionId,
        eventType: 'AWAITING_USER_SELECTION',
        actorType: 'TEMPORAL',
        summary: `Explored ${persisted.length} solution proposal(s); awaiting user selection`,
        payload: {
          schemaVersion: EVENT_SCHEMA_VERSION,
          suggestionId: suggestion.id,
          recommendedSolutionId: recommended?.id || null,
        },
      },
    });

    await publishWorkerEvent({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: REALTIME_EVENTS.SOLUTIONS_EXPLORED,
      organizationId: input.organizationId,
      projectId: input.projectId,
      payload: {
        loopId: input.loopId,
        suggestionId: suggestion.id,
        count: persisted.length,
        recommendedSolutionId: recommended?.id || null,
      },
    });

    return {
      proposalsCount: persisted.length,
      recommendedSolutionId: recommended?.id || null,
      alreadyExplored: false,
    };
  } finally {
    clearTimeout(timer);
  }
}
