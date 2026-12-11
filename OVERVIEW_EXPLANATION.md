# PowerAI Command Center — Detailed Page-by-Page Overview & Architecture Guide

This document explains every page in the **PowerAI** web application (`apps/web`), detailing what happens on each screen, every interactive workflow and safety boundary, and the exact background technologies (**Next.js**, **Node.js / Express**, **PostgreSQL + Prisma**, **Redis**, **Temporal**, **Python FastAPI + LangGraph**, and **Docker Sandbox**) powering each feature.

---

## Global Frame: Shell, Authentication, Context Switcher & Live Stream

- **Files**: `apps/web/src/components/layout/CommandShell.jsx`, `apps/web/src/lib/api-client.js`, `apps/web/src/app/login/page.js`, `apps/web/src/app/register/page.js`
- **What happens everywhere**:
  - **Authentication Gate**: Before showing the sidebar or workspace, `CommandShell` checks `useAuth()`. Unauthenticated users see links to `/login` and `/register`.
  - **Organization & Project Context Switcher**: The top header bar exposes live dropdown selectors for **Org** (showing your RBAC role per organization) and **Project**. Switching either immediately reloads page data scoped strictly to `X-Organization-Id` and the chosen `projectId`.
  - **Real-Time Status Pill**: Displays `Live Telemetry` (green) or `Stream Standby` (amber) based on WebSocket connectivity (`wsStatus`).
- **Background Technologies**:
  - **JWT Bearer Auth + RBAC** (`apps/api/src/middleware/auth.js`) enforces tenant isolation (`requireAuth`, `requireOrg`, `requireProject`, `requireRole('ENGINEER')`).
  - **Redis Pub/Sub → WebSocket bridge** distributes real-time events (`ANALYSIS_COMPLETED`, `SUGGESTION_CREATED`, `CODING_COMPLETED`, `APPROVAL_REQUIRED`, `REFLECTION_COMPLETED`, `KNOWLEDGE_INDEX_COMPLETED`) across the UI.

---

## 1. Overview (`/`)

- **Source**: [apps/web/src/app/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/page.js)
- **What happens on this page**:
  - Loads an organization-wide mission control snapshot (`api.getOverview()`) whenever `activeOrgId` changes or the user clicks **Refresh**.
  - Renders **6 summary KPI cards**: `Connected Projects`, `Active Issues`, `Critical Security`, `Pending Approvals`, `Open Pull Requests`, and `Improvement Rate` (% evaluated cycles).
  - Lists **Connected Applications** with linked repository slug (`owner/repo`), configured **Autonomy Level** (`1`–`4`), calculated `healthScore`, and repository `syncStatus` (`READY`, `FAILED`, etc.). If no project exists yet, renders a direct **Create First Project** onboarding CTA.
  - Displays the **Live Event Stream**, updating automatically when `liveEvents` arrive from background workflows, agent runs, or webhooks.
- **Background Technologies**:
  - **Express Overview aggregation** queries PostgreSQL via **Prisma** across `Project`, `Repository`, `EngineeringFinding`, `SecurityFinding`, `ApprovalRequest`, `PullRequest`, and `ImprovementCycle`.
  - **Redis Pub/Sub + WebSocket** feeds `liveEvents` into React state without manual page reloads.

---

## 2. Projects, Repository Ingestion & Source Onboarding (`/projects`, `/projects/new/sources`, `/projects/[projectId]/data-sources`)

- **Sources**:
  - [apps/web/src/app/projects/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/projects/page.js)
  - [apps/web/src/app/projects/new/sources/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/projects/new/sources/page.js)
  - [apps/web/src/app/projects/[projectId]/data-sources/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/projects/%5BprojectId%5D/data-sources/page.js)

### A. Main Projects Workspace (`/projects`)
- **What happens here**:
  1. **Create Project Workspace**: Enter project name, description, and choose an **Autonomy Level** (`1` Analysis Only, `2` Recommendations, `3` Sandbox + PR Approval Gate [Default], `4` Policy Auto-Merge).
  2. **Connect Repository**: Choose `GitHub` (`https://github.com/org/repo.git`) or `Local Path` (`D:/path/to/repo`), specify default branch, or click **Browse GitHub** (uses your saved GitHub integration token to list repos). Linking records metadata only—your original repository is never modified during linking.
  3. **Project Table & Actions**: Each project displays its repository sync badge and **Analysis Mode** badge (`SOURCE_CODE_ONLY`, `CONNECTED_DATA`, or `HYBRID`), plus quick links to **Knowledge & Memory**, **Data Sources**, **Onboarding**, and **Run Full Analysis**.
