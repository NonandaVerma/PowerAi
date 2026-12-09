# System & Component Architecture

## 1. Complete System Architecture

PowerAI separates responsibilities cleanly into four planes inside a modular monorepo:

1. **Presentation Plane (`apps/web`)**: Next.js (JavaScript) Engineering Command Center providing real-time workspace views, interactive knowledge graphs (React Flow), code diff review, approval gates, and telemetry charts (Recharts).
2. **Control Plane (`apps/api`)**: Node.js + Express REST & WebSocket server managing authentication, multi-tenant RBAC, encrypted integration credentials, project/task/approval state, GitHub webhooks, and orchestration dispatch.
3. **Intelligence & Execution Plane (`services/ai-engine`)**: Python + FastAPI + LangGraph service housing the Supervisor Agent, 11 specialized agents, AST/Tree-sitter parsers, static analyzers, model-agnostic provider router, and Docker sandbox orchestrator.
4. **Data & Workflow Plane (`infra/`, `services/temporal-worker`)**: PostgreSQL (transactional state + knowledge graph + `pgvector` embeddings + Temporal persistence), Redis (caching, pub/sub real-time events), Temporal Server (`:7233`) + Web UI (`:8080`) + TypeScript `temporal-worker` (`:8090`, durable `ImprovementLoopWorkflow` execution, schedules, telemetry & approval signals), and Object Storage.

```mermaid
flowchart TB
    User["Engineering User / Browser"] -->|"HTTPS / WSS"| Web["Next.js Command Center (apps/web)"]
    Web -->|"REST /api/v1 & WS"| API["Node.js Control Plane (apps/api)"]
    GitHub["GitHub / Sentry / PostHog / OTel"] -->|"Webhooks & Ingestion"| API
    API -->|"Prisma ORM"| PG[("PostgreSQL + pgvector")]
    API -->|"Pub/Sub & Cache"| Redis[("Redis")]
    API -->|"Internal Authenticated HTTP"| AI["Python AI Intelligence Engine (services/ai-engine)"]
    API <-->|"Start / Signal / Query Workflows"| Temporal["Temporal Server (:7233) & UI (:8080)"]
    Temporal <-->|"Poll Task Queue"| Worker["Temporal Worker (services/temporal-worker)"]
    Worker <-->|"Activities: DB + State Machine"| PG
    Worker -->|"Activities: LangGraph Supervisor"| AI
    Worker -->|"Publish Loop Events"| Redis
    AI -->|"Model Router"| LLMs["Gemini / Claude / OpenAI / Local LLM"]
    AI -->|"Isolated Containers"| Sandbox["Docker Execution Sandboxes"]
    AI -->|"Git & PR Operations"| GitHub
```

## 2. Component Architecture

### 2.1 Frontend (`apps/web`)
- **Design System**: Dark-first engineering command center (`#090D16` base surface, `#111827` elevated cards, high-contrast semantic status tokens, monospace code/diff typography).
- **Primary Navigation Domains**:
  - Overview, Projects, Application Intelligence, Code Intelligence, Observability, Quality & Testing, Security, Product Intelligence, Suggestions & Solutions (`/suggestions`), Metrics Telemetry (`/metrics`), Reflections (`/reflections`), AI Agents, Engineering Tasks (`/tasks`), Improvements, Integrations, Settings.
- **Core Modules**:
  - `src/lib/api-client.js`: Typed/validated fetch client with JWT refresh & organization header injection.
  - `src/lib/realtime.js`: WebSocket/SSE client subscribed to organization/project agent & task events.
  - `src/components/layout/`: AppShell, Sidebar, TopBar (org/project switcher, live agent indicator).
  - `src/components/workspace/`: KnowledgeGraphCanvas (React Flow), DiffViewer, FindingsPanel, ApprovalBanner.

