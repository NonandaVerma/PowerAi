# PowerAI — Phase I Pre-Implementation Audit (`PHASE_I_AUDIT.md`)

**Audit Date:** 2026-12-08  
**Scope:** Existing Lifecycle (`ImprovementGoal`, `ImprovementLoop`, `LoopExecution`, `LoopEvent`, `loopStateMachine.js`), Temporal Workflow & Activities (`services/temporal-worker`), Integration/Event Pipeline (`Phase H`), Engines (`Phases D–G`), Approvals (`tasks.routes.js`), and Frontend (`apps/web`).

---

## 1. Existing Capabilities Ready for Reuse

### 1.1 Lifecycle State Machine & Persistence (`apps/api/prisma/schema.prisma`, `apps/api/src/modules/loops/`)
- `ImprovementGoal`, `ImprovementLoop`, `LoopExecution`, and `LoopEvent` models exist with `organizationId`/`projectId` tenant isolation.
- `loopStateMachine.js` (`VALID_LOOP_TRANSITIONS`) already supports `DRAFT`, `ACTIVE`, `MONITORING`, `ISSUE_DETECTED`, `INVESTIGATING`, `SOLUTION_PENDING`, `BUILDING`, `TESTING`, `AWAITING_APPROVAL`, `PR_OPEN`, `DEPLOYMENT_PENDING`, `DEPLOYMENT_TRACKING`, `REFLECTION_PENDING`, `REFLECTING`, `REFLECTION_COMPLETED`, `SUCCESSFUL`, `PAUSED`, `FAILED`.
- `loops.routes.js` already implements goal CRUD (`GET/POST /projects/:projectId/goals`), loop CRUD (`GET/POST /projects/:projectId/loops`, `GET /projects/:projectId/loops/:loopId`), `activate`, `pause`, `resume`, `cancel`, `PATCH /schedule`, `GET /workflow`, `POST /approvals`, `POST /transition`, and baseline endpoints.

### 1.2 Durable Temporal Workflow (`services/temporal-worker/src/workflows/improvementLoop.workflow.ts`)
- `improvementLoopWorkflow` already binds `workflowId = improvement-loop-${loopId}` cleanly to Temporal (`:7233`) with:
  - Signals: `telemetryReceived`, `pauseLoop`, `resumeLoop`, `approvalGranted`, `approvalRejected`, `solutionSelected`, `solutionRejected`, `deploymentUpdated`, `cancelLoop`, `configurationUpdated`.
  - Queries: `getLoopWorkflowState`.
  - Activities wired end-to-end: `recordLoopWorkflowBindingActivity`, `transitionLoopStateActivity`, `evaluateTelemetryThresholdActivity`, `runLangGraphInvestigationActivity`, `generateSuggestionsActivity` (Phase D), `exploreSolutionsActivity` (Phase E), `captureMetricBaselineActivity` (Phase G), `executeCodingTaskActivity` (Phase F), `collectMetricObservationsActivity` (Phase G), `compareMetricsAndDetectRegressionsActivity` (Phase G), `generateReflectionReportActivity` (Phase G), plus Phase H `integrations.activities.ts` registered in `workers/main.ts`.
- `temporalClient.js` already creates/updates Temporal Schedules (`schedule-loop-${loopId}`).

### 1.3 Approvals, Guardrails & Realtime
- `ApprovalRequest` (`tasks.routes.js`) handles `GET /api/v1/approvals` and `POST /api/v1/approvals/:approvalId/decide`, automatically signaling Temporal `approvalGranted`/`approvalRejected` when `task.loopId` exists and enforcing explicit human approval before GitHub branch push / PR creation.
- Redis Pub/Sub (`createEventBus`) + WebSocket hub (`attachWebSocketHub`) distribute `REALTIME_EVENTS`.

---

## 2. Specific Gaps & Conflicts Identified (What Phase I Adds)

1. **Missing Observation & Integration Orchestration in `improvementLoopWorkflow`:**
   - Currently `improvementLoopWorkflow` wakes up on `telemetryReceived` or schedule timeout and jumps directly to `evaluateTelemetryThresholdActivity` without running an **Observation Stage** (`syncIntegrationDataActivity` / queued `IntegrationEvent` processing).
   - Solution: Add `runObservationCycleActivity` that syncs enabled loop integrations (`fixtureMode` / live credentials), inspects newly arrived `IntegrationEvent`s, collects metric observations, and records observation provenance cleanly.

2. **No Event-Driven Signal Routing or Coalescing:**
   - Phase H `integrations.events.js` persists normalized `IntegrationEvent` rows (Sentry issues, Prometheus alerts, PostHog product signals, GitHub pushes/reviews, Vercel deployments) and only forwards Vercel deployments directly to Temporal.
   - Solution: Add an **Event Router & Coalescer** (`loopOrchestrator.js`) hooked into `integrations.events.js` + `metrics.routes.js` so relevant events route by `projectId`, source filter, severity/threshold, deduplicate, coalesce burst events within a time window into `coalescedEventIds`, and signal the existing `improvementLoopWorkflow` (no duplicate workflows per event).

3. **No Execution Budgets, Cooldowns, or 11-Stage Checkpoints:**
   - `ImprovementLoop` lacks deterministic daily execution/coding/event budget tracking, consecutive-failure cooldowns, concurrency limits, `scheduleEnabled`, and `ARCHIVED` lifecycle state.
   - `LoopExecution` lacks structured per-stage checkpoint records (`OBSERVATION`, `DETECTION`, `SUGGESTIONS`, `SOLUTIONS`, `CODING`, `VALIDATION`, `APPROVAL`, `PUBLISHING`, `DEPLOYMENT`, `MEASUREMENT`, `REFLECTION`) showing `NOT_STARTED` / `RUNNING` / `COMPLETED` / `FAILED` / `SKIPPED`.
   - `ImprovementGoal` lacks tracked `metricName`, `direction`, `currentValue`, `progressPercent`, and `lastEvaluatedAt`.

4. **Lifecycle Control Distinctions Needed:**
   - Need distinct operations for:
     - **Pause loop** (`PAUSED` — workflow sleeps safely)
     - **Cancel current execution** (`CANCELLED` execution without killing the loop)
     - **Stop future scheduled execution** (`scheduleEnabled = false` + pause Temporal schedule)
     - **Archive loop** (`ARCHIVED` terminal state cancelling schedule/workflow cleanly)

5. **Missing APIs & Command Center UI:**
   - Missing `/api/v1/loops` (org-wide overview), `/projects/:projectId/loops/:loopId` (`PATCH` config, `POST /run`, `POST /archive`, `GET/PATCH /budget`, `POST /executions/:id/cancel`), `/loops/executions/:executionId` (`GET` detail & `POST /retry`), and `/projects/:projectId/goals/:goalId` (`PATCH` & `/progress`).
   - Frontend (`apps/web`, JavaScript) currently has `/suggestions`, `/tasks`, `/metrics`, `/reflections`, and `/integrations`, plus `/improvements` (`ImprovementCycle` list), but lacks `/loops`, `/loops/[loopId]`, `/loops/executions/[executionId]`, and `/approvals` inbox.