- **Action under the hood on "Run Full Analysis"**:
  - Express (`intelligence.routes.js` `POST /projects/:projectId/analyze`) decrypts any stored GitHub credential via **AES-256-GCM** (`crypto.js`) and calls Python **FastAPI** `POST /internal/v1/analyze`.
  - Python ingests/clones the repo into an isolated workspace (`workspaces/<projectId>/repo`), walks source files (`repo_ingestor.py`), parses structure (`ast_analyzer.py`), runs static code/security checks (`code_quality.py`), and persists an `ApplicationProfile`, `ArchitectureComponent`/`ArchitectureRelationship` graph, `EngineeringFinding` records, updated `Project.healthScore`, and incremental Phase J Knowledge Graph entities/snapshots (`knowledge.service.js`).

### B. Guided Onboarding (`/projects/new/sources`)
- **What happens here**: A **7-step wizard** (`1. Project` → `2. Discover Sources` → `3. Connect Providers` → `4. Repository` → `5. Analyze Structure` → `6. Context Profile` → `7. Capabilities`).
- **Key UX distinction**: Separating **Selecting** a data source (*"this project uses Sentry"*) from **Connecting** it (*"verified credentials + project binding"*). Users can click **Skip optional sources** and operate cleanly in first-class `SOURCE_CODE_ONLY` mode with GitHub/local code alone without blocking setup.

### C. Project Data Sources Profile (`/projects/[projectId]/data-sources`)
- **What happens here**: Live source-awareness console for a project. Shows which evidence categories (`source_code`, `application_errors`, `product_analytics`, `infrastructure_metrics`, `deployment_outcomes`) are `AVAILABLE`, `NOT_SELECTED`, `NOT_CONFIGURED`, `STALE`, or `FAILED`. Lets engineers connect a provider (with explicit `verifyNow: true` + initial sync), toggle sync scheduling on/off, trigger an incremental sync, or disconnect/remove a source while preserving historical findings.
- **Background Technologies**: `projectSources.service.js`, Phase H `integrations.registry.js`, `integrations.sync.js`, Prisma `ProjectDataSourceSelection`, `Integration`, `IntegrationProjectBinding`.

---

## 3. Application Intelligence (`/intelligence`)

- **Source**: [apps/web/src/app/intelligence/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/intelligence/page.js), [KnowledgeGraphView.jsx](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/components/workspace/KnowledgeGraphView.jsx)
- **What happens on this page**:
  - Fetches the latest `ApplicationProfile` and component/edge graph (`api.getProfile` + `api.getKnowledgeGraph`) for the active project.
  - Displays architecture classification (e.g., `WEB_APPLICATION`, `MONOREPO`), natural-language architectural summary, commit SHA & timestamp, framework chips, language file-count pills, **Discovered API Routes** (`METHOD /path` + `file:line`), and **Database Entities & External Services** (`orm` + model source).
  - Renders the **Application Knowledge Graph** (`<= 60` nodes, `<= 100` edges) organized into 5 horizontal architectural swimlanes (`FRONTEND`, `API`, `DOMAIN`, `DATA`, `INFRA`), highlighting `CALLS` and `ROUTES_TO` edges with animation.
- **Background Technologies**:
  - Python **AST & structured parser** (`ast_analyzer.py`) extracting Express/FastAPI/Next.js routes, Prisma/SQL models, and component relationships.
  - PostgreSQL (`ApplicationProfile`, `ArchitectureComponent`, `ArchitectureRelationship`) + **ReactFlow** (`@xyflow/react`) canvas rendering.

---

## 4. Code Intelligence (`/code-intelligence`)