### 2.2 Backend Control Plane (`apps/api`)
Modular domain layout under `src/modules/`:
- `auth/`: Registration, login, JWT access/refresh tokens, password hashing (`argon2`/`bcryptjs`).
- `organizations/`: Tenant creation, membership, RBAC enforcement (`OWNER`, `ADMIN`, `ENGINEER`, `VIEWER`).
- `projects/`: Project lifecycle, repository linking, workspace dashboard aggregation.
- `integrations/`: AES-256-GCM encrypted credential vault, GitHub OAuth/PAT verification, Sentry/PostHog/OTel adapter registration.
- `intelligence/`: Triggers repository ingestion & architecture discovery on `ai-engine`, serves Application Profiles and Knowledge Graphs.
- `findings/`: Unified store for Code, Observability, Security, and Product findings with evidence verification metadata.
- `agents/`: Session creation, Supervisor prompt dispatch, streaming step logs, human approval checkpoints.
- `tasks/`: Engineering tasks, execution plans, code diffs, test results, GitHub PR creation.
- `telemetry/` & `testing/` & `improvements/`: Ingestion endpoints, test suite execution records, baseline vs. post-deploy reflection cycles.
- `webhooks/`: Signature-verified GitHub webhook receiver.

### 2.3 Python AI Intelligence Service (`services/ai-engine`)
- `app/core/`: Config, structured logging, internal auth middleware, database & Redis clients.
- `app/llm/`: Model-agnostic provider router (`GeminiProvider`, `AnthropicProvider`, `OpenAIProvider`, `OpenAICompatibleProvider`) with task-based selection and automatic fallback.
- `app/analyzers/`:
  - `repo_ingestor.py`: Secure shallow/branch git clone into isolated temp/volume workspaces, file tree walker with ignore/secret filtering.
  - `ast_analyzer.py`: Tree-sitter + language-specific AST/regex fallback parsers for JS/TS/React/Next.js/Express/Python (extracting imports, exports, routes, models, components, call edges).
  - `dependency_analyzer.py`: `package.json`, lockfiles, `requirements.txt`, `pyproject.toml`, framework detection.
  - `code_quality_analyzer.py`: Complexity, dead code, circular dependency, query/API anti-pattern detection with exact file/line evidence.
- `app/agents/`:
  - `supervisor.py`: LangGraph Supervisor state machine decomposing user goals and routing across specialized agents.
  - `specialized/`: Implementations of the 11 specialized agents with role-scoped tool registries.
- `app/sandbox/`: Docker container runner (`--network=none`, CPU/memory limits, timeout enforcement, non-root user) for autonomous engineering and test execution.

## 3. Repository Structure

```text
Power-Ai/
├── apps/
│   ├── web/
│   │   ├── src/
│   │   │   ├── app/              # Next.js App Router pages
│   │   │   ├── components/       # UI primitives & domain widgets
│   │   │   └── lib/              # API client, auth store, realtime hooks
│   │   └── package.json
│   └── api/
│       ├── prisma/               # schema.prisma, migrations/, seed.js
│       ├── src/
│       │   ├── config/           # env validation, logger, crypto
│       │   ├── middleware/       # auth, rbAC, orgIsolation, rateLimit, errorHandler
│       │   ├── modules/          # Domain controllers, services, routes
│       │   └── websocket/        # Real-time event broadcaster
│       ├── tests/
│       └── package.json
├── services/
│   └── ai-engine/
│       ├── app/
│       │   ├── api/              # FastAPI internal routes
│       │   ├── analyzers/        # Repo, AST, Dependency, Code Quality, Security
│       │   ├── agents/           # LangGraph Supervisor & 11 specialized agents
│       │   ├── llm/              # Model-agnostic provider abstraction
│       │   ├── sandbox/          # Docker sandbox execution manager
│       │   └── models/           # Pydantic request/response & graph schemas
│       ├── tests/
│       └── requirements.txt
├── packages/
│   └── shared-schemas/           # Canonical JSON schemas & event constants
├── infra/
│   ├── docker/                   # Postgres init (pgvector), service Dockerfiles
│   └── docker-compose.yml
└── *.md                          # Phase 0 architecture & tracking docs
```

