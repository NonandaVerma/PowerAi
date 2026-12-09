import { Router } from 'express';
import { z } from 'zod';
import {
  EVENT_SCHEMA_VERSION,
  KNOWLEDGE_PROVENANCES,
  KNOWLEDGE_VALIDITY_STATUSES,
  MEMORY_CATEGORIES,
  REALTIME_EVENTS,
} from '@powerai/shared-schemas';
import { asyncHandler, NotFoundError } from '../../middleware/errorHandler.js';

const indexBodySchema = z.object({
  mode: z.enum(['INCREMENTAL', 'FULL']).default('INCREMENTAL'),
});

const patchEntitySchema = z.object({
  provenance: z.enum(KNOWLEDGE_PROVENANCES).optional(),
  validityStatus: z.enum(KNOWLEDGE_VALIDITY_STATUSES).optional(),
  moduleName: z.string().max(120).optional().nullable(),
  summary: z.string().max(1000).optional(),
  humanNotes: z.string().max(2000).optional(),
});

const patchRelSchema = z.object({
  provenance: z.enum(KNOWLEDGE_PROVENANCES).optional(),
  validityStatus: z.enum(KNOWLEDGE_VALIDITY_STATUSES).optional(),
  note: z.string().max(1000).optional(),
});

const createMemorySchema = z.object({
  category: z.enum(MEMORY_CATEGORIES),
  memoryType: z.string().min(2).max(120).default('HUMAN_NOTE'),
  title: z.string().min(3).max(300),
  content: z.record(z.any()).default({}),
  moduleName: z.string().max(120).optional().nullable(),
  relatedFilePaths: z.array(z.string()).default([]),
  relatedEntityKeys: z.array(z.string()).default([]),
});

const patchMemorySchema = z.object({
  action: z.enum(['CONFIRM', 'CORRECT', 'MARK_OUTDATED', 'INVALIDATE']).default('CORRECT'),
  note: z.string().max(2000).optional(),
  title: z.string().min(3).max(300).optional(),
  content: z.record(z.any()).optional(),
  moduleName: z.string().max(120).optional().nullable(),
  validityStatus: z.enum(KNOWLEDGE_VALIDITY_STATUSES).optional(),
});

