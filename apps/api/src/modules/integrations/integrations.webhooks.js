import { Router } from 'express';
import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { decryptCredentials } from '../../config/crypto.js';
import { UnauthorizedError, BadRequestError } from '../../middleware/errorHandler.js';
import { redactSensitiveObject } from './contracts/integration.contract.js';

export function createUnifiedWebhooksRouter({ prisma, registry, eventsService, eventBus }) {
  const router = Router();

  async function handleWebhook(providerParam, req, res) {
    const providerId = String(providerParam || '').toUpperCase();
    const adapter = registry.getAdapter(providerId);
    if (!adapter) {
      throw new BadRequestError(`Unsupported webhook provider: ${providerId}`);
    }

    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const integrationIdParam = req.query.integrationId ? String(req.query.integrationId) : null;
    const projectIdParam = req.query.projectId ? String(req.query.projectId) : null;

    // Look up matching registered webhook or integration to verify per-tenant webhook secret
    const webhookRecord = await prisma.integrationWebhook.findFirst({
      where: {
        provider: providerId,
        status: 'ACTIVE',
        ...(integrationIdParam ? { integrationId: integrationIdParam } : {}),
        ...(projectIdParam ? { projectId: projectIdParam } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });

    const integration = webhookRecord
      ? await prisma.integration.findFirst({ where: { id: webhookRecord.integrationId } })
      : integrationIdParam
        ? await prisma.integration.findFirst({ where: { id: integrationIdParam, provider: providerId } })
        : await prisma.integration.findFirst({
            where: { provider: providerId },
            orderBy: { createdAt: 'desc' },
          });

    let webhookSecret = null;
    if (webhookRecord?.encryptedSecret) {
      const dec = decryptCredentials({
        encryptedCredentials: webhookRecord.encryptedSecret,
        credentialsIv: webhookRecord.secretIv,
        credentialsTag: webhookRecord.secretTag,
      });
      webhookSecret = dec?.secret || null;
    } else if (integration) {
      const creds = decryptCredentials(integration) || {};
      webhookSecret = creds.webhookSecret || creds.signingSecret || null;
    }
    if (!webhookSecret && providerId === 'GITHUB') {
      webhookSecret = env.GITHUB_WEBHOOK_SECRET;
    }

    const verification = adapter.verifyWebhook({
      headers: req.headers,
      rawBody,
      secret: webhookSecret,
    });

    const orgId = webhookRecord?.organizationId || integration?.organizationId || null;
    const projectId = projectIdParam || webhookRecord?.projectId || integration?.projectId || null;

    if (!verification.valid) {
      if (orgId) {
        await prisma.integrationEvent.create({
          data: {
            organizationId: orgId,
            projectId,
            integrationId: integration?.id || null,
            webhookId: webhookRecord?.id || null,
            provider: providerId,
            eventType: String(req.headers['x-github-event'] || req.body?.type || req.body?.event || 'unknown'),
            dedupeKey: `invalid-sig-${crypto.randomUUID()}`,
            status: 'INVALID_SIGNATURE',
            signatureValid: false,
            errorCode: 'INVALID_SIGNATURE',
            errorMessage: verification.reason || 'Webhook signature verification failed',
            redactedPayload: redactSensitiveObject(req.body || {}),
          },
        });
      }
      throw new UnauthorizedError(verification.reason || `Invalid ${providerId} webhook signature`);
    }

    if (!req.body || typeof req.body !== 'object') {
      throw new BadRequestError('Invalid JSON webhook payload');
    }

    const normRes = adapter.normalizeEvent({
      headers: req.headers,
      payload: req.body,
      projectId,
      integrationId: integration?.id || null,
    });

    if (!normRes.success) {
      if (orgId) {
        await prisma.integrationEvent.create({
          data: {
            organizationId: orgId,
            projectId,
            integrationId: integration?.id || null,
            webhookId: webhookRecord?.id || null,
            provider: providerId,
            eventType: 'unsupported',
            dedupeKey: `unsupported-${crypto.randomUUID()}`,
            status: 'UNSUPPORTED_EVENT',
            signatureValid: true,
            errorCode: normRes.errorCode,
            errorMessage: normRes.errorMessage,
            redactedPayload: redactSensitiveObject(req.body || {}),
          },
        });
      }
      return res.status(202).json({ success: true, data: { received: true, status: 'UNSUPPORTED_EVENT' } });
    }

    if (webhookRecord) {
      await prisma.integrationWebhook.update({
        where: { id: webhookRecord.id },
        data: { lastDeliveryAt: new Date() },
      });
    }

    if (orgId) {
      const ingested = await eventsService.ingestNormalizedEvent({
        organizationId: orgId,
        projectId,
        integrationId: integration?.id || null,
        webhookId: webhookRecord?.id || null,
        normalized: normRes.data,
        rawPayload: req.body,
        signatureValid: true,
      });

      if (providerId === 'GITHUB' && eventBus) {
        await eventBus.publish({
          event: 'GITHUB_WEBHOOK_RECEIVED',
          organizationId: orgId,
          projectId,
          payload: {
            githubEvent: normRes.data.eventType,
            repository: normRes.data.externalProjectId,
            ref: normRes.data.data?.ref || null,
          },
        });
      }

      return res.status(202).json({
        success: true,
        data: {
          received: true,
          deduplicated: ingested.deduplicated,
          eventId: ingested.event.id,
          status: ingested.event.status,
          eventType: ingested.event.eventType,
        },
      });
    }

    // Legacy fallback when no org integration exists in DB (preserves anonymous GH webhook test)
    if (eventBus) {
      await eventBus.publish({
        event: `${providerId}_WEBHOOK_RECEIVED`,
        payload: { eventType: normRes.data.eventType, resourceId: normRes.data.resourceId },
      });
    }
    return res.status(202).json({ success: true, data: { received: true, event: normRes.data.eventType } });
  }

  // Backward compatible explicit GitHub route + unified parameterized route
  router.post('/:providerId', async (req, res, next) => {
    try {
      return await handleWebhook(req.params.providerId, req, res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
