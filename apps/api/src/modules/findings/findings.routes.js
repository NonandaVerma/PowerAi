import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const updateFindingSchema = z.object({
  status: z.enum(['OPEN', 'INVESTIGATING', 'TASK_CREATED', 'RESOLVED', 'DISMISSED']),
});

export function createFindingsRouter({ prisma, auth }) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/findings',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const { sourceModule, severity, status } = req.query;
      const where = {
        organizationId: req.orgId,
        projectId: req.project.id,
        ...(sourceModule ? { sourceModule: String(sourceModule) } : {}),
        ...(severity ? { severity: String(severity) } : {}),
        ...(status ? { status: String(status) } : {}),
      };
      const findings = await prisma.engineeringFinding.findMany({
        where,
        include: { recommendations: true },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: findings });
    })
  );

  router.get(
    '/projects/:projectId/findings/:findingId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const finding = await prisma.engineeringFinding.findFirst({
        where: {
          id: req.params.findingId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        include: { recommendations: true, tasks: true },
      });
      if (!finding) {
        throw new NotFoundError('Finding not found');
      }
      res.json({ success: true, data: finding });
    })
  );

  router.patch(
    '/projects/:projectId/findings/:findingId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const { status } = updateFindingSchema.parse(req.body);
      const existing = await prisma.engineeringFinding.findFirst({
        where: {
          id: req.params.findingId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
      });
      if (!existing) {
        throw new NotFoundError('Finding not found');
      }
      const updated = await prisma.engineeringFinding.update({
        where: { id: existing.id },
        data: { status },
      });
      res.json({ success: true, data: updated });
    })
  );

  return router;
}
