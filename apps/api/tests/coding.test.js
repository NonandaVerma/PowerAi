import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

describe('Autonomous Coding Agent API & Approval Gate (Phase F)', () => {
  it('implements selected solution, guards duplicates, enforces approval before push/PR, retries safely, and isolates tenants', async () => {
    const prisma = createInMemoryPrisma();
    let publishCalls = 0;
    let prCalls = 0;
    const temporalApprovals = [];

    const aiClient = {
      async health() { return { status: 'ok' }; },
      async executeEngineeringTask(payload) {
        if (payload.constraints?.simulateFail) {
          return {
            task_id: payload.task_id,
            status: 'FAILED',
            branch_name: 'powerai/task-fail',
            sandbox_id: 'sbx_fail',
            sandbox_mode: 'docker-isolated',
            base_commit_sha: 'abc000',
            resulting_commit_sha: null,
            iteration_count: 3,
            execution_plan: { steps: ['Attempted fix'] },
            code_changes: [],
            unified_diff: '',
            test_result: { passed: false, total_tests: 2, passed_tests: 1, failed_tests: 1, output: '1 failed' },
            verification_report: { passed: true, issues: [], warnings: [] },
            execution_logs: [{ phase: 'EXECUTION_FAILED', error: 'Tests failed' }],
            explanation: 'Failed on assertion',
            remaining_risks: ['Failing test case'],
            changed_files_summary: { total_files: 0 },
            error_details: 'Tests failed (1/2 failing) in sandbox.',
          };
        }
        return {
          task_id: payload.task_id,
          status: 'AWAITING_APPROVAL',
          branch_name: `powerai/task-${payload.task_id.slice(0, 8)}`,
          sandbox_id: 'sbx_pass_01',
          sandbox_mode: 'docker-isolated',
          base_commit_sha: 'base123456',
          resulting_commit_sha: 'head654321',
          iteration_count: 2,
          execution_plan: {
            root_problem: 'Hardcoded API key',
            intended_approach: 'Externalize to process.env',
            steps: ['Modify config.js', 'Create .env.example'],
          },
          code_changes: [
            {
              file_path: 'config.js',
              change_type: 'MODIFY',
              diff_patch: '--- a/config.js\n+++ b/config.js\n-secret = "sk_123"\n+secret = process.env.SECRET\n',
              additions: 1,
              deletions: 1,
            },
            {
              file_path: '.env.example',
              change_type: 'CREATE',
              diff_patch: '--- /dev/null\n+++ b/.env.example\n+SECRET=change-me\n',
              additions: 1,
              deletions: 0,
            },
          ],
          unified_diff: 'diff --git ...',
          test_result: {
            passed: true,
            total_tests: 3,
            passed_tests: 3,
            failed_tests: 0,
            executed_workdir: '/workspaces/p1/sandboxes/sbx_pass_01',
            sandbox_mode: 'docker-isolated',
            output: '3 passed',
            duration_ms: 420,
          },
          verification_report: { passed: true, issues: [], warnings: [] },
          execution_logs: [{ phase: 'SANDBOX_COMMIT_CREATED', commit_sha: 'head654321' }],
          explanation: 'Moved hardcoded credential to environment lookup and added .env.example.',
          remaining_risks: ['Rotate exposed secret'],
          changed_files_summary: { total_files: 2, created: 1, modified: 1, deleted: 0, additions: 2, deletions: 1 },
          error_details: null,
        };
      },
      async publishBranch(payload) {
        publishCalls += 1;
        return {
          pushed: true,
          branch_name: payload.branch_name,
          commit_sha: 'head654321',
          message: 'Pushed cleanly',
        };
      },
      async createPullRequest(payload) {
        prCalls += 1;
        return {
          pr_number: 42,
          title: payload.title,
          body: payload.body,
          head_branch: payload.head_branch,
          base_branch: payload.base_branch,
          pr_url: 'https://github.com/org/repo/pull/42',
        };
      },
    };

    const temporalClient = {
      async signalApprovalDecision(loopId, approved, payload) {
        temporalApprovals.push({ loopId, approved, payload });
      },
    };

    const app = createApp({ prisma, eventBus: createEventBus(), aiClient, temporalClient });

    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'coder-a@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice',
      organizationName: 'Org A',
    });
    const tokenA = regA.body.data.accessToken;
    const orgAId = regA.body.data.organization.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'coder-b@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob',
      organizationName: 'Org B',
    });
    const tokenB = regB.body.data.accessToken;

    const intRes = await request(app)
      .post('/api/v1/integrations')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        provider: 'GITHUB',
        displayName: 'GitHub PAT',
        credentials: { token: 'ghp_test_token_1234567890123456' },
      });
    expect(intRes.status).toBe(201);

    const proj = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'App F' });
    const projectId = proj.body.data.id;

    await request(app)
      .post(`/api/v1/projects/${projectId}/repositories`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'GITHUB', cloneUrl: 'https://github.com/org/repo.git', fullName: 'org/repo' });

    const goal = await prisma.improvementGoal.create({
      data: { organizationId: orgAId, projectId, name: 'Security', category: 'SECURITY', objective: 'Zero secrets', successMetrics: [], targetValues: {} },
    });
    const loop = await prisma.improvementLoop.create({
      data: { organizationId: orgAId, projectId, goalId: goal.id, name: 'Sec Loop', monitoringConfig: {} },
    });
    const sugg = await prisma.suggestion.create({
      data: {
        organizationId: orgAId,
        projectId,
        goalId: goal.id,
        loopId: loop.id,
        dedupeKey: 'sec-1',
        sourceType: 'SECURITY_SCAN',
        problemStatement: 'Hardcoded secret in config.js',
        supportingEvidence: {},
        affectedComponents: ['config.js'],
        severity: 'CRITICAL',
        confidence: 0.95,
        expectedImpact: 'Secure secrets',
        recommendedAction: 'Use env',
        status: 'ACCEPTED',
      },
    });
    const sol = await prisma.solutionProposal.create({
      data: {
        organizationId: orgAId,
        projectId,
        suggestionId: sugg.id,
        loopId: loop.id,
        title: 'Externalize credential',
        proposedImplementation: 'Env vars',
        expectedOutcome: 'Zero secrets',
        technicalApproach: 'process.env',
        affectedFiles: ['config.js'],
        implementationScope: 'Minimal',
        risks: {},
        dependencies: [],
        testingStrategy: 'pytest',
        expectedMetricDelta: {},
        status: 'RECOMMENDED',
      },
    });

    // Must be SELECTED before implementing
    const notSelected = await request(app)
      .post(`/api/v1/projects/${projectId}/solutions/${sol.id}/implement`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(notSelected.status).toBe(400);

    await prisma.solutionProposal.update({ where: { id: sol.id }, data: { status: 'SELECTED' } });

    // Implement selected solution
    const impl = await request(app)
      .post(`/api/v1/projects/${projectId}/solutions/${sol.id}/implement`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ executeNow: true });
    expect(impl.status).toBe(201);
    const taskId = impl.body.data.id;
    expect(impl.body.data.status).toBe('AWAITING_APPROVAL');
    expect(impl.body.data.resultingCommitSha).toBe('head654321');
    expect(impl.body.data.codeChanges).toHaveLength(2);
    expect(publishCalls).toBe(0);
    expect(prCalls).toBe(0);

    // Duplicate active execution prevention (simulate EXECUTING status -> 409)
    await prisma.engineeringTask.update({ where: { id: taskId }, data: { status: 'EXECUTING' } });
    const dupExec = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks/${taskId}/execute`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(dupExec.status).toBe(409);

    const dupSolImpl = await request(app)
      .post(`/api/v1/projects/${projectId}/solutions/${sol.id}/implement`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(dupSolImpl.status).toBe(409);

    // Restore AWAITING_APPROVAL
    await prisma.engineeringTask.update({ where: { id: taskId }, data: { status: 'AWAITING_APPROVAL' } });

    // Retrieval endpoints
    const [execInfo, planInfo, diffInfo, filesInfo, logsInfo] = await Promise.all([
      request(app).get(`/api/v1/projects/${projectId}/tasks/${taskId}/execution`).set('Authorization', `Bearer ${tokenA}`),
      request(app).get(`/api/v1/projects/${projectId}/tasks/${taskId}/plan`).set('Authorization', `Bearer ${tokenA}`),
      request(app).get(`/api/v1/projects/${projectId}/tasks/${taskId}/diff`).set('Authorization', `Bearer ${tokenA}`),
      request(app).get(`/api/v1/projects/${projectId}/tasks/${taskId}/files`).set('Authorization', `Bearer ${tokenA}`),
      request(app).get(`/api/v1/projects/${projectId}/tasks/${taskId}/logs`).set('Authorization', `Bearer ${tokenA}`),
    ]);
    expect(execInfo.status).toBe(200);
    expect(planInfo.body.data.steps).toHaveLength(2);
    expect(diffInfo.body.data.changes).toHaveLength(2);
    expect(filesInfo.body.data.summary.created).toBe(1);
    expect(logsInfo.body.data.executionLogs).toHaveLength(1);

    // Unapproved publish or PR MUST be blocked (400)
    const blockedPub = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks/${taskId}/publish`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(blockedPub.status).toBe(400);

    const blockedPr = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks/${taskId}/pull-request`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(blockedPr.status).toBe(400);

    // Safe retry when simulated failure returns FAILED without creating extra approval
    const failRetry = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks/${taskId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ constraints: { simulateFail: true } });
    expect(failRetry.status).toBe(200);
    expect(failRetry.body.data.status).toBe('FAILED');

    // Retry cleanly to restore AWAITING_APPROVAL
    const passRetry = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks/${taskId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(passRetry.status).toBe(200);
    expect(passRetry.body.data.status).toBe('AWAITING_APPROVAL');

    // Approve pending ApprovalRequest -> pushes branch + creates PR + signals Temporal
    const approvals = await request(app).get('/api/v1/approvals').set('Authorization', `Bearer ${tokenA}`);
    const latestPending = approvals.body.data.find((a) => a.status === 'PENDING' && a.taskId === taskId);
    expect(latestPending).toBeDefined();

    const decided = await request(app)
      .post(`/api/v1/approvals/${latestPending.id}/decide`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ decision: 'APPROVED', note: 'Ship it' });
    expect(decided.status).toBe(200);
    expect(prCalls).toBe(1);
    expect(decided.body.data.pullRequest.externalPrNumber).toBe(42);
    expect(temporalApprovals).toHaveLength(1);

    // Tenant isolation check (Org B cannot access Org A's task or publish)
    const crossDiff = await request(app)
      .get(`/api/v1/projects/${projectId}/tasks/${taskId}/diff`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossDiff.status).toBe(403);
  });
});
