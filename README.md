# PowerAI — Software Engineering & Lifecycle Intelligence Platform

PowerAI is an integrated, AI-powered **Software Engineering & Lifecycle Intelligence Platform** designed as a unified engineering command center. Rather than acting as an isolated chatbot, code editor, or monitoring dashboard, PowerAI connects eight interconnected intelligence modules around a shared application context, evidence store, and durable agent orchestration layer.

## Core Lifecycle Philosophy

PowerAI continuously executes and learns across the software delivery lifecycle:

```
Connect → Understand → Observe → Analyze → Plan → Build → Test → Review → Improve → Learn
```

## The Eight Intelligence Modules

1. **Application Intelligence Engine** — Connects GitHub repositories, parses ASTs and manifests, builds an Application Intelligence Profile and an Application Knowledge Graph (`Component → API → Controller → Service → Model → Database`).
2. **Code Intelligence Engine** — Static analysis, complexity, dead/duplicate code, circular dependencies, query & API anti-patterns with strict repository-verified evidence.
3. **Observability Intelligence Engine** — OpenTelemetry, Sentry, PostHog, and custom telemetry ingestion with baseline/anomaly detection mapped directly to source code.
4. **Quality & Test Intelligence Engine** — Test discovery, coverage gap analysis, and Valid/Relevant/Executable test generation and execution (Jest, Vitest, Pytest, Playwright).
5. **Security Intelligence Engine** — Dependency vulnerability auditing, secret scanning, auth/authz analysis, and Semgrep/Trivy/OSV/Gitleaks correlation.
6. **Product & UX Intelligence Engine** — Funnel drop-offs, user journeys, and interaction errors correlated with frontend components and backend API latency.
7. **Autonomous Engineering Engine** — Isolated Docker sandbox execution, branch creation, code modification, test verification, diff generation, human-approved PR creation (Default Autonomy Level 3).
8. **Production Metrics & Reflection Engine (Phase G)** — Provider-independent 5-category metrics ingestion (`PERFORMANCE`, `RELIABILITY`, `PRODUCT_UX`, `ENGINEERING_QUALITY`, `INFRASTRUCTURE`), `MetricBaseline` snapshots, deterministic before/after comparisons & secondary regression detection, and 5-dimension post-change `ReflectionReport` evaluation (`implementationOutcome`, `technicalOutcome`, `deploymentOutcome`, `productOutcome`, `overallOutcome`) with follow-up suggestions (`/metrics` & `/reflections` UI).

## Technology Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend Command Center** | Next.js (JavaScript), React, Tailwind CSS, Lucide Icons, Recharts, React Flow, SSE/WebSockets |
| **Control Plane API** | Node.js, Express, Prisma ORM, PostgreSQL + `pgvector`, Redis, WebSockets |
| **AI Intelligence Service** | Python, FastAPI, LangGraph, LangChain, Pydantic, Tree-sitter / AST parsers, Model Provider Router |
| **Workflow & Execution** | Temporal (durable workflows), Docker (isolated execution sandboxes), GitHub APIs |

## Repository Structure

```text
Power-Ai/
├── apps/
│   ├── web/                    # Next.js (JavaScript) Engineering Command Center
│   └── api/                    # Node.js Express Control Plane API + Prisma ORM
├── services/
│   └── ai-engine/              # Python FastAPI AI Intelligence & LangGraph Orchestration
│   └── temporal-worker/        # TypeScript Temporal Worker for Persistent Improvement Loops
├── packages/
│   └── shared-schemas/         # Shared event schemas, API contracts, and enums
├── infra/
│   ├── docker/                 # Dockerfiles & init scripts (pgvector, temporal, etc.)
│   └── docker-compose.yml      # Local development infrastructure stack
├── README.md
├── ARCHITECTURE.md
├── PROJECT_PLAN.md
├── DATABASE_SCHEMA.md
├── API_DESIGN.md
├── AGENT_ARCHITECTURE.md
├── SECURITY.md
├── DEVELOPMENT_GUIDELINES.md
└── IMPLEMENTATION_STATUS.md
```

## Quick Start & Local Setup

### Prerequisites
- Node.js `>= 22.x`
- Python `>= 3.11`
- Docker & Docker Compose (for PostgreSQL + `pgvector`, Redis, and sandbox containers)
- Git

### 1. Environment Variables
Copy the example environment files and configure credentials:

```bash
cp .env.example .env
```

