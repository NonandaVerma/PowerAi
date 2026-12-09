import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { temporalConfig } from '../config/temporal.config';
import {
  getProjectEngineeringContext,
  getProjectSourceSnapshot,
  getWorkerPrisma,
  publishWorkerEvent,
} from '../services/db';

export async function generateSuggestionsActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
  executionId: string | null;
  triggerContext: Record<string, unknown>;
}): Promise<{
  suggestionsCount: number;
  topSuggestionId: string | null;
  topPriorityScore: number | null;
}> {
  const prisma = getWorkerPrisma();

  const [
    project,
    goal,
    activeGoals,
    activeLoops,
    loopEvents,
    latestProfile,
    recentMetrics,
    securityFindings,
    testExecutions,
    engineeringFindings,
  ] = await Promise.all([
    prisma.project.findFirst({
      where: { id: input.projectId, organizationId: input.organizationId },
      include: { organization: true },
    }),
    prisma.improvementGoal.findFirst({
      where: { id: input.goalId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.improvementGoal.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId, isActive: true },
    }),
    prisma.improvementLoop.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.loopEvent.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    prisma.applicationProfile.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { analyzedAt: 'desc' },
    }),
    prisma.performanceMetric.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { windowStart: 'desc' },
      take: 30,
    }),
    prisma.securityFinding.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
    prisma.testExecution.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { executedAt: 'desc' },
      take: 15,
    }),
    prisma.engineeringFinding.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
  ]);

  if (!project) {
    return { suggestionsCount: 0, topSuggestionId: null, topPriorityScore: null };
  }

  const [sourceProfile, engineeringContext] = await Promise.all([
    getProjectSourceSnapshot(prisma, input.organizationId, input.projectId).catch(() => null),
    getProjectEngineeringContext(prisma, input.organizationId, input.projectId, {
      stage: 'suggestions',
      query: goal?.name || '',
    }).catch(() => null),
  ]);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(`${temporalConfig.AI_ENGINE_URL}/internal/v1/suggestions/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${temporalConfig.INTERNAL_SERVICE_TOKEN}`,
      },
      body: JSON.stringify({
        organization_id: input.organizationId,
        project_id: input.projectId,
        goal_id: input.goalId,
        loop_id: input.loopId,
        execution_id: input.executionId,
        goal: goal || null,
        active_goals: activeGoals,
        active_loops: activeLoops,
        loop_events: loopEvents,
        application_profile: latestProfile || null,
        recent_metrics: recentMetrics,
        security_findings: securityFindings,
        test_executions: testExecutions,
        engineering_findings: engineeringFindings,
        source_profile: sourceProfile,
        engineering_context: engineeringContext,
        allow_external_llm: project.organization.allowExternalLlm,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Suggestions Engine returned HTTP ${response.status}`);
    }

    const aiRes = (await response.json()) as { suggestions?: Array<Record<string, any>> };
    const created: Array<{ id: string; priorityScore: number }> = [];

    for (const cand of aiRes.suggestions || []) {
      const existing = await prisma.suggestion.findUnique({
        where: {
          projectId_dedupeKey: {
            projectId: input.projectId,
            dedupeKey: cand.dedupe_key,
          },
        },
      });
      const isReappeared = cand.reappeared === true || cand.novelty_status === 'REAPPEARED';
      if (existing && existing.status === 'DISMISSED' && cand.severity !== 'CRITICAL' && !isReappeared) {
        continue;
      }

      const enrichedSupportingEvidence = {
        ...(cand.supporting_evidence || {}),
        ...(cand.novelty_status ? { noveltyStatus: cand.novelty_status } : {}),
        ...(cand.recurrence_count ? { recurrenceCount: cand.recurrence_count } : {}),
      };

      const rec = await prisma.suggestion.upsert({
        where: {
          projectId_dedupeKey: {
            projectId: input.projectId,
            dedupeKey: cand.dedupe_key,
          },
        },
        update: {
          goalId: cand.goal_id || input.goalId,
          loopId: cand.loop_id || input.loopId,
          executionId: input.executionId,
          supportingEvidence: enrichedSupportingEvidence,
          evidenceRefs: cand.evidence_refs || [],
          affectedComponents: cand.affected_components,
          severity: cand.severity,
          certaintyLevel: cand.certainty_level || 'PROBABLE',
          confidence: cand.confidence,
          expectedImpact: cand.expected_impact,
          priorityScore: cand.priority_score,
          recommendedAction: cand.recommended_action,
        },
        create: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          goalId: cand.goal_id || input.goalId,
          loopId: cand.loop_id || input.loopId,
          executionId: input.executionId,
          sourceType: cand.source_type,
          dedupeKey: cand.dedupe_key,
          problemStatement: cand.problem_statement,
          supportingEvidence: enrichedSupportingEvidence,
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
      created.push({ id: rec.id, priorityScore: rec.priorityScore });
    }

    if (created.length > 0) {
      await prisma.loopEvent.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          loopId: input.loopId,
          executionId: input.executionId,
          eventType: 'SUGGESTIONS_GENERATED',
          actorType: 'AGENT',
          summary: `Generated ${created.length} prioritized suggestions (top score ${created[0].priorityScore})`,
          payload: {
            schemaVersion: EVENT_SCHEMA_VERSION,
            count: created.length,
            topSuggestionId: created[0].id,
          },
        },
      });

      await publishWorkerEvent({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.SUGGESTION_CREATED,
        organizationId: input.organizationId,
        projectId: input.projectId,
        payload: {
          loopId: input.loopId,
          count: created.length,
          topSuggestionId: created[0].id,
        },
      });
    }

    return {
      suggestionsCount: created.length,
      topSuggestionId: created[0]?.id ?? null,
      topPriorityScore: created[0]?.priorityScore ?? null,
    };
  } finally {
    clearTimeout(timer);
  }
}
