from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class AnalyzeRepoRequest(BaseModel):
    organization_id: str
    project_id: str
    repository_id: str
    clone_url: str
    provider: str = "GITHUB"
    branch: str = "main"
    github_token: Optional[str] = None
    allow_external_llm: bool = True


class ComponentNode(BaseModel):
    key: str
    component_type: Literal[
        "UI_COMPONENT",
        "PAGE",
        "API_ROUTE",
        "CONTROLLER",
        "SERVICE",
        "MODEL",
        "DATABASE",
        "EXTERNAL_SERVICE",
        "CONFIG",
    ]
    name: str
    file_path: Optional[str] = None
    symbol_name: Optional[str] = None
    layer: Literal["FRONTEND", "API", "DOMAIN", "DATA", "INFRA"]
    metadata: dict[str, Any] = Field(default_factory=dict)


class RelationshipEdge(BaseModel):
    source_key: str
    target_key: str
    relationship_type: Literal[
        "CALLS",
        "IMPORTS",
        "ROUTES_TO",
        "READS_WRITES",
        "DEPENDS_ON",
        "AUTHENTICATES",
    ]
    evidence_file: Optional[str] = None
    evidence_line: Optional[int] = None
    confidence: float = 0.9


class VerifiedFinding(BaseModel):
    source_module: Literal[
        "CODE_INTELLIGENCE",
        "OBSERVABILITY",
        "SECURITY",
        "QUALITY",
        "PRODUCT_UX",
    ] = "CODE_INTELLIGENCE"
    category: str
    severity: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
    title: str
    description: str
    technical_explanation: str
    root_cause_hypothesis: Optional[str] = None
    affected_file: Optional[str] = None
    start_line: Optional[int] = None
    end_line: Optional[int] = None
    evidence: dict[str, Any] = Field(default_factory=dict)
    confidence_score: float = 0.85
    certainty_level: Literal["CONFIRMED", "PROBABLE", "HYPOTHESIS"] = "CONFIRMED"
    recommended_resolution: str
    estimated_impact: Optional[str] = None


class AnalyzeRepoResponse(BaseModel):
    commit_sha: Optional[str] = None
    languages: dict[str, int] = Field(default_factory=dict)
    frameworks: list[str] = Field(default_factory=list)
    dependencies: dict[str, Any] = Field(default_factory=dict)
    architecture_type: str = "WEB_APPLICATION"
    architecture_summary: str
    frontend_modules: list[dict[str, Any]] = Field(default_factory=list)
    backend_modules: list[dict[str, Any]] = Field(default_factory=list)
    api_routes: list[dict[str, Any]] = Field(default_factory=list)
    database_entities: list[dict[str, Any]] = Field(default_factory=list)
    config_files: list[str] = Field(default_factory=list)
    external_services: list[str] = Field(default_factory=list)
    identified_risks: list[str] = Field(default_factory=list)
    diagram_mermaid: str = ""
    health_score: float = 80.0
    components: list[ComponentNode] = Field(default_factory=list)
    relationships: list[RelationshipEdge] = Field(default_factory=list)
    initial_findings: list[VerifiedFinding] = Field(default_factory=list)


class SupervisorRequest(BaseModel):
    session_id: str
    organization_id: str
    project_id: str
    goal: str
    requested_modules: list[str] = Field(default_factory=list)
    shared_context: dict[str, Any] = Field(default_factory=dict)
    allow_external_llm: bool = True


class AgentExecutionRecord(BaseModel):
    agent_key: str
    task_id: str
    status: str = "COMPLETED"
    model_provider: Optional[str] = None
    model_name: Optional[str] = None
    input_summary: dict[str, Any] = Field(default_factory=dict)
    output_summary: dict[str, Any] = Field(default_factory=dict)
    evidence_refs: list[dict[str, Any]] = Field(default_factory=list)
    tools_invoked: list[str] = Field(default_factory=list)
    duration_ms: int = 0


class SupervisorResponse(BaseModel):
    session_id: str
    status: str = "COMPLETED"
    final_summary: str
    executions: list[AgentExecutionRecord] = Field(default_factory=list)
    findings: list[VerifiedFinding] = Field(default_factory=list)