Required and optional environment variables:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (`postgresql://powerai:powerai@localhost:5432/powerai`) |
| `REDIS_URL` | Yes | Redis connection string (`redis://localhost:6379`) |
| `JWT_SECRET` | Yes | Secret for signing access & refresh JWTs (min 32 chars) |
| `ENCRYPTION_MASTER_KEY` | Yes | 32-byte hex/base64 key for AES-256-GCM integration credential encryption |
| `INTERNAL_SERVICE_TOKEN` | Yes | Shared bearer secret between Node.js API and Python AI Engine |
| `AI_ENGINE_URL` | Yes | URL of Python FastAPI AI service (default `http://localhost:8001`) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | For GitHub OAuth | GitHub OAuth App credentials (or users can connect via encrypted PAT) |
| `GITHUB_WEBHOOK_SECRET` | For Webhooks | HMAC-SHA256 secret for verifying GitHub webhook payloads |
| `GEMINI_API_KEY` | Optional* | Google Gemini API key for LLM reasoning |
| `ANTHROPIC_API_KEY` | Optional* | Anthropic Claude API key |
| `OPENAI_API_KEY` | Optional* | OpenAI API key |
| `LOCAL_LLM_BASE_URL` | Optional* | OpenAI-compatible self-hosted endpoint (e.g., vLLM / Ollama) |
| `TEMPORAL_ADDRESS` | Yes (for loops) | Temporal gRPC server address (default `localhost:7233`) |
| `TEMPORAL_NAMESPACE` | Yes (for loops) | Temporal namespace (default `default`) |
| `TEMPORAL_TASK_QUEUE` | Yes (for loops) | Task queue name (`powerai-improvement-loops`) |
| `TEMPORAL_WORKER_HEALTH_PORT` | Optional | HTTP readiness port for `temporal-worker` (default `8090`) |

*\*At least one LLM provider key enables full generative reasoning; deterministic static/AST/dependency analyzers operate even without external LLM credentials.*

### 2. Start Infrastructure Services (PostgreSQL, Redis, Temporal & Temporal UI) & Build Sandbox Image

```bash
docker-compose -f infra/docker-compose.yml up -d postgres redis temporal temporal-ui
docker build -t powerai-sandbox-runner:latest -f infra/docker/sandbox-runner.Dockerfile infra/docker
```

- Temporal gRPC frontend: `localhost:7233`
- Temporal Web UI: `http://localhost:8080`

### 3. Install Dependencies & Initialize Database

```bash
# Backend API & Temporal Worker (monorepo workspaces)
npm install
npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma
npm --workspace=apps/api run db:seed
npm --workspace=services/temporal-worker run build

# Python AI Engine
cd services/ai-engine
python -m venv .venv
.venv/Scripts/activate   # or source .venv/bin/activate on Linux/macOS
pip install -r requirements.txt
```

### 4. Run Services Locally

```bash
# Terminal 1: Node.js Control Plane API (port 4000)
npm --workspace=apps/api run dev

# Terminal 2: Temporal Worker (health on port 8090)
npm --workspace=services/temporal-worker run start

# Terminal 3: Python FastAPI AI Intelligence Service (port 8001)
uvicorn app.main:app --app-dir services/ai-engine --reload --port 8001

# Terminal 4: Next.js Command Center (port 3000)
npm --workspace=apps/web run dev
```

### 5. Temporal Operations, Troubleshooting & Production Notes

- **Inspecting Workflows**: Open Temporal Web UI at `http://localhost:8080`, select namespace `default`, and filter by workflow ID `improvement-loop-<loopId>` or task queue `powerai-improvement-loops`. You can also query workflow state via `GET /api/v1/projects/:projectId/loops/:loopId/workflow`.
- **Failed Activities**: Failed `runLangGraphInvestigationActivity` or DB activities appear in the workflow's Event History in Temporal Web UI with stack traces and bounded retry attempts (`maximumAttempts: 3`). Check `services/ai-engine` logs if the AI Engine timed out or returned HTTP 5xx.
- **Restart & Recovery**: `services/temporal-worker` can be restarted at any time; Temporal replays workflow history deterministically and resumes timers/signals without losing active Improvement Loops.
- **Production Deployment Limitations**: `infra/docker-compose.yml` uses `temporalio/auto-setup:1.25.2` backed by the local PostgreSQL instance for development convenience. For production, deploy separate Temporal services (`frontend`, `history`, `matching`, `worker`) with dedicated primary + visibility databases, TLS/mTLS between API/workers and Temporal, and horizontal worker replicas.

### 6. Run Tests

```bash
# API unit & integration tests
npm.cmd --workspace=apps/api test

# Temporal workflow tests (TestWorkflowEnvironment)
npm.cmd --workspace=services/temporal-worker test

# AI Engine pytest suite
services/ai-engine/.venv/Scripts/python.exe -m pytest services/ai-engine/tests -c services/ai-engine/pytest.ini -v

# Web Command Center production build (includes /projects/new/sources, /projects/[projectId]/data-sources, /projects/[projectId]/knowledge/*, /loops, /approvals, /metrics, /reflections, /integrations, /integrations/mcp)
npm.cmd --workspace=apps/web run build
```

## Documentation Index

- [ARCHITECTURE.md](./ARCHITECTURE.md) — System, component, event-flow, and Technical Decision Records
- [PROJECT_PLAN.md](./PROJECT_PLAN.md) — Phased implementation roadmap (Phases 0–8)
- [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) — ER diagram and 27-table normalized schema
- [API_DESIGN.md](./API_DESIGN.md) — REST, WebSocket/SSE, and internal AI service contracts
- [AGENT_ARCHITECTURE.md](./AGENT_ARCHITECTURE.md) — LangGraph + Temporal orchestration & 11 specialized agents
- [SECURITY.md](./SECURITY.md) — Auth, RBAC, tenant isolation, credential encryption, sandbox security
- [DEVELOPMENT_GUIDELINES.md](./DEVELOPMENT_GUIDELINES.md) — Engineering rules, coding standards, and test strategy
- [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) — Live milestone & verification status tracker
