1. How the Platform Behaves (The Core Architecture)

Unlike a typical AI chat box where you paste code snippets and get unverified text back, PowerAI behaves as a three-tier engineering system sharing one persistent context:

Next.js Command Center (http://localhost:3000) — The dark-first control interface for engineers, connected to live backend APIs and a WebSocket stream (/ws).
Node.js Control Plane (http://localhost:4000) — Enforces authentication, organization isolation, RBAC (OWNER, ADMIN, ENGINEER, VIEWER), AES-256-GCM encrypted credentials, audit logging, and stores all shared state in PostgreSQL and events in Redis.
Python AI Intelligence Engine (http://localhost:8001) — Clones/reads real repositories into workspaces/, parses code structure, builds a Knowledge Graph, runs a LangGraph Supervisor over specialized agents, verifies every finding against actual files, and runs isolated task/test workspaces.

Everything revolves around a Shared Intelligence Context stored in PostgreSQL: when you analyze a repo in Projects, the resulting profile, Knowledge Graph, findings, telemetry, and tasks are automatically available to AI Agents, Code Intelligence, Security, and Engineering Tasks.

2. What Every Section Can Do Right Now
A. Workspace & Governance (/register, /integrations, /settings)
Multi-Tenant Organizations: Registering at /register creates your user account, creates an isolated Organization, assigns you OWNER, and issues JWT access/refresh tokens. Every API query and WebSocket event is strictly scoped to your active organization.
Integrations Vault (/integrations):
Stores credentials (e.g., a GitHub Personal Access Token) encrypted at rest with AES-256-GCM. Responses only ever return masked hints (like ghp_****abcd).
Clicking the Verify (✓) button on a GitHub integration makes a live call to https://api.github.com/user to confirm the token works.
Settings (/settings):
Lets admins configure Data Retention Days and toggle Allow External LLM Providers (if turned off, the AI Engine blocks cloud LLM calls and runs only deterministic analyzers or a self-hosted LOCAL_LLM_BASE_URL).
Displays organization members/roles and an immutable Audit Trail of registrations, project creations, integrations, agent sessions, tasks, and approvals.
B. Repository Ingestion & Application Intelligence (/projects, /intelligence)
Projects (/projects):
Create a project with a configurable Autonomy Level (1–4) (defaults to Level 3: Sandbox + Human Approval Gate).
Link either a GitHub HTTPS repository (or click Browse GitHub using your connected token) or a Local Path on your machine (for example, D:\SideProjects-NonandaV\Power-Ai or another JS/React/Express/Python project).
Clicking Run Full Analysis triggers the Python AI Engine to clone/copy the repo, record the commit SHA, and build a structured Application Intelligence Profile:
Languages and file counts
Detected frameworks (Next.js, React, Express.js, NestJS, MongoDB, Prisma ORM, FastAPI, Django, Flask, LangGraph)
Extracted npm / requirements.txt dependencies
Discovered API routes (Express router.get/post/..., FastAPI @router.*, Next.js app/api/*/route.js)
Discovered Database entities (Prisma schema.prisma models, Mongoose models, Python BaseModel classes)
External services (MongoDB, PostgreSQL, Redis, Stripe, Sentry) and structural risks
Application Intelligence (/intelligence):
Renders the full profile and an interactive React Flow Knowledge Graph showing components organized across FRONTEND → API → DOMAIN → DATA layers and their verified edges (CALLS, IMPORTS, ROUTES_TO, READS_WRITES).
C. Multi-Agent Orchestration & Evidence-Backed Findings (/agents, /code-intelligence)
AI Agents (/agents):
Houses the 12-agent registry (supervisor + 11 specialized agents: repo_intelligence, architecture_analysis, code_analysis, observability, debugging, testing, security, product_intelligence, engineering, code_review, reflection).
When you submit a request (e.g., "Analyze my application and identify its five most important engineering problems"), the LangGraph Supervisor inspects your goal, selects the relevant specialized agents, runs them over your cloned workspace + shared context, and records individual AgentExecution timings, tools invoked, and evidence references.
If you add an LLM key (GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or LOCAL_LLM_BASE_URL) to .env, the ModelRouter synthesizes the final report using that provider (with automatic fallback). Without external keys, it produces a deterministic evidence summary.
Code Intelligence (/code-intelligence):
Displays findings tagged with Severity (CRITICAL–INFO), Certainty (CONFIRMED, PROBABLE, HYPOTHESIS), Confidence Score, Technical Explanation, Recommended Resolution, and the verified source snippet.
Evidence Verifier: Before any finding is saved, verify_finding_against_repo verifies the file actually exists in the cloned repo and extracts the real line snippet—preventing fabricated file paths or line numbers.
Clicking Create Engineering Task turns any finding directly into a tracked task in /tasks.
D. Autonomous Engineering & Human Approval Gate (/tasks)
Engineering Tasks (/tasks):
Create tasks manually or from a finding.
Clicking Execute in Sandbox copies the repo into an isolated task workspace (workspaces/<projectId>/sandboxes/<sandboxId>), checks out a new git branch (powerai/task-<id>), inspects the target file, generates a diff entry, and runs the repository's real test runner (npm test or pytest).
Human Approval Gate (Level 3): Execution automatically stops at AWAITING_APPROVAL and creates a pending ApprovalRequest. You inspect the diff and test pass/fail status, then click Approve & Open PR or Reject.
E. Lifecycle Modules (/observability, /testing, /security, /product, /improvements)
Observability (/observability): Create an OpenTelemetry ingestion endpoint (/api/v1/telemetry/ingest/:slug), POST real latency/error metrics (p50Ms, p95Ms, p99Ms, errorRate), automatically flag anomalies breaching thresholds, and chart timelines in Recharts.
Quality & Testing (/testing): Triggers real npm test or pytest execution on the linked workspace and records pass/fail counts and execution duration.
Security (/security): Runs static security checks (AI_AUTH_ANALYZER) for hardcoded credentials, eval/Function/shell=True injection risks, and dangerouslySetInnerHTML XSS sinks.
Product Intelligence (/product) & Improvements (/improvements): Provide the connected integration status, database schemas (ImprovementCycle baseline vs. post-deploy metrics), and UI views ready for PostHog funnel queries and post-deployment evaluations.
3. Honest Current Boundaries (What Is Next)

To be completely transparent about what is already live vs. what is still partial from the full 8-phase roadmap:

Sandbox code patching: Clicking Execute in Sandbox currently isolates the workspace, creates a git branch, generates a file-inspection diff preview, and runs your real test suite—it does not yet use an LLM to autonomously rewrite arbitrary code files on disk before diffing, and opening a live GitHub PR requires your repo to be on GitHub with a connected GitHub token that has repo write permissions.
Scanners & E2E: Security scanning uses the built-in Python static rules (AI_AUTH_ANALYZER); external CLI adapters like Semgrep, Trivy, Gitleaks, Playwright test generation, and Temporal durable workers are architected in the schema/docs for the next phase.
Test Tip: Try linking a real local or public GitHub JS/React/Express/Python repo in Projects (/projects) (or link D:\SideProjects-NonandaV\Power-Ai itself with Provider set to Local Path) and click Run Full Analysis to see the profile, routes, Knowledge Graph, and findings populate with real data immediately.