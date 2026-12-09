import { describe, expect, it } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { createEventBus } from '../src/config/redis.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

function createStubAiClient() {
  return {
    async health() {
      return { status: 'ok', service: 'powerai-ai-engine' };
    },
    async analyzeRepository() {
      return {
        commit_sha: 'abc123def',
        languages: { JavaScript: 12 },
        frameworks: ['Next.js', 'Express.js', 'MongoDB'],
        dependencies: { npm: { next: '14.2.0', express: '4.19.0' } },
        architecture_type: 'FULLSTACK_MODULAR_MONOREPO',
        architecture_summary: 'Next.js frontend connected to Express REST API and MongoDB models.',
        frontend_modules: [{ name: 'LoginForm', file: 'src/components/LoginForm.jsx' }],
        backend_modules: [{ name: 'auth', file: 'src/routes/auth.js' }],
        api_routes: [{ method: 'POST', path: '/api/auth/login', file: 'src/routes/auth.js', line: 3 }],
        database_entities: [{ name: 'User', source: 'src/models/User.js', orm: 'Mongoose' }],
        config_files: ['package.json'],
        external_services: ['MongoDB'],
        identified_risks: [],
        diagram_mermaid: 'flowchart LR\n N0-->N1',
        health_score: 88,
        components: [
          { key: 'ui:login', component_type: 'UI_COMPONENT', name: 'LoginForm', layer: 'FRONTEND' },
          { key: 'route:login', component_type: 'API_ROUTE', name: 'POST /api/auth/login', layer: 'API' },
        ],
        relationships: [
          { source_key: 'ui:login', target_key: 'route:login', relationship_type: 'CALLS', confidence: 0.95 },
        ],
        initial_findings: [
          {
            source_module: 'SECURITY',
            category: 'CODE_INJECTION_RISK',
            severity: 'HIGH',
            title: 'Unsafe eval() in auth.js:4',
            description: 'eval() invoked with request body expression.',
            technical_explanation: 'Allows arbitrary JS execution.',
            affected_file: 'src/routes/auth.js',
            start_line: 4,
            end_line: 4,
            evidence: { rule: 'UNSAFE_EXECUTION' },
            confidence_score: 0.92,
            certainty_level: 'CONFIRMED',
            recommended_resolution: 'Remove eval() and parse expression safely.',
          },
        ],
      };
    },
    async runSupervisor(payload) {
      return {
        session_id: payload.session_id,
        status: 'COMPLETED',
        final_summary: 'Identified 1 verified high-severity security finding in src/routes/auth.js:4.',
        executions: [
          {
            agent_key: 'code_analysis',
            task_id: 'task_test_1',
            status: 'COMPLETED',
            model_provider: 'deterministic',
            duration_ms: 12,
          },
        ],
        findings: [],
      };
    },
    async executeEngineeringTask(payload) {
      return {
        task_id: payload.task_id,
        branch_name: `powerai/task-${payload.task_id.slice(0, 8)}`,
        sandbox_id: 'sbx_test123',
        sandbox_mode: 'docker-isolated',
        execution_plan: { steps: ['Create branch', 'Patch file', 'Run tests'] },
        code_changes: [
          {
            file_path: 'src/routes/auth.js',
            change_type: 'MODIFY',
            diff_patch: '--- a/src/routes/auth.js\n+++ b/src/routes/auth.js\n- eval(req.body.expr)\n+ parseSafe(req.body.expr)',
            additions: 1,
            deletions: 1,
          },
        ],
        test_result: { passed: true, total_tests: 5, passed_tests: 5, failed_tests: 0, duration_ms: 140 },
      };
    },
    async runTests() {
      return { passed: true, total_tests: 5, passed_tests: 5, failed_tests: 0, duration_ms: 100 };
    },
    async runSecurityScan() {
      return { findings: [] };
    },
  };
}