## 4. Event Flow Diagram

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant Web as Next.js UI
    participant API as Node Control Plane
    participant Redis as Redis Pub/Sub
    participant AI as Python AI Engine
    participant DB as PostgreSQL

    Dev->>Web: Trigger "Analyze Repository" or AI Investigation
    Web->>API: POST /api/v1/projects/:id/analyze
    API->>DB: Create WorkflowExecution + AgentSession (PENDING)
    API->>AI: POST /internal/v1/intelligence/analyze
    API-->>Web: 202 Accepted { sessionId, workflowId }
    Web->>API: Subscribe WS/SSE channel: project:{id}

    loop Analysis & Agent Steps
        AI->>AI: Clone / Parse AST / Build Knowledge Graph / Run Agents
        AI->>DB: Persist ApplicationProfile, Components, Edges, Findings
        AI->>Redis: Publish event (AGENT_STEP, FINDING_CREATED, PROGRESS)
        Redis-->>API: Forward event
        API-->>Web: Push live update over WS/SSE
    end

    alt Requires Human Approval (e.g. Code Change / PR)
        AI->>DB: Create ApprovalRequest (PENDING) & pause graph checkpoint
        AI->>Redis: Publish APPROVAL_REQUIRED
        API-->>Web: Render Approval Gate in UI
        Dev->>Web: Approve Task
        Web->>API: POST /api/v1/approvals/:id/decide
        API->>AI: Resume workflow with approval token
        AI->>GitHub: Create Branch & Pull Request
    end
```

## 5. Technical Decision Records (TDR)

### TDR-001: Modular Monorepo with Dual-Runtime Backend
- **Decision**: Use a modular monorepo with a Node.js/Express Control Plane (`apps/api`) and a Python/FastAPI AI Intelligence Engine (`services/ai-engine`), plus Next.js in JavaScript (`apps/web`).
- **Rationale**: Node.js excels at web APIs, WebSockets, Prisma ORM, and GitHub/SaaS integration glue; Python is the native ecosystem for LangGraph, LangChain, Tree-sitter, AST tooling, and ML/AI providers. Avoids premature microservice sprawl while preserving clean runtime separation.

### TDR-002: PostgreSQL + `pgvector` for Relational, Graph, and Semantic Storage
- **Decision**: Start with PostgreSQL (relational tables + `architecture_components`/`architecture_relationships` adjacency tables + `pgvector` embeddings) rather than immediately operating Neo4j and ClickHouse.
- **Rationale**: Simplifies local development, transactional consistency, and tenant isolation (`organization_id`) in Phases 1–4. Neo4j and ClickHouse are deferred behind repository/storage interfaces until graph traversal depth or telemetry ingestion volume justifies them.

### TDR-003: Model-Agnostic LLM Provider Router with Deterministic Fallback
- **Decision**: Abstract all LLM calls behind an internal `ModelRouter` supporting Google Gemini, Anthropic Claude, OpenAI, and OpenAI-compatible self-hosted endpoints.
- **Rationale**: Prevents vendor lock-in, allows per-task cost/latency routing (e.g., fast models for summarization, high-reasoning models for debugging/code generation), and ensures static/AST analyzers continue functioning without LLM access.

### TDR-004: Evidence-First Intelligence Policy
- **Decision**: Every finding or recommendation must reference verifiable file paths, symbol names, or telemetry IDs validated against the cloned repository or ingested telemetry before persistence.
- **Rationale**: Prevents LLM hallucinations from polluting engineering workflows and establishes developer trust.

### TDR-005: Default Autonomy Level 3 with Isolated Docker Sandboxes
- **Decision**: Autonomous Engineering runs inside ephemeral, network-restricted Docker containers (`--network=none` during code/test execution) and defaults to Level 3 (generate diff + run tests + await human approval before PR/merge).
- **Rationale**: Protects user repositories and host infrastructure from untrusted code execution or prompt injection.

### TDR-006: JavaScript for Initial Frontend (`apps/web`)
- **Decision**: Implement `apps/web` in JavaScript with Next.js App Router, Tailwind CSS, and modular components as specified in the architecture standard, using JSDoc and shared schema constants for clarity.
- **Rationale**: Matches the project specification while maintaining clean modularity for adding intelligence views incrementally.

### TDR-007: Non-Mutating Solutions Exploration Gate Before Code Execution (Phase E)
- **Decision**: Separate evidence-backed suggestion synthesis (Phase D) and comparative solution exploration (Phase E, `services/ai-engine/app/engines/solutions.py`, `apps/api/src/modules/solutions/solutions.routes.js`, `exploreSolutionsActivity`) from autonomous code modification and sandbox execution (Phase F).
- **Rationale**: Exploring candidate architectures (`VERIFIED_APPROACH`, `PROBABLE_APPROACH`, `HYPOTHETICAL_APPROACH`), scoring trade-offs with configurable weights, and requiring explicit human `SELECT`/`REJECT` decisions prevents premature automated edits and preserves versioned decision history before any repository writes occur.

### TDR-008: Isolated Docker Sandbox & Approval-Gated Git Workflow for Autonomous Coding (Phase F)
- **Decision**: Execute all autonomous source modifications and test runs exclusively inside isolated per-task workspace copies (`workspaces/<projectId>/sandboxes/<sandboxId>`) under `powerai-sandbox-runner:latest` (`--network=none`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--read-only`, `--tmpfs /tmp:rw,noexec,nosuid`, CPU/memory/PID quotas) via modular components in `services/ai-engine/app/agents/coding_agent.py` and `GitWorkspaceManager`. Enforce strict rejection if `task_dir` points to the base repository copy, verify patches against secret/injection regressions via `PatchVerifier`, commit locally in the sandbox only on passing checks, and require an `APPROVED` `ApprovalRequest` before pushing branches or opening GitHub Pull Requests.
- **Rationale**: Protects user repositories and host infrastructure from untrusted code/prompt injection while keeping every automated code edit auditable, reproducible, and human-gated.