- **Source**: [apps/web/src/app/code-intelligence/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/code-intelligence/page.js)
- **What happens on this page**:
  - Lists all verified static/code-quality `EngineeringFinding` items discovered during repository analysis or AI Agent sessions.
  - Each card shows `sourceModule`, exact `affectedFile:startLine`, confidence percentage, certainty badge (`CONFIRMED`, `PROBABLE`, `HYPOTHESIS`), severity/status badges, **Technical Explanation**, **Recommended Resolution**, and the raw `verified_snippet` captured from disk.
  - Clicking **Create Engineering Task** converts that specific finding directly into an `EngineeringTask` linked via `findingId` and navigates to `/tasks`.
- **Background Technologies**: Python static analyzer (`code_quality.py`), PostgreSQL (`EngineeringFinding`, `EngineeringTask`), Express findings/tasks routers.

---

## 5. Observability (`/observability`)

- **Source**: [apps/web/src/app/observability/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/observability/page.js)
- **What happens on this page**:
  - Manages project-level OpenTelemetry / runtime ingestion endpoints (`TelemetrySource`) and visualizes recent request latency time-series.
  - Clicking **Create OTel Ingestion Endpoint** provisions a unique slug endpoint (`/api/v1/telemetry/ingest/<endpointSlug>`) ready to receive spans/latency batches from live apps or test scripts.
  - Plots `p50Ms` (blue) and `p95Ms` (amber) over time windows when `PerformanceMetric` rows exist.
- **Background Technologies**: Express telemetry router (`/api/v1/telemetry/ingest/:slug`), Prisma (`TelemetrySource`, `PerformanceMetric`), Temporal telemetry signal bridge (auto-wakes Improvement Loops on anomalous latency spikes), and **Recharts** (`LineChart`, `ResponsiveContainer`).

---

## 6. Quality & Testing (`/testing`)

- **Source**: [apps/web/src/app/testing/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/testing/page.js)
- **What happens on this page**:
  - Displays the historical log of `TestExecution` runs (`passedTests / totalTests`, `durationMs`, timestamp, `PASSED`/`FAILED` badge).
  - Clicking **Run Project Test Suite** triggers a real, non-fabricated test run against the linked workspace and records exact pass/fail/skip counts.
- **Background Technologies**: Express test route calls Python FastAPI `/internal/v1/tests/run` → `executor.py` (`run_project_tests`, `run_tests_in_workdir`). Automatically detects `package.json` (`npm test`), `pytest`, or `node --test`, executes inside the sandbox runner (`powerai-sandbox-runner`), parses stdout counts strictly, and persists results to PostgreSQL (`TestExecution`).

---

## 7. Security (`/security`)

- **Source**: [apps/web/src/app/security/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/security/page.js)
- **What happens on this page**:
  - Lists `SecurityFinding` records across the repository with scanner type, `filePath:lineNumber`, severity (`CRITICAL`–`LOW`), vulnerability explanation, and remediation instructions.
  - Clicking **Run Security Scan** triggers an on-demand security scan over the active project's synced codebase.
- **Background Technologies**: Python FastAPI static security scanner (`code_quality.py`: hardcoded secret regexes, `eval`/`exec`, `dangerouslySetInnerHTML`, SQL injection `SELECT *`/string-concat risk checks), persisted via Express in Prisma `SecurityFinding`.

---

## 8. Product Intelligence (`/product`)

- **Source**: [apps/web/src/app/product/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/product/page.js)
- **What happens on this page**:
  - Checks whether `POSTHOG` is configured and connected in your organization's Integrations. If disconnected, shows a direct CTA to `/integrations`.
  - Once PostHog events or UX analyses are ingested, displays `PRODUCT_UX`-sourced `EngineeringFinding` records linking funnel drop-offs and product behavior signals to UI components or slow API endpoints.
- **Background Technologies**: Phase H `PostHog` adapter (with PII filtering and aggregated funnel extraction), Express `integrations` and `findings` routers, and PostgreSQL (`Integration`, `EngineeringFinding`).

---

## 9. AI Agents (`/agents`)

- **Source**: [apps/web/src/app/agents/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/agents/page.js)
- **What happens on this page**:
  - Lets users write a free-form engineering investigation goal (default: *"Analyze my application and identify its five most important engineering problems."*) and click **Run Supervisor**.
  - Displays the catalog of registered PowerAI agents and the historical **Session Execution History**, including synthesized reports (`finalSummary`), status, and evidence-backed agent traces.
