import jwt from 'jsonwebtoken';
import { ROLE_HIERARCHY } from '@powerai/shared-schemas';
import { env } from '../config/env.js';
import { ForbiddenError, UnauthorizedError } from './errorHandler.js';

export function signTokens(user) {
  const accessToken = jwt.sign(
    { sub: user.id, email: user.email, fullName: user.fullName, type: 'access' },
    env.JWT_SECRET,
    { expiresIn: '2h' }
  );
  const refreshToken = jwt.sign(
    { sub: user.id, type: 'refresh' },
    env.JWT_REFRESH_SECRET,
    { expiresIn: '7d' }
  );
  return { accessToken, refreshToken };
}

export function verifyAccessToken(token) {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET);
    if (payload.type !== 'access') {
      throw new UnauthorizedError('Invalid token type');
    }
    return payload;
  } catch {
    throw new UnauthorizedError('Invalid or expired access token');
  }
}

export function createAuthMiddleware(prisma) {
  /**
   * Verifies Bearer JWT and attaches req.user.
   */
  async function requireAuth(req, _res, next) {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        throw new UnauthorizedError('Missing Bearer token');
      }
      const token = header.slice(7);
      const claims = verifyAccessToken(token);
      const user = await prisma.user.findUnique({
        where: { id: claims.sub },
        select: { id: true, email: true, fullName: true, avatarUrl: true, isActive: true },
      });
      if (!user || !user.isActive) {
        throw new UnauthorizedError('User account is inactive or missing');
      }
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  }

  /**
   * Enforces organization isolation by verifying user membership on every org-scoped request.
   */
  async function requireOrg(req, _res, next) {
    try {
      const orgId = req.params.orgId || req.headers['x-organization-id'] || req.query.organizationId;
      let membership;
      if (orgId) {
        membership = await prisma.organizationMember.findUnique({
          where: {
            organizationId_userId: {
              organizationId: String(orgId),
              userId: req.user.id,
            },
          },
          include: { organization: true },
        });
      } else {
        membership = await prisma.organizationMember.findFirst({
          where: { userId: req.user.id },
          include: { organization: true },
          orderBy: { createdAt: 'asc' },
        });
      }

      if (!membership) {
        throw new ForbiddenError('User does not belong to the requested organization');
      }

      req.organization = membership.organization;
      req.orgId = membership.organizationId;
      req.orgRole = membership.role;
      next();
    } catch (err) {
      next(err);
    }
  }

  /**
   * Enforces minimum RBAC role hierarchy (VIEWER < ENGINEER < ADMIN < OWNER).
   */
  function requireRole(minRole) {
    const requiredRank = ROLE_HIERARCHY[minRole] || 99;
    return (req, _res, next) => {
      const actualRank = ROLE_HIERARCHY[req.orgRole] || 0;
      if (actualRank < requiredRank) {
        return next(new ForbiddenError(`Requires ${minRole} role or higher`));
      }
      return next();
    };
  }

  /**
   * Verifies that :projectId belongs to the authenticated req.orgId.
   */
  async function requireProject(req, _res, next) {
    try {
      const projectId = req.params.projectId;
      if (!projectId) {
        return next(new ForbiddenError('Project identifier is required'));
      }
      const project = await prisma.project.findFirst({
        where: { id: projectId, organizationId: req.orgId },
      });
      if (!project) {
        return next(new ForbiddenError('Project not found in active organization'));
      }
      req.project = project;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  return { requireAuth, requireOrg, requireRole, requireProject };
}
