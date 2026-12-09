import { Router } from 'express';
import { z } from 'zod';
import { AGENT_CATALOG, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const startSessionSchema = z.object({
  goal: z.string().min(5).max(4000).trim(),
  requestedModules: z.array(z.string()).optional(),
});

export function createAgentsRouter({ prisma, auth, audit, aiClient, eventBus }) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/agents/catalog',
    asyncHandler(async (_req, res) => {
      res.json({ success: true, data: AGENT_CATALOG });
    })
  );

  router.get(
    '/projects/:projectId/agents/sessions',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const sessions = await prisma.agentSession.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        include: { executions: { orderBy: { createdAt: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: sessions });
    })
  );

  router.get(
    '/projects/:projectId/agents/sessions/:sessionId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const session = await prisma.agentSession.findFirst({
        where: {
          id: req.params.sessionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        include: {
          executions: { orderBy: { createdAt: 'asc' } },
          findings: true,
        },
      });
      if (!session) {
        throw new NotFoundError('Agent session not found');
      }
      res.json({ success: true, data: session });
    })
  );

  router.post(
    '/projects/:projectId/agents/sessions',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = startSessionSchema.parse(req.body);

      const [latestProfile, existingFindings, latestRepo, recentMetrics] = await Promise.all([
        prisma.applicationProfile.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { analyzedAt: 'desc' },
        }),
        prisma.engineeringFinding.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId, status: 'OPEN' },
          take: 25,
        }),
        prisma.repository.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.performanceMetric.findMany({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { windowStart: 'desc' },
          take: 20,
        }),
      ]);

      const sharedContext = {
        project: {
          id: req.project.id,
          name: req.project.name,
          autonomyLevel: req.project.autonomyLevel,
        },
        repository: latestRepo
          ? {
              id: latestRepo.id,
              fullName: latestRepo.fullName,
              cloneUrl: latestRepo.cloneUrl,
              defaultBranch: latestRepo.defaultBranch,
              commitSha: latestRepo.lastCommitSha,
            }
          : null,
        applicationProfile: latestProfile || null,
        openFindings: existingFindings,
        recentMetrics,
      };

      const session = await prisma.agentSession.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          initiatedById: req.user.id,
          goal: body.goal,
          status: 'RUNNING',
          sharedContext,
          startedAt: new Date(),
        },
      });

      await eventBus.publish({
        event: REALTIME_EVENTS.AGENT_STEP,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { sessionId: session.id, agentKey: 'supervisor', status: 'RUNNING', goal: body.goal },
      });

      let result;
      try {
        result = await aiClient.runSupervisor({
          session_id: session.id,
          organization_id: req.orgId,
          project_id: req.project.id,
          goal: body.goal,
          requested_modules: body.requestedModules || [],
          shared_context: sharedContext,
          allow_external_llm: req.organization.allowExternalLlm,
        });
      } catch (err) {
        const failed = await prisma.agentSession.update({
          where: { id: session.id },
          data: { status: 'FAILED', finalSummary: err.message, completedAt: new Date() },
        });
        throw err;
      }

      // Persist executions
      for (const exec of result.executions || []) {
        await prisma.agentExecution.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            sessionId: session.id,
            agentKey: exec.agent_key,
            taskId: exec.task_id,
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

      // Persist new verified findings & recommendations
      for (const f of result.findings || []) {
        const createdFinding = await prisma.engineeringFinding.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            sessionId: session.id,
            sourceModule: f.source_module || 'CODE_INTELLIGENCE',
            category: f.category || 'ARCHITECTURE',
            severity: f.severity || 'MEDIUM',
            title: f.title,
            description: f.description,
            technicalExplanation: f.technical_explanation,
            rootCauseHypothesis: f.root_cause_hypothesis || null,
            affectedFile: f.affected_file || null,
            startLine: f.start_line || null,
            endLine: f.end_line || null,
            evidence: f.evidence || {},
            confidenceScore: f.confidence_score ?? 0.8,
            certaintyLevel: f.certainty_level || 'PROBABLE',
            recommendedResolution: f.recommended_resolution,
            estimatedImpact: f.estimated_impact || null,
          },
        });

        await prisma.recommendation.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            findingId: createdFinding.id,
            title: `Fix: ${f.title}`,
            rationale: f.technical_explanation,
            proposedApproach: f.recommended_resolution,
            priority: f.severity === 'CRITICAL' ? 'P0' : f.severity === 'HIGH' ? 'P1' : 'P2',
            estimatedEffort: f.estimated_impact || 'Medium',
          },
        });
      }

      const completed = await prisma.agentSession.update({
        where: { id: session.id },
        data: {
          status: result.status || 'COMPLETED',
          finalSummary: result.final_summary,
          completedAt: new Date(),
        },
        include: { executions: true, findings: true },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'AGENT_SESSION_COMPLETED',
        resourceType: 'agent_session',
        resourceId: session.id,
        metadata: { findingsCreated: (result.findings || []).length },
      });

      await eventBus.publish({
        event: REALTIME_EVENTS.AGENT_STEP,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: {
          sessionId: session.id,
          agentKey: 'supervisor',
          status: completed.status,
          summary: completed.finalSummary,
        },
      });

      res.status(201).json({ success: true, data: completed });
    })
  );

  router.post(
    '/projects/:projectId/agents/sessions/:sessionId/cancel',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const existing = await prisma.agentSession.findFirst({
        where: { id: req.params.sessionId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!existing) {
        throw new NotFoundError('Agent session not found');
      }
      const updated = await prisma.agentSession.update({
        where: { id: existing.id },
        data: { status: 'CANCELLED', completedAt: new Date() },
      });
      res.json({ success: true, data: updated });
    })
  );

  return router;
}
