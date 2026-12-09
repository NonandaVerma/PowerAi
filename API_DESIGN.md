# API & Event Contract Design

All external client APIs are served by `apps/api` under `/api/v1` using JSON envelopes, JWT Bearer authentication, Zod request validation, and strict organization/project authorization.

## 1. Standard Conventions

### Response Envelope
```json
{
  "success": true,
  "data": {},
  "meta": {
    "requestId": "req_01J...",
    "pagination": { "page": 1, "limit": 20, "total": 42 }
  }
}
```

### Error Envelope
```json
{
  "success": false,
  "error": {
    "code": "FORBIDDEN_TENANT_ACCESS",
    "message": "User does not have permission to access this organization.",
    "details": []
  }
}
```

### Headers
- `Authorization: Bearer <accessToken>`
- `X-Organization-Id: <organizationUuid>` (required for org-scoped routes when user belongs to multiple orgs)

---

## 2. Public REST API Endpoints (`/api/v1`)

### Authentication (`/auth`)
| Method | Path | Description | Auth |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Create user & default personal organization | Public |
| `POST` | `/auth/login` | Authenticate user, return access & refresh JWTs | Public |
| `POST` | `/auth/refresh` | Rotate refresh token and issue new access token | Public |
| `GET` | `/auth/me` | Return authenticated user profile & memberships | Bearer |

### Organizations & RBAC (`/organizations`)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/organizations` | List organizations user belongs to | Any |
| `POST` | `/organizations` | Create new organization | Any |
| `GET` | `/organizations/:orgId` | Get organization details & settings | Member |
| `PATCH` | `/organizations/:orgId` | Update retention & external LLM policy | Admin/Owner |
| `GET` | `/organizations/:orgId/members` | List members and roles | Member |
| `POST` | `/organizations/:orgId/members` | Invite/add member with role | Admin/Owner |
| `GET` | `/organizations/:orgId/audit-logs` | Query organization audit trail | Admin/Owner |

### Projects & Overview (`/projects`)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/projects` | List projects in active organization | Viewer+ |
| `POST` | `/projects` | Create project workspace | Engineer+ |
| `GET` | `/projects/:projectId` | Get project overview + latest health summary | Viewer+ |
| `PATCH` | `/projects/:projectId` | Update autonomy level / branch / description | Admin+ |
| `DELETE` | `/projects/:projectId` | Archive or delete project | Owner/Admin |
| `GET` | `/overview` | Organization-wide command center metrics | Viewer+ |

### Integrations (`/integrations`)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/integrations` | List connected integrations (credentials masked) | Viewer+ |
| `POST` | `/integrations` | Connect & encrypt integration credentials (GitHub, Sentry, PostHog, OTel) | Admin+ |
| `POST` | `/integrations/:id/verify` | Verify live connectivity to provider | Engineer+ |
| `DELETE` | `/integrations/:id` | Revoke & delete integration | Admin+ |

### Repositories & Application Intelligence (`/projects/:projectId/...`)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `POST` | `/projects/:projectId/repositories` | Link GitHub repository URL or local repo | Engineer+ |
| `GET` | `/projects/:projectId/repositories/github-browse` | List accessible GitHub repos via connected integration | Engineer+ |
| `POST` | `/projects/:projectId/analyze` | Trigger full repository ingestion & profile generation | Engineer+ |
| `GET` | `/projects/:projectId/profile` | Retrieve latest `ApplicationProfile` | Viewer+ |
| `GET` | `/projects/:projectId/knowledge-graph` | Retrieve nodes & edges (`architecture_components` + `relationships`) | Viewer+ |

### Findings & Recommendations (`/projects/:projectId/findings`)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/projects/:projectId/findings` | Filter findings by module, severity, status, certainty | Viewer+ |
| `GET` | `/projects/:projectId/findings/:findingId` | Get detailed evidence, trace, and recommendations | Viewer+ |
| `PATCH` | `/projects/:projectId/findings/:findingId` | Update finding status (`DISMISSED`, `RESOLVED`, etc.) | Engineer+ |

### AI Agents & Orchestration (`/projects/:projectId/agents`)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/agents/catalog` | List 11 specialized agents + Supervisor metadata | Viewer+ |
| `POST` | `/projects/:projectId/agents/sessions` | Start Supervisor Agent investigation / plan | Engineer+ |
| `GET` | `/projects/:projectId/agents/sessions` | List agent sessions for project | Viewer+ |
| `GET` | `/projects/:projectId/agents/sessions/:sessionId` | Get session state, agent executions & evidence | Viewer+ |
| `POST` | `/projects/:projectId/agents/sessions/:sessionId/cancel` | Cancel active agent session | Engineer+ |

