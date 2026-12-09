import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createInMemoryPrisma } from './helpers/mockPrisma.js';

function createStubEventBus() {
  const events = [];
  return {
    events,
    isRedisConnected: () => false,
    async publish(evt) {
      events.push(evt);
    },
  };
}

function createKnowledgeAiClient(recordedCalls = []) {
  let indexCall = 0;
  return {
    async health() {
      return { status: 'ok' };
    },
    async indexKnowledgeGraph(payload) {
      indexCall += 1;
      recordedCalls.push({ op: 'indexKnowledgeGraph', payload, indexCall });
      if (payload.mode === 'INCREMENTAL' && indexCall > 1) {
        return {
          commit_sha: 'sha_inc_002',
          mode: 'INCREMENTAL',
          files_discovered: 2,
          files_indexed: 1,
          added_files: [],
          modified_files: ['src/auth.js'],
          deleted_files: ['src/legacy.js'],
          file_hashes: { 'src/auth.js': 'hash_auth_v2', 'src/index.js': 'hash_idx_v1' },
          summary: 'Incremental delta indexed 1 modified and 1 deleted file.',
          limitations: [],
          entities: [
            {
              entity_key: 'file:src/auth.js',
              entity_type: 'SOURCE_FILE',
              name: 'auth.js',
              module_name: 'auth',
              file_path: 'src/auth.js',
              layer: 'DOMAIN',
              content_hash: 'hash_auth_v2',
              provenance: 'SOURCE_VERIFIED',
              extraction_method: 'STATIC_JS_PARSE',
              confidence: 0.96,
              summary: 'Updated auth service module',
            },
          ],
          relationships: [],
        };
      }

      return {
        commit_sha: 'sha_full_001',
        mode: payload.mode || 'FULL',
        files_discovered: 3,
        files_indexed: 3,
        added_files: ['src/auth.js', 'src/legacy.js', 'tests/auth.test.js'],
        modified_files: [],
        deleted_files: [],
        file_hashes: {
          'src/auth.js': 'hash_auth_v1',
          'src/legacy.js': 'hash_leg_v1',
          'tests/auth.test.js': 'hash_test_v1',
        },
        summary: 'Indexed 3 source files.',
        limitations: ['Runtime call-graph telemetry unverified without live instrumentation'],
        entities: [
          {
            entity_key: 'module:auth',
            entity_type: 'MODULE',
            name: 'auth',
            module_name: 'auth',
            layer: 'DOMAIN',
            provenance: 'INFERRED',
            extraction_method: 'DIRECTORY_MODULE_GROUPING',
            confidence: 0.85,
          },
          {
            entity_key: 'file:src/auth.js',
            entity_type: 'SOURCE_FILE',
            name: 'auth.js',
            module_name: 'auth',
            file_path: 'src/auth.js',
            layer: 'DOMAIN',
            content_hash: 'hash_auth_v1',
            provenance: 'SOURCE_VERIFIED',
            extraction_method: 'STATIC_JS_PARSE',
            confidence: 0.95,
          },
          {
            entity_key: 'file:src/legacy.js',
            entity_type: 'SOURCE_FILE',
            name: 'legacy.js',
            module_name: 'legacy',
            file_path: 'src/legacy.js',
            layer: 'DOMAIN',
            content_hash: 'hash_leg_v1',
            provenance: 'SOURCE_VERIFIED',
            extraction_method: 'STATIC_JS_PARSE',
            confidence: 0.95,
          },
          {
            entity_key: 'test:tests/auth.test.js',
            entity_type: 'TEST',
            name: 'auth.test.js',
            module_name: 'auth',
            file_path: 'tests/auth.test.js',
            layer: 'TEST',
            content_hash: 'hash_test_v1',
            provenance: 'SOURCE_VERIFIED',
            extraction_method: 'TEST_DISCOVERY',
            confidence: 0.95,
          },
        ],
        relationships: [
          {
            source_key: 'file:src/auth.js',
            target_key: 'file:src/legacy.js',
            relation_type: 'IMPORTS',
            evidence_file: 'src/auth.js',
            evidence_line: 2,
            provenance: 'SOURCE_VERIFIED',
            extraction_method: 'STATIC_IMPORT_PARSE',
            confidence: 0.92,
          },
          {
            source_key: 'file:src/auth.js',
            target_key: 'test:tests/auth.test.js',
            relation_type: 'TESTED_BY',
            evidence_file: 'tests/auth.test.js',
            provenance: 'INFERRED',
            extraction_method: 'TEST_PAIR_MATCH',
            confidence: 0.85,
          },
        ],
      };
    },
    async generateSuggestions(payload) {
      recordedCalls.push({ op: 'suggestions', payload });
      return {
        suggestions: [
          {
            source_type: 'REPOSITORY_ANALYSIS',
            dedupe_key: 'reappear_auth_issue',
            problem_statement: 'Auth token validation bottleneck reappeared in src/auth.js',
            supporting_evidence: { static: true },
            evidence_refs: [{ type: 'file', file: 'src/auth.js' }],
            affected_components: ['src/auth.js'],
            severity: 'HIGH',
            certainty_level: 'CONFIRMED',
            confidence: 0.88,
            expected_impact: 'Faster auth response time',
            relevant_metric: 'auth_p95_ms',
            priority_score: 82,
            recommended_action: 'Cache decoded JWKS keys',
            novelty_status: 'REAPPEARED',
            recurrence_count: 2,
            reappeared: true,
          },
        ],
        suppressed_noise_count: 0,
        deduplicated_count: 0,
        evidence_sources_inspected: 2,
      };
    },
    async exploreSolutions(payload) {
      recordedCalls.push({ op: 'solutions', payload });
      return {
        suggestion_id: payload.suggestion.id,
        proposals: [
          {
            solution_id: 'sol_j_1',
            suggestion_id: payload.suggestion.id,
            category: 'PERFORMANCE_OPTIMIZATION',
            title: 'In-memory bounded JWKS cache',
            approach: 'Add bounded TTL cache',
            technical_explanation: 'Reduces repeat key lookups.',
            root_cause_addressed: 'Uncached JWKS verification',
            affected_components: ['src/auth.js'],
            affected_files: ['src/auth.js'],
            implementation_steps: ['Add LRU/TTL map'],
            dependencies: [],
            prerequisites: [],
            estimated_effort: 'LOW',
            technical_complexity: 'LOW',
            implementation_risk: 'LOW',
            regression_risk: 'LOW',
            maintainability_impact: 'POSITIVE',
            scalability_impact: 'POSITIVE',
            security_impact: 'NEUTRAL',
            expected_outcome: 'Reduced latency',
            confidence_score: 0.85,
            comparison_score: 88,
            validation_status: 'VERIFIED_APPROACH',
            validation_notes: [],
            limitations: [],
            supporting_evidence_refs: [],
          },
        ],
        comparison_matrix: [],
        recommended_solution_id: 'sol_j_1',
        recommendation_rationale: 'Balanced safe change.',
        weights_used: {},
        uncertainty_notes: [],
      };
    },
    async executeEngineeringTask(payload) {
      recordedCalls.push({ op: 'executeTask', payload });
      return {
        task_id: payload.task_id,
        status: 'AWAITING_APPROVAL',
        branch_name: 'powerai/task-j-auth',
        sandbox_id: 'sb_j_01',
        base_commit_sha: 'base123',
        resulting_commit_sha: 'commit456',
        iteration_count: 1,
        execution_plan: { files_to_modify: ['src/auth.js'] },
        execution_logs: [],
        code_changes: [
          { file_path: 'src/auth.js', change_type: 'MODIFY', diff_patch: '@@ -1 +1 @@', additions: 5, deletions: 1 },
        ],
        test_result: { passed: true, total_tests: 4, passed_tests: 4, failed_tests: 0, skipped_tests: 0, output: 'ok', duration_ms: 120 },
        verification_report: { passed: true },
        explanation: 'Added JWKS cache safely.',
        remaining_risks: [],
        changed_files_summary: { modified: 1 },
      };
    },
    async generateReflection(payload) {
      recordedCalls.push({ op: 'reflection', payload });
      return {
        status: 'COMPLETED',
        generation_mode: 'DETERMINISTIC',
        implementation_outcome: 'SUCCESSFUL',
        technical_outcome: 'PASSED',
        deployment_outcome: 'NOT_DEPLOYED',
        product_outcome: 'PRODUCT_IMPACT_UNVERIFIED',
        overall_outcome: 'TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED',
        confidence: 0.72,
        goal_achieved: false,
        summary: 'Verified static and test fixes; deployment telemetry missing.',
        evidence: {},
        comparisons: [],
        regressions: [],
        findings: [],
        remaining_risks: [],
        recommendations: ['Deploy to staging to measure latency impact.'],
        limitations: ['No runtime production metrics collected.'],
        follow_up_suggestions: [],
      };
    },
  };
}

