import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../middleware/errorHandler.js';

const createProjectSchema = z.object({
  name: z.string().min(2).max(100).trim(),
  description: z.string().max(1000).optional(),
  defaultBranch: z.string().min(1).max(100).default('main'),
  autonomyLevel: z.number().int().min(1).max(4).default(3),
});

const updateProjectSchema = z.object({
  name: z.string().min(2).max(100).trim().optional(),
  description: z.string().max(1000).optional(),
  defaultBranch: z.string().min(1).max(100).optional(),
  autonomyLevel: z.number().int().min(1).max(4).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
});

export function createProjectsRouter({ prisma, auth, audit }) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/overview',
    asyncHandler(async (req, res) => {
      const orgId = req.orgId;
      const [
        projects,
        openFindings,
        criticalSecurity,
        pendingApprovals,
        openPrs,
        recentTests,
        recentSessions,
        improvements,
      ] = await Promise.all([
        prisma.project.findMany({
          where: { organizationId: orgId, status: 'ACTIVE' },
          include: { repositories: true },
          orderBy: { updatedAt: 'desc' },
        }),
        prisma.engineeringFinding.count({
          where: { organizationId: orgId, status: { in: ['OPEN', 'INVESTIGATING'] } },
        }),
        prisma.securityFinding.count({
          where: { organizationId: orgId, severity: 'CRITICAL', status: 'OPEN' },
        }),
        prisma.approvalRequest.count({
          where: { organizationId: orgId, status: 'PENDING' },
        }),
        prisma.pullRequest.count({
          where: { organizationId: orgId, status: 'OPEN' },
        }),
        prisma.testExecution.findMany({
          where: { organizationId: orgId },
          orderBy: { executedAt: 'desc' },
          take: 10,
        }),
        prisma.agentSession.findMany({
          where: { organizationId: orgId },
          orderBy: { createdAt: 'desc' },
          take: 8,
        }),
        prisma.improvementCycle.findMany({
          where: { organizationId: orgId },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
      ]);

      const evaluatedImprovements = improvements.filter((i) => i.outcome !== 'PENDING');
      const successfulImprovements = evaluatedImprovements.filter((i) => i.outcome === 'SUCCESSFUL');
      const improvementSuccessRate =
        evaluatedImprovements.length > 0
          ? Math.round((successfulImprovements.length / evaluatedImprovements.length) * 100)
          : null;

      res.json({
        success: true,
        data: {
          summary: {
            connectedProjects: projects.length,
            activeEngineeringIssues: openFindings,
            criticalSecurityFindings: criticalSecurity,
            pendingApprovals,
            openPullRequests: openPrs,
            improvementSuccessRate,
          },
          projects,
          recentTests,
          recentSessions,
          recentImprovements: improvements.slice(0, 5),
        },
      });
    })
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const projects = await prisma.project.findMany({
        where: { organizationId: req.orgId },
        include: { repositories: true },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: projects });
    })
  );

  router.post(
    '/',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createProjectSchema.parse(req.body);
      const baseSlug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'project';
      const slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;

      const project = await prisma.project.create({
        data: {
          organizationId: req.orgId,
          name: body.name,
          slug,
          description: body.description || null,
          defaultBranch: body.defaultBranch,
          autonomyLevel: body.autonomyLevel,
          createdById: req.user.id,
        },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: project.id,
        actorUserId: req.user.id,
        action: 'PROJECT_CREATED',
        resourceType: 'project',
        resourceId: project.id,
      });

      res.status(201).json({ success: true, data: project });
    })
  );

  router.get(
    '/:projectId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const project = await prisma.project.findUnique({
        where: { id: req.project.id },
        include: {
          repositories: true,
          profiles: { orderBy: { analyzedAt: 'desc' }, take: 1 },
          findings: { orderBy: { createdAt: 'desc' }, take: 10 },
          tasks: { orderBy: { createdAt: 'desc' }, take: 10 },
          agentSessions: { orderBy: { createdAt: 'desc' }, take: 5 },
          pullRequests: { orderBy: { createdAt: 'desc' }, take: 5 },
        },
      });
      res.json({ success: true, data: project });
    })
  );

  router.patch(
    '/:projectId',
    auth.requireProject,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = updateProjectSchema.parse(req.body);
      const updated = await prisma.project.update({
        where: { id: req.project.id },
        data: body,
      });
      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'PROJECT_UPDATED',
        resourceType: 'project',
        resourceId: req.project.id,
        metadata: body,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.delete(
    '/:projectId',
    auth.requireProject,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const updated = await prisma.project.update({
        where: { id: req.project.id },
        data: { status: 'ARCHIVED' },
      });
      res.json({ success: true, data: updated });
    })
  );

  return router;
}