### Suggestions Engine (Phase D)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/projects/:projectId/suggestions` | List prioritized suggestions (`status`, `sourceType`, `severity`, `certaintyLevel`, `goalId`, `loopId` filters) | Viewer+ |
| `GET` | `/projects/:projectId/suggestions/:suggestionId` | Get suggestion details, `evidenceRefs`, `goal`, `loop`, and linked solutions | Viewer+ |
| `POST` | `/projects/:projectId/suggestions/generate` | Aggregate 8 signal sources, suppress noise, deduplicate via `dedupeKey`, and score priority | Engineer+ |
| `PATCH` | `/projects/:projectId/suggestions/:suggestionId` | Accept, dismiss, or mark suggestion implemented | Engineer+ |

### Solutions Exploration Engine (Phase E)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `POST` | `/projects/:projectId/suggestions/:suggestionId/solutions/explore` | Explore candidate solutions for an `ACCEPTED` suggestion (supports `forceRegenerate` versioning & `comparisonWeights`) | Engineer+ |
| `GET` | `/projects/:projectId/suggestions/:suggestionId/solutions` | List solution proposals for a suggestion (`includeHistory=true` returns prior versions) | Viewer+ |
| `GET` | `/projects/:projectId/suggestions/:suggestionId/solutions/compare` | Side-by-side weighted comparison matrix and recommendation rationale | Viewer+ |
| `GET` | `/projects/:projectId/suggestions/:suggestionId/solutions/recommended` | Retrieve the highest-ranked recommended proposal for a suggestion | Viewer+ |
| `GET` | `/projects/:projectId/solutions/history` | List versioned proposal history across a project | Viewer+ |
| `GET` | `/projects/:projectId/solutions/:solutionId` | Retrieve detailed proposal fields, assumptions, limitations, and evidence refs | Viewer+ |
| `POST` | `/projects/:projectId/solutions/:solutionId/select` | Select a solution proposal (supersedes active siblings, signals Temporal if loop-linked, creates zero tasks/PRs) | Engineer+ |
| `POST` | `/projects/:projectId/solutions/:solutionId/reject` | Reject a solution proposal with audit reason | Engineer+ |

### Autonomous Engineering Tasks, Approvals & PRs (Phase F Extended)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/projects/:projectId/tasks` | List engineering tasks with linked suggestion, solution, diffs, tests, approvals, PRs | Viewer+ |
| `POST` | `/projects/:projectId/tasks` | Create engineering task (optionally linked to `solutionProposalId`, `suggestionId`, `loopId`) | Engineer+ |
| `POST` | `/projects/:projectId/solutions/:solutionId/implement` | Create & execute coding task from a `SELECTED` solution proposal (`409` on active duplicate) | Engineer+ |
| `POST` | `/projects/:projectId/tasks/:taskId/execute` | Run autonomous coding agent inside isolated sandbox & persist plan, diffs, tests, logs (`409` if active) | Engineer+ |
| `POST` | `/projects/:projectId/tasks/:taskId/retry` | Safely retry a `FAILED`/`CANCELLED`/`PENDING` coding task with prior-attempt context | Engineer+ |
| `GET` | `/projects/:projectId/tasks/:taskId` | Get full task details, plan, diffs, test results, verification, and PR status | Viewer+ |
| `GET` | `/projects/:projectId/tasks/:taskId/execution` | Retrieve execution state, commit SHAs, iterations, verification report, and errors | Viewer+ |
| `GET` | `/projects/:projectId/tasks/:taskId/plan` | Retrieve structured `executionPlan` | Viewer+ |
| `GET` | `/projects/:projectId/tasks/:taskId/diff` | Retrieve file `CodeChange` entries and combined unified Git diff | Viewer+ |
| `GET` | `/projects/:projectId/tasks/:taskId/files` | Retrieve changed files summary and per-file diff stats | Viewer+ |
| `GET` | `/projects/:projectId/tasks/:taskId/logs` | Retrieve structured agent execution & sandbox test logs | Viewer+ |
| `POST` | `/projects/:projectId/tasks/:taskId/publish` | Push validated sandbox branch to remote origin (requires `APPROVED` `ApprovalRequest`) | Engineer+ |
| `POST` | `/projects/:projectId/tasks/:taskId/pull-request` | Push branch if needed and open GitHub PR (requires `APPROVED` `ApprovalRequest`) | Engineer+ |
| `GET` | `/approvals` | List pending approval requests across org/project with branch, commit, explanation & risks | Viewer+ |
| `POST` | `/approvals/:approvalId/decide` | Approve or reject gated action; triggers Temporal approval signal & PR creation on approval | Engineer+/Admin |
| `GET` | `/projects/:projectId/pull-requests` | List PRs created by PowerAI | Viewer+ |

