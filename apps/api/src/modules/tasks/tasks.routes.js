import { Router } from 'express';
import { z } from 'zod';
import { EVENT_SCHEMA_VERSION, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { decryptCredentials } from '../../config/crypto.js';
import {
  asyncHandler,
  BadRequestError,
  ConflictError,
  NotFoundError,
} from '../../middleware/errorHandler.js';

const createTaskSchema = z.object({
  title: z.string().min(3).max(200).trim(),
  description: z.string().min(5).max(4000),
  findingId: z.string().uuid().optional(),
  recommendationId: z.string().uuid().optional(),
  solutionProposalId: z.string().uuid().optional(),
  suggestionId: z.string().uuid().optional(),
  loopId: z.string().uuid().optional(),
  loopExecutionId: z.string().uuid().optional(),
  autonomyLevel: z.number().int().min(1).max(4).optional(),
});

const executeBodySchema = z.object({
  maxIterations: z.number().int().min(1).max(5).default(3),
  constraints: z.record(z.unknown()).optional(),
});

const decideApprovalSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().max(1000).optional(),
});

const ACTIVE_EXECUTION_STATUSES = ['PLANNING', 'EXECUTING', 'TESTING'];

export function createTasksRouter({
  prisma,
  auth,
  audit,
  aiClient,
  eventBus,
  temporalClient = null,
  knowledgeService = null,
  memoryService = null,
}) {
  const router = Router();
  router.use(auth.requireAuth, auth.requireOrg);

  async function runTaskCodingExecution({ req, task, maxIterations = 3, constraints = {} }) {
    if (ACTIVE_EXECUTION_STATUSES.includes(task.status)) {
      throw new ConflictError(`Engineering task "${task.title}" already has an active coding execution.`);
    }

    const repo = await prisma.repository.findFirst({
      where: { projectId: req.project.id, organizationId: req.orgId },
      orderBy: { createdAt: 'desc' },
    });
    if (!repo) {
      throw new BadRequestError('Project has no linked repository for sandbox execution.');
    }

    await prisma.engineeringTask.update({
      where: { id: task.id },
      data: { status: 'EXECUTING', errorDetails: null },
    });

    await eventBus.publish({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: REALTIME_EVENTS.CODING_STARTED,
      organizationId: req.orgId,
      projectId: req.project.id,
      payload: { taskId: task.id, title: task.title },
    });

    const [ghIntegration, latestProfile, recentFindings, priorTasks] = await Promise.all([
      prisma.integration.findFirst({
        where: {
          organizationId: req.orgId,
          provider: 'GITHUB',
          status: { in: ['CONNECTED', 'CONFIGURED'] },
        },
        orderBy: [{ lastVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      }),
      prisma.applicationProfile.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { analyzedAt: 'desc' },
      }),
      prisma.engineeringFinding.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
      task.solutionProposalId
        ? prisma.engineeringTask.findMany({
            where: {
              projectId: req.project.id,
              organizationId: req.orgId,
              solutionProposalId: task.solutionProposalId,
              id: { not: task.id },
            },
            orderBy: { createdAt: 'desc' },
            take: 5,
          })
        : Promise.resolve([]),
    ]);

    const githubToken = ghIntegration ? decryptCredentials(ghIntegration)?.token || null : null;

    let knowledgeGraph = null;
    if (latestProfile) {
      const [nodes, edges] = await Promise.all([
        prisma.architectureComponent.findMany({
          where: { profileId: latestProfile.id, organizationId: req.orgId },
        }),
        prisma.architectureRelationship.findMany({
          where: { profileId: latestProfile.id, organizationId: req.orgId },
        }),
      ]);
      knowledgeGraph = { nodes, edges };
    }

    const affectedForContext = [
      ...(Array.isArray(task.suggestion?.affectedComponents) ? task.suggestion.affectedComponents : []),
      ...(Array.isArray(task.solutionProposal?.affectedFiles) ? task.solutionProposal.affectedFiles : []),
      ...(task.finding?.affectedFile ? [task.finding.affectedFile] : []),
    ];
    const engineeringContext = knowledgeService
      ? await knowledgeService
          .buildEngineeringContext({
            projectId: req.project.id,
            organizationId: req.orgId,
            queryText: `${task.title} ${task.description}`,
            filePaths: affectedForContext,
            taskId: task.id,
            suggestionId: task.suggestionId || null,
          })
          .catch(() => null)
      : null;

    let execResult;
    try {
      execResult = await aiClient.executeEngineeringTask({
        task_id: task.id,
        organization_id: req.orgId,
        project_id: req.project.id,
        title: task.title,
        description: task.description,
        finding: task.finding || null,
        solution_proposal: task.solutionProposal || null,
        suggestion: task.suggestion || null,
        application_profile: latestProfile || null,
        knowledge_graph: knowledgeGraph,
        engineering_context: engineeringContext,
        engineering_findings: recentFindings,
        previous_attempts: priorTasks.map((pt) => ({
          taskId: pt.id,
          status: pt.status,
          errorDetails: pt.errorDetails,
          branchName: pt.branchName,
        })),
        constraints,
        max_iterations: maxIterations,
        repository: {
          clone_url: repo.cloneUrl,
          provider: repo.provider,
          branch: repo.defaultBranch,
          full_name: repo.fullName,
        },
        github_token: githubToken,
        autonomy_level: task.autonomyLevel,
        allow_external_llm: req.organization.allowExternalLlm,
      });
    } catch (err) {
      await prisma.engineeringTask.update({
        where: { id: task.id },
        data: { status: 'FAILED', errorDetails: err.message },
      });
      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'CODING_EXECUTION_FAILED',
        resourceType: 'engineering_task',
        resourceId: task.id,
        metadata: { error: err.message },
      });
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.CODING_FAILED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { taskId: task.id, error: err.message },
      });
      throw err;
    }

    if (prisma.codeChange.deleteMany) {
      await prisma.codeChange.deleteMany({
        where: { taskId: task.id, projectId: req.project.id, organizationId: req.orgId },
      });
    }

    for (const change of execResult.code_changes || []) {
      await prisma.codeChange.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          taskId: task.id,
          filePath: change.file_path,
          changeType: change.change_type || 'MODIFY',
          diffPatch: change.diff_patch,
          additions: change.additions || 0,
          deletions: change.deletions || 0,
        },
      });
    }

    if (execResult.test_result) {
      await prisma.testExecution.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          taskId: task.id,
          status: execResult.test_result.passed ? 'PASSED' : 'FAILED',
          totalTests: execResult.test_result.total_tests || 0,
          passedTests: execResult.test_result.passed_tests || 0,
          failedTests: execResult.test_result.failed_tests || 0,
          skippedTests: execResult.test_result.skipped_tests || 0,
          failureAnalysis: execResult.test_result.output
            ? {
                rawOutput: execResult.test_result.output,
                executedWorkdir: execResult.test_result.executed_workdir || null,
                sandboxMode: execResult.test_result.sandbox_mode || null,
              }
            : null,
          durationMs: execResult.test_result.duration_ms || null,
        },
      });
    }

    const codingFailed = execResult.status === 'FAILED';
    const nextStatus = codingFailed ? 'FAILED' : 'AWAITING_APPROVAL';

    let approval = null;
    if (!codingFailed) {
      approval = await prisma.approvalRequest.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          taskId: task.id,
          actionType: 'CREATE_PR',
          summary: `Approve branch ${execResult.branch_name} (${(execResult.resulting_commit_sha || '').slice(0, 8) || 'local'}) for "${task.title}"`,
          payloadPreview: {
            branchName: execResult.branch_name,
            sandboxId: execResult.sandbox_id,
            baseCommitSha: execResult.base_commit_sha || null,
            resultingCommitSha: execResult.resulting_commit_sha || null,
            filesChanged: (execResult.code_changes || []).length,
            testsPassed: execResult.test_result?.passed ?? null,
            verificationPassed: execResult.verification_report?.passed ?? null,
          },
          requestedByAgent: 'engineering',
        },
      });
    }

    const updatedTask = await prisma.engineeringTask.update({
      where: { id: task.id },
      data: {
        status: nextStatus,
        executionPlan: execResult.execution_plan || {},
        branchName: execResult.branch_name,
        sandboxId: execResult.sandbox_id || null,
        baseCommitSha: execResult.base_commit_sha || null,
        resultingCommitSha: execResult.resulting_commit_sha || null,
        iterationCount: execResult.iteration_count || 1,
        executionLogs: execResult.execution_logs || [],
        verificationReport: execResult.verification_report || {},
        explanation: execResult.explanation || null,
        remainingRisks: execResult.remaining_risks || [],
        changedFilesSummary: execResult.changed_files_summary || {},
        errorDetails: execResult.error_details || null,
      },
      include: {
        finding: true,
        solutionProposal: true,
        suggestion: true,
        codeChanges: true,
        testExecutions: true,
        approvalRequests: true,
        pullRequests: true,
      },
    });

    if (memoryService) {
      await memoryService
        .recordTaskExecution({
          organizationId: req.orgId,
          projectId: req.project.id,
          task: updatedTask,
          execResult,
          actorUserId: req.user.id,
        })
        .catch(() => {});
    }

    await audit.log({
      organizationId: req.orgId,
      projectId: req.project.id,
      actorUserId: req.user.id,
      action: codingFailed ? 'CODING_EXECUTION_FAILED' : 'CODING_EXECUTION_COMPLETED',
      resourceType: 'engineering_task',
      resourceId: task.id,
      metadata: {
        branchName: execResult.branch_name,
        sandboxId: execResult.sandbox_id,
        resultingCommitSha: execResult.resulting_commit_sha,
        iterationCount: execResult.iteration_count,
        testsPassed: execResult.test_result?.passed ?? null,
      },
    });

    await eventBus.publish({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: codingFailed
        ? REALTIME_EVENTS.CODING_FAILED
        : approval
          ? REALTIME_EVENTS.APPROVAL_REQUIRED
          : REALTIME_EVENTS.CODING_COMPLETED,
      organizationId: req.orgId,
      projectId: req.project.id,
      payload: {
        taskId: task.id,
        approvalId: approval?.id || null,
        status: nextStatus,
        summary: approval?.summary || execResult.error_details || task.title,
      },
    });

    return updatedTask;
  }

  router.get(
    '/projects/:projectId/tasks',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const tasks = await prisma.engineeringTask.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        include: {
          finding: true,
          solutionProposal: true,
          suggestion: true,
          codeChanges: true,
          testExecutions: true,
          approvalRequests: true,
          pullRequests: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: tasks });
    })
  );

  router.post(
    '/projects/:projectId/tasks',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = createTaskSchema.parse(req.body);
      let solution = null;
      if (body.solutionProposalId) {
        solution = await prisma.solutionProposal.findFirst({
          where: {
            id: body.solutionProposalId,
            projectId: req.project.id,
            organizationId: req.orgId,
          },
        });
        if (!solution) throw new NotFoundError('Referenced solution proposal not found');
      }

      const task = await prisma.engineeringTask.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          findingId: body.findingId || null,
          recommendationId: body.recommendationId || null,
          solutionProposalId: solution?.id || null,
          suggestionId: body.suggestionId || solution?.suggestionId || null,
          loopId: body.loopId || solution?.loopId || null,
          loopExecutionId: body.loopExecutionId || solution?.executionId || null,
          title: body.title,
          description: body.description,
          autonomyLevel: body.autonomyLevel ?? req.project.autonomyLevel,
          createdById: req.user.id,
        },
      });

      if (body.findingId) {
        await prisma.engineeringFinding.updateMany({
          where: { id: body.findingId, projectId: req.project.id },
          data: { status: 'TASK_CREATED' },
        });
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'ENGINEERING_TASK_CREATED',
        resourceType: 'engineering_task',
        resourceId: task.id,
      });

      res.status(201).json({ success: true, data: task });
    })
  );

  // Start coding implementation directly from a selected SolutionProposal (with duplicate active guard)
  router.post(
    '/projects/:projectId/solutions/:solutionId/implement',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const solution = await prisma.solutionProposal.findFirst({
        where: {
          id: req.params.solutionId,
          projectId: req.project.id,
          organizationId: req.orgId,
        },
        include: { suggestion: true },
      });
      if (!solution) throw new NotFoundError('Solution proposal not found');
      if (solution.status !== 'SELECTED') {
        throw new BadRequestError(
          `Solution proposal must be SELECTED before autonomous coding execution (current status: ${solution.status})`
        );
      }

      const existingTasks = await prisma.engineeringTask.findMany({
        where: {
          projectId: req.project.id,
          organizationId: req.orgId,
          solutionProposalId: solution.id,
        },
      });
      const activeExisting = existingTasks.find((t) => ACTIVE_EXECUTION_STATUSES.includes(t.status));
      if (activeExisting) {
        throw new ConflictError('An active coding execution already exists for this solution proposal.');
      }

      const body = z
        .object({
          executeNow: z.boolean().default(true),
          maxIterations: z.number().int().min(1).max(5).default(3),
        })
        .parse(req.body || {});

      const task = await prisma.engineeringTask.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          solutionProposalId: solution.id,
          suggestionId: solution.suggestionId,
          loopId: solution.loopId || null,
          loopExecutionId: solution.executionId || null,
          title: `Implement: ${solution.title}`.slice(0, 195),
          description: `${solution.proposedImplementation}\n\n${solution.technicalApproach}`.slice(0, 3900),
          autonomyLevel: req.project.autonomyLevel,
          createdById: req.user.id,
        },
        include: { finding: true, solutionProposal: true, suggestion: true },
      });

      if (!body.executeNow) {
        return res.status(201).json({ success: true, data: task });
      }

      const updated = await runTaskCodingExecution({
        req,
        task,
        maxIterations: body.maxIterations,
      });
      res.status(201).json({ success: true, data: updated });
    })
  );

  router.get(
    '/projects/:projectId/tasks/:taskId',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: {
          finding: true,
          solutionProposal: true,
          suggestion: true,
          codeChanges: true,
          testExecutions: true,
          approvalRequests: true,
          pullRequests: true,
        },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      res.json({ success: true, data: task });
    })
  );

  router.get(
    '/projects/:projectId/tasks/:taskId/execution',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: {
          testExecutions: true,
          approvalRequests: true,
          pullRequests: true,
        },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      res.json({
        success: true,
        data: {
          taskId: task.id,
          status: task.status,
          sandboxId: task.sandboxId,
          branchName: task.branchName,
          baseCommitSha: task.baseCommitSha,
          resultingCommitSha: task.resultingCommitSha,
          iterationCount: task.iterationCount,
          verificationReport: task.verificationReport,
          explanation: task.explanation,
          remainingRisks: task.remainingRisks,
          errorDetails: task.errorDetails,
          publishedAt: task.publishedAt,
          testExecutions: task.testExecutions,
          approvalRequests: task.approvalRequests,
          pullRequests: task.pullRequests,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/tasks/:taskId/plan',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      res.json({ success: true, data: task.executionPlan || {} });
    })
  );

  router.get(
    '/projects/:projectId/tasks/:taskId/diff',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { codeChanges: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      const unifiedDiff = (task.codeChanges || []).map((c) => c.diffPatch).join('\n');
      res.json({
        success: true,
        data: {
          taskId: task.id,
          branchName: task.branchName,
          baseCommitSha: task.baseCommitSha,
          resultingCommitSha: task.resultingCommitSha,
          changes: task.codeChanges || [],
          unifiedDiff,
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/tasks/:taskId/files',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { codeChanges: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      res.json({
        success: true,
        data: {
          summary: task.changedFilesSummary || {},
          files: (task.codeChanges || []).map((c) => ({
            id: c.id,
            filePath: c.filePath,
            changeType: c.changeType,
            additions: c.additions,
            deletions: c.deletions,
            reviewStatus: c.reviewStatus,
          })),
        },
      });
    })
  );

  router.get(
    '/projects/:projectId/tasks/:taskId/logs',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { testExecutions: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      res.json({
        success: true,
        data: {
          executionLogs: task.executionLogs || [],
          testLogs: (task.testExecutions || []).map((t) => ({
            id: t.id,
            status: t.status,
            durationMs: t.durationMs,
            failureAnalysis: t.failureAnalysis,
            executedAt: t.executedAt,
          })),
        },
      });
    })
  );

  router.post(
    '/projects/:projectId/tasks/:taskId/execute',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = executeBodySchema.parse(req.body || {});
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { finding: true, solutionProposal: true, suggestion: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');

      const updatedTask = await runTaskCodingExecution({
        req,
        task,
        maxIterations: body.maxIterations,
        constraints: body.constraints || {},
      });
      res.json({ success: true, data: updatedTask });
    })
  );

  router.post(
    '/projects/:projectId/tasks/:taskId/retry',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = executeBodySchema.parse(req.body || {});
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { finding: true, solutionProposal: true, suggestion: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');
      if (ACTIVE_EXECUTION_STATUSES.includes(task.status)) {
        throw new ConflictError('Cannot retry a task with an active coding execution in progress.');
      }
      if (!['FAILED', 'CANCELLED', 'PENDING', 'AWAITING_APPROVAL'].includes(task.status)) {
        throw new BadRequestError(`Task in status ${task.status} cannot be retried.`);
      }

      const retried = await runTaskCodingExecution({
        req,
        task,
        maxIterations: body.maxIterations,
        constraints: body.constraints || {},
      });
      res.json({ success: true, data: retried });
    })
  );

  router.post(
    '/projects/:projectId/tasks/:taskId/publish',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { approvalRequests: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');

      const hasApprovedGate = (task.approvalRequests || []).some((ap) => ap.status === 'APPROVED');
      if (!hasApprovedGate) {
        throw new BadRequestError(
          'Explicit human approval is required before pushing any branch to GitHub.'
        );
      }

      if (!task.sandboxId || !task.branchName) {
        throw new BadRequestError('Task does not have a committed sandbox branch to publish.');
      }

      const repo = await prisma.repository.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      const ghIntegration = await prisma.integration.findFirst({
        where: {
          organizationId: req.orgId,
          provider: 'GITHUB',
          status: { in: ['CONNECTED', 'CONFIGURED'] },
        },
        orderBy: [{ lastVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      });
      const githubToken = ghIntegration ? decryptCredentials(ghIntegration)?.token || null : null;
      if (!repo || repo.provider !== 'GITHUB' || !githubToken) {
        throw new BadRequestError(
          'Connected GitHub integration and GITHUB repository are required to publish branch.'
        );
      }

      const pubRes = await aiClient.publishBranch({
        task_id: task.id,
        project_id: req.project.id,
        sandbox_id: task.sandboxId,
        branch_name: task.branchName,
        base_branch: repo.defaultBranch,
        clone_url: repo.cloneUrl,
        github_token: githubToken,
      });

      const updated = await prisma.engineeringTask.update({
        where: { id: task.id },
        data: {
          publishedAt: new Date(),
          status: task.status === 'AWAITING_APPROVAL' ? 'APPROVED' : task.status,
        },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'BRANCH_PUBLISHED',
        resourceType: 'engineering_task',
        resourceId: task.id,
        metadata: { branchName: task.branchName, commitSha: pubRes.commit_sha },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.BRANCH_PUBLISHED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { taskId: task.id, branchName: task.branchName, commitSha: pubRes.commit_sha },
      });

      res.json({ success: true, data: { task: updated, publish: pubRes } });
    })
  );

  router.post(
    '/projects/:projectId/tasks/:taskId/pull-request',
    auth.requireProject,
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const task = await prisma.engineeringTask.findFirst({
        where: { id: req.params.taskId, projectId: req.project.id, organizationId: req.orgId },
        include: { approvalRequests: true },
      });
      if (!task) throw new NotFoundError('Engineering task not found');

      const hasApprovedGate = (task.approvalRequests || []).some((ap) => ap.status === 'APPROVED');
      if (!hasApprovedGate) {
        throw new BadRequestError(
          'Explicit human approval is required before creating a GitHub Pull Request.'
        );
      }

      const repo = await prisma.repository.findFirst({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      const ghIntegration = await prisma.integration.findFirst({
        where: {
          organizationId: req.orgId,
          provider: 'GITHUB',
          status: { in: ['CONNECTED', 'CONFIGURED'] },
        },
        orderBy: [{ lastVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      });
      const githubToken = ghIntegration ? decryptCredentials(ghIntegration)?.token || null : null;
      if (!repo || repo.provider !== 'GITHUB' || !githubToken) {
        throw new BadRequestError(
          'Connected GitHub integration and GITHUB repository are required to open a Pull Request.'
        );
      }

      const prRes = await aiClient.createPullRequest({
        task_id: task.id,
        project_id: req.project.id,
        sandbox_id: task.sandboxId || null,
        repository_full_name: repo.fullName,
        clone_url: repo.cloneUrl,
        head_branch: task.branchName || `powerai/task-${task.id.slice(0, 8)}`,
        base_branch: repo.defaultBranch,
        title: task.title,
        body: task.explanation ? `${task.description}\n\n---\n${task.explanation}` : task.description,
        github_token: githubToken,
      });

      const pr = await prisma.pullRequest.create({
        data: {
          organizationId: req.orgId,
          projectId: req.project.id,
          repositoryId: repo.id,
          taskId: task.id,
          externalPrNumber: prRes.pr_number,
          title: prRes.title,
          body: prRes.body,
          headBranch: prRes.head_branch,
          baseBranch: prRes.base_branch,
          prUrl: prRes.pr_url,
          createdByUserId: req.user.id,
        },
      });

      await prisma.engineeringTask.update({
        where: { id: task.id },
        data: { status: 'PR_OPENED', publishedAt: task.publishedAt || new Date() },
      });

      await audit.log({
        organizationId: req.orgId,
        projectId: req.project.id,
        actorUserId: req.user.id,
        action: 'PR_CREATED',
        resourceType: 'pull_request',
        resourceId: pr.id,
        metadata: { taskId: task.id, prUrl: pr.prUrl },
      });

      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.PR_CREATED,
        organizationId: req.orgId,
        projectId: req.project.id,
        payload: { taskId: task.id, pullRequestId: pr.id, prUrl: pr.prUrl },
      });

      res.status(201).json({ success: true, data: pr });
    })
  );

  router.get(
    '/approvals',
    asyncHandler(async (req, res) => {
      const approvals = await prisma.approvalRequest.findMany({
        where: { organizationId: req.orgId },
        include: {
          project: { select: { id: true, name: true } },
          task: {
            select: {
              id: true,
              title: true,
              branchName: true,
              resultingCommitSha: true,
              explanation: true,
              remainingRisks: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: approvals });
    })
  );

  router.post(
    '/approvals/:approvalId/decide',
    auth.requireRole('ENGINEER'),
    asyncHandler(async (req, res) => {
      const body = decideApprovalSchema.parse(req.body);
      const approval = await prisma.approvalRequest.findFirst({
        where: { id: req.params.approvalId, organizationId: req.orgId },
        include: { task: true },
      });
      if (!approval) throw new NotFoundError('Approval request not found');
      if (approval.status !== 'PENDING') {
        throw new BadRequestError('Approval request has already been decided');
      }

      const decided = await prisma.approvalRequest.update({
        where: { id: approval.id },
        data: {
          status: body.decision,
          decidedById: req.user.id,
          decisionNote: body.note || null,
          decidedAt: new Date(),
        },
      });

      if (approval.task?.loopId && temporalClient) {
        await temporalClient
          .signalApprovalDecision?.(approval.task.loopId, body.decision === 'APPROVED', {
            approvalId: approval.id,
            decidedById: req.user.id,
            note: body.note || '',
          })
          .catch(() => {});
      }

      let pullRequest = null;
      if (body.decision === 'APPROVED' && approval.taskId && approval.actionType === 'CREATE_PR') {
        const repo = await prisma.repository.findFirst({
          where: { projectId: approval.projectId, organizationId: req.orgId },
          orderBy: { createdAt: 'desc' },
        });
        const ghIntegration = await prisma.integration.findFirst({
          where: {
            organizationId: req.orgId,
            provider: 'GITHUB',
            status: { in: ['CONNECTED', 'CONFIGURED'] },
          },
          orderBy: [{ lastVerifiedAt: 'desc' }, { createdAt: 'desc' }],
        });
        const githubToken = ghIntegration ? decryptCredentials(ghIntegration)?.token || null : null;

        if (!githubToken || !repo || repo.provider !== 'GITHUB') {
          await prisma.engineeringTask.update({
            where: { id: approval.taskId },
            data: { status: 'APPROVED' },
          });
          await audit.log({
            organizationId: req.orgId,
            projectId: approval.projectId,
            actorUserId: req.user.id,
            action: 'APPROVAL_APPROVED',
            resourceType: 'approval_request',
            resourceId: approval.id,
          });
          return res.json({
            success: true,
            data: {
              approval: decided,
              pullRequest: null,
              message:
                'Approved! Connect a GitHub token in Integrations with repo write scope to push branches and open a live Pull Request.',
            },
          });
        }

        const prRes = await aiClient.createPullRequest({
          task_id: approval.taskId,
          project_id: approval.projectId,
          sandbox_id: approval.task?.sandboxId || null,
          repository_full_name: repo.fullName,
          clone_url: repo.cloneUrl,
          head_branch: approval.task?.branchName || `powerai/task-${approval.taskId.slice(0, 8)}`,
          base_branch: repo.defaultBranch,
          title: approval.task?.title || 'PowerAI Engineering Fix',
          body: approval.task?.explanation
            ? `${approval.task?.description || ''}\n\n---\n${approval.task.explanation}`
            : approval.task?.description || '',
          github_token: githubToken,
        });

        pullRequest = await prisma.pullRequest.create({
          data: {
            organizationId: req.orgId,
            projectId: approval.projectId,
            repositoryId: repo.id,
            taskId: approval.taskId,
            externalPrNumber: prRes.pr_number,
            title: prRes.title,
            body: prRes.body,
            headBranch: prRes.head_branch,
            baseBranch: prRes.base_branch,
            prUrl: prRes.pr_url,
            createdByUserId: req.user.id,
          },
        });

        await prisma.engineeringTask.update({
          where: { id: approval.taskId },
          data: { status: 'PR_OPENED', publishedAt: new Date() },
        });
      } else if (body.decision === 'REJECTED' && approval.taskId) {
        await prisma.engineeringTask.update({
          where: { id: approval.taskId },
          data: { status: 'CANCELLED' },
        });
      }

      await audit.log({
        organizationId: req.orgId,
        projectId: approval.projectId,
        actorUserId: req.user.id,
        action: `APPROVAL_${body.decision}`,
        resourceType: 'approval_request',
        resourceId: approval.id,
      });

      res.json({ success: true, data: { approval: decided, pullRequest } });
    })
  );

  router.get(
    '/projects/:projectId/pull-requests',
    auth.requireProject,
    asyncHandler(async (req, res) => {
      const prs = await prisma.pullRequest.findMany({
        where: { projectId: req.project.id, organizationId: req.orgId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: prs });
    })
  );

  return router;
}