- **Background Technologies**:
  - Express `agents.routes.js` assembles `SharedIntelligenceContext` (`ApplicationProfile`, `EngineeringFinding`, `Repository`, `PerformanceMetric`) and calls FastAPI `/internal/v1/supervisor/run`.
  - Python **LangGraph** `StateGraph` (`supervisor.py`: `dispatch_agents` → `synthesize`) orchestrates specialized handlers deterministically or via **ModelRouter** (Gemini / Claude / OpenAI / self-hosted local LLM if `allowExternalLlm` is enabled) and persists `AgentSession` / execution records in PostgreSQL.

---

## 10. Improvement Loops (`/loops`, `/loops/[loopId]`, `/loops/executions/[executionId]`)

- **Sources**:
  - [apps/web/src/app/loops/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/loops/page.js)
  - [apps/web/src/app/loops/[loopId]/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/loops/%5BloopId%5D/page.js)
  - [apps/web/src/app/loops/executions/[executionId]/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/loops/executions/%5BexecutionId%5D/page.js)

### A. Organization Loops Console (`/loops`)
- **What happens here**:
  - Displays organization-wide summary cards (`Active Loops`, `Paused Loops`, `Failed Loops`, `Archived`, `Pending Approvals`) and filterable loop cards by project or status.
  - **Guided Loop Creation Wizard**: Create or pick an `ImprovementGoal` (category, target metric, numeric target, direction `LOWER_IS_BETTER` / `HIGHER_IS_BETTER`), choose cadence (`15m`, `30m`, `1h`, `6h`, `24h`), pick enabled observation sources (`SENTRY`, `PROMETHEUS`, `POSTHOG`, `GITHUB`, `VERCEL`), set daily execution budget (`maxExecutionsPerDay`), toggle sandbox coding & PR approval gates, and activate immediately.
  - Auto-refreshes when `LOOP_*` or `APPROVAL_*` WebSocket events arrive.

### B. Loop Detail (`/loops/[loopId]`) & Execution Timeline (`/loops/executions/[executionId]`)
- **What happens here**:
  - **Loop Detail**: Shows live Temporal `temporalWorkflowId`, health & status badges, Goal Progress metrics, schedule/budget update controls, and manual **Run Cycle Now**, **Pause**, **Resume**, **Stop Schedule**, or **Archive** buttons.
  - **Execution Timeline**: Inspects a single `LoopExecution` across the **11 ordered lifecycle stages** (`1. Observation` → `2. Detection` → `3. Suggestions` → `4. Solutions` → `5. Coding (Sandbox)` → `6. Validation & Tests` → `7. Human Approval` → `8. Publishing / PR` → `9. Deployment` → `10. Measurement` → `11. Reflection`), showing stage checkpoints, diffs, and **Cancel** / **Retry** controls.
- **Background Technologies**:
  - **Temporal Workflow Engine** (`services/temporal-worker/src/workflows/improvementLoop.workflow.ts`) maintains durable state across hours/days, waits for `solutionSelectedSignal` / `approvalDecisionSignal` / `deploymentUpdatedSignal`, and runs bounded activity retries.
  - **`loopOrchestrator.js` + `loopStateMachine.js`** enforces strict legal state transitions, daily execution budgets, failure cooldowns, and event coalescing via **Redis + PostgreSQL**.

---

## 11. Suggestions & Solutions (`/suggestions`)

- **Source**: [apps/web/src/app/suggestions/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/suggestions/page.js)
- **What happens on this page**:
  - **Left/Top — Evidence-Backed Suggestions**: Click **Generate Suggestions** to synthesize signals across codebase profiles, findings, metrics, errors, tests, and Phase J memory. Each suggestion card displays certainty (`CONFIRMED`/`PROBABLE`/`HYPOTHESIS`), priority score, source provenance, missing evidence caveats (e.g., in `SOURCE_CODE_ONLY` mode), and Phase J novelty badges (`NEW`, `RECURRING`, `KNOWN`, `REAPPEARED`, `STALE_EVIDENCE`). Engineers can **Accept** or **Dismiss** a suggestion.
  - **Right/Bottom — Solutions Exploration Console (Three Tabs: `proposals`, `compare`, `history`)**:
    - Once a suggestion is accepted (or explored), choose a weighting preset (`Balanced`, `Safety & Low Risk First`, `Maximum Goal & Scalability Impact`, `Quick & Verified Wins`) and click **Explore Solutions**.
    - Inspect ranked `SolutionProposal` cards (category, validation badge `VERIFIED_APPROACH`/`PROBABLE_APPROACH`/`HYPOTHETICAL_APPROACH`, implementation steps, effort/complexity/risk ratings, regression risk, and evidence breakdown separating verified code evidence vs. unverified runtime hypotheses).
    - Click **Select Solution** (persists selection and signals any waiting Temporal workflow without auto-executing code), **Reject** with a reason (recorded in Engineering Memory), or click **Start Coding Implementation** to launch an `EngineeringTask`.