class ExecuteTaskRequest(BaseModel):
    task_id: str
    organization_id: str
    project_id: str
    title: str
    description: str
    finding: Optional[dict[str, Any]] = None
    solution_proposal: Optional[dict[str, Any]] = None
    suggestion: Optional[dict[str, Any]] = None
    application_profile: Optional[dict[str, Any]] = None
    knowledge_graph: Optional[dict[str, Any]] = None
    engineering_context: Optional[dict[str, Any]] = None
    engineering_findings: list[dict[str, Any]] = Field(default_factory=list)
    previous_attempts: list[dict[str, Any]] = Field(default_factory=list)
    constraints: dict[str, Any] = Field(default_factory=dict)
    max_iterations: int = Field(default=3, ge=1, le=5)
    repository: dict[str, Any]
    github_token: Optional[str] = None
    autonomy_level: int = 3
    allow_external_llm: bool = True


class CodeChangeRecord(BaseModel):
    file_path: str
    change_type: Literal["CREATE", "MODIFY", "DELETE"] = "MODIFY"
    diff_patch: str
    additions: int = 0
    deletions: int = 0


class TestRunResult(BaseModel):
    passed: bool
    total_tests: int = 0
    passed_tests: int = 0
    failed_tests: int = 0
    skipped_tests: int = 0
    coverage_percent: Optional[float] = None
    output: str = ""
    duration_ms: int = 0
    executed_workdir: Optional[str] = None
    sandbox_mode: Optional[str] = None
    failure_analysis: Optional[dict[str, Any]] = None


class ExecuteTaskResponse(BaseModel):
    task_id: str
    status: Literal["AWAITING_APPROVAL", "FAILED"] = "AWAITING_APPROVAL"
    branch_name: str
    sandbox_id: str
    sandbox_mode: str
    base_commit_sha: Optional[str] = None
    resulting_commit_sha: Optional[str] = None
    iteration_count: int = 1
    execution_plan: dict[str, Any]
    code_changes: list[CodeChangeRecord] = Field(default_factory=list)
    unified_diff: str = ""
    test_result: Optional[TestRunResult] = None
    verification_report: dict[str, Any] = Field(default_factory=dict)
    execution_logs: list[dict[str, Any]] = Field(default_factory=list)
    explanation: str = ""
    remaining_risks: list[str] = Field(default_factory=list)
    changed_files_summary: dict[str, Any] = Field(default_factory=dict)
    error_details: Optional[str] = None


class PublishBranchRequest(BaseModel):
    task_id: str
    project_id: str
    sandbox_id: str
    branch_name: str
    base_branch: str = "main"
    clone_url: str
    github_token: str


class PublishBranchResponse(BaseModel):
    pushed: bool
    branch_name: str
    commit_sha: Optional[str] = None
    message: str


class CreatePrRequest(BaseModel):
    task_id: str
    project_id: str
    sandbox_id: Optional[str] = None
    repository_full_name: str
    clone_url: str
    head_branch: str
    base_branch: str = "main"
    title: str
    body: str = ""
    github_token: str


class CreatePrResponse(BaseModel):
    pr_number: int
    title: str
    body: str
    head_branch: str
    base_branch: str
    pr_url: str


class TestRunRequest(BaseModel):
    project_id: str
    organization_id: str
    clone_url: Optional[str] = None
    branch: str = "main"
    task_dir: Optional[str] = None
    sandbox_id: Optional[str] = None


class SecurityScanRequest(BaseModel):
    project_id: str
    organization_id: str
    clone_url: Optional[str] = None
    branch: str = "main"


class GenerateSuggestionsRequest(BaseModel):
    organization_id: str
    project_id: str
    goal_id: Optional[str] = None
    loop_id: Optional[str] = None
    execution_id: Optional[str] = None
    goal: Optional[dict[str, Any]] = None
    active_goals: list[dict[str, Any]] = Field(default_factory=list)
    active_loops: list[dict[str, Any]] = Field(default_factory=list)
    loop_events: list[dict[str, Any]] = Field(default_factory=list)
    application_profile: Optional[dict[str, Any]] = None
    recent_metrics: list[dict[str, Any]] = Field(default_factory=list)
    error_events: list[dict[str, Any]] = Field(default_factory=list)
    security_findings: list[dict[str, Any]] = Field(default_factory=list)
    test_executions: list[dict[str, Any]] = Field(default_factory=list)
    engineering_findings: list[dict[str, Any]] = Field(default_factory=list)
    product_signals: list[dict[str, Any]] = Field(default_factory=list)
    feedback_items: list[dict[str, Any]] = Field(default_factory=list)
    source_profile: Optional[dict[str, Any]] = None
    engineering_context: Optional[dict[str, Any]] = None
    allow_external_llm: bool = True