### TDR-009: Deterministic Metrics Engine & Five-Dimension Reflection Separation (Phase G)
- **Decision**: Implement provider-agnostic metric normalization, baseline computation (`SINGLE_POINT`, `WINDOW_AVERAGE`, `ROLLING_AVERAGE`, `MEDIAN`, `PERCENTILE`), direction-aware comparison (`LOWER_IS_BETTER`, `HIGHER_IS_BETTER`, `TARGET_RANGE`), and secondary regression detection deterministically in `services/ai-engine/app/engines/metrics_engine.py`, paired with the LangGraph Reflection Engine (`services/ai-engine/app/engines/reflection.py`) evaluating five distinct dimensions: `implementationOutcome`, `technicalOutcome`, `deploymentOutcome`, `productOutcome`, and `overallOutcome`. Optional LLM narrative synthesis (`ModelRouter`) runs only when configured/allowed and cannot override deterministic status classifications or fabricate metrics; follow-up proposals reuse Phase D `generate_suggestions`.
- **Rationale**: Prevents treating local sandbox commits or open PRs as production impact (`NOT_DEPLOYED` remains distinct from `DEPLOYED`), ensures missing telemetry produces `BASELINE_UNAVAILABLE` / `PENDING_DATA` instead of synthetic zeros, and keeps unconfigured external adapters (`SENTRY`, `POSTHOG`, `VERCEL`, `PROMETHEUS`) explicitly reporting `NOT_CONFIGURED`.

### TDR-010: Extensible Integration Registry, Signature-Verified Webhooks & Audited MCP Governance (Phase H)
- **Decision**: Consolidate external provider connectivity under `apps/api/src/modules/integrations/` with `integrations.registry.js`, canonical `BaseProviderAdapter` contracts, AES-256-GCM credential vault reuse (`config/crypto.js`), unified signature-verified/deduplicated webhook pipeline (`integrations.webhooks.js`), cursor-based incremental sync (`integrations.sync.js`), downstream engine bridges (`integrations.events.js`), and schema-validated/allowlist-gated MCP runtime (`mcp.service.js`).
- **Rationale**: Prevents isolated provider scripts or plaintext credential leakage, ensures new connections remain `CONFIGURED` or `NOT_CONFIGURED` until a real test passes, enforces separation between GitHub source-control events (`NOT_DEPLOYED`) and Vercel deployments (`DEPLOYED`), blocks Slack auto-approval bypasses, and isolates untrusted external MCP tool outputs behind explicit permissions and audit logs.

