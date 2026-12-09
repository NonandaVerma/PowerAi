import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, BadRequestError, NotFoundError } from '../../middleware/errorHandler.js';

const saveSelectionsSchema = z.object({
  selectedProviders: z.array(z.string()).default([]),
  skipOptionalProviders: z.boolean().default(false),
  onboardingStep: z.number().int().min(1).max(7).optional(),
});

const configureSourceSchema = z.object({
  provider: z.string().min(2),
  displayName: z.string().min(2).max(120).optional(),
  authMethod: z.string().optional(),
  credentialType: z.string().optional(),
  scopes: z.array(z.string()).default([]),
  credentials: z.record(z.string()).default({}),
  config: z.record(z.any()).default({}),
  externalProjectId: z.string().optional().nullable(),
  environment: z.string().default('production'),
  verifyNow: z.boolean().default(true),
  syncInitialNow: z.boolean().default(false),
});

const toggleSyncSchema = z.object({
  integrationId: z.string().uuid(),
  isEnabled: z.boolean(),
});

const onboardingSchema = z.object({
  step: z.number().int().min(1).max(7).default(7),
});

export function createProjectSourcesRouter({
  prisma,
  auth,
  registry,
  integrationService,
  syncService,
  projectSourcesService,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/sources/catalogue',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const profile = await projectSourcesService.getProjectDataSourceProfile({
        projectId: req.project.id,
        organizationId: req.orgId,
      });
      res.json({
        success: true,
        data: {
          categories: profile.categories,
          providers: profile.providers,
          analysisMode: profile.analysisMode,
          onboarding: profile.onboarding,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/data-sources',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const profile = await projectSourcesService.getProjectDataSourceProfile({
        projectId: req.project.id,
        organizationId: req.orgId,
      });
      res.json({ success: true, data: profile });
    })
  );

  router.put(
    '/projects/:projectId/data-sources/selections',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = saveSelectionsSchema.parse(req.body || {});
      const profile = await projectSourcesService.saveSelections({
        organizationId: req.orgId,
        projectId: req.project.id,
        selectedProviders: body.selectedProviders,
        skipOptionalProviders: body.skipOptionalProviders,
        onboardingStep: body.onboardingStep,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: profile });
    })
  );

  router.post(
    '/projects/:projectId/data-sources/skip-optional',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const profile = await projectSourcesService.saveSelections({
        organizationId: req.orgId,
        projectId: req.project.id,
        selectedProviders: ['GITHUB'],
        skipOptionalProviders: true,
        onboardingStep: 4,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: profile });
    })
  );

  /**
   * Configure, bind, optionally verify, and optionally perform initial sync for a project provider.
   * Reuses Phase H createIntegrationsService + createIntegrationSyncService without duplicating vaults.
   */
  router.post(
    '/projects/:projectId/data-sources/connect',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = configureSourceSchema.parse(req.body || {});
      const pid = body.provider.toUpperCase();
      const meta = registry.getProvider(pid);
      if (!meta) throw new BadRequestError(`Unsupported provider '${pid}'`);

      await prisma.projectDataSourceSelection.upsert({
        where: { projectId_provider: { projectId: req.project.id, provider: pid } },
        update: { isSelected: true, isSkipped: false, selectionState: 'SELECTED', selectedById: req.user.id },
        create: {
          organizationId: req.orgId,
          projectId: req.project.id,
          provider: pid,
          isSelected: true,
          isOptional: meta.isOptional !== false,
          isSkipped: false,
          selectionState: 'SELECTED',
          selectedById: req.user.id,
        },
      });

      const created = await integrationService.createIntegration({
        organizationId: req.orgId,
        projectId: req.project.id,
        body: {
          provider: pid,
          displayName: body.displayName || `${req.project.name} — ${meta.displayName}`,
          projectId: req.project.id,
          externalProjectId: body.externalProjectId || null,
          environment: body.environment,
          authMethod: body.authMethod || meta.supportedAuthMethods?.[0] || 'API_TOKEN',
          credentialType: body.credentialType || meta.requiredCredentialTypes?.[0] || 'TOKEN',
          scopes: body.scopes,
          credentials: body.credentials,
          config: body.config,
        },
        actorUserId: req.user.id,
      });

      let verification = null;
      if (body.verifyNow) {
        verification = await integrationService.testAndConnect({
          organizationId: req.orgId,
          integrationId: created.id,
          markConnectedOnPass: true,
          actorUserId: req.user.id,
        });
      }

      let syncOutcome = null;
      if (body.syncInitialNow && (!verification || verification.verified)) {
        syncOutcome = await syncService
          .runSync({
            organizationId: req.orgId,
            integrationId: created.id,
            projectId: req.project.id,
            mode: 'INITIAL',
            actorUserId: req.user.id,
          })
          .catch((err) => ({ error: err.message }));
      }

      await prisma.projectDataSourceSelection.update({
        where: { projectId_provider: { projectId: req.project.id, provider: pid } },
        data: { integrationId: created.id },
      });

      const profile = await projectSourcesService.getProjectDataSourceProfile({
        projectId: req.project.id,
        organizationId: req.orgId,
      });

      res.status(201).json({
        success: true,
        data: {
          integration: verification?.integration || created,
          verification,
          syncOutcome,
          profile,
        },
      });
    })
  );

  router.delete(
    '/projects/:projectId/data-sources/:provider',
    auth.requireProject,
    auth.requireRole('ADMIN'),
    asyncHandler(async (req, res) => {
      const disconnect = req.query.disconnect === 'true';
      const profile = await projectSourcesService.removeSourceFromProject({
        organizationId: req.orgId,
        projectId: req.project.id,
        providerId: req.params.provider,
        disconnectIntegration: disconnect,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: profile });
    })
  );

  router.patch(
    '/projects/:projectId/data-sources/sync-toggle',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = toggleSyncSchema.parse(req.body || {});
      const intRow = await prisma.integration.findFirst({
        where: { id: body.integrationId, organizationId: req.orgId },
      });
      if (!intRow) throw new NotFoundError('Integration not found');
      const binding = await projectSourcesService.toggleProjectSync({
        organizationId: req.orgId,
        projectId: req.project.id,
        integrationId: body.integrationId,
        isEnabled: body.isEnabled,
        actorUserId: req.user.id,
      });
      const profile = await projectSourcesService.getProjectDataSourceProfile({
        projectId: req.project.id,
        organizationId: req.orgId,
      });
      res.json({ success: true, data: { binding, profile } });
    })
  );

  router.post(
    '/projects/:projectId/onboarding/complete',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = onboardingSchema.parse(req.body || {});
      const profile = await projectSourcesService.completeOnboarding({
        organizationId: req.orgId,
        projectId: req.project.id,
        onboardingStep: body.step,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: profile });
    })
  );

  return router;
}