- **Background Technologies**:
  - Python `suggestions.py` (`EvidenceAggregator` → `OpportunityDetector` → `ImpactConfidenceScorer` → `StructuredSuggestionGenerator`) + `solutions.py` (`SolutionContextBuilder` → Candidate Generator → `SolutionEvidenceValidator` → `ComparisonRecommendationEngine`).
  - Phase J `buildEngineeringContext` + `memoryService` (`recordSuggestionDecision`, `recordSolutionDecision`) ensuring reappeared high-severity issues are not silently lost behind old dismissals.

---

## 12. Engineering Tasks (`/tasks`)

- **Source**: [apps/web/src/app/tasks/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/tasks/page.js)
- **What happens on this page**:
  - **Create / Execute**: Manually create an `EngineeringTask` or inspect tasks created from Suggestions/Solutions/Findings. Click **Execute in Sandbox** or **Retry**.
  - **Tabbed Inspection per Task**: View the structured `executionPlan` (files to inspect/modify, rollback plan), unified syntax **Diffs** (`CodeChange` + `DiffViewer`), **Sandbox Test Results** (`TestExecution` counts & raw stdout), `verificationReport` security hygiene checks, execution logs, and `remainingRisks`.
  - **Pending Approvals & Git Publishing**: Approve or reject sandbox commits inline, and—strictly *after* `APPROVED` status—click **Publish Branch** or **Open Pull Request**.
- **Background Technologies**:
  - Python **LangGraph** Autonomous Coding Agent (`coding_agent.py`: builds context from Knowledge Graph + Memory, inspects files inside `task_dir`, generates patches via `ModelRouter` or deterministic rules, runs `PatchVerifier` to block `.git` edits/path traversal/secret leaks, iterates bounded test repairs).
  - **GitWorkspaceManager** isolates all edits in a separate sandbox clone/branch (`sandboxes/<sandboxId>`)—your base repository branch is untouched until you explicitly approve publishing.
  - **Docker container hardening** (`powerai-sandbox-runner:latest` with `--network=none --cap-drop=ALL --read-only`) + Prisma (`EngineeringTask`, `CodeChange`, `TestExecution`, `ApprovalRequest`, `PullRequest`).

---

## 13. Approval Inbox (`/approvals`)

- **Source**: [apps/web/src/app/approvals/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/approvals/page.js)
- **What happens on this page**:
  - Centralized cross-project human review queue separated into **Pending Approval Requests** and **Approval Decision History**.
  - Shows exact target action (`CREATE_PR` / branch publish), linked task title, branch name, 8-char sandbox commit SHA, agent explanation, and reviewer decision note input.
  - Clicking **Approve** or **Reject** updates database approval state, logs an audit entry, triggers branch/PR actions when configured, and unblocks paused Temporal workflows.
- **Background Technologies**: Express Approvals router (`tasks.routes.js`), RBAC (`ENGINEER`+), `TemporalClient.signalApprovalDecision`, `AuditLog`, and PostgreSQL (`ApprovalRequest`).

---

## 14. Metrics Explorer (`/metrics`, `/metrics/[projectId]`)

