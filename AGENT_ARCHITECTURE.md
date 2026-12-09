# Central AI Intelligence & Multi-Agent Architecture

PowerAI is governed by a **Central Orchestration Layer** built in Python with **LangGraph** (stateful multi-agent reasoning graph) and **Temporal** (durable long-running workflow scheduling, retries, and human-approval signals).

## 1. Agent Interaction Diagram

```mermaid
flowchart TD
    UserReq["User Request / Telemetry Anomaly / Webhook Event"] --> Sup["Supervisor Agent (LangGraph Coordinator)"]
    Sup <-->|"Read / Update"| Ctx[("Shared Intelligence Context\nPostgreSQL + pgvector + Redis")]

    Sup -->|"1. Ingest & Map"| Repo["Repository Intelligence Agent"]
    Sup -->|"2. Graph & Layers"| Arch["Architecture Analysis Agent"]
    Sup -->|"3. Static & Patterns"| Code["Code Analysis Agent"]
    Sup -->|"4. Traces & Metrics"| Obs["Observability Agent"]
    Obs -->|"5. Root Cause"| Debug["Debugging Agent"]
    Sup -->|"6. Coverage & E2E"| Test["Testing Agent"]
    Sup -->|"7. Vulns & Secrets"| Sec["Security Agent"]
    Sup -->|"8. Funnels & UX"| Prod["Product Intelligence Agent"]
    Sup -->|"9. Sandbox Fix"| Eng["Engineering Agent"]
    Eng -->|"10. Diff Review"| Rev["Code Review Agent"]
    Sup -->|"11. Post-Deploy Eval"| Ref["Reflection Agent"]

    Eng -->|"Gate: Approval Required"| HITL{{"Human Approval Checkpoint"}}
    HITL -->|"Approved"| PR["Create GitHub Pull Request"]
    HITL -->|"Rejected"| Sup
```

## 2. Supervisor Agent Responsibilities

The **Supervisor Agent** is the sole top-level orchestrator:
1. Interprets the request or trigger event within the project's **Shared Intelligence Context**.
2. Decomposes the goal into a typed execution plan (`PlanStep[]`) with explicit agent assignments and dependencies.
3. Dispatches work to specialized agents with unique `task_id`s, timeouts, and retry budgets.
4. Collects and cross-validates findings, resolving conflicting hypotheses using evidence confidence scores.
5. Enforces human-in-the-loop approval checkpoints before destructive or external repository actions.
6. Synthesizes an evidence-backed executive report (no raw internal chain-of-thought exposed to users).

## 3. The 11 Specialized Agents & Least-Privilege Permissions

| # | Agent Key | Primary Responsibility | Permitted Tools (Least Privilege) |
| :--- | :--- | :--- | :--- |
| 1 | `repo_intelligence` | Repo sync, file tree, stack & manifest detection | `git_read`, `fs_read`, `manifest_parse` |
| 2 | `architecture_analysis` | AST parsing, Knowledge Graph construction, impact mapping | `ast_parse`, `graph_read_write`, `fs_read` |
| 3 | `code_analysis` | Complexity, dead code, anti-patterns, query inspection | `fs_read`, `ast_parse`, `static_lint`, `finding_write` |
| 4 | `observability` | OTel/Sentry metric baselines, anomaly detection, trace mapping | `telemetry_query`, `trace_read`, `graph_read` |
| 5 | `debugging` | Correlate traces + logs + code to isolate root cause | `telemetry_query`, `fs_read`, `git_blame`, `finding_write` |
| 6 | `testing` | Test discovery, Valid/Relevant/Executable test generation & run | `fs_read`, `sandbox_test_run`, `coverage_parse` |
| 7 | `security` | Dependency audit, secret detection, auth/authz & injection checks | `semgrep_scan`, `trivy_scan`, `osv_query`, `fs_read` |
| 8 | `product_intelligence` | PostHog funnel/session analysis correlated to code & API latency | `posthog_query`, `telemetry_query`, `graph_read` |
| 9 | `engineering` | Plan & implement fixes inside isolated Docker sandbox | `sandbox_fs_write`, `sandbox_exec`, `diff_generate` |
| 10 | `code_review` | Review generated diffs against rules, security & test coverage | `diff_read`, `fs_read`, `static_lint` |
| 11 | `reflection` | Compare pre/post-deploy metrics and classify improvement outcome | `telemetry_query`, `improvement_write` |

**Strict Permission Boundary**: Planning/analysis agents (`1–8`, `10`, `11`) have **zero write access** to files or git branches. Only `engineering` writes inside an ephemeral Docker workspace, and PR creation runs in a dedicated gated step after `approval_requests` status is `APPROVED`.

## 4. Shared Intelligence Context

Every agent invocation reads from and contributes to a persisted `SharedContext` object stored in PostgreSQL (`agent_sessions.shared_context`) and cached in Redis:
- `projectMetadata` & `repositoryRef` (owner, repo, commit SHA)
- `applicationProfile` & `knowledgeGraphSummary`
- `openFindings` (code, observability, security, UX)
- `activeTasks` & `recentTestResults`
- `telemetryBaselines` & `historicalImprovements`
- `userConstraints` & `previousAgentDecisions`

## 5. Evidence Verification Contract

No agent may persist a finding or claim without passing the **Evidence Verifier**:
1. Every `affected_file` must exist in the inspected commit SHA of the repository.
2. Any cited line range (`start_line`, `end_line`) must fall within actual file line bounds and match the referenced code snippet hash.
3. Findings must be tagged with `certainty_level` (`CONFIRMED`, `PROBABLE`, `HYPOTHESIS`) and a numeric `confidence_score` (`0.0–1.0`).

## 6. Model-Agnostic Provider Abstraction

The `ModelRouter` (`services/ai-engine/app/llm/router.py`) decouples agent reasoning from specific LLM vendors:

| Task Tier | Purpose | Default Selection Order |
| :--- | :--- | :--- |
| `fast` | Summarization, classification, formatting | Gemini Flash → GPT-4o-mini → Claude Haiku → Local |
| `reasoning` | Architecture, debugging, Supervisor planning | Gemini Pro → Claude Sonnet → GPT-4o → Local |
| `coding` | Patch generation, test writing, diff review | Claude Sonnet → Gemini Pro → GPT-4o → Local |
| `deterministic` | AST/static/dependency rules when no key configured | Rule-based analyzers (no external LLM egress) |

- Respects `organization.allow_external_llm`: if `false`, refuses third-party cloud LLM calls and routes only to `LOCAL_LLM_BASE_URL` or deterministic analyzers.
- Automatic circuit breaker & fallback when a configured provider returns rate-limit (`429`) or transient `5xx` errors.

## 7. LangGraph + Temporal Separation of Concerns

- **LangGraph** manages intra-session reasoning state, conditional agent routing, tool invocation loops, and evidence aggregation.
- **Temporal** (Phase 3+) wraps long-running multi-step jobs (full repository cloning, sandbox builds, multi-minute test suites, human-in-the-loop approval waits spanning hours/days) with durable retries and crash recovery.
