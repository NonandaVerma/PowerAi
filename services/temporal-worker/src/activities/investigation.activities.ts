import { ApplicationFailure } from '@temporalio/activity';
import { temporalConfig } from '../config/temporal.config';
import { getWorkerPrisma } from '../services/db';

export async function runLangGraphInvestigationActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
  executionId: string | null;
  triggerContext: Record<string, unknown>;
}): Promise<{
  sessionId: string;
  findingsCount: number;
  summary: string;
  actionable: boolean;
}> {
  const prisma = getWorkerPrisma();

  const [project, goal, repo, latestProfile, openFindings, recentMetrics, ownerMember] = await Promise.all([
    prisma.project.findFirst({
      where: { id: input.projectId, organizationId: input.organizationId },
      include: { organization: true },
    }),
    prisma.improvementGoal.findFirst({
      where: { id: input.goalId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.repository.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.applicationProfile.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { analyzedAt: 'desc' },
    }),
    prisma.engineeringFinding.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId, status: 'OPEN' },
      take: 25,
    }),
    prisma.performanceMetric.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { windowStart: 'desc' },
      take: 20,
    }),
    prisma.organizationMember.findFirst({
      where: { organizationId: input.organizationId },
      orderBy: { createdAt: 'asc' },
    }),
  ]);

  if (!project || !goal || !ownerMember) {
    throw ApplicationFailure.nonRetryable(
      'Missing project, goal, or organization owner for investigation context'
    );
  }

  const sharedContext = {
    project: { id: project.id, name: project.name, autonomyLevel: project.autonomyLevel },
    goal: { id: goal.id, name: goal.name, objective: goal.objective, targetValues: goal.targetValues },
    loopId: input.loopId,
    executionId: input.executionId,
    triggerContext: input.triggerContext,
    repository: repo
      ? {
          id: repo.id,
          fullName: repo.fullName,
          cloneUrl: repo.cloneUrl,
          defaultBranch: repo.defaultBranch,
          commitSha: repo.lastCommitSha,
        }
      : null,
    applicationProfile: latestProfile || null,
    openFindings,
    recentMetrics,
  };

  const session = await prisma.agentSession.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      initiatedById: ownerMember.userId,
      goal: `[Improvement Loop: ${goal.name}] Investigate trigger: ${JSON.stringify(input.triggerContext)}`,
      status: 'RUNNING',
      sharedContext: sharedContext as any,
      startedAt: new Date(),
    },
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);

  try {
    const response = await fetch(`${temporalConfig.AI_ENGINE_URL}/internal/v1/agents/supervisor/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${temporalConfig.INTERNAL_SERVICE_TOKEN}`,
      },
      body: JSON.stringify({
        session_id: session.id,
        organization_id: input.organizationId,
        project_id: input.projectId,
        goal: `Investigate improvement goal "${goal.name}" (${goal.objective}) triggered by ${JSON.stringify(input.triggerContext)}`,
        requested_modules: ['observability', 'debugging', 'code_analysis'],
        shared_context: sharedContext,
        allow_external_llm: project.organization.allowExternalLlm,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errText = await response.text();
      await prisma.agentSession.update({
        where: { id: session.id },
        data: { status: 'FAILED', finalSummary: errText, completedAt: new Date() },
      });
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw ApplicationFailure.nonRetryable(`AI Engine rejected request (${response.status}): ${errText}`);
      }
      throw new Error(`AI Engine transient failure (${response.status}): ${errText}`);
    }

    const result = (await response.json()) as {
      status?: string;
      final_summary?: string;
      executions?: Array<Record<string, any>>;
      findings?: Array<Record<string, any>>;
    };

    for (const exec of result.executions || []) {
      await prisma.agentExecution.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          sessionId: session.id,
          agentKey: exec.agent_key,
          taskId: `${exec.task_id}_${Date.now().toString(36)}`,
          status: exec.status || 'COMPLETED',
          modelProvider: exec.model_provider || null,
          modelName: exec.model_name || null,
          inputSummary: exec.input_summary || {},
          outputSummary: exec.output_summary || {},
          evidenceRefs: exec.evidence_refs || [],
          toolsInvoked: exec.tools_invoked || [],
          durationMs: exec.duration_ms || null,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
    }

    const findings = result.findings || [];
    for (const f of findings) {
      await prisma.engineeringFinding.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          sessionId: session.id,
          sourceModule: f.source_module || 'OBSERVABILITY',
          category: f.category || 'LATENCY_ANOMALY',
          severity: f.severity || 'HIGH',
          title: f.title,
          description: f.description,
          technicalExplanation: f.technical_explanation,
          rootCauseHypothesis: f.root_cause_hypothesis || null,
          affectedFile: f.affected_file || null,
          startLine: f.start_line || null,
          endLine: f.end_line || null,
          evidence: f.evidence || {},
          confidenceScore: f.confidence_score ?? 0.85,
          certaintyLevel: f.certainty_level || 'CONFIRMED',
          recommendedResolution: f.recommended_resolution,
          estimatedImpact: f.estimated_impact || null,
        },
      });
    }

    await prisma.agentSession.update({
      where: { id: session.id },
      data: {
        status: (result.status as any) || 'COMPLETED',
        finalSummary: result.final_summary || 'Investigation completed.',
        completedAt: new Date(),
      },
    });

    return {
      sessionId: session.id,
      findingsCount: findings.length,
      summary: result.final_summary || 'Investigation completed.',
      actionable: findings.length > 0,
    };
  } catch (err) {
    if (err instanceof ApplicationFailure) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.agentSession
      .update({
        where: { id: session.id },
        data: { status: 'FAILED', finalSummary: `AI Engine unavailable: ${msg}`, completedAt: new Date() },
      })
      .catch(() => {});
    throw new Error(`LangGraph investigation failed: ${msg}`);
  } finally {
    clearTimeout(timer);
  }
}
