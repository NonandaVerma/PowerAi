import { Router } from 'express';
import { z } from 'zod';
import { REALTIME_EVENTS } from '@powerai/shared-schemas';
import { decryptCredentials } from '../../config/crypto.js';
import {
  asyncHandler,
  BadRequestError,
  NotFoundError,
} from '../../middleware/errorHandler.js';

const linkRepoSchema = z.object({
  provider: z.enum(['GITHUB', 'GITLAB', 'LOCAL']).default('GITHUB'),
  cloneUrl: z.string().min(1),
  owner: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  defaultBranch: z.string().default('main'),
});

function parseRepoSlug(cloneUrl) {
  const cleaned = cloneUrl.replace(/\.git$/, '').replace(/\/$/, '');
  const parts = cleaned.split(/[/:]/).filter(Boolean);
  if (parts.length >= 2) {
    return { owner: parts[parts.length - 2], name: parts[parts.length - 1] };
  }
  return { owner: 'local', name: parts[0] || 'repository' };
}

export function createIntelligenceRouter({
  prisma,
  auth,
  audit,
  aiClient,
  eventBus,
  knowledgeService = null,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/repositories/github-browse',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const ghIntegration = await prisma.integration.findFirst({
        where: {
          organizationId: req.orgId,
          provider: 'GITHUB',
          status: { in: ['CONNECTED', 'CONFIGURED'] },
        },
        orderBy: [{ lastVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      });
      if (!ghIntegration) {
        throw new BadRequestError(
          'No connected GitHub integration found. Add a GitHub token in Integrations first.'
        );
      }
      const creds = decryptCredentials(ghIntegration) || {};
      const token = creds.token || creds.accessToken;
      if (!token) {
        throw new BadRequestError('GitHub integration is missing an access token.');
      }

      const ghRes = await fetch('https://api.github.com/user/repos?sort=updated&per_page=30', {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PowerAI-Platform',
        },
      });
      if (!ghRes.ok) {
        throw new BadRequestError(`GitHub API returned ${ghRes.status}`);
      }
      const repos = await ghRes.json();
      res.json({
        success: true,
        data: repos.map((r) => ({
          id: String(r.id),
          fullName: r.full_name,
          owner: r.owner?.login,
          name: r.name,
          cloneUrl: r.clone_url,
          defaultBranch: r.default_branch,
          private: r.private,
          language: r.language,
        })),
      });
    })
  );

  router.post(
    '/projects/:projectId/repositories',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = linkRepoSchema.parse(req.body);
      const parsed = parseRepoSlug(body.cloneUrl);
      const owner = body.owner || parsed.owner;
      const name = body.name || parsed.name;

      const repo = await prisma.repository.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          provider: body.provider,
          owner,
          name,
          fullName: `${owner}/${name}`,
          cloneUrl: body.cloneUrl,
          defaultBranch: body.defaultBranch,
          syncStatus: 'IDLE',
        },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'REPOSITORY_LINKED',
        resourceType: 'repository',
        resourceId: repo.id,
        metadata: { fullName: repo.fullName, provider: body.provider },
      });

      res.status(201).json({ success: true, data: repo });
    })
  );

  router.post(
    '/projects/:projectId/analyze',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const repo = await prisma.repository.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      if (!repo) {
        throw new BadRequestError('Link a repository to this project before running analysis.');
      }

      const ghIntegration = await prisma.integration.findFirst({
        where: { organizationId: req.orgId, provider: 'GITHUB', status: 'CONNECTED' },
      });
      const githubToken = ghIntegration
        ? decryptCredentials(ghIntegration)?.token || null
        : null;

      await prisma.repository.update({
        where: { id: repo.id },
        data: { syncStatus: 'SYNCING' },
      });

      await eventBus.publish({
        event: REALTIME_EVENTS.ANALYSIS_STARTED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { repositoryId: repo.id, fullName: repo.fullName },
      });

      let analysis;
      try {
        analysis = await aiClient.analyzeRepository({
          organization_id: req.orgId,
          project_id: req.project.id,
          repository_id: repo.id,
          clone_url: repo.cloneUrl,
          provider: repo.provider,
          branch: repo.defaultBranch,
          github_token: githubToken,
          allow_external_llm: req.organization.allowExternalLlm,
        });
      } catch (err) {
        await prisma.repository.update({
          where: { id: repo.id },
          data: { syncStatus: 'FAILED' },
        });
        await eventBus.publish({
          event: REALTIME_EVENTS.ANALYSIS_FAILED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: { error: err.message },
        });
        throw err;
      }

      const profile = await prisma.applicationProfile.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          repositoryId: repo.id,
          commitSha: analysis.commit_sha || null,
          languages: analysis.languages || {},
          frameworks: analysis.frameworks || [],
          dependencies: analysis.dependencies || {},
          architectureSummary: analysis.architecture_summary || '',
          architectureType: analysis.architecture_type || 'WEB_APPLICATION',
          frontendModules: analysis.frontend_modules || [],
          backendModules: analysis.backend_modules || [],
          apiRoutes: analysis.api_routes || [],
          databaseEntities: analysis.database_entities || [],
          configFiles: analysis.config_files || [],
          externalServices: analysis.external_services || [],
          identifiedRisks: analysis.identified_risks || [],
          diagramMermaid: analysis.diagram_mermaid || null,
        },
      });

      // Persist Knowledge Graph components and edges
      const keyToId = new Map();
      for (const comp of analysis.components || []) {
        const created = await prisma.architectureComponent.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            profileId: profile.id,
            componentType: comp.component_type,
            name: comp.name,
            filePath: comp.file_path || null,
            symbolName: comp.symbol_name || null,
            layer: comp.layer,
            metadata: comp.metadata || {},
          },
        });
        keyToId.set(comp.key, created.id);
      }

      for (const rel of analysis.relationships || []) {
        const sourceId = keyToId.get(rel.source_key);
        const targetId = keyToId.get(rel.target_key);
        if (sourceId && targetId) {
          await prisma.architectureRelationship.create({
            data: {
              organizationId: req.orgId,
              projectId: req.project.id,
              profileId: profile.id,
              sourceComponentId: sourceId,
              targetComponentId: targetId,
              relationshipType: rel.relationship_type,
              evidenceFile: rel.evidence_file || null,
              evidenceLine: rel.evidence_line || null,
              confidence: rel.confidence ?? 0.9,
            },
          });
        }
      }

      // Persist initial verified code findings discovered during ingestion
      const createdFindings = [];
      for (const f of analysis.initial_findings || []) {
        const savedFinding = await prisma.engineeringFinding.create({
          data: {
            organizationId: req.orgId,
            projectId: req.project.id,
            sourceModule: f.source_module || 'CODE_INTELLIGENCE',
            category: f.category || 'STATIC_ANALYSIS',
            severity: f.severity || 'MEDIUM',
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
        createdFindings.push(savedFinding);
      }

      if (knowledgeService) {
        if (typeof aiClient?.indexKnowledgeGraph === 'function') {
          await knowledgeService
            .indexProjectKnowledge({
              projectId: req.project.id,
              organizationId: req.orgId,
              repositoryId: repo.id,
              userId: req.user.id,
              triggerSource: 'ANALYZE_TRIGGER',
              mode: 'INCREMENTAL',
            })
            .catch(() => null);
        }
        if (createdFindings.length > 0 && typeof knowledgeService.syncStaticFindingEntities === 'function') {
          await knowledgeService
            .syncStaticFindingEntities({
              projectId: req.project.id,
              organizationId: req.orgId,
              findings: createdFindings,
            })
            .catch(() => null);
        }
      }

      await prisma.repository.update({
        where: { id: repo.id },
        data: {
          syncStatus: 'READY',
          lastCommitSha: analysis.commit_sha || null,
          lastSyncedAt: new Date(),
        },
      });

      await prisma.project.update({
        where: { id: req.project.id },
        data: { healthScore: analysis.health_score ?? 82 },
      });

      await eventBus.publish({
        event: REALTIME_EVENTS.ANALYSIS_COMPLETED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { profileId: profile.id, commitSha: analysis.commit_sha },
      });

      res.status(201).json({ success: true, data: profile });
    })
  );

  router.get(
    '/projects/:projectId/profile',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const profile = await prisma.applicationProfile.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { analyzedAt: 'desc' },
      });
      if (!profile) {
        throw new NotFoundError('No application profile generated yet. Analyze a repository first.');
      }
      res.json({ success: true, data: profile });
    })
  );

  router.get(
    '/projects/:projectId/knowledge-graph',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const latestProfile = await prisma.applicationProfile.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { analyzedAt: 'desc' },
      });
      if (!latestProfile) {
        return res.json({ success: true, data: { nodes: [], edges: [], profileId: null } });
      }
      const [nodes, edges] = await Promise.all([
        prisma.architectureComponent.findMany({
          where: { profileId: latestProfile.id, organizationId: req.orgId },
        }),
        prisma.architectureRelationship.findMany({
          where: { profileId: latestProfile.id, organizationId: req.orgId },
        }),
      ]);
      res.json({
        success: true,
        data: { profileId: latestProfile.id, nodes, edges },
      });
    })
  );

  return router;
}