### Quality/Testing, Security, Observability & Improvements
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `POST` | `/projects/:projectId/tests/discover` | Discover & register existing tests | Engineer+ |
| `POST` | `/projects/:projectId/tests/generate` | Generate Valid/Relevant/Executable tests | Engineer+ |
| `POST` | `/projects/:projectId/tests/run` | Execute tests in isolated runner | Engineer+ |
| `GET` | `/projects/:projectId/security/findings` | List correlated security findings | Viewer+ |
| `POST` | `/projects/:projectId/security/scan` | Run dependency/secret/SAST scan | Engineer+ |
| `POST` | `/telemetry/ingest/:sourceSlug` | OpenTelemetry/custom telemetry ingestion webhook | API Key |
| `GET` | `/projects/:projectId/observability/metrics` | Query latency, error rate, anomaly timelines | Viewer+ |
| `GET` | `/projects/:projectId/improvements` | List improvement cycles & before/after evaluations | Viewer+ |

### Production Metrics, Baselines, Regressions & Reflection Engine (Phase G)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/projects/:projectId/metrics` | Metrics workspace overview (definitions, recent observations, baselines, comparisons, collections) | Viewer+ |
| `GET` | `/projects/:projectId/metrics/definitions` | List normalized `MetricDefinition` catalog for a project | Viewer+ |
| `POST` | `/projects/:projectId/metrics/definitions` | Register or update a normalized `MetricDefinition` | Engineer+ |
| `POST` | `/projects/:projectId/metrics/observations` | Ingest raw metric samples, normalize into 5 categories, and deduplicate by `dedupeKey` | Engineer+ |
| `GET` | `/projects/:projectId/metrics/history` | Query time-series `MetricObservation` history with metric/environment filters | Viewer+ |
| `GET` | `/projects/:projectId/metrics/collections` | List `MetricCollection` adapter execution records | Viewer+ |
| `POST` | `/projects/:projectId/metrics/collect` | Trigger provider collection (`INTERNAL`, `REST_JSON`, `WEBHOOK`, or `NOT_CONFIGURED` for missing creds) | Engineer+ |
| `GET` | `/projects/:projectId/baselines` | List `MetricBaseline` snapshots (`goalId`, `loopId`, `executionId`, `status` filters) | Viewer+ |
| `POST` | `/projects/:projectId/baselines/capture` | Compute and persist execution/loop baseline (`SINGLE_POINT`/`WINDOW_AVERAGE`/`ROLLING_AVERAGE`/`MEDIAN`/`PERCENTILE`) | Engineer+ |
| `GET` | `/projects/:projectId/metrics/comparisons` | List before/after `MetricComparison` records | Viewer+ |
| `POST` | `/projects/:projectId/metrics/compare` | Compare before vs. after observations and detect secondary regressions | Engineer+ |
| `GET` | `/projects/:projectId/reflections` | List 5-dimension `ReflectionReport` records for a project | Viewer+ |
| `GET` | `/projects/:projectId/reflections/:reflectionId` | Retrieve detailed `ReflectionReport`, linked comparisons, task diffs/tests/PRs, and `ReflectionFinding` items | Viewer+ |
| `POST` | `/projects/:projectId/reflections/generate` | Evaluate outcome across implementation/technical/deployment/product dimensions and persist follow-up suggestions | Engineer+ |
| `GET` | `/projects/:projectId/loops/:loopId/reflection` | Get latest and historical `ReflectionReport` records for an `ImprovementLoop` | Viewer+ |
| `POST` | `/projects/:projectId/loops/:loopId/deployment` | Report deployment status (`DEPLOYED`/`NOT_DEPLOYED`/`ROLLED_BACK`) & signal Temporal workflow | Engineer+ |
| `GET` | `/projects/:projectId/regressions` | List detected `REGRESSION` findings across reflection runs | Viewer+ |