class SuggestionCandidate(BaseModel):
    source_type: Literal[
        "APPLICATION_METRICS",
        "ERROR_MONITORING",
        "REPOSITORY_ANALYSIS",
        "SECURITY_SCAN",
        "TEST_EXECUTION",
        "USER_BEHAVIOUR",
        "PRODUCT_FEEDBACK",
        "HISTORICAL_FINDING",
        "LOOP_EVENT",
    ]
    dedupe_key: str
    goal_id: Optional[str] = None
    loop_id: Optional[str] = None
    problem_statement: str
    supporting_evidence: dict[str, Any] = Field(default_factory=dict)
    evidence_refs: list[dict[str, Any]] = Field(default_factory=list)
    affected_components: list[str] = Field(default_factory=list)
    severity: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
    certainty_level: Literal["CONFIRMED", "PROBABLE", "HYPOTHESIS"] = "PROBABLE"
    confidence: float
    expected_impact: str
    impact_tier: Literal["HIGH", "MEDIUM", "LOW"] = "MEDIUM"
    effort_tier: Literal["LOW", "MEDIUM", "HIGH"] = "MEDIUM"
    relevant_metric: str
    priority_score: float
    recommended_action: str
    source_provenance: Optional[str] = None
    missing_evidence_to_confirm: list[str] = Field(default_factory=list)
    novelty_status: Literal["NEW", "RECURRING", "KNOWN", "REAPPEARED", "STALE_EVIDENCE"] = "NEW"
    recurrence_count: int = 1
    reappeared: bool = False
    memory_refs: list[dict[str, Any]] = Field(default_factory=list)


class GenerateSuggestionsResponse(BaseModel):
    suggestions: list[SuggestionCandidate] = Field(default_factory=list)
    suppressed_noise_count: int = 0
    deduplicated_count: int = 0
    evidence_sources_inspected: int = 0
    analysis_mode: str = "SOURCE_CODE_ONLY"
    available_evidence_categories: list[str] = Field(default_factory=list)
    missing_evidence_categories: list[str] = Field(default_factory=list)


class ExploreSolutionsRequest(BaseModel):
    organization_id: str
    project_id: str
    suggestion: dict[str, Any]
    goal: Optional[dict[str, Any]] = None
    loop: Optional[dict[str, Any]] = None
    application_profile: Optional[dict[str, Any]] = None
    knowledge_graph: Optional[dict[str, Any]] = None
    engineering_findings: list[dict[str, Any]] = Field(default_factory=list)
    previous_solutions: list[dict[str, Any]] = Field(default_factory=list)
    telemetry_baselines: list[dict[str, Any]] = Field(default_factory=list)
    source_profile: Optional[dict[str, Any]] = None
    engineering_context: Optional[dict[str, Any]] = None
    comparison_weights: Optional[dict[str, float]] = None
    allow_external_llm: bool = True


class SolutionProposalCandidate(BaseModel):
    solution_id: str
    suggestion_id: str
    category: Literal[
        "MINIMAL_CODE_CORRECTION",
        "PERFORMANCE_OPTIMIZATION",
        "ARCHITECTURAL_IMPROVEMENT",
        "DATABASE_OPTIMIZATION",
        "SECURITY_REMEDIATION",
        "RELIABILITY_IMPROVEMENT",
        "SCALABILITY_IMPROVEMENT",
        "MAINTAINABILITY_IMPROVEMENT",
        "DEPENDENCY_OR_CONFIG_CORRECTION",
        "UX_AND_ACCESSIBILITY_IMPROVEMENT",
    ]
    title: str
    approach: str
    technical_explanation: str
    root_cause_addressed: str
    affected_components: list[str] = Field(default_factory=list)
    affected_files: list[str] = Field(default_factory=list)
    implementation_steps: list[str] = Field(default_factory=list)
    dependencies: list[str] = Field(default_factory=list)
    prerequisites: list[str] = Field(default_factory=list)
    estimated_effort: Literal["LOW", "MEDIUM", "HIGH"]
    technical_complexity: Literal["LOW", "MEDIUM", "HIGH"]
    implementation_risk: Literal["LOW", "MEDIUM", "HIGH"]
    regression_risk: Literal["LOW", "MEDIUM", "HIGH"]
    maintainability_impact: Literal["POSITIVE", "NEUTRAL", "NEGATIVE"]
    scalability_impact: Literal["POSITIVE", "NEUTRAL", "NEGATIVE"]
    security_impact: Literal["POSITIVE", "NEUTRAL", "NEGATIVE"]
    expected_outcome: str
    assumptions: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    supporting_evidence_refs: list[dict[str, Any]] = Field(default_factory=list)
    confidence_score: float
    validation_status: Literal[
        "VERIFIED_APPROACH",
        "PROBABLE_APPROACH",
        "HYPOTHETICAL_APPROACH",
    ]
    validation_notes: list[str] = Field(default_factory=list)
    comparison_score: float = 0.0
    advantages: list[str] = Field(default_factory=list)
    disadvantages: list[str] = Field(default_factory=list)
    trade_offs: str = ""
    testing_strategy: str = ""
    expected_metric_delta: dict[str, Any] = Field(default_factory=dict)
    evidence_breakdown: dict[str, Any] = Field(default_factory=dict)