describe('PowerAI Control Plane API Integration', () => {
  it('supports auth, tenant isolation, encrypted integrations, repo intelligence, agents & task approval gate', async () => {
    const prisma = createInMemoryPrisma();
    const eventBus = createEventBus();
    const app = createApp({ prisma, eventBus, aiClient: createStubAiClient() });

    // 1. Health check
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.data.service).toBe('powerai-api');

    // 2. Register User A & Org A
    const regA = await request(app).post('/api/v1/auth/register').send({
      email: 'alice@powerai.dev',
      password: 'Password123!',
      fullName: 'Alice Engineer',
      organizationName: 'Alpha Org',
    });
    expect(regA.status).toBe(201);
    const tokenA = regA.body.data.accessToken;
    const orgA = regA.body.data.organization.id;

    // 3. Register User B & Org B
    const regB = await request(app).post('/api/v1/auth/register').send({
      email: 'bob@powerai.dev',
      password: 'Password123!',
      fullName: 'Bob Engineer',
      organizationName: 'Beta Org',
    });
    expect(regB.status).toBe(201);
    const tokenB = regB.body.data.accessToken;

    // 4. Create Project in Org A
    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({ name: 'MERN Platform', description: 'Core storefront' });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.data.id;

    // 5. Enforce Tenant Isolation: User B cannot access Org A or Project A
    const crossOrg = await request(app)
      .get('/api/v1/projects')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Organization-Id', orgA);
    expect(crossOrg.status).toBe(403);

    const crossProj = await request(app)
      .get(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossProj.status).toBe(403);

    // 6. Connect Integration & verify credential masking
    const intRes = await request(app)
      .post('/api/v1/integrations')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Organization-Id', orgA)
      .send({
        provider: 'GITHUB',
        displayName: 'GitHub PAT',
        credentials: { token: 'ghp_1234567890abcdefghijklmnop' },
      });
    expect(intRes.status).toBe(201);
    expect(intRes.body.data.maskedCredential).toBe('ghp_****mnop');
    expect(JSON.stringify(intRes.body)).not.toContain('ghp_1234567890abcdefghijklmnop');

    // 7. Link Repo & Run Application Intelligence Analysis
    const linkRes = await request(app)
      .post(`/api/v1/projects/${projectId}/repositories`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ provider: 'GITHUB', cloneUrl: 'https://github.com/acme/mern-app.git' });
    expect(linkRes.status).toBe(201);

    const analyzeRes = await request(app)
      .post(`/api/v1/projects/${projectId}/analyze`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(analyzeRes.status).toBe(201);
    expect(analyzeRes.body.data.architectureType).toBe('FULLSTACK_MODULAR_MONOREPO');

    const kgRes = await request(app)
      .get(`/api/v1/projects/${projectId}/knowledge-graph`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(kgRes.status).toBe(200);
    expect(kgRes.body.data.nodes).toHaveLength(2);
    expect(kgRes.body.data.edges).toHaveLength(1);

    // 8. Run Supervisor Agent Session
    const supRes = await request(app)
      .post(`/api/v1/projects/${projectId}/agents/sessions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ goal: 'Analyze my application and identify its five most important engineering problems.' });
    expect(supRes.status).toBe(201);
    expect(supRes.body.data.status).toBe('COMPLETED');

    // 9. Create Engineering Task, Execute in Sandbox, and Verify Approval Gate
    const taskRes = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'Remove eval in auth route', description: 'Fix code injection risk' });
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.data.id;

    const execRes = await request(app)
      .post(`/api/v1/projects/${projectId}/tasks/${taskId}/execute`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(execRes.status).toBe(200);
    expect(execRes.body.data.status).toBe('AWAITING_APPROVAL');
    expect(execRes.body.data.codeChanges).toHaveLength(1);
    expect(execRes.body.data.approvalRequests).toHaveLength(1);

    // 10. GitHub Webhook HMAC signature check
    const payload = JSON.stringify({ ref: 'refs/heads/main' });
    const sig =
      'sha256=' + crypto.createHmac('sha256', 'dev-github-webhook-secret').update(payload).digest('hex');
    const hookOk = await request(app)
      .post('/api/v1/webhooks/github')
      .set('X-Hub-Signature-256', sig)
      .set('X-GitHub-Event', 'push')
      .set('Content-Type', 'application/json')
      .send(payload);
    expect(hookOk.status).toBe(202);

    const hookBad = await request(app)
      .post('/api/v1/webhooks/github')
      .set('X-Hub-Signature-256', 'sha256=invalid')
      .send({ ref: 'main' });
    expect(hookBad.status).toBe(401);
  });
});