### TDR-011: Continuous Improvement Orchestrator, Execution Budgets & Event Coalescing (Phase I)
- **Decision**: Coordinate Phases D–H through the existing durable Temporal `improvementLoopWorkflow` (`services/temporal-worker/src/workflows/improvementLoop.workflow.ts`) paired with a shared orchestration policy module (`apps/api/src/modules/loops/loopOrchestrator.js`) that enforces daily/hourly execution budgets, failure cooldowns, cron schedule state (`scheduleEnabled`), automatic `ImprovementGoal` progress calculation, and `IntegrationEvent` routing/coalescing into active `LoopExecution` runs.
- **Rationale**: Preserves Temporal as the single durable workflow runtime, prevents duplicate concurrent runs or runaway API/sandbox costs through atomic per-loop budgets and event coalescing (`coalescedEventIds`), tracks fine-grained 11-stage progress (`LOOP_EXECUTION_STAGES` + `stageCheckpoints`) without creating parallel workflow tables, and keeps human `ApprovalRequest` checkpoints strictly enforced outside `SUPERVISED_AUTO` policy boundaries.

### TDR-012: Project Data Source Discovery, Onboarding & Source-Aware Intelligence (Phase I Addendum)
- **Decision**: Introduce `ProjectDataSourceSelection` + `projectSources.service.js` layered atop Phase H's `Integration` / `IntegrationProjectBinding` / `createIntegrationRegistry()` so project onboarding (`/projects/new/sources`) separates provider selection (`NOT_SELECTED`, `SELECTED`) from verified connection (`NOT_CONFIGURED`, `CONFIGURED`, `CONNECTED`, `FIXTURE_BACKED`, `ERROR`, `DEGRADED`), computes evidence availability and freshness per category, derives `Project.analysisMode` (`SOURCE_CODE_ONLY`, `CONNECTED_DATA`, `HYBRID`), and propagates `source_profile` context into Suggestions, Solutions, Metrics, Reflection (`PRODUCT_IMPACT_UNVERIFIED`), and Temporal `runObservationCycleActivity`.
- **Rationale**: Ensures PowerAI never invents runtime latency, error rates, baselines, or product outcomes when optional telemetry providers are skipped or disconnected, treats `SOURCE_CODE_ONLY` (GitHub repository alone) as a first-class mode, and eliminates duplicated provider catalogs or credential vaults.

### TDR-013: Persistent Knowledge Graph, Long-Term Engineering Memory & Bounded Deterministic Context Retrieval (Phase J)
- **Decision**: Introduce `KnowledgeEntity`, `KnowledgeRelationship`, `KnowledgeIndexSnapshot`, and `EngineeringMemory` tables with SHA-256 incremental indexing (`services/ai-engine/app/knowledge/indexer.py`), provenance/validity lifecycles (`CURRENT`, `HISTORICAL`, `SUPERSEDED`, `UNVERIFIED`, `INVALIDATED`), non-destructive human correction logs (`humanCorrections`), and deterministic bounded retrieval (`buildEngineeringContext`), deliberately deferring `pgvector` semantic indexing until empirical multi-repo scale justifies vector indexing.
- **Rationale**: Prevents duplicated graph nodes across runs, invalidates stale facts on file edits/deletions rather than leaking outdated assumptions into prompts, allows suggestions to classify `NEW` / `RECURRING` / `REAPPEARED` / `STALE_EVIDENCE` findings, and keeps LLM context bounded, auditable, and strictly project/organization-isolated without requiring external embedding providers.