class ExploreSolutionsResponse(BaseModel):
    suggestion_id: str
    context_summary: dict[str, Any] = Field(default_factory=dict)
    proposals: list[SolutionProposalCandidate] = Field(default_factory=list)
    comparison_matrix: list[dict[str, Any]] = Field(default_factory=list)
    recommended_solution_id: Optional[str] = None
    recommendation_rationale: str
    uncertainty_notes: list[str] = Field(default_factory=list)
    weights_used: dict[str, float] = Field(default_factory=dict)
    single_solution_reason: Optional[str] = None


class RawMetricInput(BaseModel):
    name: str
    value: Optional[float] = None
    timestamp: Optional[str] = None
    unit: Optional[str] = None
    category: Optional[
        Literal["PERFORMANCE", "RELIABILITY", "PRODUCT_UX", "ENGINEERING_QUALITY", "INFRASTRUCTURE"]
    ] = None
    direction: Optional[
        Literal["LOWER_IS_BETTER", "HIGHER_IS_BETTER", "TARGET_RANGE", "INFORMATIONAL"]
    ] = None
    environment: str = "production"
    source: str = "INTERNAL"
    tags: dict[str, Any] = Field(default_factory=dict)
    dimensions: dict[str, Any] = Field(default_factory=dict)
    dedupe_key: Optional[str] = None
    threshold_config: Optional[dict[str, Any]] = None


class NormalizedMetricSample(BaseModel):
    name: str
    display_name: str
    category: Literal["PERFORMANCE", "RELIABILITY", "PRODUCT_UX", "ENGINEERING_QUALITY", "INFRASTRUCTURE"]
    direction: Literal["LOWER_IS_BETTER", "HIGHER_IS_BETTER", "TARGET_RANGE", "INFORMATIONAL"]
    unit: str
    value: float
    timestamp: str
    environment: str
    source: str
    tags: dict[str, Any] = Field(default_factory=dict)
    dimensions: dict[str, Any] = Field(default_factory=dict)
    dedupe_key: Optional[str] = None
    threshold_config: Optional[dict[str, Any]] = None


class CollectMetricsRequest(BaseModel):
    organization_id: str
    project_id: str
    provider: Literal["INTERNAL", "REST_JSON", "WEBHOOK", "SENTRY", "POSTHOG", "VERCEL", "PROMETHEUS"] = "INTERNAL"
    environment: str = "production"
    config: dict[str, Any] = Field(default_factory=dict)
    raw_payloads: list[dict[str, Any]] = Field(default_factory=list)


class CollectMetricsResponse(BaseModel):
    provider: str
    environment: str
    status: Literal["COMPLETED", "NOT_CONFIGURED", "FAILED"]
    records_collected: int = 0
    skipped_invalid: int = 0
    normalized_samples: list[NormalizedMetricSample] = Field(default_factory=list)
    message: str = ""


class ComputeBaselineRequest(BaseModel):
    organization_id: str
    project_id: str
    metric_name: str
    endpoint_or_service: str = "default"
    environment: str = "production"
    aggregation_type: Literal["SINGLE_POINT", "WINDOW_AVERAGE", "ROLLING_AVERAGE", "MEDIAN", "PERCENTILE"] = "WINDOW_AVERAGE"
    percentile: Optional[int] = Field(default=95, ge=1, le=99)
    min_samples: int = Field(default=3, ge=1)
    observations: list[dict[str, Any]] = Field(default_factory=list)
    unit: str = "ms"
    source_profile: Optional[dict[str, Any]] = None