async function setupUserAndProject(agent, email, orgName) {
  const reg = await agent.post('/api/v1/auth/register').send({
    email,
    password: 'Password123!',
    fullName: 'Phase J Tester',
    organizationName: orgName,
  });
  const token = reg.body.data.accessToken;
  const orgId = reg.body.data.organization.id;
  const projRes = await agent
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${token}`)
    .set('X-Organization-Id', orgId)
    .send({ name: `${orgName} App`, description: 'Knowledge test project' });
  const projectId = projRes.body.data.id;

  await agent
    .post(`/api/v1/projects/${projectId}/repositories`)
    .set('Authorization', `Bearer ${token}`)
    .set('X-Organization-Id', orgId)
    .send({ provider: 'LOCAL', cloneUrl: 'file:///tmp/demo-repo', defaultBranch: 'main' });

  return { token, orgId, projectId };
}

describe('Phase J: Persistent Knowledge Graph & Long-Term Engineering Memory', () => {
  it('supports deduplicated full indexing, incremental updates, deleted invalidation, memory corrections, context builder, engine wiring, and tenant isolation', async () => {
    const prisma = createInMemoryPrisma();
    const eventBus = createStubEventBus();
    const recordedCalls = [];
    const aiClient = createKnowledgeAiClient(recordedCalls);
    const app = createApp({ prisma, eventBus, aiClient });
    const agent = request(app);

    const orgA = await setupUserAndProject(agent, 'alice-j@example.com', 'OrgAlpha');
    const orgB = await setupUserAndProject(agent, 'bob-j@example.com', 'OrgBeta');

    const headersA = { Authorization: `Bearer ${orgA.token}`, 'X-Organization-Id': orgA.orgId };

    // 1. Full Knowledge Graph Indexing
    const idx1 = await agent
      .post(`/api/v1/projects/${orgA.projectId}/knowledge/index`)
      .set(headersA)
      .send({ mode: 'FULL' });
    expect(idx1.status).toBe(201);
    expect(idx1.body.data.snapshot.entitiesCount).toBe(4);
    expect(idx1.body.data.snapshot.relationshipsCount).toBe(2);

    // 2. Re-running FULL indexing deduplicates without duplicating entities/relationships
    const idxDup = await agent
      .post(`/api/v1/projects/${orgA.projectId}/knowledge/index`)
      .set(headersA)
      .send({ mode: 'FULL' });
    expect(idxDup.status).toBe(201);

    const entList1 = await agent
      .get(`/api/v1/projects/${orgA.projectId}/knowledge/entities?limit=50`)
      .set(headersA);
    expect(entList1.status).toBe(200);
    expect(entList1.body.data.total).toBe(4);

    // Record a memory explicitly referencing deleted file src/legacy.js
    const legacyMemRes = await agent
      .post(`/api/v1/projects/${orgA.projectId}/memory`)
      .set(headersA)
      .send({
        category: 'ARCHITECTURE',
        memoryType: 'MODULE_NOTE',
        title: 'Legacy helper coupling note',
        content: { summary: 'legacy.js handles fallback tokens' },
        relatedFilePaths: ['src/legacy.js'],
      });
    expect(legacyMemRes.status).toBe(201);
    const legacyMemId = legacyMemRes.body.data.id;

    // 3. Incremental indexing: modifies src/auth.js (removes old IMPORTS) and deletes src/legacy.js
    const idxInc = await agent
      .post(`/api/v1/projects/${orgA.projectId}/knowledge/index`)
      .set(headersA)
      .send({ mode: 'INCREMENTAL' });
    expect(idxInc.status).toBe(201);
    expect(idxInc.body.data.delta.mode).toBe('INCREMENTAL');
    expect(idxInc.body.data.delta.deleted).toEqual(['src/legacy.js']);

    // Check invalidated entity & legacy memory status transitioned to HISTORICAL
    const allEnts = await agent
      .get(`/api/v1/projects/${orgA.projectId}/knowledge/entities?limit=50`)
      .set(headersA);
    const legacyEnt = allEnts.body.data.items.find((e) => e.entityKey === 'file:src/legacy.js');
    expect(legacyEnt.validityStatus).toBe('INVALIDATED');

    const legacyMemGet = await agent
      .get(`/api/v1/projects/${orgA.projectId}/memory/${legacyMemId}`)
      .set(headersA);
    expect(legacyMemGet.body.data.validityStatus).toBe('HISTORICAL');

    // 4. Create & human-correct a DECISION memory while preserving audit trail
    const memCreate = await agent
      .post(`/api/v1/projects/${orgA.projectId}/memory`)
      .set(headersA)
      .send({
        category: 'DECISION',
        memoryType: 'ADR',
        title: 'Initial auth caching policy',
        content: { summary: 'Cache tokens for 60s', apiKey: 'sk_live_secret_value_should_redact' },
        relatedFilePaths: ['src/auth.js'],
      });
    expect(memCreate.status).toBe(201);
    const memId = memCreate.body.data.id;

    const memCorrect = await agent
      .patch(`/api/v1/projects/${orgA.projectId}/memory/${memId}`)
      .set(headersA)
      .send({
        action: 'CORRECT',
        title: 'Strict JWKS-only caching policy',
        content: { summary: 'Cache public JWKS keys for 300s, never cache raw tokens' },
        note: 'Reviewed by security lead',
      });
    expect(memCorrect.status).toBe(200);
    expect(memCorrect.body.data.provenance).toBe('HUMAN_CONFIRMED');
    expect(memCorrect.body.data.humanCorrections.length).toBe(1);
    expect(memCorrect.body.data.humanCorrections[0].previousTitle).toBe('Initial auth caching policy');

    // 5. EngineeringContextBuilder bounded retrieval
    const ctxRes = await agent
      .get(`/api/v1/projects/${orgA.projectId}/knowledge/context?q=auth&files=src/auth.js&limit=5`)
      .set(headersA);
    expect(ctxRes.status).toBe(200);
    expect(ctxRes.body.data.relevantEntities.length).toBeLessThanOrEqual(5);
    expect(ctxRes.body.data.historicalMemories.length).toBeLessThanOrEqual(5);
    expect(ctxRes.body.data.staleOrOutdatedFacts.length).toBeGreaterThan(0);

    // 6. Lifecycle integration: Suggestions -> Solutions -> Task -> Reflection record memories & pass engineering_context
    // Pre-insert a dismissed suggestion with matching dedupe_key to test REAPPEARED resurfacing!
    await prisma.suggestion.create({
      data: {
        organizationId: orgA.orgId,
        projectId: orgA.projectId,
        sourceType: 'REPOSITORY_ANALYSIS',
        dedupeKey: 'reappear_auth_issue',
        problemStatement: 'Auth token validation bottleneck',
        supportingEvidence: {},
        evidenceRefs: [],
        affectedComponents: ['src/auth.js'],
        severity: 'HIGH',
        certaintyLevel: 'CONFIRMED',
        confidence: 0.85,
        expectedImpact: 'Faster auth',
        relevantMetric: 'auth_p95_ms',
        priorityScore: 70,
        recommendedAction: 'Cache JWKS',
        status: 'DISMISSED',
      },
    });

    const genSugg = await agent
      .post(`/api/v1/projects/${orgA.projectId}/suggestions/generate`)
      .set(headersA)
      .send({});
    expect(genSugg.status).toBe(201);
    expect(genSugg.body.data.suggestions.length).toBe(1);
    expect(genSugg.body.data.suggestions[0].status).toBe('OPEN');
    expect(genSugg.body.data.suggestions[0].supportingEvidence.noveltyStatus).toBe('REAPPEARED');

    const suggCall = recordedCalls.find((c) => c.op === 'suggestions');
    expect(suggCall.payload.engineering_context).toBeTruthy();
    const suggestionId = genSugg.body.data.suggestions[0].id;

    // Accept suggestion -> Solution -> Task -> Reflection
    await agent
      .patch(`/api/v1/projects/${orgA.projectId}/suggestions/${suggestionId}`)
      .set(headersA)
      .send({ status: 'ACCEPTED' });

    const expSol = await agent
      .post(`/api/v1/projects/${orgA.projectId}/suggestions/${suggestionId}/solutions/explore`)
      .set(headersA)
      .send({});
    expect(expSol.status).toBe(201);
    const solCall = recordedCalls.find((c) => c.op === 'solutions');
    expect(solCall.payload.engineering_context).toBeTruthy();

    const solutionId = expSol.body.data.proposals[0].id;
    await agent
      .post(`/api/v1/projects/${orgA.projectId}/solutions/${solutionId}/select`)
      .set(headersA)
      .send({});

    const createTask = await agent
      .post(`/api/v1/projects/${orgA.projectId}/tasks`)
      .set(headersA)
      .send({
        title: 'Implement JWKS Cache',
        description: 'Cache JWKS keys with bounded TTL.',
        solutionProposalId: solutionId,
        suggestionId,
      });
    expect(createTask.status).toBe(201);
    const execTask = await agent
      .post(`/api/v1/projects/${orgA.projectId}/tasks/${createTask.body.data.id}/execute`)
      .set(headersA)
      .send({});
    expect(execTask.status).toBe(200);
    const taskCall = recordedCalls.find((c) => c.op === 'executeTask');
    expect(taskCall.payload.engineering_context).toBeTruthy();

    const reflRes = await agent
      .post(`/api/v1/projects/${orgA.projectId}/reflections/generate`)
      .set(headersA)
      .send({ taskId: createTask.body.data.id, solutionId });
    expect(reflRes.status).toBe(201);
    const reflCall = recordedCalls.find((c) => c.op === 'reflection');
    expect(reflCall.payload.engineering_context).toBeTruthy();

    // Verify memories recorded across lifecycle stages
    const memAll = await agent
      .get(`/api/v1/projects/${orgA.projectId}/memory?limit=50`)
      .set(headersA);
    const types = new Set(memAll.body.data.items.map((m) => m.memoryType));
    expect(types.has('SUGGESTION_ACCEPTED')).toBe(true);
    expect(types.has('SOLUTION_SELECTED')).toBe(true);
    expect(types.has('CODING_EXECUTION_SUCCEEDED')).toBe(true);
    expect(types.has('REFLECTION_REPORT')).toBe(true);

    // 7. Cross-tenant isolation: OrgBeta cannot view or index OrgAlpha project
    const headersB = { Authorization: `Bearer ${orgB.token}`, 'X-Organization-Id': orgB.orgId };
    const crossOverview = await agent
      .get(`/api/v1/projects/${orgA.projectId}/knowledge/overview`)
      .set(headersB);
    expect([403, 404]).toContain(crossOverview.status);

    const crossMem = await agent
      .get(`/api/v1/projects/${orgA.projectId}/memory`)
      .set(headersB);
    expect([403, 404]).toContain(crossMem.status);
  });
});
