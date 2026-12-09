import { redactSecrets } from '../config/crypto.js';

export function createAuditService(prisma) {
  return {
    async log({
      organizationId,
      projectId = null,
      actorUserId = null,
      actorAgentKey = null,
      action,
      resourceType,
      resourceId = null,
      ipAddress = null,
      metadata = {},
    }) {
      try {
        const sanitizedMeta = JSON.parse(redactSecrets(JSON.stringify(metadata || {})));
        return await prisma.auditLog.create({
          data: {
            organizationId,
            projectId,
            actorUserId,
            actorAgentKey,
            action,
            resourceType,
            resourceId,
            ipAddress,
            metadata: sanitizedMeta,
          },
        });
      } catch (err) {
        console.error('[AuditLog Error]', err.message);
        return null;
      }
    },
  };
}