class ComputeBaselineResponse(BaseModel):
    metric_name: str
    endpoint_or_service: str
    environment: str
    aggregation_type: str
    percentile: Optional[int] = None
    status: Literal["CAPTURED", "INSUFFICIENT_DATA", "BASELINE_UNAVAILABLE"]
    baseline_value: Optional[float] = None
    sample_size: int = 0
    unit: str = "ms"
    window_start: Optional[str] = None
    window_end: Optional[str] = None
    missing_evidence_explanation: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class CompareMetricsRequest(BaseModel):
    organization_id: str
    project_id: str
    target_metric_names: list[str] = Field(default_factory=list)
    baselines: list[dict[str, Any]] = Field(default_factory=list)
    before_observations: list[dict[str, Any]] = Field(default_factory=list)
    after_observations: list[dict[str, Any]] = Field(default_factory=list)
    metric_definitions: list[dict[str, Any]] = Field(default_factory=list)
    environment: str = "production"
    measurement_window: str = "post_change"
    min_samples: int = Field(default=3, ge=1)
    new_findings: list[dict[str, Any]] = Field(default_factory=list)
    source_profile: Optional[dict[str, Any]] = None


class MetricComparisonItem(BaseModel):
    metric_name: str
    category: str
    direction: Literal["LOWER_IS_BETTER", "HIGHER_IS_BETTER", "TARGET_RANGE", "INFORMATIONAL"]
    unit: str
    baseline_id: Optional[str] = None
    before_value: Optional[float] = None
    after_value: Optional[float] = None
    before_sample_size: int = 0
    after_sample_size: int = 0
    absolute_change: Optional[float] = None
    percentage_change: Optional[float] = None
    percentage_point_change: Optional[float] = None
    comparison_status: Literal[
        "IMPROVED",
        "REGRESSED",
        "UNCHANGED",
        "MIXED",
        "INCONCLUSIVE",
        "INSUFFICIENT_DATA",
        "BASELINE_UNAVAILABLE",
        "POST_DEPLOYMENT_DATA_PENDING",
    ]
    confidence: float = 0.0
    statistical_notes: dict[str, Any] = Field(default_factory=dict)
    measurement_window: str
    environment: str
    is_target_metric: bool = False
    evidence_refs: list[dict[str, Any]] = Field(default_factory=list)


class RegressionItem(BaseModel):
    severity: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
    metric_name: str
    title: str
    description: str
    before_value: Optional[float] = None
    after_value: Optional[float] = None
    observed_change: str
    expected_threshold: Optional[str] = None
    evidence_source: str
    confidence: float
    recommendation: str
    evidence_refs: list[dict[str, Any]] = Field(default_factory=list)


class CompareMetricsResponse(BaseModel):
    comparisons: list[MetricComparisonItem] = Field(default_factory=list)
    regressions: list[RegressionItem] = Field(default_factory=list)
    summary_status: str = "INCONCLUSIVE"
    missing_evidence_explanation: Optional[str] = None


class GenerateReflectionRequest(BaseModel):
    organization_id: str
    project_id: str
    improvement_goal: Optional[dict[str, Any]] = None
    improvement_loop: Optional[dict[str, Any]] = None
    loop_execution: Optional[dict[str, Any]] = None
    suggestion: Optional[dict[str, Any]] = None
    solution_proposal: Optional[dict[str, Any]] = None
    engineering_task: Optional[dict[str, Any]] = None
    code_changes: list[dict[str, Any]] = Field(default_factory=list)
    test_executions: list[dict[str, Any]] = Field(default_factory=list)
    approval_requests: list[dict[str, Any]] = Field(default_factory=list)
    pull_requests: list[dict[str, Any]] = Field(default_factory=list)
    deployment_info: Optional[dict[str, Any]] = None
    baselines: list[dict[str, Any]] = Field(default_factory=list)
    before_observations: list[dict[str, Any]] = Field(default_factory=list)
    after_observations: list[dict[str, Any]] = Field(default_factory=list)
    metric_definitions: list[dict[str, Any]] = Field(default_factory=list)
    new_findings: list[dict[str, Any]] = Field(default_factory=list)
    source_profile: Optional[dict[str, Any]] = None
    engineering_context: Optional[dict[str, Any]] = None
    allow_external_llm: bool = True