### Integrations & Observability Ecosystem + MCP Governance (Phase H)
| Method | Path | Description | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/integrations/providers` | List registered integration providers & metadata (filterable by `category`) | Viewer+ |
| `GET` | `/integrations/providers/:providerId` | Retrieve registry metadata & JSON config schema for a provider | Viewer+ |
| `GET` | `/integrations/providers/:providerId/capabilities` | Discover supported auth methods, webhook events, sync ops, and capabilities | Viewer+ |
| `GET` | `/projects/:projectId/integrations` | List project-bound and direct project integrations (credentials masked) | Viewer+ |
| `POST` | `/projects/:projectId/integrations` | Save provider configuration & encrypted credentials (`CONFIGURED` or `NOT_CONFIGURED`) | Admin+ |
| `GET` | `/integrations/:integrationId` | Retrieve sanitized integration detail, health, config, and project bindings | Viewer+ |
| `PATCH` | `/integrations/:integrationId` | Update integration metadata, config, scopes, or rotated credentials | Admin+ |
| `POST` | `/integrations/:integrationId/test` | Probe connectivity without promoting status unless `/connect` or `/verify` is called | Engineer+ |
| `POST` | `/integrations/:integrationId/connect` | Test connectivity and promote to `CONNECTED` only upon verified success | Engineer+ |
| `POST` | `/integrations/:integrationId/reconnect` | Re-test and reconnect a degraded or disconnected integration | Engineer+ |
| `POST` | `/integrations/:integrationId/disconnect` | Disconnect integration and emit realtime status update | Admin+ |
| `GET` | `/integrations/:integrationId/health` | Inspect integration health, error code/message, and sync timestamps | Viewer+ |
| `POST` | `/integrations/:integrationId/sync` | Execute `INITIAL` or cursor-based `INCREMENTAL` sync into findings/metrics/loops | Engineer+ |
| `GET` | `/integrations/:integrationId/sync-history` | List `IntegrationSyncRun` executions and counters | Viewer+ |
| `GET` | `/integrations/:integrationId/sync-status` | Get current sync status & latest run summary | Viewer+ |
| `GET` | `/integrations/:integrationId/webhooks` | List registered webhooks with secret hints (no plaintext secrets) | Viewer+ |
| `POST` | `/integrations/:integrationId/webhooks/register` | Register webhook subscription and store AES-256-GCM encrypted signing secret | Admin+ |
| `GET` | `/integrations/:integrationId/events` | List redacted `IntegrationEvent` records for an integration | Viewer+ |
| `GET` | `/projects/:projectId/integration-events` | Query project-scoped normalized integration events | Viewer+ |
| `GET` | `/integration-events/:eventId` | Inspect individual normalized integration event | Viewer+ |
| `POST` | `/integration-events/:eventId/retry` | Retry failed/queued downstream processing with exponential backoff tracking | Engineer+ |
| `POST` | `/integrations/:integrationId/notify` | Dispatch Slack/alert notification using reusable formatter (advisory only) | Engineer+ |
| `POST` | `/webhooks/:providerId` | Unified signature-verified, replay-protected, deduplicated webhook receiver | Signature |
| `GET` | `/integrations/mcp/servers` | List registered MCP servers with discovered tools and execution history | Viewer+ |
| `POST` | `/integrations/mcp/servers` | Register MCP server (`HTTP`, `SSE`, `STDIO`, `FIXTURE`) | Admin+ |
| `GET` | `/integrations/mcp/servers/:serverId` | Retrieve MCP server detail, tools, and recent invocations | Viewer+ |
| `PATCH` | `/integrations/mcp/servers/:serverId` | Update MCP server allowlist/endpoint/status | Admin+ |
| `DELETE` | `/integrations/mcp/servers/:serverId` | Remove MCP server and cascaded tools/history | Admin+ |
| `POST` | `/integrations/mcp/servers/:serverId/discover` | Discover MCP tools & JSON schemas cleanly | Engineer+ |
| `GET` | `/integrations/mcp/servers/:serverId/tools` | List discovered MCP tools & permission flags | Viewer+ |
| `POST` | `/integrations/mcp/tools/:toolId/enable` | Enable and allowlist an MCP tool | Engineer+ |
| `POST` | `/integrations/mcp/tools/:toolId/disable` | Disable an MCP tool | Engineer+ |
| `POST` | `/integrations/mcp/tools/:toolId/invoke` | Validate schema, check allowlist/confirmation, execute MCP tool & audit | Engineer+ |

### Continuous Improvement Orchestrator & Loops (`/loops`, `/projects/:projectId/loops`, `/goals`)
| Method | Path | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/loops` | List organization-wide Improvement Loops (filter by `projectId`, `status`) | JWT |
| `GET` | `/api/v1/loops/executions/:executionId` | Get `LoopExecution` detail, 11-stage checkpoints, coalesced events, linked findings/suggestions/tasks/reflections | JWT |
| `POST` | `/api/v1/loops/executions/:executionId/cancel` | Cancel an active `LoopExecution` and signal Temporal cancellation | JWT |
| `POST` | `/api/v1/loops/executions/:executionId/retry` | Retry a failed/cancelled `LoopExecution` within loop budget constraints | JWT |
| `POST` | `/api/v1/projects/:projectId/loops/:loopId/run` | Trigger a budget-checked manual loop run and signal `improvementLoopWorkflow` | JWT |
| `POST` / `PATCH` | `/api/v1/projects/:projectId/loops/:loopId/archive` | Archive an Improvement Loop and disable recurring schedule runs | JWT |
| `GET` / `PATCH` | `/api/v1/projects/:projectId/loops/:loopId/budget` | Read or update `budgetConfig` (`maxExecutionsPerDay`, `maxConcurrentExecutions`, `cooldownSecondsAfterFailure`, etc.) | JWT |
| `GET` | `/api/v1/projects/:projectId/loops/:loopId/executions` | List execution history for a loop | JWT |
| `PATCH` | `/api/v1/goals/:goalId` | Update goal details/status/metric evaluation fields | JWT |
| `GET` | `/api/v1/goals/:goalId/progress` | Compute live goal progress percentage against current telemetry | JWT |

