import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { temporalConfig } from '../config/temporal.config';
import {
  getProjectEngineeringContext,
  getWorkerPrisma,
  publishWorkerEvent,
  recordWorkerMemory,
} from '../services/db';

export async function executeCodingTaskActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
  executionId: string | null;
  suggestionId: string;
  solutionProposalId: string;
}): Promise<{
  taskId: string;
  status: 'AWAITING_APPROVAL' | 'FAILED';
  branchName: string | null;
  sandboxId: string | null;
  resultingCommitSha: string | null;
  alreadyExecuted: boolean;
}> {
  const prisma = getWorkerPrisma();

  // Idempotency check: prevent duplicate task/commit if activity retries after persistence
  if (input.executionId) {
    const existing = await prisma.engineeringTask.findFirst({
      where: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        loopExecutionId: input.executionId,
        solutionProposalId: input.solutionProposalId,
        status: { in: ['AWAITING_APPROVAL', 'APPROVED', 'PR_OPENED', 'COMPLETED'] },
      },
    });
    if (existing) {
      return {
        taskId: existing.id,
        status: 'AWAITING_APPROVAL',
        branchName: existing.branchName,
        sandboxId: existing.sandboxId,
        resultingCommitSha: existing.resultingCommitSha,
        alreadyExecuted: true,
      };
    }
  }

  const [solution, suggestion, repo, latestProfile, findings, loop, project] = await Promise.all([
    prisma.solutionProposal.findFirst({
      where: { id: input.solutionProposalId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.suggestion.findFirst({
      where: { id: input.suggestionId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.repository.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.applicationProfile.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { analyzedAt: 'desc' },
    }),
    prisma.engineeringFinding.findMany({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    prisma.improvementLoop.findFirst({
      where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.project.findFirst({
      where: { id: input.projectId, organizationId: input.organizationId },
      include: { organization: true },
    }),
  ]);

  if (!solution || !repo || !loop || !project) {
    return {
      taskId: '',
      status: 'FAILED',
      branchName: null,
      sandboxId: null,
      resultingCommitSha: null,
      alreadyExecuted: false,
    };
  }

  const task = await prisma.engineeringTask.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      solutionProposalId: solution.id,
      suggestionId: suggestion?.id || input.suggestionId,
      loopId: input.loopId,
      loopExecutionId: input.executionId,
      title: `Implement: ${solution.title}`.slice(0, 195),
      description: `${solution.proposedImplementation}\n\n${solution.technicalApproach}`.slice(0, 3900),
      autonomyLevel: project.autonomyLevel,
      status: 'EXECUTING',
      createdById: loop.createdById,
    },
  });

  if (input.executionId) {
    await prisma.loopExecution.updateMany({
      where: { id: input.executionId, loopId: input.loopId },
      data: { taskId: task.id, selectedSolutionId: solution.id },
    });
  }

  await prisma.loopEvent.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      loopId: input.loopId,
      executionId: input.executionId,
      eventType: 'CODING_STARTED',
      actorType: 'AGENT',
      summary: `Started autonomous coding execution for "${solution.title}"`,
      payload: { schemaVersion: EVENT_SCHEMA_VERSION, taskId: task.id, solutionProposalId: solution.id },
    },
  });

  const engineeringContext = await getProjectEngineeringContext(prisma, input.organizationId, input.projectId, {
    stage: 'coding',
    query: `${task.title} ${task.description}`,
    affectedFiles: [
      ...(Array.isArray(suggestion?.affectedComponents) ? (suggestion.affectedComponents as string[]) : []),
      ...(Array.isArray(solution?.affectedFiles) ? (solution.affectedFiles as string[]) : []),
    ],
  }).catch(() => null);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  let execResult: any = null;
  try {
    const resp = await fetch(`${temporalConfig.AI_ENGINE_URL}/internal/v1/engineering/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${temporalConfig.INTERNAL_SERVICE_TOKEN}`,
      },
      body: JSON.stringify({
        task_id: task.id,
        organization_id: input.organizationId,
        project_id: input.projectId,
        title: task.title,
        description: task.description,
        solution_proposal: solution,
        suggestion: suggestion || null,
        application_profile: latestProfile || null,
        engineering_context: engineeringContext,
        engineering_findings: findings,
        repository: {
          clone_url: repo.cloneUrl,
          provider: repo.provider,
          branch: repo.defaultBranch,
          full_name: repo.fullName,
        },
        autonomy_level: task.autonomyLevel,
        allow_external_llm: project.organization?.allowExternalLlm ?? true,
        max_iterations: 3,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`AI Engine coding failed (${resp.status}): ${errText}`);
    }
    execResult = await resp.json();
  } catch (err: any) {
    await prisma.engineeringTask.update({
      where: { id: task.id },
      data: { status: 'FAILED', errorDetails: err?.message || 'Coding execution failed' },
    });
    return {
      taskId: task.id,
      status: 'FAILED',
      branchName: null,
      sandboxId: null,
      resultingCommitSha: null,
      alreadyExecuted: false,
    };
  } finally {
    clearTimeout(timer);
  }

  for (const chg of execResult.code_changes || []) {
    await prisma.codeChange.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        taskId: task.id,
        filePath: chg.file_path,
        changeType: chg.change_type || 'MODIFY',
        diffPatch: chg.diff_patch,
        additions: chg.additions || 0,
        deletions: chg.deletions || 0,
      },
    });
  }

  if (execResult.test_result) {
    await prisma.testExecution.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        taskId: task.id,
        status: execResult.test_result.passed ? 'PASSED' : 'FAILED',
        totalTests: execResult.test_result.total_tests || 0,
        passedTests: execResult.test_result.passed_tests || 0,
        failedTests: execResult.test_result.failed_tests || 0,
        skippedTests: execResult.test_result.skipped_tests || 0,
        failureAnalysis: execResult.test_result.output ? { rawOutput: execResult.test_result.output } : undefined,
        durationMs: execResult.test_result.duration_ms || null,
      },
    });
  }

  const finalTaskStatus = execResult.status === 'FAILED' ? 'FAILED' : 'AWAITING_APPROVAL';
  await prisma.engineeringTask.update({
    where: { id: task.id },
    data: {
      status: finalTaskStatus,
      executionPlan: execResult.execution_plan || {},
      branchName: execResult.branch_name || null,
      sandboxId: execResult.sandbox_id || null,
      baseCommitSha: execResult.base_commit_sha || null,
      resultingCommitSha: execResult.resulting_commit_sha || null,
      iterationCount: execResult.iteration_count || 1,
      executionLogs: execResult.execution_logs || [],
      verificationReport: execResult.verification_report || {},
      explanation: execResult.explanation || '',
      remainingRisks: execResult.remaining_risks || [],
      changedFilesSummary: execResult.changed_files_summary || {},
      errorDetails: execResult.error_details || null,
    },
  });

  if (finalTaskStatus === 'AWAITING_APPROVAL') {
    await prisma.approvalRequest.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        taskId: task.id,
        actionType: 'CREATE_PR',
        summary: `Approve branch ${execResult.branch_name} (${(execResult.resulting_commit_sha || '').slice(0, 8)}) for "${task.title}"`,
        payloadPreview: {
          branchName: execResult.branch_name,
          sandboxId: execResult.sandbox_id,
          resultingCommitSha: execResult.resulting_commit_sha,
          filesChanged: (execResult.code_changes || []).length,
          testsPassed: execResult.test_result?.passed ?? null,
        },
        requestedByAgent: 'engineering',
      },
    });
  }

  await prisma.loopEvent.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      loopId: input.loopId,
      executionId: input.executionId,
      eventType: finalTaskStatus === 'FAILED' ? 'CODING_FAILED' : 'CODING_COMPLETED',
      actorType: 'AGENT',
      summary:
        finalTaskStatus === 'FAILED'
          ? `Coding execution failed for "${solution.title}"`
          : `Committed validated changes on ${execResult.branch_name} (${(execResult.resulting_commit_sha || '').slice(0, 8)}) awaiting approval`,
      payload: {
        schemaVersion: EVENT_SCHEMA_VERSION,
        taskId: task.id,
        branchName: execResult.branch_name,
        resultingCommitSha: execResult.resulting_commit_sha,
      },
    },
  });

  await publishWorkerEvent({
    schemaVersion: EVENT_SCHEMA_VERSION,
    event: finalTaskStatus === 'FAILED' ? REALTIME_EVENTS.CODING_FAILED : REALTIME_EVENTS.CODING_COMPLETED,
    organizationId: input.organizationId,
    projectId: input.projectId,
    payload: { taskId: task.id, loopId: input.loopId, status: finalTaskStatus },
  });

  await recordWorkerMemory(prisma, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    memoryKey: `execution:task:${task.id}`,
    category: 'EXECUTION',
    memoryType: finalTaskStatus === 'FAILED' ? 'CODING_EXECUTION_FAILED' : 'CODING_EXECUTION_SUCCEEDED',
    title: `${finalTaskStatus === 'FAILED' ? 'Failed' : 'Completed'} task: ${task.title}`,
    content: {
      taskId: task.id,
      status: finalTaskStatus,
      branchName: execResult.branch_name || null,
      commitSha: execResult.resulting_commit_sha || null,
      testsPassed: execResult.test_result?.passed ?? null,
      errorDetails: execResult.error_details || null,
    },
    provenance: 'SOURCE_VERIFIED',
    relatedFilePaths: (execResult.code_changes || []).map((c: any) => c.file_path).filter(Boolean),
    relatedEntityKeys: (execResult.code_changes || []).map((c: any) => `file:${c.file_path}`).filter(Boolean),
    loopId: input.loopId,
    taskId: task.id,
  });

  return {
    taskId: task.id,
    status: finalTaskStatus,
    branchName: execResult.branch_name || null,
    sandboxId: execResult.sandbox_id || null,
    resultingCommitSha: execResult.resulting_commit_sha || null,
    alreadyExecuted: false,
  };
}