class ReflectionFindingCandidate(BaseModel):
    finding_type: Literal["IMPROVEMENT_EVIDENCE", "REGRESSION", "RISK", "FOLLOW_UP"]
    severity: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
    title: str
    description: str
    metric_name: Optional[str] = None
    before_value: Optional[float] = None
    after_value: Optional[float] = None
    observed_change: Optional[str] = None
    expected_threshold: Optional[str] = None
    evidence_source: Optional[str] = None
    evidence_refs: list[dict[str, Any]] = Field(default_factory=list)
    confidence: float = 0.0
    recommendation: Optional[str] = None


class GenerateReflectionResponse(BaseModel):
    status: Literal["PENDING", "COMPLETED", "FAILED", "AWAITING_DEPLOYMENT", "AWAITING_METRICS"]
    generation_mode: Literal["DETERMINISTIC", "LLM_ASSISTED", "HYBRID"]
    implementation_outcome: Literal["SUCCESSFUL", "PARTIALLY_SUCCESSFUL", "FAILED", "NOT_VERIFIED"]
    technical_outcome: Literal["PASSED", "PARTIALLY_PASSED", "FAILED", "INCONCLUSIVE"]
    deployment_outcome: Literal["DEPLOYED", "NOT_DEPLOYED", "DEPLOYMENT_FAILED", "ROLLED_BACK", "UNKNOWN"]
    product_outcome: Literal[
        "IMPROVED",
        "PARTIALLY_IMPROVED",
        "NO_MEASURABLE_IMPROVEMENT",
        "REGRESSED",
        "MIXED",
        "INCONCLUSIVE",
        "PENDING_DATA",
        "PRODUCT_IMPACT_UNVERIFIED",
        "NOT_APPLICABLE",
    ]
    overall_outcome: Literal[
        "SUCCESSFUL_IMPROVEMENT",
        "TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED",
        "PARTIAL_SUCCESS",
        "NO_MEASURABLE_IMPROVEMENT",
        "REGRESSION_DETECTED",
        "FAILED_IMPLEMENTATION",
        "AWAITING_DEPLOYMENT",
        "AWAITING_METRICS",
        "INSUFFICIENT_EVIDENCE",
    ]
    goal_achieved: bool = False
    confidence: float
    summary: str
    evidence: dict[str, Any] = Field(default_factory=dict)
    comparisons: list[MetricComparisonItem] = Field(default_factory=list)
    regressions: list[RegressionItem] = Field(default_factory=list)
    findings: list[ReflectionFindingCandidate] = Field(default_factory=list)
    remaining_risks: list[str] = Field(default_factory=list)
    recommendations: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    follow_up_suggestions: list[dict[str, Any]] = Field(default_factory=list)


class KnowledgeEntityCandidate(BaseModel):
    entity_key: str
    entity_type: str
    name: str
    module_name: Optional[str] = None
    file_path: Optional[str] = None
    symbol_name: Optional[str] = None
    layer: Optional[str] = None
    content_hash: Optional[str] = None
    commit_sha: Optional[str] = None
    provenance: str = "SOURCE_VERIFIED"
    extraction_method: str = "STATIC_AST"
    confidence: float = 0.9
    summary: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class KnowledgeRelationshipCandidate(BaseModel):
    source_key: str
    target_key: str
    relation_type: str
    provenance: str = "SOURCE_VERIFIED"
    extraction_method: str = "STATIC_AST"
    confidence: float = 0.85
    evidence_file: Optional[str] = None
    evidence_line: Optional[int] = None
    commit_sha: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class KnowledgeIndexRequest(BaseModel):
    organization_id: str
    project_id: str
    project_name: Optional[str] = None
    clone_url: str
    provider: str = "GITHUB"
    branch: str = "main"
    github_token: Optional[str] = None
    mode: Literal["FULL", "INCREMENTAL"] = "INCREMENTAL"
    previous_file_hashes: dict[str, str] = Field(default_factory=dict)
    previous_commit_sha: Optional[str] = None


class KnowledgeIndexResponse(BaseModel):
    commit_sha: Optional[str] = None
    files_discovered: int = 0
    files_indexed: int = 0
    files_modified: int = 0
    files_deleted: int = 0
    added_files: list[str] = Field(default_factory=list)
    modified_files: list[str] = Field(default_factory=list)
    deleted_files: list[str] = Field(default_factory=list)
    file_hashes: dict[str, str] = Field(default_factory=dict)
    entities: list[KnowledgeEntityCandidate] = Field(default_factory=list)
    relationships: list[KnowledgeRelationshipCandidate] = Field(default_factory=list)
    static_findings: list[VerifiedFinding] = Field(default_factory=list)
    summary: str = ""
    limitations: list[str] = Field(default_factory=list)