- **Sources**: [apps/web/src/app/metrics/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/metrics/page.js), [MetricsWorkspace.jsx](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/components/metrics/MetricsWorkspace.jsx)
- **What happens on this page**:
  - Switch **Environment** (`production`, `staging`, etc.) and **Metric Category** (`PERFORMANCE`, `RELIABILITY`, `PRODUCT_UX`, `ENGINEERING_QUALITY`, `INFRASTRUCTURE`).
  - **Three interactive tabs**:
    1. **`explorer`**: Manually ingest a metric observation, trigger metric collection via a provider (`INTERNAL`, `PROMETHEUS`, `SENTRY`, `POSTHOG`, `VERCEL`), browse normalized `MetricDefinition` cards with unit/direction (`LOWER_IS_BETTER` / `HIGHER_IS_BETTER` / `TARGET_RANGE`), and plot `recharts` observation time-series.
    2. **`baselines`**: Capture pre-change `MetricBaseline` snapshots (`WINDOW_AVERAGE`, `SINGLE_POINT`, `MEDIAN`, etc.) with sample-size validation (`BASELINE_UNAVAILABLE` reported honestly when observations are absent—never fabricated).
    3. **`comparisons`**: Run **Compare All** to evaluate before/after movements, percentage/absolute deltas, comparison verdict (`IMPROVED`, `REGRESSED`, `UNCHANGED`, `INSUFFICIENT_DATA`), and secondary regression alerts.
- **Background Technologies**: Python `metrics_engine.py` (deterministic comparison math without LLM estimation, collection normalization, baseline calculator), Express `metrics.routes.js`, Recharts, and PostgreSQL (`MetricDefinition`, `MetricObservation`, `MetricCollection`, `MetricBaseline`, `MetricComparison`).

---

## 15. Reflection Center (`/reflections`, `/reflections/[reflectionId]`)

- **Sources**: [apps/web/src/app/reflections/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/reflections/page.js), [ReflectionDetailView.jsx](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/components/reflections/ReflectionDetailView.jsx)
- **What happens on this page**:
  - Lists historical `ReflectionReport` evaluations and lets engineers trigger **Generate Reflection** against the latest task or loop execution.
  - **Five Independent Outcome Dimensions** (never conflating code commits with production impact):
    1. `implementationOutcome` (`SUCCESSFUL`, `PARTIALLY_SUCCESSFUL`, `FAILED`, `NOT_VERIFIED`)
    2. `technicalOutcome` (`PASSED`, `FAILED`, `INCONCLUSIVE` from sandbox tests/verification)
    3. `deploymentOutcome` (`DEPLOYED`, `NOT_DEPLOYED`, `DEPLOYMENT_FAILED`, `ROLLED_BACK`, `UNKNOWN`)
    4. `productOutcome` (`IMPROVED`, `REGRESSED`, `NO_MEASURABLE_IMPROVEMENT`, `PRODUCT_IMPACT_UNVERIFIED`, `PENDING_DATA`)
    5. `overallOutcome` (`SUCCESSFUL_IMPROVEMENT`, `TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED`, `REGRESSION_DETECTED`, etc.)
  - Shows full **Improvement Lifecycle Traceability** (Goal → Solution → Coding Commit/PR → Deployment), comparison metric tables, identified `ReflectionFinding` cards, limitations, and persisted Phase J Operational/Unresolved memories.
- **Background Technologies**: Python **LangGraph** Reflection Engine (`reflection.py`: deterministic outcome analyzers + optional ModelRouter factual summary guardrailed against contradicting metrics), Express `reflections.routes.js`, `memory.service.js`, and Prisma (`ReflectionReport`, `ReflectionFinding`).

---

## 16. Improvements (`/improvements`)

- **Source**: [apps/web/src/app/improvements/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/improvements/page.js)
- **What happens on this page**:
  - Displays closed-loop `ImprovementCycle` history cards summarizing `originalProblem`, `proposedSolution`, `deploymentRef`, confidence %, overall outcome badge (`PENDING`, `IMPROVED`, etc.), and formatted **Baseline** vs. **Post-Deploy** metric JSON blocks.
- **Background Technologies**: Express `lifecycle.routes.js` + PostgreSQL (`ImprovementCycle` table in Prisma).

---

## 17. Integrations (`/integrations`, `/integrations/[integrationId]`, `/integrations/mcp`)

- **Sources**:
  - [apps/web/src/app/integrations/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/integrations/page.js)
  - [apps/web/src/app/integrations/[integrationId]/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/integrations/%5BintegrationId%5D/page.js)
  - [apps/web/src/app/integrations/mcp/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/integrations/mcp/page.js)