export function createKnowledgeRouter({
  prisma,
  auth,
  audit,
  eventBus,
  knowledgeService,
  memoryService,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  router.get(
    '/projects/:projectId/knowledge/overview',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const [entities, relationships, latestSnap, memories, latestProfile] = await Promise.all([
        prisma.knowledgeEntity.findMany({ where: { projectId: req.project.id, organizationId: req.orgId } }),
        prisma.knowledgeRelationship.findMany({ where: { projectId: req.project.id, organizationId: req.orgId } }),
        prisma.knowledgeIndexSnapshot.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.engineeringMemory.findMany({ where: { projectId: req.project.id, organizationId: req.orgId } }),
        prisma.applicationProfile.findFirst({
          where: { projectId: req.project.id, organizationId: req.orgId },
          orderBy: { analyzedAt: 'desc' },
        }),
      ]);

      const currentEntities = entities.filter((e) => e.validityStatus === 'CURRENT');
      const byType = {};
      for (const e of currentEntities) {
        byType[e.entityType] = (byType[e.entityType] || 0) + 1;
      }

      const memByCat = {};
      for (const m of memories) {
        memByCat[m.category] = (memByCat[m.category] || 0) + 1;
      }

      res.json({
        success: true,
        data: {
          projectId: req.project.id,
          analysisMode: req.project.analysisMode || 'SOURCE_CODE_ONLY',
          lastIndexedSnapshot: latestSnap || null,
          latestProfileId: latestProfile?.id || null,
          counts: {
            totalEntities: entities.length,
            currentEntities: currentEntities.length,
            invalidatedEntities: entities.filter((e) => e.validityStatus === 'INVALIDATED').length,
            staleOrHistoricalEntities: entities.filter((e) => e.validityStatus === 'HISTORICAL').length,
            totalRelationships: relationships.length,
            currentRelationships: relationships.filter((r) => r.validityStatus === 'CURRENT').length,
            totalMemories: memories.length,
            unresolvedMemories: memories.filter((m) => m.category === 'UNRESOLVED' && m.validityStatus === 'CURRENT').length,
            byEntityType: byType,
            byMemoryCategory: memByCat,
          },
        },
      });
    })
  );

  router.post(
    '/projects/:projectId/knowledge/index',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = indexBodySchema.parse(req.body || {});
      const out = await knowledgeService.indexProjectKnowledge({
        organizationId: req.orgId,
        projectId: req.project.id,
        mode: body.mode,
        actorUserId: req.user.id,
      });
      res.status(201).json({ success: true, data: out });
    })
  );

  router.get(
    '/projects/:projectId/knowledge/index-status',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const snapshots = await prisma.knowledgeIndexSnapshot.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
        take: 15,
      });
      res.json({
        success: true,
        data: {
          latest: snapshots[0] || null,
          history: snapshots,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/knowledge/entities',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 60)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(req.query.entityType ? { entityType: String(req.query.entityType) } : {}),
        ...(req.query.moduleName ? { moduleName: String(req.query.moduleName) } : {}),
        ...(req.query.validityStatus ? { validityStatus: String(req.query.validityStatus) } : {}),
        ...(req.query.provenance ? { provenance: String(req.query.provenance) } : {}),
      };

      const all = await prisma.knowledgeEntity.findMany({
        where,
        orderBy: [{ lastVerifiedAt: 'desc' }],
      });
      const q = String(req.query.q || '').trim().toLowerCase();
      const filtered = q
        ? all.filter(
            (e) =>
              e.name.toLowerCase().includes(q) ||
              (e.filePath || '').toLowerCase().includes(q) ||
              (e.moduleName || '').toLowerCase().includes(q) ||
              e.entityKey.toLowerCase().includes(q)
          )
        : all;

      res.json({
        success: true,
        data: {
          items: filtered.slice(offset, offset + limit),
          total: filtered.length,
          limit,
          offset,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/knowledge/entities/:entityId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const entity = await prisma.knowledgeEntity.findFirst({
        where: { id: req.params.entityId, projectId: req.project.id, organizationId: req.orgId },
        include: {
          outgoingRelations: { include: { targetEntity: true } },
          incomingRelations: { include: { sourceEntity: true } },
        },
      });
      if (!entity) throw new NotFoundError('Knowledge entity not found');

      const allMemories = await prisma.engineeringMemory.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        take: 100,
      });
      const relatedMemories = allMemories.filter(
        (m) =>
          (m.relatedEntityKeys || []).includes(entity.entityKey) ||
          (entity.filePath && (m.relatedFilePaths || []).includes(entity.filePath)) ||
          (entity.moduleName && m.moduleName === entity.moduleName)
      );

      res.json({
        success: true,
        data: {
          entity,
          relatedMemories,
        },
      });
    })
  );

  router.patch(
    '/projects/:projectId/knowledge/entities/:entityId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = patchEntitySchema.parse(req.body || {});
      const existing = await prisma.knowledgeEntity.findFirst({
        where: { id: req.params.entityId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('Knowledge entity not found');

      const prevMeta = existing.metadata || {};
      const nextMeta = {
        ...prevMeta,
        originalSummary: prevMeta.originalSummary ?? existing.summary,
        originalModuleName: prevMeta.originalModuleName ?? existing.moduleName,
        lastHumanFeedbackBy: req.user.id,
        lastHumanFeedbackAt: new Date().toISOString(),
      };

      const updated = await prisma.knowledgeEntity.update({
        where: { id: existing.id },
        data: {
          provenance: body.provenance || 'HUMAN_CONFIRMED',
          validityStatus: body.validityStatus || existing.validityStatus,
          moduleName: body.moduleName !== undefined ? body.moduleName : existing.moduleName,
          summary: body.summary !== undefined ? body.summary : existing.summary,
          humanNotes: body.humanNotes !== undefined ? body.humanNotes : existing.humanNotes,
          metadata: nextMeta,
          lastVerifiedAt: new Date(),
        },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'KNOWLEDGE_ENTITY_UPDATED',
        resourceType: 'knowledge_entity',
        resourceId: existing.id,
        metadata: body,
      });
      if (eventBus) {
        await eventBus.publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.KNOWLEDGE_GRAPH_UPDATED,
          organizationId: req.orgId,
          projectId: req.project.id,
          payload: { entityId: existing.id },
        });
      }

      res.json({ success: true, data: updated });
    })
  );

  router.get(
    '/projects/:projectId/knowledge/relationships',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(300, Math.max(1, Number(req.query.limit || 100)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(req.query.relationType ? { relationType: String(req.query.relationType) } : {}),
        ...(req.query.validityStatus ? { validityStatus: String(req.query.validityStatus) } : {}),
        ...(req.query.entityId
          ? {
              OR: [
                { sourceEntityId: String(req.query.entityId) },
                { targetEntityId: String(req.query.entityId) },
              ],
            }
          : {}),
      };
      const items = await prisma.knowledgeRelationship.findMany({
        where,
        include: { sourceEntity: true, targetEntity: true },
        orderBy: [{ lastVerifiedAt: 'desc' }],
        take: limit,
        skip: offset,
      });
      const total = await prisma.knowledgeRelationship.count({ where });
      res.json({ success: true, data: { items, total, limit, offset } });
    })
  );

  router.patch(
    '/projects/:projectId/knowledge/relationships/:relationshipId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = patchRelSchema.parse(req.body || {});
      const existing = await prisma.knowledgeRelationship.findFirst({
        where: { id: req.params.relationshipId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!existing) throw new NotFoundError('Knowledge relationship not found');

      const updated = await prisma.knowledgeRelationship.update({
        where: { id: existing.id },
        data: {
          provenance: body.provenance || 'HUMAN_CONFIRMED',
          validityStatus: body.validityStatus || existing.validityStatus,
          metadata: {
            ...(existing.metadata || {}),
            humanNote: body.note || '',
            reviewedBy: req.user.id,
            reviewedAt: new Date().toISOString(),
          },
          lastVerifiedAt: new Date(),
        },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'KNOWLEDGE_RELATIONSHIP_UPDATED',
        resourceType: 'knowledge_relationship',
        resourceId: existing.id,
        metadata: body,
      });

      res.json({ success: true, data: updated });
    })
  );

  router.get(
    '/projects/:projectId/knowledge/search',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const [entities, memories] = await Promise.all([
        prisma.knowledgeEntity.findMany({ where: { projectId: req.project.id, organizationId: req.orgId } }),
        prisma.engineeringMemory.findMany({ where: { projectId: req.project.id, organizationId: req.orgId } }),
      ]);
      const matchedEntities = q
        ? entities.filter(
            (e) =>
              e.name.toLowerCase().includes(q) ||
              (e.filePath || '').toLowerCase().includes(q) ||
              (e.moduleName || '').toLowerCase().includes(q) ||
              (e.summary || '').toLowerCase().includes(q)
          )
        : entities;
      const matchedMemories = q
        ? memories.filter(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              (m.moduleName || '').toLowerCase().includes(q) ||
              JSON.stringify(m.content || {}).toLowerCase().includes(q)
          )
        : memories;
      res.json({
        success: true,
        data: {
          entities: matchedEntities.slice(0, 30),
          memories: matchedMemories.slice(0, 30),
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/memory',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const where = {
        projectId: req.project.id,
        organizationId: req.orgId,
        ...(req.query.category ? { category: String(req.query.category) } : {}),
        ...(req.query.moduleName ? { moduleName: String(req.query.moduleName) } : {}),
        ...(req.query.validityStatus ? { validityStatus: String(req.query.validityStatus) } : {}),
        ...(req.query.verificationStatus ? { verificationStatus: String(req.query.verificationStatus) } : {}),
      };
      const all = await prisma.engineeringMemory.findMany({
        where,
        orderBy: [{ lastConfirmedAt: 'desc' }, { createdAt: 'desc' }],
      });
      const q = String(req.query.q || '').trim().toLowerCase();
      const filtered = q
        ? all.filter(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              (m.moduleName || '').toLowerCase().includes(q) ||
              JSON.stringify(m.content || {}).toLowerCase().includes(q)
          )
        : all;

      res.json({
        success: true,
        data: {
          items: filtered.slice(offset, offset + limit),
          total: filtered.length,
          limit,
          offset,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/memory/:memoryId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const item = await prisma.engineeringMemory.findFirst({
        where: { id: req.params.memoryId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!item) throw new NotFoundError('Engineering memory record not found');
      res.json({ success: true, data: item });
    })
  );

  router.post(
    '/projects/:projectId/memory',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createMemorySchema.parse(req.body || {});
      const record = await memoryService.recordMemory({
        organizationId: req.orgId,
        projectId: req.project.id,
        category: body.category,
        memoryType: body.memoryType,
        title: body.title,
        content: body.content,
        moduleName: body.moduleName || null,
        relatedFilePaths: body.relatedFilePaths,
        relatedEntityKeys: body.relatedEntityKeys,
        provenance: 'HUMAN_CONFIRMED',
        confidence: 0.96,
        verificationStatus: 'HUMAN_CONFIRMED',
        validityStatus: 'CURRENT',
        actorUserId: req.user.id,
      });
      res.status(201).json({ success: true, data: record });
    })
  );

  router.patch(
    '/projects/:projectId/memory/:memoryId',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = patchMemorySchema.parse(req.body || {});
      const updated = await memoryService.applyHumanCorrection({
        organizationId: req.orgId,
        projectId: req.project.id,
        memoryId: req.params.memoryId,
        action: body.action,
        note: body.note,
        updatedTitle: body.title || null,
        updatedContent: body.content || null,
        moduleName: body.moduleName !== undefined ? body.moduleName : null,
        validityStatus: body.validityStatus || null,
        actorUserId: req.user.id,
      });
      res.json({ success: true, data: updated });
    })
  );

  router.get(
    '/projects/:projectId/knowledge/context',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const filePaths = req.query.files ? String(req.query.files).split(',').filter(Boolean) : [];
      const moduleNames = req.query.modules ? String(req.query.modules).split(',').filter(Boolean) : [];
      const ctx = await knowledgeService.buildEngineeringContext({
        organizationId: req.orgId,
        projectId: req.project.id,
        filePaths,
        moduleNames,
        queryText: String(req.query.q || ''),
        suggestionId: req.query.suggestionId ? String(req.query.suggestionId) : null,
        findingId: req.query.findingId ? String(req.query.findingId) : null,
        taskId: req.query.taskId ? String(req.query.taskId) : null,
        limit: Math.min(25, Math.max(1, Number(req.query.limit || 12))),
      });
      res.json({ success: true, data: ctx });
    })
  );

  return router;
}