### Project Data Source Discovery & Onboarding (`/integrations/catalogue`, `/projects/:projectId/data-sources*`)
| Method | Path | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/integrations/catalogue` | Grouped data-source categories & enriched registry metadata | JWT |
| `GET` | `/api/v1/projects/:projectId/sources/catalogue` | Project-merged category catalogue with selection/connection states | JWT |
| `GET` | `/api/v1/projects/:projectId/data-sources` | Unified Project Source Profile (`analysisMode`, `capabilities`, `freshness`, `missingContext`, `recommendations`) | JWT |
| `PUT` | `/api/v1/projects/:projectId/data-sources/selections` | Save selected/deselected providers without requiring credentials yet | Engineer+ |
| `POST` | `/api/v1/projects/:projectId/data-sources/skip-optional` | Skip all optional providers and continue in `SOURCE_CODE_ONLY` mode | Engineer+ |
| `POST` | `/api/v1/projects/:projectId/data-sources/connect` | Reuse Phase H vault & adapters to configure, bind, verify, and sync a provider | Engineer+ |
| `DELETE` | `/api/v1/projects/:projectId/data-sources/:provider` | Unbind/disconnect a provider while preserving historical findings & suggestions | Admin+ |
| `PATCH` | `/api/v1/projects/:projectId/data-sources/sync-toggle` | Enable/disable project binding synchronization | Engineer+ |
| `POST` | `/api/v1/projects/:projectId/onboarding/complete` | Mark onboarding step completion & persist derived `analysisMode` | Engineer+ |

### Webhooks (`/webhooks`)
| Method | Path | Description | Auth |
| :--- | :--- | :--- | :--- |
| `POST` | `/webhooks/github` | Receive push/PR events (HMAC-SHA256 verified) | Signature |

---

## 3. Internal Service Contract (`apps/api` ↔ `services/ai-engine`)

Protected by `Authorization: Bearer <INTERNAL_SERVICE_TOKEN>` on `http://ai-engine:8001/internal/v1`:

- `GET /internal/v1/health` — Service & LLM provider readiness check.
- `POST /internal/v1/intelligence/analyze` — Clones repo (using transient decrypted token), runs AST/dependency/structure analysis, builds Knowledge Graph, persists profile & returns evidence.
- `POST /internal/v1/agents/supervisor/run` — Executes LangGraph Supervisor workflow with shared project context & persists `agent_executions` and `engineering_findings`.
- `POST /internal/v1/engineering/execute` — Runs `CodingExecutionManager` in isolated sandbox (`powerai-sandbox-runner:latest`), plans edits, writes files to `task_dir`, runs tests in `task_dir`, verifies diffs, and creates local commit.
- `POST /internal/v1/engineering/publish-branch` — Pushes validated sandbox commit on approved branch to GitHub remote without modifying base repo.
- `POST /internal/v1/solutions/explore` — Collects verified repo/graph/baseline context, generates & validates candidate `SolutionProposalCandidate`s, scores & ranks alternatives.
- `POST /internal/v1/engineering/create-pr` — Executes approved branch push and GitHub PR creation.
- `POST /internal/v1/testing/run` — Executes test suite inside sandbox and parses genuine pass/fail/coverage output.
- `POST /internal/v1/metrics/normalize` — Normalizes heterogeneous metric payloads into canonical `NormalizedMetricSample` entries.
- `POST /internal/v1/metrics/collect` — Collects metrics for a configured provider or returns explicit `NOT_CONFIGURED` status when credentials are missing.
- `POST /internal/v1/baselines/compute` — Computes deterministic baseline values (`WINDOW_AVERAGE`, `MEDIAN`, `PERCENTILE`, etc.) or `BASELINE_UNAVAILABLE`/`INSUFFICIENT_DATA`.
- `POST /internal/v1/metrics/compare` — Executes direction-aware before/after math, confidence tiering, and secondary regression detection.
- `POST /internal/v1/reflections/generate` — Runs the LangGraph Reflection Engine (`implementationOutcome`, `technicalOutcome`, `deploymentOutcome`, `productOutcome`, `overallOutcome`), follow-up Phase D suggestion synthesis, and contradiction-guarded optional `ModelRouter` narrative.

---

## 4. Real-Time Channels (WebSocket / SSE)

Endpoint: `ws://<api-host>/ws?token=<jwt>` or `GET /api/v1/projects/:projectId/events` (SSE).

Canonical event payload:
```json
{
  "event": "AGENT_EXECUTION_UPDATED",
  "organizationId": "uuid",
  "projectId": "uuid",
  "timestamp": "2026-12-02T10:00:00Z",
  "payload": {
    "sessionId": "uuid",
    "taskId": "task_...",
    "agentKey": "code_analysis",
    "status": "COMPLETED",
    "summary": "Verified 3 findings against src/routes/auth.js"
  }
}
```

---

## 9. Knowledge Graph & Long-Term Engineering Memory API (Phase J)

All endpoints enforce `auth.requireAuth`, `auth.requireOrg`, and `auth.requireProject` ownership boundaries; mutations require `ENGINEER` role.

- `GET /api/v1/projects/:projectId/knowledge/overview` — Entity, relationship, memory, and latest `KnowledgeIndexSnapshot` counts.
- `POST /api/v1/projects/:projectId/knowledge/index` (`{ mode: 'INCREMENTAL' | 'FULL' }`) — Triggers AI Engine indexing and updates deduplicated `KnowledgeEntity` / `KnowledgeRelationship` records and invalidations.
- `GET /api/v1/projects/:projectId/knowledge/index-status` — Latest and historical `KnowledgeIndexSnapshot` records.
- `GET /api/v1/projects/:projectId/knowledge/entities` & `GET /api/v1/projects/:projectId/knowledge/entities/:entityId` — Filterable entity listing and single-node inspection with incoming/outgoing relations and related memories.
- `PATCH /api/v1/projects/:projectId/knowledge/entities/:entityId` — Human verification/correction of entity provenance/validity.
- `GET /api/v1/projects/:projectId/knowledge/relationships` & `PATCH /api/v1/projects/:projectId/knowledge/relationships/:relationshipId` — Controlled relationship inspection and human confirmation.
- `GET /api/v1/projects/:projectId/knowledge/search?q=...` — Filtered entity + memory search.
- `GET /api/v1/projects/:projectId/memory`, `GET /api/v1/projects/:projectId/memory/:memoryId`, `POST /api/v1/projects/:projectId/memory` — Long-term engineering memory records across `ARCHITECTURE`, `ENGINEERING`, `DECISION`, `EXECUTION`, `OPERATIONAL`, and `UNRESOLVED`.
- `PATCH /api/v1/projects/:projectId/memory/:memoryId` — Non-destructive human correction appending original evidence to `humanCorrections` and setting `provenance = HUMAN_CONFIRMED`.
- `GET /api/v1/projects/:projectId/knowledge/context` — Bounded `EngineeringContextBuilder` package used by Suggestions, Solutions, Coding Agent, Reflection, and Temporal activities.
- **Internal AI Service**: `POST /internal/v1/knowledge/index` — Incremental SHA-256 Python AST & JS/Prisma/SQL structural extractor.