### A. Main Integrations Console (`/integrations`)
- **What happens here**:
  - Displays summary cards (`Registry Providers: 7`, `Configured Connections`, `Verified Connected`, `Vault Security: AES-256-GCM`) and category filter pills (`ALL`, `SOURCE_CONTROL`, `ERROR_MONITORING`, `PRODUCT_ANALYTICS`, `DEPLOYMENT`, `INFRASTRUCTURE_MONITORING`, `COMMUNICATION`, `EXTERNAL_TOOL_ECOSYSTEM`).
  - Configure a provider (`GITHUB`, `SENTRY`, `POSTHOG`, `VERCEL`, `PROMETHEUS`, `SLACK`, `MCP`) using live API tokens or **Local Fixture Mode**, then explicitly **Verify / Connect**, **Sync Now** (incremental cursor sync), **Disconnect**, or **Delete**. Saving credentials alone sets `CONFIGURED`; only passing a real connection test promotes a provider to `CONNECTED`.

### B. Integration Detail (`/integrations/[integrationId]`)
- **What happens here**: Inspects provider capability matrix, `IntegrationSyncRun` cursor/deduplication history, webhook endpoint registration (`/api/v1/webhooks/<provider>`) with HMAC verification secrets, and normalized `IntegrationEvent` delivery logs.

### C. MCP Governance (`/integrations/mcp`)
- **What happens here**: Register external or fixture **Model Context Protocol (MCP)** servers, **Discover Tools**, toggle per-tool allowlists (`enable`/`disable`), and test invoke tools with JSON payloads and explicit confirmation checkboxes for consequential operations (all MCP tool outputs are treated as untrusted external data).
- **Background Technologies**: Express `integrations.registry.js`, `integrations.service.js`, `integrations.sync.js`, `integrations.webhooks.js`, `mcp.service.js`, **AES-256-GCM** encryption (`crypto.js`), **Redis** event queue, and Prisma (`Integration`, `IntegrationProjectBinding`, `IntegrationSyncRun`, `IntegrationEvent`, `McpServer`, `McpTool`, `McpToolInvocation`).

---

## 18. Settings (`/settings`)

- **Source**: [apps/web/src/app/settings/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/settings/page.js)
- **What happens on this page**:
  - **Privacy & Model Egress Controls**: Configure `retentionDays` (`7`–`3650`) and toggle `allowExternalLlm` (turning it off restricts PowerAI strictly to deterministic analyzers and self-hosted local models with zero external cloud LLM calls).
  - **Organization Members & RBAC**: Lists organization users and their assigned permission roles (`OWNER`, `ADMIN`, `ENGINEER`, `VIEWER`).
  - **Audit Trail**: Displays the latest 100 immutable `AuditLog` entries tracking configuration updates, approvals, memory corrections, and security actions.
- **Background Technologies**: Express `organizations.routes.js` + `audit.js`, Prisma (`Organization`, `OrganizationMember`, `AuditLog`).

---

## 19. Knowledge & Memory (`/projects/[projectId]/knowledge`, `/knowledge/graph`, `/knowledge/memory`)

