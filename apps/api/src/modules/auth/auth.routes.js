import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { signTokens } from '../../middleware/auth.js';
import { authRateLimiter } from '../../middleware/rateLimit.js';
import {
  asyncHandler,
  ConflictError,
  UnauthorizedError,
} from '../../middleware/errorHandler.js';

const registerSchema = z.object({
  email: z.string().email().toLowerCase().trim(),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(100).trim(),
  organizationName: z.string().min(2).max(100).trim().optional(),
});

const loginSchema = z.object({
  email: z.string().email().toLowerCase().trim(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

function slugify(input) {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 48);
}

export function createAuthRouter({ prisma, auth, audit }) {
  const router = Router();

  router.post(
    '/register',
    authRateLimiter,
    asyncHandler(async (req, res) => {
      const body = registerSchema.parse(req.body);
      const existing = await prisma.user.findUnique({ where: { email: body.email } });
      if (existing) {
        throw new ConflictError('An account with this email already exists');
      }

      const passwordHash = await bcrypt.hash(body.password, 10);
      const orgName = body.organizationName || `${body.fullName.split(' ')[0]}'s Workspace`;
      const baseSlug = slugify(orgName) || 'workspace';
      const uniqueSlug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;

      const user = await prisma.user.create({
        data: {
          email: body.email,
          passwordHash,
          fullName: body.fullName,
        },
        select: { id: true, email: true, fullName: true, avatarUrl: true, createdAt: true },
      });

      const organization = await prisma.organization.create({
        data: {
          name: orgName,
          slug: uniqueSlug,
          members: {
            create: { userId: user.id, role: 'OWNER' },
          },
        },
      });

      await audit.log({
        organizationId: organization.id,
        actorUserId: user.id,
        action: 'USER_REGISTERED',
        resourceType: 'user',
        resourceId: user.id,
        ipAddress: req.ip,
      });

      const tokens = signTokens(user);
      res.status(201).json({
        success: true,
        data: {
          user,
          organization: { ...organization, role: 'OWNER' },
          ...tokens,
        },
      });
    })
  );

  router.post(
    '/login',
    authRateLimiter,
    asyncHandler(async (req, res) => {
      const body = loginSchema.parse(req.body);
      const user = await prisma.user.findUnique({ where: { email: body.email } });
      if (!user || !user.isActive) {
        throw new UnauthorizedError('Invalid email or password');
      }

      const valid = await bcrypt.compare(body.password, user.passwordHash);
      if (!valid) {
        throw new UnauthorizedError('Invalid email or password');
      }

      await prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });

      const memberships = await prisma.organizationMember.findMany({
        where: { userId: user.id },
        include: { organization: true },
        orderBy: { createdAt: 'asc' },
      });

      const tokens = signTokens(user);
      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            fullName: user.fullName,
            avatarUrl: user.avatarUrl,
          },
          organizations: memberships.map((m) => ({
            ...m.organization,
            role: m.role,
          })),
          ...tokens,
        },
      });
    })
  );

  router.post(
    '/refresh',
    asyncHandler(async (req, res) => {
      const { refreshToken } = refreshSchema.parse(req.body);
      let claims;
      try {
        claims = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
      } catch {
        throw new UnauthorizedError('Invalid or expired refresh token');
      }
      if (claims.type !== 'refresh') {
        throw new UnauthorizedError('Invalid token type');
      }
      const user = await prisma.user.findUnique({ where: { id: claims.sub } });
      if (!user || !user.isActive) {
        throw new UnauthorizedError('User not found');
      }
      const tokens = signTokens(user);
      res.json({ success: true, data: tokens });
    })
  );

  router.get(
    '/me',
    auth.requireAuth,
    asyncHandler(async (req, res) => {
      const memberships = await prisma.organizationMember.findMany({
        where: { userId: req.user.id },
        include: { organization: true },
        orderBy: { createdAt: 'asc' },
      });
      res.json({
        success: true,
        data: {
          user: req.user,
          organizations: memberships.map((m) => ({
            ...m.organization,
            role: m.role,
          })),
        },
      });
    })
  );

  return router;
}
