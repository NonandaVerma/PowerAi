import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const createOrgSchema = z.object({
  name: z.string().min(2).max(100).trim(),
});

const updateOrgSchema = z.object({
  name: z.string().min(2).max(100).trim().optional(),
  retentionDays: z.number().int().min(7).max(3650).optional(),
  allowExternalLlm: z.boolean().optional(),
});

const addMemberSchema = z.object({
  email: z.string().email().toLowerCase().trim(),
  role: z.enum(['ADMIN', 'ENGINEER', 'VIEWER']).default('ENGINEER'),
});

export function createOrganizationsRouter({ prisma, auth, audit }) {
  const router = Router();

  router.use(auth.requireAuth);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const memberships = await prisma.organizationMember.findMany({
        where: { userId: req.user.id },
        include: { organization: true },
        orderBy: { createdAt: 'asc' },
      });
      res.json({
        success: true,
        data: memberships.map((m) => ({ ...m.organization, role: m.role })),
      });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const { name } = createOrgSchema.parse(req.body);
      const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'org';
      const slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;

      const org = await prisma.organization.create({
        data: {
          name,
          slug,
          members: { create: { userId: req.user.id, role: 'OWNER' } },
        },
      });

      await audit.log({
        organizationId: org.id,
        actorUserId: req.user.id,
        action: 'ORGANIZATION_CREATED',
        resourceType: 'organization',
        resourceId: org.id,
      });

      res.status(201).json({ success: true, data: { ...org, role: 'OWNER' } });
    })
  );

  router.get(
    '/:orgId',
    auth.requireOrg,
    asyncHandler(async (req, res) => {
      res.json({ success: true, data: { ...req.organization, role: req.orgRole } });
    })
  );

  router.patch(
    '/:orgId',
    auth.requireOrg,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = updateOrgSchema.parse(req.body);
      const updated = await prisma.organization.update({
        where: { id: req.orgId },
        data: body,
      });
      await audit.log({
        organizationId: req.orgId,
        actorUserId: req.user.id,
        action: 'ORGANIZATION_UPDATED',
        resourceType: 'organization',
        resourceId: req.orgId,
        metadata: body,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.get(
    '/:orgId/members',
    auth.requireOrg,
    asyncHandler(async (req, res) => {
      const members = await prisma.organizationMember.findMany({
        where: { organizationId: req.orgId },
        include: {
          user: { select: { id: true, email: true, fullName: true, avatarUrl: true } },
        },
      });
      res.json({ success: true, data: members });
    })
  );

  router.post(
    '/:orgId/members',
    auth.requireOrg,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const body = addMemberSchema.parse(req.body);
      const user = await prisma.user.findUnique({ where: { email: body.email } });
      if (!user) {
        throw new NotFoundError('No registered user found with that email');
      }
      const member = await prisma.organizationMember.upsert({
        where: { organizationId_userId: { organizationId: req.orgId, userId: user.id } },
        update: { role: body.role },
        create: { organizationId: req.orgId, userId: user.id, role: body.role },
        include: { user: { select: { id: true, email: true, fullName: true } } },
      });
      await audit.log({
        organizationId: req.orgId,
        actorUserId: req.user.id,
        action: 'MEMBER_ROLE_SET',
        resourceType: 'organization_member',
        resourceId: member.id,
        metadata: { targetEmail: body.email, role: body.role },
      });
      res.status(201).json({ success: true, data: member });
    })
  );

  router.get(
    '/:orgId/audit-logs',
    auth.requireOrg,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const logs = await prisma.auditLog.findMany({
        where: { organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({ success: true, data: logs });
    })
  );

  return router;
}