- **Sources**:
  - [apps/web/src/app/projects/[projectId]/knowledge/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/projects/%5BprojectId%5D/knowledge/page.js)
  - [apps/web/src/app/projects/[projectId]/knowledge/graph/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/projects/%5BprojectId%5D/knowledge/graph/page.js)
  - [apps/web/src/app/projects/[projectId]/knowledge/memory/page.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/app/projects/%5BprojectId%5D/knowledge/memory/page.js)
  - [PersistentKnowledgeGraph.jsx](file:///d:/SideProjects-NonandaV/Power-Ai/apps/web/src/components/knowledge/PersistentKnowledgeGraph.jsx)

### A. Knowledge & Memory Overview (`/projects/[projectId]/knowledge`)
- **What happens here**:
  - Shows 4 summary cards (`Knowledge Entities`, `Relationships`, `Engineering Memories`, `Index Snapshot` status/file counts), breakdown grids by `entityType` (`SOURCE_FILE`, `FUNCTION`, `API_ENDPOINT`, `DATABASE_ENTITY`, `DEPENDENCY`, `TEST`, `FINDING`, etc.) and `MemoryCategory`.
  - Lets users trigger **Incremental Index** (hashes changed/deleted files only) or **Full Re-Index** (deduplicated upsert across all files), plus test the live **Bounded Engineering Context Builder Preview** by typing a topic/module query (`q=...`) to see the exact capped subset of entities, memories, relationships, and unresolved items supplied to AI prompts.

### B. Persistent Knowledge Graph Explorer (`/projects/[projectId]/knowledge/graph`)
- **What happens here**:
  - Filter graph nodes by `entityType`, `validityStatus` (`CURRENT`, `HISTORICAL`, `INVALIDATED`), and free-text query across names, `filePath`, and `moduleName`.
  - Renders up to `60` matched nodes in an interactive `@xyflow/react` diagram (`PersistentKnowledgeGraph`) with color-coded entity borders and dimmed styling for historical/invalidated nodes. Clicking any node or table row opens the **Node & Edge Inspector** displaying full `entityKey`, provenance (`SOURCE_VERIFIED`, `INFERRED`, `HUMAN_CONFIRMED`), incoming edges, and outgoing relationships (`IMPORTS`, `EXPOSES`, `READS_FROM`, `WRITES_TO`, `TESTED_BY`, `AFFECTS`).

### C. Long-Term Engineering Memory & Corrections (`/projects/[projectId]/knowledge/memory`)
- **What happens here**:
  - Browse and filter long-term memories across `ARCHITECTURE`, `ENGINEERING`, `DECISION`, `EXECUTION`, `OPERATIONAL`, and `UNRESOLVED` categories.
  - Create manual **Engineering Memory / Architectural Decision Records (ADRs)** directly from the form.
  - Click any memory in the timeline to inspect its provenance, affected files, and `humanCorrections` log, and submit a **Non-Destructive Human Correction** (`PATCH /memory/:memoryId`)—which updates the active title/summary/validity status and promotes provenance to `HUMAN_CONFIRMED` while preserving the original AI/static record inside `humanCorrections`.
- **Background Technologies**:
  - Python incremental indexer ([indexer.py](file:///d:/SideProjects-NonandaV/Power-Ai/services/ai-engine/app/knowledge/indexer.py)) with SHA-256 `file_hashes`, Python `ast` + regex JS/Prisma/SQL extractors, exposed at `POST /internal/v1/knowledge/index`.
  - Express [knowledge.service.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/api/src/modules/knowledge/knowledge.service.js) (`EngineeringContextBuilder`), [memory.service.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/api/src/modules/knowledge/memory.service.js), and [knowledge.routes.js](file:///d:/SideProjects-NonandaV/Power-Ai/apps/api/src/modules/knowledge/knowledge.routes.js).
  - Temporal worker context integration (`getProjectEngineeringContext` / `recordWorkerMemory`), `@xyflow/react`, and Prisma PostgreSQL (`KnowledgeEntity`, `KnowledgeRelationship`, `KnowledgeIndexSnapshot`, `EngineeringMemory`).

---

## End-to-End Platform Technology Stack Summary

| Layer | Technology | Role in Background |
| :--- | :--- | :--- |
| **Frontend UI** | Next.js (App Router, Pure JS), Tailwind CSS, `@xyflow/react`, `recharts`, `lucide-react` | Command Center UI, real-time WebSocket updates, bounded interactive Knowledge Graphs, latency/metric charts |
| **Control Plane API** | Node.js, Express, Zod, AES-256-GCM (`crypto`), Supertest + Vitest | Auth/RBAC, tenant isolation, encrypted secret vault, webhook verification, cursor sync, REST orchestration |
| **Database & Cache** | PostgreSQL (`pgvector:pg16`), Prisma ORM, Redis | Relational lifecycle/graph/memory storage, unique deduplication keys, Redis Pub/Sub event distribution & queuing |
| **Durable Orchestration** | Temporal (`temporalio/auto-setup`), `@temporalio/worker` (TypeScript) | Multi-stage Improvement Loop workflows, cron cadences, human approval signals, bounded retries & recovery |
| **AI & Analysis Engine** | Python FastAPI, Pydantic, LangGraph (`StateGraph`), `ModelRouter`, GitPython | AST/regex repository indexing, code/security scanning, deterministic metrics/reflection engines, multi-agent reasoning |
| **Code Execution Isolation** | Isolated Git sandbox worktrees + hardened Docker (`powerai-sandbox-runner`) | Safe multi-file code editing, test execution, and diff generation without touching user base branches until approved |
