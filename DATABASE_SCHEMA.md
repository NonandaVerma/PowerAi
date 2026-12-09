# Database Schema & Data Model

PowerAI uses **PostgreSQL** with `pgvector` as the primary transactional, knowledge-graph, and semantic retrieval store. All multi-tenant entities include explicit `organization_id` and/or `project_id` boundaries, strict foreign keys, composite indexes, and audit timestamps.

Large telemetry payloads and raw source-code blobs are intentionally kept out of transactional relational tables (raw telemetry routes to partitioned/time-series tables or ClickHouse in later phases; repository snapshots live in ephemeral workspaces/object storage).

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    organizations ||--o{ organization_members : has
    users ||--o{ organization_members : belongs_to
    organizations ||--o{ projects : owns
    organizations ||--o{ integrations : configures
    organizations ||--o{ audit_logs : records

    projects ||--o{ repositories : links
    projects ||--o{ application_profiles : generates
    projects ||--o{ architecture_components : contains
    projects ||--o{ architecture_relationships : connects
    projects ||--o{ agent_sessions : runs
    projects ||--o{ engineering_findings : tracks
    projects ||--o{ engineering_tasks : manages
    projects ||--o{ test_suites : organizes
    projects ||--o{ security_findings : detects
    projects ||--o{ telemetry_sources : monitors
    projects ||--o{ improvement_cycles : evaluates
    projects ||--o{ workflow_executions : orchestrates

    application_profiles ||--o{ architecture_components : defines
    architecture_components ||--o{ architecture_relationships : source_target

    agent_definitions ||--o{ agent_sessions : instantiates
    agent_sessions ||--o{ agent_executions : logs

    engineering_findings ||--o{ recommendations : produces
    recommendations ||--o{ engineering_tasks : converts_to
    engineering_tasks ||--o{ code_changes : contains
    engineering_tasks ||--o{ approval_requests : gates
    engineering_tasks ||--o{ pull_requests : opens

    test_suites ||--o{ test_cases : includes
    test_cases ||--o{ test_executions : records
    telemetry_sources ||--o{ performance_metrics : emits
```

## 2. Complete 27-Entity Schema Specification

### Identity & Multi-Tenancy
1. **`users`**
   - `id` (UUID, PK), `email` (unique), `password_hash`, `full_name`, `avatar_url`, `is_active`, `last_login_at`, `created_at`, `updated_at`.
2. **`organizations`**
   - `id` (UUID, PK), `name`, `slug` (unique), `plan_tier` (`FREE`, `PRO`, `ENTERPRISE`), `retention_days` (default 90), `allow_external_llm` (boolean, default true), `created_at`, `updated_at`.
3. **`organization_members`**
   - `id` (UUID, PK), `organization_id` (FK → `organizations.id`), `user_id` (FK → `users.id`), `role` (`OWNER`, `ADMIN`, `ENGINEER`, `VIEWER`), `created_at`.
   - Unique index on `(organization_id, user_id)`.

### Projects, Repositories & Integrations
4. **`projects`**
   - `id` (UUID, PK), `organization_id` (FK), `name`, `slug`, `description`, `status` (`ACTIVE`, `ARCHIVED`), `autonomy_level` (int 1–4, default 3), `default_branch`, `health_score` (float), `created_by` (FK → `users.id`), `created_at`, `updated_at`.
5. **`repositories`**
   - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `provider` (`GITHUB`, `GITLAB`, `LOCAL`), `external_repo_id`, `owner`, `name`, `full_name`, `clone_url`, `default_branch`, `last_commit_sha`, `last_synced_at`, `sync_status` (`IDLE`, `SYNCING`, `READY`, `FAILED`), `created_at`, `updated_at`.
6. **`integrations`**
   - `id` (UUID, PK), `organization_id` (FK), `project_id` (nullable FK), `provider` (`GITHUB`, `SENTRY`, `POSTHOG`, `VERCEL`, `PROMETHEUS`, `SLACK`, `OPENTELEMETRY`, `DOCKER`, `MCP`), `display_name`, `status` (`NOT_CONFIGURED`, `CONFIGURED`, `CONNECTING`, `CONNECTED`, `DEGRADED`, `ERROR`, `DISCONNECTED`), `auth_method`, `credential_type`, `scopes` (JSONB), `encrypted_credentials` (AES-256-GCM ciphertext), `credentials_iv`, `credentials_tag`, `config_json` (non-secret metadata), `health_status`, `health_details` (JSONB), `last_verified_at`, `last_checked_at`, `last_synced_at`, `last_error_code`, `last_error_message`, `metadata` (JSONB), `created_at`, `updated_at`.
   - Phase H Extensions: `integration_project_bindings` (`integration_id`, `project_id` unique, `cursor_state`, `sync_config`), `integration_sync_runs` (`mode`, `status`, `cursor_before`, `cursor_after`, `records_*`, `rate_limit_reset_at`), `integration_webhooks` (encrypted signing secret), `integration_events` (`@@unique([organization_id, provider, dedupe_key])`, `signature_valid`, `normalized_data`, `redacted_payload`), `mcp_servers`, `mcp_tools` (`is_enabled`, `is_allowed`, `requires_confirmation`, `input_schema`), and `mcp_tool_executions`.

### Application Intelligence & Knowledge Graph
7. **`application_profiles`**
   - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `repository_id` (FK), `commit_sha`, `languages` (JSONB), `frameworks` (JSONB), `dependencies` (JSONB), `architecture_summary` (text), `architecture_type` (e.g., `NEXTJS_FULLSTACK`, `MERN`, `MICROSERVICE`), `frontend_modules` (JSONB), `backend_modules` (JSONB), `api_routes` (JSONB), `database_entities` (JSONB), `config_files` (JSONB), `external_services` (JSONB), `identified_risks` (JSONB), `diagram_mermaid` (text), `analyzed_at`, `created_at`.
8. **`architecture_components`**
   - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `profile_id` (FK → `application_profiles.id`), `component_type` (`UI_COMPONENT`, `PAGE`, `API_ROUTE`, `CONTROLLER`, `SERVICE`, `MODEL`, `DATABASE`, `EXTERNAL_SERVICE`, `CONFIG`), `name`, `file_path`, `symbol_name`, `layer` (`FRONTEND`, `API`, `DOMAIN`, `DATA`, `INFRA`), `metadata` (JSONB), `created_at`.
   - Indexed on `(project_id, component_type)` and `(project_id, file_path)`.
9. **`architecture_relationships`**
   - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `profile_id` (FK), `source_component_id` (FK → `architecture_components.id`), `target_component_id` (FK → `architecture_components.id`), `relationship_type` (`CALLS`, `IMPORTS`, `ROUTES_TO`, `READS_WRITES`, `DEPENDS_ON`, `AUTHENTICATES`), `evidence_file`, `evidence_line`, `confidence` (float), `created_at`.

### Central AI Agents & Orchestration
10. **`agent_definitions`**
    - `id` (UUID, PK), `key` (unique: `supervisor`, `repo_intelligence`, `architecture_analysis`, `code_analysis`, `observability`, `debugging`, `testing`, `security`, `product_intelligence`, `engineering`, `code_review`, `reflection`), `name`, `description`, `allowed_tools` (JSONB), `default_model_tier`, `is_active`, `created_at`, `updated_at`.
11. **`agent_sessions`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `initiated_by` (FK → `users.id`), `agent_definition_id` (nullable FK), `goal` (text), `status` (`PENDING`, `RUNNING`, `WAITING_APPROVAL`, `COMPLETED`, `FAILED`, `CANCELLED`), `shared_context` (JSONB), `final_summary` (text), `started_at`, `completed_at`, `created_at`, `updated_at`.
12. **`agent_executions`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `session_id` (FK → `agent_sessions.id`), `agent_key`, `task_id` (unique execution trace ID), `status` (`QUEUED`, `RUNNING`, `COMPLETED`, `FAILED`, `TIMEOUT`, `CANCELLED`), `model_provider`, `model_name`, `input_summary` (JSONB), `output_summary` (JSONB), `evidence_refs` (JSONB), `tools_invoked` (JSONB), `token_usage` (JSONB), `duration_ms`, `error_message`, `started_at`, `completed_at`, `created_at`.

### Findings, Recommendations & Engineering Execution
13. **`engineering_findings`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `session_id` (nullable FK), `source_module` (`CODE_INTELLIGENCE`, `OBSERVABILITY`, `SECURITY`, `QUALITY`, `PRODUCT_UX`), `category`, `severity` (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFO`), `status` (`OPEN`, `INVESTIGATING`, `TASK_CREATED`, `RESOLVED`, `DISMISSED`), `title`, `description`, `technical_explanation`, `root_cause_hypothesis`, `affected_file`, `start_line`, `end_line`, `evidence` (JSONB), `confidence_score` (float), `certainty_level` (`CONFIRMED`, `PROBABLE`, `HYPOTHESIS`), `recommended_resolution`, `estimated_impact`, `created_at`, `updated_at`.
14. **`recommendations`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `finding_id` (nullable FK), `title`, `rationale`, `proposed_approach`, `priority` (`P0`, `P1`, `P2`, `P3`), `estimated_effort`, `status` (`PROPOSED`, `ACCEPTED`, `REJECTED`, `IMPLEMENTED`), `created_at`, `updated_at`.
15. **`engineering_tasks`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `finding_id` (nullable FK), `recommendation_id` (nullable FK), `session_id` (nullable FK), `assigned_agent_key`, `title`, `description`, `execution_plan` (JSONB), `status` (`PENDING`, `PLANNING`, `EXECUTING`, `TESTING`, `AWAITING_APPROVAL`, `APPROVED`, `PR_OPENED`, `COMPLETED`, `FAILED`, `CANCELLED`), `branch_name`, `autonomy_level`, `sandbox_id`, `error_details`, `created_by` (FK → `users.id`), `created_at`, `updated_at`.
16. **`code_changes`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `task_id` (FK → `engineering_tasks.id`), `file_path`, `change_type` (`CREATE`, `MODIFY`, `DELETE`), `diff_patch` (text), `additions` (int), `deletions` (int), `review_status` (`PENDING`, `APPROVED`, `REJECTED`), `created_at`.

### Quality & Testing
17. **`test_suites`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `name`, `framework` (`JEST`, `VITEST`, `PYTEST`, `PLAYWRIGHT`), `suite_type` (`UNIT`, `INTEGRATION`, `API`, `E2E`), `discovered_from_repo` (boolean), `created_at`, `updated_at`.
18. **`test_cases`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `suite_id` (FK → `test_suites.id`), `name`, `file_path`, `requirement_tested`, `source_evidence` (JSONB), `generated_by_ai` (boolean), `implementation_code` (text), `validity_status` (`VALID`, `INVALID`, `UNVERIFIED`), `created_at`, `updated_at`.
19. **`test_executions`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `suite_id` (nullable FK), `task_id` (nullable FK), `status` (`QUEUED`, `RUNNING`, `PASSED`, `FAILED`, `ERROR`), `total_tests`, `passed_tests`, `failed_tests`, `skipped_tests`, `coverage_percent` (float), `failure_analysis` (JSONB), `artifact_uri`, `duration_ms`, `executed_at`, `created_at`.

### Security, Telemetry & Improvements
20. **`security_findings`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `scanner` (`SEMGREP`, `TRIVY`, `OSV`, `GITLEAKS`, `AI_AUTH_ANALYZER`), `rule_id`, `cve_id`, `severity` (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`), `title`, `description`, `affected_component`, `file_path`, `line_number`, `evidence` (JSONB), `remediation`, `status` (`OPEN`, `TRIAGED`, `FIXED`, `FALSE_POSITIVE`), `created_at`, `updated_at`.
21. **`telemetry_sources`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `integration_id` (nullable FK), `source_type` (`OPENTELEMETRY`, `SENTRY`, `POSTHOG`, `CUSTOM_API`), `endpoint_slug`, `status` (`ACTIVE`, `PAUSED`, `ERROR`), `anomaly_thresholds` (JSONB), `last_ingested_at`, `created_at`, `updated_at`.
22. **`performance_metrics`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `source_id` (FK → `telemetry_sources.id`), `metric_name`, `endpoint_or_service`, `p50_ms` (float), `p95_ms` (float), `p99_ms` (float), `error_rate` (float), `request_count` (int), `window_start`, `window_end`, `is_anomalous` (boolean), `created_at`.
    - Indexed on `(project_id, metric_name, window_start DESC)`.
23. **`improvement_cycles`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `task_id` (nullable FK), `finding_id` (nullable FK), `original_problem`, `baseline_metrics` (JSONB), `proposed_solution`, `implemented_changes` (JSONB), `testing_evidence` (JSONB), `deployment_ref`, `post_deploy_metrics` (JSONB), `outcome` (`PENDING`, `SUCCESSFUL`, `PARTIALLY_SUCCESSFUL`, `UNSUCCESSFUL`), `confidence_level` (float), `followup_recommendation`, `evaluated_at`, `created_at`, `updated_at`.

### Approvals, Pull Requests, Workflows & Audit
24. **`approval_requests`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `task_id` (nullable FK), `session_id` (nullable FK), `action_type` (`CREATE_PR`, `MODIFY_FILES`, `RUN_SECURITY_SCAN`, `MERGE_PR`, `DEPLOY`), `summary`, `payload_preview` (JSONB), `status` (`PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`), `requested_by_agent`, `decided_by` (nullable FK → `users.id`), `decision_note`, `decided_at`, `created_at`.
25. **`pull_requests`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `repository_id` (FK), `task_id` (nullable FK), `external_pr_number` (int), `title`, `body`, `head_branch`, `base_branch`, `pr_url`, `status` (`OPEN`, `MERGED`, `CLOSED`), `created_by_user_id` (nullable FK), `created_at`, `updated_at`.
26. **`workflow_executions`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `workflow_type` (`REPO_ANALYSIS`, `SUPERVISOR_RUN`, `AUTONOMOUS_TASK`, `TEST_RUN`, `IMPROVEMENT_EVAL`), `temporal_workflow_id`, `temporal_run_id`, `status` (`QUEUED`, `RUNNING`, `WAITING`, `COMPLETED`, `FAILED`, `CANCELLED`), `current_step`, `retry_count` (int), `timeout_seconds` (int), `error_message`, `started_at`, `completed_at`, `created_at`, `updated_at`.
27. **`audit_logs`**
    - `id` (UUID, PK), `organization_id` (FK), `project_id` (nullable FK), `actor_user_id` (nullable FK), `actor_agent_key`, `action`, `resource_type`, `resource_id`, `ip_address`, `metadata` (JSONB), `created_at`.
    - Append-only indexed on `(organization_id, created_at DESC)`.

### Continuous Improvement Orchestrator Extensions (Phase I)
- **`LoopStatus.ARCHIVED`**: Terminal/inactive archive state in `LoopStatus`.
- **`improvement_goals`** extensions: `metric_name`, `direction`, `current_value`, `progress_percent`, `last_evaluated_at`.
- **`improvement_loops`** extensions: `schedule_enabled`, `next_scheduled_at`, `archived_at`, `budget_config` (JSONB), `budget_usage` (JSONB), `health_status`.
- **`loop_executions`** extensions: `current_stage`, `stage_checkpoints` (JSONB), `coalesced_event_ids` (JSONB), `trigger_payload` (JSONB), `cancelled_at`.

### Project Data Source Discovery & Source-Aware Extensions (Phase I Addendum)
- **`ProductOutcome.PRODUCT_IMPACT_UNVERIFIED`**: Explicit reflection outcome when implementation succeeded (`SUCCESSFUL`/`PASSED`) without verified post-deployment runtime/product observations.
- **`projects`** extensions: `analysis_mode` (`SOURCE_CODE_ONLY`, `CONNECTED_DATA`, `HYBRID`), `onboarding_step`, `onboarding_completed_at`, `skipped_optional_sources`.
- **`project_data_source_selections`**: `id` (UUID, PK), `organization_id` (FK), `project_id` (FK), `provider` (`IntegrationProvider`), `is_selected`, `is_optional`, `is_skipped`, `selection_state`, `integration_id`, `notes`, `selected_by_id`, `selected_at`, `updated_at`. Unique `(project_id, provider)`.

### Semantic Retrieval Extension (Phase 2+)
- **`code_embeddings`** (separate table utilizing `pgvector`): `id`, `organization_id`, `project_id`, `repository_id`, `file_path`, `symbol_name`, `chunk_index`, `content_hash`, `embedding vector(1536)`, `created_at`. *(Reserved for future semantic retrieval; Phase J uses deterministic relational graph + memory queries.)*

### Phase J Knowledge Graph & Engineering Memory Models
- **`knowledge_entities`** (`KnowledgeEntity`): Project-scoped deduplicated graph nodes (`@@unique([projectId, entityKey])`) with `entityType` (`KnowledgeEntityType`), `moduleName`, `filePath`, `contentHash`, `commitSha`, `provenance` (`KnowledgeProvenance`), `confidence`, and `validityStatus` (`CURRENT`, `HISTORICAL`, `SUPERSEDED`, `UNVERIFIED`, `INVALIDATED`).
- **`knowledge_relationships`** (`KnowledgeRelationship`): Controlled typed edges (`KnowledgeRelationType`) (`@@unique([projectId, sourceEntityId, targetEntityId, relationType])`) linking `sourceEntity` → `targetEntity` with `evidenceFile`, `evidenceLine`, `provenance`, `confidence`, and `validityStatus`.
- **`knowledge_index_snapshots`** (`KnowledgeIndexSnapshot`): Tracks `mode` (`FULL`/`INCREMENTAL`), `commitSha`, `fileHashes` JSON, `filesDiscovered`, `filesIndexed`, `filesModified`, `filesDeleted`, `entitiesCount`, `relationshipsCount`, and `limitations`.
- **`engineering_memories`** (`EngineeringMemory`): Project-scoped persistent engineering memory (`@@unique([projectId, memoryKey])`) categorized by `MemoryCategory` (`ARCHITECTURE`, `ENGINEERING`, `DECISION`, `EXECUTION`, `OPERATIONAL`, `UNRESOLVED`), redacted `content` JSON, `relatedEntityKeys`, `relatedFilePaths`, lifecycle FK columns (`loopId`, `suggestionId`, `solutionId`, `executionId`, `taskId`, `reflectionId`), `humanCorrections` audit array, and `validityStatus`.
