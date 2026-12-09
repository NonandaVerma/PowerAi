import crypto from 'node:crypto';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { NotFoundError } from '../../middleware/errorHandler.js';
import { redactSensitiveObject } from '../integrations/contracts/integration.contract.js';

export function createEngineeringMemoryService({ prisma, audit, eventBus }) {
  async function recordMemory({
    organizationId,
    projectId,
    memoryKey,
    category,
    memoryType,
    title,
    content = {},
    relatedEntityKeys = [],
    relatedFilePaths = [],
    moduleName = null,
    provenance = 'SOURCE_VERIFIED',
    confidence = 0.85,
    verificationStatus = 'VERIFIED',
    validityStatus = 'CURRENT',
    commitSha = null,
    loopId = null,
    suggestionId = null,
    solutionId = null,
    executionId = null,
    taskId = null,
    reflectionId = null,
    supersedeKeys = [],
    metadata = {},
    actorUserId = null,
  }) {
    const cleanKey = memoryKey || `mem:${category.toLowerCase()}:${crypto.randomUUID().slice(0, 12)}`;
    const cleanContent = redactSensitiveObject(content);
    const cleanMetadata = redactSensitiveObject(metadata);
    const now = new Date();

    const record = await prisma.engineeringMemory.upsert({
      where: {
        projectId_memoryKey: {
          projectId,
          memoryKey: cleanKey,
        },
      },
      update: {
        category,
        memoryType,
        title,
        content: cleanContent,
        relatedEntityKeys,
        relatedFilePaths,
        moduleName,
        provenance,
        confidence,
        verificationStatus,
        validityStatus,
        commitSha,
        loopId,
        suggestionId,
        solutionId,
        executionId,
        taskId,
        reflectionId,
        metadata: cleanMetadata,
        lastConfirmedAt: now,
      },
      create: {
        organizationId,
        projectId,
        memoryKey: cleanKey,
        category,
        memoryType,
        title,
        content: cleanContent,
        relatedEntityKeys,
        relatedFilePaths,
        moduleName,
        provenance,
        confidence,
        verificationStatus,
        validityStatus,
        commitSha,
        loopId,
        suggestionId,
        solutionId,
        executionId,
        taskId,
        reflectionId,
        metadata: cleanMetadata,
        firstObservedAt: now,
        lastConfirmedAt: now,
      },
    });

    if (Array.isArray(supersedeKeys) && supersedeKeys.length > 0) {
      await prisma.engineeringMemory.updateMany({
        where: {
          projectId,
          organizationId,
          memoryKey: { in: supersedeKeys },
          id: { not: record.id },
        },
        data: {
          validityStatus: 'SUPERSEDED',
          supersededById: record.id,
        },
      });
    }

    if (eventBus) {
      await eventBus
        .publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.MEMORY_RECORDED,
          organizationId,
          projectId,
          payload: { memoryId: record.id, category, memoryType, title },
        })
        .catch(() => {});
    }

    if (actorUserId && audit) {
      await audit
        .log({
          organizationId,
          projectId,
          actorUserId,
          action: 'MEMORY_RECORDED',
          resourceType: 'engineering_memory',
          resourceId: record.id,
          metadata: { category, memoryType, provenance },
        })
        .catch(() => {});
    }

    return record;
  }

  async function applyHumanCorrection({
    organizationId,
    projectId,
    memoryId,
    action = 'CONFIRM',
    note,
    updatedTitle = null,
    updatedContent = null,
    moduleName = null,
    validityStatus = null,
    actorUserId,
  }) {
    const existing = await prisma.engineeringMemory.findFirst({
      where: { id: memoryId, projectId, organizationId },
    });
    if (!existing) throw new NotFoundError('Engineering memory record not found');

    const prevCorrections = Array.isArray(existing.humanCorrections) ? existing.humanCorrections : [];
    const correctionEntry = {
      id: crypto.randomUUID(),
      action,
      note: note || '',
      actorUserId,
      timestamp: new Date().toISOString(),
      previousTitle: existing.title,
      previousContent: existing.content,
      previousValidityStatus: existing.validityStatus,
      previousProvenance: existing.provenance,
    };

    const nextValidity =
      validityStatus ||
      (action === 'MARK_OUTDATED'
        ? 'HISTORICAL'
        : action === 'INVALIDATE'
          ? 'INVALIDATED'
          : existing.validityStatus);

    const nextVerification =
      action === 'CONFIRM' || action === 'CORRECT' ? 'HUMAN_CONFIRMED' : existing.verificationStatus;

    const updated = await prisma.engineeringMemory.update({
      where: { id: existing.id },
      data: {
        title: updatedTitle || existing.title,
        content: updatedContent ? redactSensitiveObject({ ...(existing.content || {}), ...updatedContent }) : existing.content,
        moduleName: moduleName !== null ? moduleName : existing.moduleName,
        provenance: action === 'CONFIRM' || action === 'CORRECT' ? 'HUMAN_CONFIRMED' : existing.provenance,
        verificationStatus: nextVerification,
        validityStatus: nextValidity,
        confidence: action === 'CONFIRM' ? Math.max(existing.confidence || 0.85, 0.95) : existing.confidence,
        humanCorrections: [...prevCorrections, correctionEntry],
        lastConfirmedAt: new Date(),
      },
    });

    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: `MEMORY_${action}`,
        resourceType: 'engineering_memory',
        resourceId: existing.id,
        metadata: { note, validityStatus: nextValidity },
      });
    }

    if (eventBus) {
      await eventBus
        .publish({
          schemaVersion: EVENT_SCHEMA_VERSION,
          event: REALTIME_EVENTS.MEMORY_UPDATED,
          organizationId,
          projectId,
          payload: { memoryId: updated.id, action, validityStatus: updated.validityStatus },
        })
        .catch(() => {});
    }

    return updated;
  }

  async function recordSuggestionDecision({ organizationId, projectId, suggestion, actorUserId }) {
    return recordMemory({
      organizationId,
      projectId,
      memoryKey: `decision:suggestion:${suggestion.id}`,
      category: 'DECISION',
      memoryType: suggestion.status === 'ACCEPTED' ? 'SUGGESTION_ACCEPTED' : 'SUGGESTION_DISMISSED',
      title: `${suggestion.status === 'ACCEPTED' ? 'Accepted' : 'Dismissed'} suggestion: ${suggestion.problemStatement}`,
      content: {
        suggestionId: suggestion.id,
        status: suggestion.status,
        severity: suggestion.severity,
        certaintyLevel: suggestion.certaintyLevel,
        relevantMetric: suggestion.relevantMetric,
        affectedComponents: suggestion.affectedComponents || [],
      },
      relatedEntityKeys: (suggestion.affectedComponents || []).map((c) => `file:${c}`),
      relatedFilePaths: (suggestion.affectedComponents || []).filter((c) => c.includes('/') || c.includes('.')),
      provenance: 'HUMAN_CONFIRMED',
      confidence: 0.95,
      verificationStatus: 'HUMAN_CONFIRMED',
      validityStatus: suggestion.status === 'ACCEPTED' ? 'CURRENT' : 'HISTORICAL',
      suggestionId: suggestion.id,
      loopId: suggestion.loopId || null,
      executionId: suggestion.executionId || null,
      actorUserId,
    });
  }

  async function recordSolutionDecision({ organizationId, projectId, solution, decision, reason = null, actorUserId }) {
    return recordMemory({
      organizationId,
      projectId,
      memoryKey: `decision:solution:${solution.id}`,
      category: 'DECISION',
      memoryType: decision === 'SELECTED' ? 'SOLUTION_SELECTED' : 'SOLUTION_REJECTED',
      title: `${decision === 'SELECTED' ? 'Selected' : 'Rejected'} solution: ${solution.title}`,
      content: {
        solutionId: solution.id,
        category: solution.category,
        decision,
        reason,
        approach: solution.proposedImplementation,
        affectedFiles: solution.affectedFiles || [],
      },
      relatedEntityKeys: (solution.affectedFiles || []).map((f) => `file:${f}`),
      relatedFilePaths: solution.affectedFiles || [],
      provenance: 'HUMAN_CONFIRMED',
      confidence: 0.96,
      verificationStatus: 'HUMAN_CONFIRMED',
      validityStatus: decision === 'SELECTED' ? 'CURRENT' : 'HISTORICAL',
      suggestionId: solution.suggestionId || null,
      solutionId: solution.id,
      loopId: solution.loopId || null,
      executionId: solution.executionId || null,
      actorUserId,
    });
  }

  async function recordTaskExecution({ organizationId, projectId, task, execResult, actorUserId }) {
    const failed = execResult.status === 'FAILED';
    const filesChanged = (execResult.code_changes || []).map((c) => c.file_path).filter(Boolean);
    return recordMemory({
      organizationId,
      projectId,
      memoryKey: `execution:task:${task.id}`,
      category: 'EXECUTION',
      memoryType: failed ? 'CODING_EXECUTION_FAILED' : 'CODING_EXECUTION_SUCCEEDED',
      title: `${failed ? 'Failed' : 'Completed'} coding task: ${task.title}`,
      content: {
        taskId: task.id,
        status: execResult.status,
        branchName: execResult.branch_name || null,
        commitSha: execResult.resulting_commit_sha || null,
        filesChanged,
        testsPassed: execResult.test_result?.passed ?? null,
        errorDetails: execResult.error_details || null,
      },
      relatedEntityKeys: filesChanged.map((f) => `file:${f}`),
      relatedFilePaths: filesChanged,
      provenance: 'SOURCE_VERIFIED',
      confidence: failed ? 0.9 : 0.95,
      verificationStatus: execResult.verification_report?.passed ? 'VERIFIED' : 'UNVERIFIED',
      validityStatus: 'CURRENT',
      commitSha: execResult.resulting_commit_sha || null,
      suggestionId: task.suggestionId || null,
      solutionId: task.solutionProposalId || null,
      executionId: task.loopExecutionId || null,
      taskId: task.id,
      actorUserId,
    });
  }

  async function recordReflectionOutcome({ organizationId, projectId, report, actorUserId }) {
    return recordMemory({
      organizationId,
      projectId,
      memoryKey: `operational:reflection:${report.id}`,
      category: 'OPERATIONAL',
      memoryType: 'REFLECTION_REPORT',
      title: `Reflection outcome (${report.overallOutcome}): ${report.summary?.slice(0, 120) || 'Evaluated execution'}`,
      content: {
        reportId: report.id,
        overallOutcome: report.overallOutcome,
        implementationOutcome: report.implementationOutcome,
        technicalOutcome: report.technicalOutcome,
        deploymentOutcome: report.deploymentOutcome,
        productOutcome: report.productOutcome,
        regressionsCount: Array.isArray(report.identifiedRegressions) ? report.identifiedRegressions.length : 0,
        limitations: report.limitations || [],
      },
      provenance: report.productOutcome === 'PRODUCT_IMPACT_UNVERIFIED' ? 'INFERRED' : 'INTEGRATION_IMPORTED',
      confidence: report.confidence ?? 0.7,
      verificationStatus: report.productOutcome === 'PRODUCT_IMPACT_UNVERIFIED' ? 'PARTIAL' : 'VERIFIED',
      validityStatus: 'CURRENT',
      loopId: report.improvementLoopId || null,
      executionId: report.loopExecutionId || null,
      taskId: report.engineeringTaskId || null,
      solutionId: report.solutionProposalId || null,
      reflectionId: report.id,
      actorUserId,
    });
  }

  return {
    recordMemory,
    applyHumanCorrection,
    recordSuggestionDecision,
    recordSolutionDecision,
    recordTaskExecution,
    recordReflectionOutcome,
  };
}
