import crypto from 'node:crypto';

/**
 * Lightweight deterministic in-memory Prisma test double preserving multi-tenant
 * relational semantics for API integration tests when no PostgreSQL daemon is running.
 */
export function createInMemoryPrisma() {
  const tables = {
    user: [],
    organization: [],
    organizationMember: [],
    project: [],
    repository: [],
    integration: [],
    applicationProfile: [],
    architectureComponent: [],
    architectureRelationship: [],
    agentSession: [],
    agentExecution: [],
    engineeringFinding: [],
    recommendation: [],
    engineeringTask: [],
    codeChange: [],
    testExecution: [],
    securityFinding: [],
    telemetrySource: [],
    performanceMetric: [],
    improvementCycle: [],
    approvalRequest: [],
    pullRequest: [],
    auditLog: [],
    improvementGoal: [],
    improvementLoop: [],
    loopExecution: [],
    loopEvent: [],
    suggestion: [],
    solutionProposal: [],
    metricBaseline: [],
    metricDefinition: [],
    metricObservation: [],
    metricCollection: [],
    metricComparison: [],
    reflectionReport: [],
    reflectionFinding: [],
    integrationProjectBinding: [],
    integrationSyncRun: [],
    integrationWebhook: [],
    integrationEvent: [],
    mCPServer: [],
    mCPTool: [],
    mCPToolExecution: [],
    projectDataSourceSelection: [],
    knowledgeEntity: [],
    knowledgeRelationship: [],
    knowledgeIndexSnapshot: [],
    engineeringMemory: [],
  };

  function matchWhere(row, where = {}) {
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((clause) => matchWhere(row, clause))) return false;
      } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if (v.in && !v.in.includes(row[k])) return false;
        if (v.notIn && v.notIn.includes(row[k])) return false;
        if (v.not !== undefined && row[k] === v.not) return false;
        if (v.gte !== undefined && new Date(row[k]) < new Date(v.gte)) return false;
      } else if (row[k] !== v) {
        return false;
      }
    }
    return true;
  }

  function makeRepo(name) {
    const arr = tables[name];
    return {
      async findUnique({ where }) {
        if (where.organizationId_userId) {
          const hit = arr.find(
            (r) =>
              r.organizationId === where.organizationId_userId.organizationId &&
              r.userId === where.organizationId_userId.userId
          );
          if (!hit) return null;
          return {
            ...hit,
            organization: tables.organization.find((o) => o.id === hit.organizationId) || null,
          };
        }
        if (where.projectId_dedupeKey) {
          return (
            arr.find(
              (r) =>
                r.projectId === where.projectId_dedupeKey.projectId &&
                r.dedupeKey === where.projectId_dedupeKey.dedupeKey
            ) || null
          );
        }
        if (where.projectId_name) {
          return (
            arr.find(
              (r) =>
                r.projectId === where.projectId_name.projectId &&
                r.name === where.projectId_name.name
            ) || null
          );
        }
        if (where.integrationId_projectId) {
          return (
            arr.find(
              (r) =>
                r.integrationId === where.integrationId_projectId.integrationId &&
                r.projectId === where.integrationId_projectId.projectId
            ) || null
          );
        }
        if (where.projectId_provider) {
          return (
            arr.find(
              (r) =>
                r.projectId === where.projectId_provider.projectId &&
                r.provider === where.projectId_provider.provider
            ) || null
          );
        }
        if (where.projectId_entityKey) {
          return (
            arr.find(
              (r) =>
                r.projectId === where.projectId_entityKey.projectId &&
                r.entityKey === where.projectId_entityKey.entityKey
            ) || null
          );
        }
        if (where.projectId_sourceEntityId_targetEntityId_relationType) {
          const w = where.projectId_sourceEntityId_targetEntityId_relationType;
          return (
            arr.find(
              (r) =>
                r.projectId === w.projectId &&
                r.sourceEntityId === w.sourceEntityId &&
                r.targetEntityId === w.targetEntityId &&
                r.relationType === w.relationType
            ) || null
          );
        }
        if (where.projectId_memoryKey) {
          return (
            arr.find(
              (r) =>
                r.projectId === where.projectId_memoryKey.projectId &&
                r.memoryKey === where.projectId_memoryKey.memoryKey
            ) || null
          );
        }
        if (where.serverId_name) {
          return (
            arr.find(
              (r) =>
                r.serverId === where.serverId_name.serverId &&
                r.name === where.serverId_name.name
            ) || null
          );
        }
        if (where.organizationId_provider_dedupeKey) {
          return (
            arr.find(
              (r) =>
                r.organizationId === where.organizationId_provider_dedupeKey.organizationId &&
                r.provider === where.organizationId_provider_dedupeKey.provider &&
                r.dedupeKey === where.organizationId_provider_dedupeKey.dedupeKey
            ) || null
          );
        }
        return arr.find((r) => matchWhere(r, where)) || null;
      },
      async findMany({ where, take, skip } = {}) {
        let rows = arr.filter((r) => matchWhere(r, where));
        if (typeof skip === 'number' && skip > 0) rows = rows.slice(skip);
        if (typeof take === 'number' && take >= 0) rows = rows.slice(0, take);
        if (name === 'organizationMember') {
          return rows.map((r) => ({
            ...r,
            organization: tables.organization.find((o) => o.id === r.organizationId),
            user: tables.user.find((u) => u.id === r.userId),
          }));
        }
        if (name === 'project') {
          return rows.map((p) => ({
            ...p,
            repositories: tables.repository.filter((rep) => rep.projectId === p.id),
          }));
        }
        if (name === 'agentSession') {
          return rows.map((s) => ({
            ...s,
            executions: tables.agentExecution.filter((e) => e.sessionId === s.id),
            findings: tables.engineeringFinding.filter((f) => f.sessionId === s.id),
          }));
        }
        if (name === 'engineeringTask') {
          return rows.map((t) => ({
            ...t,
            finding: tables.engineeringFinding.find((f) => f.id === t.findingId) || null,
            solutionProposal: tables.solutionProposal.find((sp) => sp.id === t.solutionProposalId) || null,
            suggestion: tables.suggestion.find((sg) => sg.id === t.suggestionId) || null,
            codeChanges: tables.codeChange.filter((c) => c.taskId === t.id),
            testExecutions: tables.testExecution.filter((te) => te.taskId === t.id),
            approvalRequests: tables.approvalRequest.filter((ap) => ap.taskId === t.id),
            pullRequests: tables.pullRequest.filter((pr) => pr.taskId === t.id),
          }));
        }
        if (name === 'improvementGoal') {
          return rows.map((g) => ({
            ...g,
            loops: tables.improvementLoop.filter((l) => l.goalId === g.id),
          }));
        }
        if (name === 'improvementLoop') {
          return rows.map((l) => ({
            ...l,
            project: tables.project.find((p) => p.id === l.projectId) || null,
            goal: tables.improvementGoal.find((g) => g.id === l.goalId) || null,
            executions: tables.loopExecution.filter((e) => e.loopId === l.id),
          }));
        }
        if (name === 'suggestion') {
          return rows
            .map((s) => ({
              ...s,
              goal: tables.improvementGoal.find((g) => g.id === s.goalId) || null,
              solutions: tables.solutionProposal.filter((sol) => sol.suggestionId === s.id),
            }))
            .sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
        }
        if (name === 'solutionProposal') {
          return rows
            .map((sol) => ({
              ...sol,
              suggestion: tables.suggestion.find((sg) => sg.id === sol.suggestionId) || null,
            }))
            .sort((a, b) => (b.version || 1) - (a.version || 1) || (b.comparisonScore || 0) - (a.comparisonScore || 0));
        }
        if (name === 'metricObservation') {
          return rows.map((obs) => ({
            ...obs,
            metricDefinition: tables.metricDefinition.find((d) => d.id === obs.metricDefinitionId) || null,
          }));
        }
        if (name === 'metricComparison') {
          return rows.map((c) => ({
            ...c,
            metricDefinition: tables.metricDefinition.find((d) => d.id === c.metricDefinitionId) || null,
            baseline: tables.metricBaseline.find((b) => b.id === c.baselineId) || null,
          }));
        }
        if (name === 'metricBaseline') {
          return rows.map((b) => ({
            ...b,
            goal: tables.improvementGoal.find((g) => g.id === b.goalId) || null,
            metricDefinition: tables.metricDefinition.find((d) => d.id === b.metricDefinitionId) || null,
            comparisons: tables.metricComparison.filter((c) => c.baselineId === b.id),
          }));
        }
        if (name === 'reflectionReport') {
          return rows.map((rp) => ({
            ...rp,
            improvementGoal: tables.improvementGoal.find((g) => g.id === rp.improvementGoalId) || null,
            improvementLoop: tables.improvementLoop.find((l) => l.id === rp.improvementLoopId) || null,
            loopExecution: tables.loopExecution.find((e) => e.id === rp.loopExecutionId) || null,
            engineeringTask: tables.engineeringTask.find((t) => t.id === rp.engineeringTaskId) || null,
            solutionProposal: tables.solutionProposal.find((sp) => sp.id === rp.solutionProposalId) || null,
            findings: tables.reflectionFinding.filter((rf) => rf.reflectionReportId === rp.id),
          }));
        }
        if (name === 'reflectionFinding') {
          return rows.map((rf) => ({
            ...rf,
            reflectionReport: tables.reflectionReport.find((rp) => rp.id === rf.reflectionReportId) || null,
          }));
        }
        if (name === 'integrationProjectBinding') {
          return rows.map((b) => ({
            ...b,
            integration: tables.integration.find((i) => i.id === b.integrationId) || null,
          }));
        }
        if (name === 'mCPServer') {
          return rows.map((s) => ({
            ...s,
            tools: tables.mCPTool.filter((t) => t.serverId === s.id),
            executions: tables.mCPToolExecution.filter((ex) => ex.serverId === s.id),
          }));
        }
        if (name === 'knowledgeEntity') {
          return rows.map((e) => ({
            ...e,
            outgoingRelations: tables.knowledgeRelationship.filter((rel) => rel.sourceEntityId === e.id),
            incomingRelations: tables.knowledgeRelationship.filter((rel) => rel.targetEntityId === e.id),
          }));
        }
        if (name === 'knowledgeRelationship') {
          return rows.map((rel) => ({
            ...rel,
            sourceEntity: tables.knowledgeEntity.find((e) => e.id === rel.sourceEntityId) || null,
            targetEntity: tables.knowledgeEntity.find((e) => e.id === rel.targetEntityId) || null,
          }));
        }
        return rows;
      },
      async findFirst({ where, orderBy } = {}) {
        let candidates = arr.filter((r) => matchWhere(r, where));
        if (orderBy && candidates.length > 1) {
          const orderObj = Array.isArray(orderBy) ? orderBy[0] : orderBy;
          const [field, dir] = Object.entries(orderObj || {})[0] || [];
          if (field) {
            candidates = [...candidates].sort((a, b) => {
              const av = a[field] ? new Date(a[field]).getTime() : 0;
              const bv = b[field] ? new Date(b[field]).getTime() : 0;
              return dir === 'desc' ? bv - av : av - bv;
            });
          }
        }
        const hit = candidates[0];
        if (!hit) return null;
        if (name === 'organizationMember') {
          return { ...hit, organization: tables.organization.find((o) => o.id === hit.organizationId) };
        }
        if (name === 'project') {
          return {
            ...hit,
            repositories: tables.repository.filter((rep) => rep.projectId === hit.id),
          };
        }
        if (name === 'improvementLoop') {
          return {
            ...hit,
            goal: tables.improvementGoal.find((g) => g.id === hit.goalId) || null,
            executions: tables.loopExecution.filter((e) => e.loopId === hit.id),
            events: tables.loopEvent.filter((ev) => ev.loopId === hit.id),
            baselines: tables.metricBaseline.filter((b) => b.loopId === hit.id),
          };
        }
        if (name === 'suggestion') {
          return {
            ...hit,
            goal: tables.improvementGoal.find((g) => g.id === hit.goalId) || null,
            loop: tables.improvementLoop.find((l) => l.id === hit.loopId) || null,
          };
        }
        if (name === 'solutionProposal') {
          return {
            ...hit,
            suggestion: tables.suggestion.find((sg) => sg.id === hit.suggestionId) || null,
          };
        }
        if (name === 'engineeringTask') {
          return {
            ...hit,
            finding: tables.engineeringFinding.find((f) => f.id === hit.findingId) || null,
            solutionProposal: tables.solutionProposal.find((sp) => sp.id === hit.solutionProposalId) || null,
            suggestion: tables.suggestion.find((sg) => sg.id === hit.suggestionId) || null,
            codeChanges: tables.codeChange.filter((c) => c.taskId === hit.id),
            testExecutions: tables.testExecution.filter((te) => te.taskId === hit.id),
            approvalRequests: tables.approvalRequest.filter((ap) => ap.taskId === hit.id),
            pullRequests: tables.pullRequest.filter((pr) => pr.taskId === hit.id),
          };
        }
        if (name === 'approvalRequest') {
          return {
            ...hit,
            task: tables.engineeringTask.find((t) => t.id === hit.taskId) || null,
          };
        }
        if (name === 'metricBaseline') {
          return {
            ...hit,
            goal: tables.improvementGoal.find((g) => g.id === hit.goalId) || null,
            metricDefinition: tables.metricDefinition.find((d) => d.id === hit.metricDefinitionId) || null,
            comparisons: tables.metricComparison.filter((c) => c.baselineId === hit.id),
          };
        }
        if (name === 'metricComparison') {
          return {
            ...hit,
            metricDefinition: tables.metricDefinition.find((d) => d.id === hit.metricDefinitionId) || null,
            baseline: tables.metricBaseline.find((b) => b.id === hit.baselineId) || null,
          };
        }
        if (name === 'reflectionReport') {
          const engTask = tables.engineeringTask.find((t) => t.id === hit.engineeringTaskId) || null;
          return {
            ...hit,
            improvementGoal: tables.improvementGoal.find((g) => g.id === hit.improvementGoalId) || null,
            improvementLoop: tables.improvementLoop.find((l) => l.id === hit.improvementLoopId) || null,
            loopExecution: tables.loopExecution.find((e) => e.id === hit.loopExecutionId) || null,
            engineeringTask: engTask
              ? {
                  ...engTask,
                  codeChanges: tables.codeChange.filter((c) => c.taskId === engTask.id),
                  testExecutions: tables.testExecution.filter((te) => te.taskId === engTask.id),
                  approvalRequests: tables.approvalRequest.filter((ap) => ap.taskId === engTask.id),
                  pullRequests: tables.pullRequest.filter((pr) => pr.taskId === engTask.id),
                }
              : null,
            solutionProposal: tables.solutionProposal.find((sp) => sp.id === hit.solutionProposalId) || null,
            findings: tables.reflectionFinding.filter((rf) => rf.reflectionReportId === hit.id),
          };
        }
        if (name === 'reflectionFinding') {
          return {
            ...hit,
            reflectionReport: tables.reflectionReport.find((rp) => rp.id === hit.reflectionReportId) || null,
          };
        }
        if (name === 'integration') {
          return {
            ...hit,
            projectBindings: tables.integrationProjectBinding.filter((b) => b.integrationId === hit.id),
          };
        }
        if (name === 'knowledgeEntity') {
          return {
            ...hit,
            outgoingRelations: tables.knowledgeRelationship
              .filter((r) => r.sourceEntityId === hit.id)
              .map((r) => ({ ...r, targetEntity: tables.knowledgeEntity.find((e) => e.id === r.targetEntityId) || null })),
            incomingRelations: tables.knowledgeRelationship
              .filter((r) => r.targetEntityId === hit.id)
              .map((r) => ({ ...r, sourceEntity: tables.knowledgeEntity.find((e) => e.id === r.sourceEntityId) || null })),
          };
        }
        if (name === 'mCPServer') {
          return {
            ...hit,
            tools: tables.mCPTool.filter((t) => t.serverId === hit.id),
            executions: tables.mCPToolExecution.filter((ex) => ex.serverId === hit.id),
          };
        }
        return hit;
      },
      async create({ data }) {
        const now = new Date();
        const row = {
          id: crypto.randomUUID(),
          createdAt: now,
          updatedAt: now,
          analyzedAt: now,
          executedAt: now,
          status: name === 'project' ? 'ACTIVE' : name === 'approvalRequest' ? 'PENDING' : 'OPEN',
          isActive: true,
          completedAt: null,
          cancelledAt: null,
          autonomyLevel: 3,
          allowExternalLlm: true,
          retentionDays: 90,
          ...(name === 'solutionProposal' ? { version: 1, isRecommended: false, status: 'PROPOSED' } : {}),
          ...(name === 'project'
            ? {
                analysisMode: 'SOURCE_CODE_ONLY',
                onboardingStep: 1,
                onboardingCompletedAt: null,
                skippedOptionalSources: false,
              }
            : {}),
          ...data,
        };

        if (name === 'organization' && data.members?.create) {
          const m = data.members.create;
          delete row.members;
          tables.organizationMember.push({
            id: crypto.randomUUID(),
            organizationId: row.id,
            userId: m.userId,
            role: m.role,
            createdAt: now,
          });
        }
        arr.push(row);
        if (name === 'agentSession') {
          return { ...row, executions: [], findings: [] };
        }
        return row;
      },
      async update({ where, data }) {
        const row = arr.find((r) => matchWhere(r, where));
        if (!row) throw new Error(`${name} not found`);
        Object.assign(row, data, { updatedAt: new Date() });
        if (name === 'agentSession') {
          return {
            ...row,
            executions: tables.agentExecution.filter((e) => e.sessionId === row.id),
            findings: tables.engineeringFinding.filter((f) => f.sessionId === row.id),
          };
        }
        if (name === 'engineeringTask') {
          return {
            ...row,
            finding: tables.engineeringFinding.find((f) => f.id === row.findingId) || null,
            solutionProposal: tables.solutionProposal.find((sp) => sp.id === row.solutionProposalId) || null,
            suggestion: tables.suggestion.find((sg) => sg.id === row.suggestionId) || null,
            codeChanges: tables.codeChange.filter((c) => c.taskId === row.id),
            testExecutions: tables.testExecution.filter((te) => te.taskId === row.id),
            approvalRequests: tables.approvalRequest.filter((ap) => ap.taskId === row.id),
            pullRequests: tables.pullRequest.filter((pr) => pr.taskId === row.id),
          };
        }
        return row;
      },
      async deleteMany({ where } = {}) {
        let count = 0;
        for (let i = arr.length - 1; i >= 0; i--) {
          if (matchWhere(arr[i], where)) {
            arr.splice(i, 1);
            count++;
          }
        }
        return { count };
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const r of arr) {
          if (matchWhere(r, where)) {
            Object.assign(r, data);
            count++;
          }
        }
        return { count };
      },
      async upsert({ where, update, create }) {
        const existing = await this.findUnique({ where });
        if (existing) return this.update({ where: { id: existing.id }, data: update });
        return this.create({ data: create });
      },
      async delete({ where }) {
        const idx = arr.findIndex((r) => matchWhere(r, where));
        if (idx >= 0) return arr.splice(idx, 1)[0];
        return null;
      },
      async count({ where } = {}) {
        return arr.filter((r) => matchWhere(r, where)).length;
      },
    };
  }

  const client = {
    async $queryRaw() {
      return [{ '?column?': 1 }];
    },
  };
  for (const key of Object.keys(tables)) {
    client[key] = makeRepo(key);
  }
  return client;
}
