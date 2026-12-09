import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { decryptCredentials } from '../../config/crypto.js';
import { BadRequestError, NotFoundError } from '../../middleware/errorHandler.js';
import { redactSensitiveObject } from '../integrations/contracts/integration.contract.js';

const ENTITY_VALID_ENUMS = new Set([
  'PROJECT',
  'MODULE',
  'SOURCE_FILE',
  'FUNCTION',
  'API_ENDPOINT',
  'DATABASE_ENTITY',
  'DEPENDENCY',
  'INFRASTRUCTURE',
  'TEST',
  'FINDING',
  'SUGGESTION',
  'SOLUTION',
  'EXECUTION',
  'DEPLOYMENT',
  'METRIC',
]);

const REL_VALID_ENUMS = new Set([
  'CONTAINS',
  'BELONGS_TO',
  'IMPORTS',
  'DEPENDS_ON',
  'CALLS',
  'EXPOSES',
  'USES',
  'READS_FROM',
  'WRITES_TO',
  'TESTED_BY',
  'AFFECTS',
  'RELATED_TO',
  'INTRODUCED_BY',
  'RESOLVED_BY',
  'DEPLOYED_IN',
  'SUPPORTED_BY',
]);

function normalizeTokens(text = '') {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length >= 3);
}

export function createKnowledgeGraphService({
  prisma,
  aiClient,
  memoryService,
  projectSourcesService = null,
  audit,
  eventBus,
}) {
  async function syncStaticFindingEntities({ organizationId, projectId, findings = [], commitSha = null }) {
    const fileEntities = await prisma.knowledgeEntity.findMany({
      where: { projectId, organizationId, entityType: 'SOURCE_FILE' },
    });
    const byFile = new Map(fileEntities.filter((e) => e.filePath).map((e) => [e.filePath, e]));

    for (const f of findings) {
      const eKey = `finding:${f.id}`;
      const entity = await prisma.knowledgeEntity.upsert({
        where: { projectId_entityKey: { projectId, entityKey: eKey } },
        update: {
          name: f.title,
          filePath: f.affectedFile || null,
          commitSha,
          sourceRecordType: 'EngineeringFinding',
          sourceRecordId: f.id,
          provenance: f.certaintyLevel === 'CONFIRMED' ? 'SOURCE_VERIFIED' : 'INFERRED',
          confidence: f.confidenceScore ?? 0.8,
          validityStatus: f.status === 'RESOLVED' || f.status === 'DISMISSED' ? 'HISTORICAL' : 'CURRENT',
          summary: f.description,
          lastVerifiedAt: new Date(),
        },
        create: {
          organizationId,
          projectId,
          entityKey: eKey,
          entityType: 'FINDING',
          name: f.title,
          filePath: f.affectedFile || null,
          layer: 'DOMAIN',
          commitSha,
          sourceRecordType: 'EngineeringFinding',
          sourceRecordId: f.id,
          provenance: f.certaintyLevel === 'CONFIRMED' ? 'SOURCE_VERIFIED' : 'INFERRED',
          extractionMethod: 'STATIC_FINDING_SYNC',
          confidence: f.confidenceScore ?? 0.8,
          validityStatus: f.status === 'RESOLVED' || f.status === 'DISMISSED' ? 'HISTORICAL' : 'CURRENT',
          summary: f.description,
        },
      });

      const targetFile = f.affectedFile ? byFile.get(f.affectedFile) : null;
      if (targetFile) {
        await prisma.knowledgeRelationship.upsert({
          where: {
            projectId_sourceEntityId_targetEntityId_relationType: {
              projectId,
              sourceEntityId: entity.id,
              targetEntityId: targetFile.id,
              relationType: 'AFFECTS',
            },
          },
          update: {
            validityStatus: f.status === 'RESOLVED' ? 'HISTORICAL' : 'CURRENT',
            evidenceFile: f.affectedFile,
            evidenceLine: f.startLine || null,
            lastVerifiedAt: new Date(),
          },
          create: {
            organizationId,
            projectId,
            sourceEntityId: entity.id,
            targetEntityId: targetFile.id,
            relationType: 'AFFECTS',
            provenance: 'SOURCE_VERIFIED',
            extractionMethod: 'FINDING_FILE_LINK',
            confidence: 0.92,
            validityStatus: f.status === 'RESOLVED' ? 'HISTORICAL' : 'CURRENT',
            evidenceFile: f.affectedFile,
            evidenceLine: f.startLine || null,
          },
        });
      }

      await memoryService.recordMemory({
        organizationId,
        projectId,
        memoryKey: `engineering:finding:${f.id}`,
        category: 'ENGINEERING',
        memoryType: f.category || 'ENGINEERING_FINDING',
        title: f.title,
        content: {
          findingId: f.id,
          severity: f.severity,
          category: f.category,
          status: f.status,
          affectedFile: f.affectedFile || null,
          startLine: f.startLine || null,
          technicalExplanation: f.technicalExplanation,
        },
        relatedEntityKeys: targetFile ? [eKey, targetFile.entityKey] : [eKey],
        relatedFilePaths: f.affectedFile ? [f.affectedFile] : [],
        moduleName: targetFile?.moduleName || null,
        provenance: f.certaintyLevel === 'CONFIRMED' ? 'SOURCE_VERIFIED' : 'INFERRED',
        confidence: f.confidenceScore ?? 0.85,
        verificationStatus: f.certaintyLevel === 'CONFIRMED' ? 'VERIFIED' : 'UNVERIFIED',
        validityStatus: f.status === 'RESOLVED' || f.status === 'DISMISSED' ? 'HISTORICAL' : 'CURRENT',
        commitSha,
      });
    }
  }

  async function indexProjectKnowledge({
    organizationId,
    projectId,
    mode = 'INCREMENTAL',
    actorUserId = null,
  }) {
    const project = await prisma.project.findFirst({ where: { id: projectId, organizationId } });
    if (!project) throw new NotFoundError('Project not found');

    const repo = await prisma.repository.findFirst({
      where: { projectId, organizationId },
      orderBy: { createdAt: 'desc' },
    });
    if (!repo) {
      throw new BadRequestError('Connect a repository to this project before indexing the Knowledge Graph.');
    }

    const [latestSnap, ghIntegration, sourceProfile] = await Promise.all([
      prisma.knowledgeIndexSnapshot.findFirst({
        where: { projectId, organizationId, status: 'COMPLETED' },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.integration.findFirst({
        where: { organizationId, provider: 'GITHUB', status: { in: ['CONNECTED', 'CONFIGURED'] } },
        orderBy: [{ lastVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      }),
      projectSourcesService
        ? projectSourcesService.getProjectDataSourceProfile({ projectId, organizationId }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const githubToken = ghIntegration ? decryptCredentials(ghIntegration)?.token || null : null;
    const effectiveMode = mode === 'FULL' || !latestSnap ? 'FULL' : 'INCREMENTAL';

    const idxRes = await aiClient.indexKnowledgeGraph({
      organization_id: organizationId,
      project_id: projectId,
      project_name: project.name,
      clone_url: repo.cloneUrl,
      provider: repo.provider,
      branch: repo.defaultBranch,
      github_token: githubToken,
      mode: effectiveMode,
      previous_file_hashes: effectiveMode === 'INCREMENTAL' ? latestSnap?.fileHashes || {} : {},
      previous_commit_sha: latestSnap?.commitSha || null,
    });

    const now = new Date();
    const deletedFiles = idxRes.deleted_files || [];
    const modifiedFiles = idxRes.modified_files || [];

    // 1. Mark deleted files & their functions/endpoints as INVALIDATED (preserving historical record!)
    if (deletedFiles.length > 0) {
      const deletedEntities = await prisma.knowledgeEntity.findMany({
        where: { projectId, organizationId, filePath: { in: deletedFiles } },
      });
      if (deletedEntities.length > 0) {
        const deletedIds = deletedEntities.map((e) => e.id);
        await prisma.knowledgeEntity.updateMany({
          where: { id: { in: deletedIds } },
          data: { validityStatus: 'INVALIDATED' },
        });
        await prisma.knowledgeRelationship.updateMany({
          where: {
            projectId,
            organizationId,
            OR: [{ sourceEntityId: { in: deletedIds } }, { targetEntityId: { in: deletedIds } }],
          },
          data: { validityStatus: 'INVALIDATED' },
        });
        const staleMemories = await prisma.engineeringMemory.findMany({
          where: { projectId, organizationId, validityStatus: 'CURRENT' },
        });
        const deletedSet = new Set(deletedFiles);
        const staleIds = staleMemories
          .filter(
            (m) =>
              Array.isArray(m.relatedFilePaths) && m.relatedFilePaths.some((f) => deletedSet.has(f))
          )
          .map((m) => m.id);
        if (staleIds.length > 0) {
          await prisma.engineeringMemory.updateMany({
            where: { id: { in: staleIds } },
            data: { validityStatus: 'HISTORICAL' },
          });
        }
      }
    }

    // 2. For modified files in incremental mode, mark prior SOURCE_VERIFIED outgoing relationships as HISTORICAL
    // so removed imports/endpoints don't stay falsely marked CURRENT when re-indexed below
    if (modifiedFiles.length > 0) {
      await prisma.knowledgeRelationship.updateMany({
        where: {
          projectId,
          organizationId,
          evidenceFile: { in: modifiedFiles },
          provenance: { not: 'HUMAN_CONFIRMED' },
          validityStatus: 'CURRENT',
        },
        data: { validityStatus: 'HISTORICAL' },
      });
    }

    // 3. Upsert extracted entities
    const keyToEntity = new Map();
    const existingEntities = await prisma.knowledgeEntity.findMany({
      where: { projectId, organizationId },
    });
    for (const ex of existingEntities) keyToEntity.set(ex.entityKey, ex);

    for (const cand of idxRes.entities || []) {
      const etype = ENTITY_VALID_ENUMS.has(cand.entity_type) ? cand.entity_type : 'SOURCE_FILE';
      const existing = keyToEntity.get(cand.entity_key);
      // Do not overwrite explicit human-confirmed summary/notes
      const preserveHuman = existing?.provenance === 'HUMAN_CONFIRMED';

      const upserted = await prisma.knowledgeEntity.upsert({
        where: { projectId_entityKey: { projectId, entityKey: cand.entity_key } },
        update: {
          entityType: etype,
          name: cand.name,
          moduleName: cand.module_name || existing?.moduleName || null,
          filePath: cand.file_path || existing?.filePath || null,
          symbolName: cand.symbol_name || existing?.symbolName || null,
          layer: cand.layer || existing?.layer || null,
          contentHash: cand.content_hash || existing?.contentHash || null,
          commitSha: idxRes.commit_sha || cand.commit_sha || null,
          provenance: preserveHuman ? existing.provenance : cand.provenance || 'SOURCE_VERIFIED',
          extractionMethod: cand.extraction_method || 'STATIC_AST',
          confidence: preserveHuman ? existing.confidence : cand.confidence ?? 0.9,
          validityStatus: 'CURRENT',
          summary: preserveHuman ? existing.summary : cand.summary || existing?.summary || null,
          metadata: redactSensitiveObject(cand.metadata || {}),
          lastVerifiedAt: now,
        },
        create: {
          organizationId,
          projectId,
          entityKey: cand.entity_key,
          entityType: etype,
          name: cand.name,
          moduleName: cand.module_name || null,
          filePath: cand.file_path || null,
          symbolName: cand.symbol_name || null,
          layer: cand.layer || null,
          contentHash: cand.content_hash || null,
          commitSha: idxRes.commit_sha || cand.commit_sha || null,
          provenance: cand.provenance || 'SOURCE_VERIFIED',
          extractionMethod: cand.extraction_method || 'STATIC_AST',
          confidence: cand.confidence ?? 0.9,
          validityStatus: 'CURRENT',
          summary: cand.summary || null,
          metadata: redactSensitiveObject(cand.metadata || {}),
          firstObservedAt: now,
          lastVerifiedAt: now,
        },
      });
      keyToEntity.set(upserted.entityKey, upserted);
    }

    // 4. Upsert extracted relationships
    for (const rel of idxRes.relationships || []) {
      const src = keyToEntity.get(rel.source_key);
      const tgt = keyToEntity.get(rel.target_key);
      if (!src || !tgt) continue;
      const rtype = REL_VALID_ENUMS.has(rel.relation_type) ? rel.relation_type : 'RELATED_TO';
      const existingRel = await prisma.knowledgeRelationship.findUnique({
        where: {
          projectId_sourceEntityId_targetEntityId_relationType: {
            projectId,
            sourceEntityId: src.id,
            targetEntityId: tgt.id,
            relationType: rtype,
          },
        },
      });
      // Do not reactivate if a human explicitly invalidated an incorrect edge
      if (existingRel?.provenance === 'HUMAN_CONFIRMED' && existingRel?.validityStatus === 'INVALIDATED') {
        continue;
      }

      await prisma.knowledgeRelationship.upsert({
        where: {
          projectId_sourceEntityId_targetEntityId_relationType: {
            projectId,
            sourceEntityId: src.id,
            targetEntityId: tgt.id,
            relationType: rtype,
          },
        },
        update: {
          provenance: existingRel?.provenance === 'HUMAN_CONFIRMED' ? 'HUMAN_CONFIRMED' : rel.provenance || 'SOURCE_VERIFIED',
          extractionMethod: rel.extraction_method || 'STATIC_AST',
          confidence: rel.confidence ?? 0.85,
          validityStatus: 'CURRENT',
          evidenceFile: rel.evidence_file || null,
          evidenceLine: rel.evidence_line || null,
          commitSha: idxRes.commit_sha || rel.commit_sha || null,
          lastVerifiedAt: now,
        },
        create: {
          organizationId,
          projectId,
          sourceEntityId: src.id,
          targetEntityId: tgt.id,
          relationType: rtype,
          provenance: rel.provenance || 'SOURCE_VERIFIED',
          extractionMethod: rel.extraction_method || 'STATIC_AST',
          confidence: rel.confidence ?? 0.85,
          validityStatus: 'CURRENT',
          evidenceFile: rel.evidence_file || null,
          evidenceLine: rel.evidence_line || null,
          commitSha: idxRes.commit_sha || rel.commit_sha || null,
          firstObservedAt: now,
          lastVerifiedAt: now,
        },
      });
    }

    // 5. Link existing Findings in DB to Knowledge Graph entities & memory
    const dbFindings = await prisma.engineeringFinding.findMany({
      where: { projectId, organizationId },
      take: 100,
    });
    await syncStaticFindingEntities({
      organizationId,
      projectId,
      findings: dbFindings,
      commitSha: idxRes.commit_sha || null,
    });

    const totalEntities = await prisma.knowledgeEntity.count({
      where: { projectId, organizationId, validityStatus: 'CURRENT' },
    });
    const totalRels = await prisma.knowledgeRelationship.count({
      where: { projectId, organizationId, validityStatus: 'CURRENT' },
    });

    const analysisMode = sourceProfile?.analysisMode || project.analysisMode || 'SOURCE_CODE_ONLY';
    const combinedLimitations = [
      ...(idxRes.limitations || []),
      ...(sourceProfile?.missingContext || []),
    ];

    const snapshot = await prisma.knowledgeIndexSnapshot.create({
      data: {
        organizationId,
        projectId,
        repositoryId: repo.id,
        mode: effectiveMode,
        status: 'COMPLETED',
        commitSha: idxRes.commit_sha || null,
        previousCommitSha: latestSnap?.commitSha || null,
        analysisMode,
        filesDiscovered: idxRes.files_discovered || 0,
        filesIndexed: idxRes.files_indexed || 0,
        filesModified: idxRes.files_modified || 0,
        filesDeleted: idxRes.files_deleted || 0,
        entitiesCount: totalEntities,
        relationshipsCount: totalRels,
        fileHashes: idxRes.file_hashes || {},
        summary: idxRes.summary || '',
        limitations: combinedLimitations,
        startedAt: now,
        completedAt: new Date(),
      },
    });

    // Record architecture summary memory & unresolved gaps memory
    await memoryService.recordMemory({
      organizationId,
      projectId,
      memoryKey: `architecture:snapshot:${projectId}`,
      category: 'ARCHITECTURE',
      memoryType: 'REPOSITORY_GRAPH_INDEX',
      title: `Repository Knowledge Snapshot (${idxRes.files_discovered} files, mode=${analysisMode})`,
      content: {
        snapshotId: snapshot.id,
        commitSha: idxRes.commit_sha || null,
        entitiesCount: totalEntities,
        relationshipsCount: totalRels,
        analysisMode,
        limitations: combinedLimitations,
      },
      provenance: 'SOURCE_VERIFIED',
      confidence: 0.94,
      verificationStatus: 'VERIFIED',
      validityStatus: 'CURRENT',
      commitSha: idxRes.commit_sha || null,
    });

    if (combinedLimitations.length > 0) {
      await memoryService.recordMemory({
        organizationId,
        projectId,
        memoryKey: `unresolved:evidence-gaps:${projectId}`,
        category: 'UNRESOLVED',
        memoryType: 'EVIDENCE_LIMITATIONS',
        title: `Knowledge & Evidence Limitations (${analysisMode})`,
        content: {
          analysisMode,
          limitations: combinedLimitations,
        },
        provenance: 'SOURCE_VERIFIED',
        confidence: 0.95,
        verificationStatus: 'VERIFIED',
        validityStatus: 'CURRENT',
        commitSha: idxRes.commit_sha || null,
      });
    }

    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: `KNOWLEDGE_GRAPH_${effectiveMode}_INDEXED`,
        resourceType: 'knowledge_index_snapshot',
        resourceId: snapshot.id,
        metadata: {
          commitSha: idxRes.commit_sha || null,
          filesDiscovered: idxRes.files_discovered,
          filesModified: idxRes.files_modified,
          filesDeleted: idxRes.files_deleted,
        },
      });
    }

    if (eventBus) {
      await eventBus
        .publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.KNOWLEDGE_INDEX_COMPLETED,
          organizationId,
          projectId,
          payload: {
            snapshotId: snapshot.id,
            mode: effectiveMode,
            entitiesCount: totalEntities,
            relationshipsCount: totalRels,
            commitSha: idxRes.commit_sha || null,
          },
        })
        .catch(() => {});
    }

    return {
      snapshot,
      delta: {
        mode: effectiveMode,
        added: idxRes.added_files || [],
        modified: modifiedFiles,
        deleted: deletedFiles,
      },
    };
  }

  /**
   * EngineeringContextBuilder (Section 7):
   * Deterministic bounded retrieval combining Knowledge Graph structure, historical Memory,
   * decisions, failed attempts, test coverage, operational telemetry & missing evidence caveats.
   */
  async function buildEngineeringContext({
    organizationId,
    projectId,
    filePaths = [],
    moduleNames = [],
    queryText = '',
    suggestionId = null,
    findingId = null,
    taskId = null,
    limit = 12,
  }) {
    const project = await prisma.project.findFirst({ where: { id: projectId, organizationId } });
    if (!project) throw new NotFoundError('Project not found');

    const [entities, relationships, memories, findings, suggestions, solutions, tasks, tests, reflections, latestSnap, sourceProfile] =
      await Promise.all([
        prisma.knowledgeEntity.findMany({ where: { projectId, organizationId } }),
        prisma.knowledgeRelationship.findMany({ where: { projectId, organizationId } }),
        prisma.engineeringMemory.findMany({ where: { projectId, organizationId } }),
        prisma.engineeringFinding.findMany({ where: { projectId, organizationId }, orderBy: { createdAt: 'desc' }, take: 50 }),
        prisma.suggestion.findMany({ where: { projectId, organizationId }, orderBy: { createdAt: 'desc' }, take: 30 }),
        prisma.solutionProposal.findMany({ where: { projectId, organizationId }, orderBy: { createdAt: 'desc' }, take: 30 }),
        prisma.engineeringTask.findMany({ where: { projectId, organizationId }, orderBy: { createdAt: 'desc' }, take: 20 }),
        prisma.testExecution.findMany({ where: { projectId, organizationId }, orderBy: { executedAt: 'desc' }, take: 15 }),
        prisma.reflectionReport.findMany({ where: { projectId, organizationId }, orderBy: { createdAt: 'desc' }, take: 10 }),
        prisma.knowledgeIndexSnapshot.findFirst({ where: { projectId, organizationId }, orderBy: { createdAt: 'desc' } }),
        projectSourcesService
          ? projectSourcesService.getProjectDataSourceProfile({ projectId, organizationId }).catch(() => null)
          : Promise.resolve(null),
      ]);

    const tokens = new Set([
      ...normalizeTokens(queryText),
      ...filePaths.flatMap((fp) => normalizeTokens(fp)),
      ...moduleNames.flatMap((mn) => normalizeTokens(mn)),
    ]);
    const fileSet = new Set(filePaths.map((f) => String(f).replace(/^\//, '')));
    const modSet = new Set(moduleNames.map((m) => String(m).toLowerCase()));

    function scoreRecord({ name = '', moduleName = '', filePath = '', summary = '', validityStatus = 'CURRENT', confidence = 0.7, id = '' }) {
      let s = 0;
      if (filePath && fileSet.has(filePath)) s += 50;
      if (moduleName && modSet.has(String(moduleName).toLowerCase())) s += 35;
      if ((findingId && id === findingId) || (suggestionId && id === suggestionId) || (taskId && id === taskId)) s += 60;
      const hay = `${name} ${moduleName} ${filePath} ${summary}`.toLowerCase();
      for (const tok of tokens) {
        if (hay.includes(tok)) s += 10;
      }
      if (validityStatus === 'CURRENT') s += 6;
      else if (validityStatus === 'HISTORICAL') s += 3;
      else if (validityStatus === 'INVALIDATED') s -= 15;
      s += (confidence || 0) * 4;
      return s;
    }

    // Score & bound Knowledge Entities
    const scoredEntities = entities
      .filter((e) => e.validityStatus !== 'INVALIDATED')
      .map((e) => ({ entity: e, score: scoreRecord(e) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.entity);

    const selectedEntityIds = new Set(scoredEntities.map((e) => e.id));
    const entityById = new Map(entities.map((e) => [e.id, e]));

    const relevantPaths = relationships
      .filter(
        (r) =>
          r.validityStatus !== 'INVALIDATED' &&
          (selectedEntityIds.has(r.sourceEntityId) || selectedEntityIds.has(r.targetEntityId))
      )
      .slice(0, limit * 2)
      .map((r) => ({
        id: r.id,
        relationType: r.relationType,
        sourceKey: entityById.get(r.sourceEntityId)?.entityKey || r.sourceEntityId,
        sourceName: entityById.get(r.sourceEntityId)?.name || '',
        targetKey: entityById.get(r.targetEntityId)?.entityKey || r.targetEntityId,
        targetName: entityById.get(r.targetEntityId)?.name || '',
        evidenceFile: r.evidenceFile,
        evidenceLine: r.evidenceLine,
        provenance: r.provenance,
        confidence: r.confidence,
        validityStatus: r.validityStatus,
      }));

    // Score & bound Engineering Memory (strictly capped)
    const scoredMemories = memories
      .filter((m) => m.validityStatus !== 'INVALIDATED')
      .map((m) => ({
        memory: m,
        score: scoreRecord({
          name: m.title,
          moduleName: m.moduleName || '',
          filePath: (m.relatedFilePaths || [])[0] || '',
          summary: JSON.stringify(m.content || {}).slice(0, 300),
          validityStatus: m.validityStatus,
          confidence: m.confidence,
        }),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.memory);

    const relatedModules = Array.from(
      new Set(scoredEntities.map((e) => e.moduleName).filter(Boolean))
    );

    const staleOrOutdatedFacts = [
      ...entities
        .filter((e) => e.validityStatus === 'INVALIDATED' || e.validityStatus === 'HISTORICAL')
        .slice(0, 5)
        .map((e) => ({ type: 'ENTITY', key: e.entityKey, name: e.name, validityStatus: e.validityStatus })),
      ...memories
        .filter((m) => m.validityStatus === 'SUPERSEDED' || m.validityStatus === 'HISTORICAL')
        .slice(0, 5)
        .map((m) => ({ type: 'MEMORY', key: m.memoryKey, title: m.title, validityStatus: m.validityStatus })),
    ];

    const unresolvedQuestions = memories
      .filter((m) => m.category === 'UNRESOLVED' && m.validityStatus === 'CURRENT')
      .slice(0, 8);

    return {
      projectId,
      analysisMode: sourceProfile?.analysisMode || project.analysisMode || 'SOURCE_CODE_ONLY',
      indexFreshness: latestSnap
        ? {
            snapshotId: latestSnap.id,
            commitSha: latestSnap.commitSha,
            indexedAt: latestSnap.completedAt || latestSnap.createdAt,
            filesDiscovered: latestSnap.filesDiscovered,
            entitiesCount: latestSnap.entitiesCount,
          }
        : null,
      relevantEntities: scoredEntities.map((e) => ({
        id: e.id,
        entityKey: e.entityKey,
        entityType: e.entityType,
        name: e.name,
        moduleName: e.moduleName,
        filePath: e.filePath,
        provenance: e.provenance,
        confidence: e.confidence,
        validityStatus: e.validityStatus,
        summary: e.summary,
      })),
      relatedModules,
      relationshipPaths: relevantPaths,
      historicalMemories: scoredMemories,
      historicalFindings: findings.slice(0, limit).map((f) => ({
        id: f.id,
        title: f.title,
        category: f.category,
        severity: f.severity,
        status: f.status,
        affectedFile: f.affectedFile,
        startLine: f.startLine,
        certaintyLevel: f.certaintyLevel,
      })),
      previousSuggestions: suggestions.slice(0, limit).map((s) => ({
        id: s.id,
        dedupeKey: s.dedupeKey,
        status: s.status,
        severity: s.severity,
        problemStatement: s.problemStatement,
        affectedComponents: s.affectedComponents,
      })),
      previousSolutions: solutions.slice(0, limit).map((sol) => ({
        id: sol.id,
        title: sol.title,
        category: sol.category,
        status: sol.status,
        affectedFiles: sol.affectedFiles,
        isRecommended: sol.isRecommended,
      })),
      executionHistory: tasks.slice(0, 10).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        branchName: t.branchName,
        resultingCommitSha: t.resultingCommitSha,
        errorDetails: t.errorDetails,
      })),
      testOutcomes: tests.slice(0, 8),
      operationalHistory: reflections.slice(0, 6).map((r) => ({
        id: r.id,
        overallOutcome: r.overallOutcome,
        productOutcome: r.productOutcome,
        summary: r.summary,
      })),
      unresolvedQuestions,
      staleOrOutdatedFacts,
      sourceFreshness: sourceProfile?.categoryAvailability || {},
      missingContext: sourceProfile?.missingContext || [],
    };
  }

  return {
    indexProjectKnowledge,
    syncStaticFindingEntities,
    buildEngineeringContext,
  };
}
