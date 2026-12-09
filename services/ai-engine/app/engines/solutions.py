import json
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional
from app.analyzers.repo_ingestor import list_source_files
from app.core.config import settings
from app.llm.router import model_router
from app.models.contracts import (
    ExploreSolutionsRequest,
    ExploreSolutionsResponse,
    SolutionProposalCandidate,
)

DEFAULT_WEIGHTS: dict[str, float] = {
    "goal_alignment": 0.20,
    "confidence": 0.18,
    "effort": 0.14,
    "complexity": 0.12,
    "regression_risk": 0.14,
    "maintainability": 0.10,
    "scalability": 0.06,
    "security": 0.06,
}

BAND_SCORE = {"LOW": 1.0, "MEDIUM": 0.6, "HIGH": 0.25}
IMPACT_SCORE = {"POSITIVE": 1.0, "NEUTRAL": 0.6, "NEGATIVE": 0.2}


@dataclass
class SolutionContext:
    suggestion_id: str
    source_type: str
    certainty_level: str
    confidence: float
    problem_statement: str
    relevant_metric: str
    affected_components: list[str]
    evidence_refs: list[dict[str, Any]]
    supporting_evidence: dict[str, Any]
    repo_present: bool
    workspace_files: set[str] = field(default_factory=set)
    verified_files: list[str] = field(default_factory=list)
    code_snippets: dict[str, str] = field(default_factory=dict)
    frameworks: list[str] = field(default_factory=list)
    dependencies: dict[str, Any] = field(default_factory=dict)
    api_routes: list[dict[str, Any]] = field(default_factory=list)
    database_entities: list[dict[str, Any]] = field(default_factory=list)
    related_findings: list[dict[str, Any]] = field(default_factory=list)
    previous_solutions: list[dict[str, Any]] = field(default_factory=list)
    telemetry_baselines: list[dict[str, Any]] = field(default_factory=list)
    goal: Optional[dict[str, Any]] = None
    loop: Optional[dict[str, Any]] = None
    graph_neighbors: list[dict[str, Any]] = field(default_factory=list)
    engineering_context: dict[str, Any] = field(default_factory=dict)
    source_profile: dict[str, Any] = field(default_factory=dict)
    analysis_mode: str = "SOURCE_CODE_ONLY"


class SolutionContextBuilder:
    """1. Collects verified repository files, architecture graph, dependencies, baselines, and constraints."""

    def build(self, req: ExploreSolutionsRequest) -> SolutionContext:
        s = req.suggestion or {}
        suggestion_id = str(s.get("id") or "")
        source_type = str(s.get("sourceType") or s.get("source_type") or "HISTORICAL_FINDING")
        certainty = str(s.get("certaintyLevel") or s.get("certainty_level") or "PROBABLE")
        confidence = float(s.get("confidence") or 0.75)
        problem = str(s.get("problemStatement") or s.get("problem_statement") or "")
        relevant_metric = str(s.get("relevantMetric") or s.get("relevant_metric") or "code_quality_score")
        affected_components = [str(c) for c in (s.get("affectedComponents") or s.get("affected_components") or [])]
        evidence_refs = list(s.get("evidenceRefs") or s.get("evidence_refs") or [])
        supporting_evidence = dict(s.get("supportingEvidence") or s.get("supporting_evidence") or {})

        repo_path = settings.workspace_root / req.project_id / "repo"
        repo_present = repo_path.exists()
        workspace_files: set[str] = set()
        if repo_present:
            workspace_files = {
                p.relative_to(repo_path).as_posix() for p in list_source_files(repo_path)
            }

        # Collect candidate files from evidence_refs, affected_components, and related findings
        candidate_files: list[str] = []
        for ref in evidence_refs:
            f = ref.get("file") or ref.get("filePath") or ref.get("affected_file")
            if f:
                candidate_files.append(str(f))
        for comp in affected_components:
            if "/" in comp or "." in comp:
                candidate_files.append(comp.lstrip("/"))
        for f in req.engineering_findings:
            fp = f.get("affectedFile") or f.get("affected_file")
            if fp and (not affected_components or any(c in fp for c in affected_components) or fp in candidate_files):
                candidate_files.append(str(fp))

        verified_files: list[str] = []
        code_snippets: dict[str, str] = {}
        for rel in dict.fromkeys(candidate_files):
            normalized = rel.lstrip("/")
            if normalized in workspace_files:
                verified_files.append(normalized)
                full = (repo_path / normalized).resolve()
                try:
                    lines = full.read_text(encoding="utf-8", errors="ignore").splitlines()
                    code_snippets[normalized] = "\n".join(lines[:40])
                except Exception:
                    pass
            elif repo_present:
                # Try matching route/endpoint strings to API route files in ApplicationProfile
                for route in (req.application_profile or {}).get("apiRoutes") or (req.application_profile or {}).get("api_routes") or []:
                    rpath = str(route.get("path") or "")
                    rfile = str(route.get("file") or "")
                    if rpath and (rpath == rel or rpath in f"/{rel}") and rfile in workspace_files:
                        if rfile not in verified_files:
                            verified_files.append(rfile)
                            try:
                                lines = (repo_path / rfile).read_text(encoding="utf-8", errors="ignore").splitlines()
                                code_snippets[rfile] = "\n".join(lines[:40])
                            except Exception:
                                pass

        profile = req.application_profile or {}
        frameworks = list(profile.get("frameworks") or [])
        dependencies = dict(profile.get("dependencies") or {})
        api_routes = list(profile.get("apiRoutes") or profile.get("api_routes") or [])
        database_entities = list(profile.get("databaseEntities") or profile.get("database_entities") or [])

        # Extract relevant knowledge graph neighbors
        kg = req.knowledge_graph or {}
        nodes = kg.get("nodes") or []
        edges = kg.get("edges") or []
        matching_node_ids = {
            n.get("id")
            for n in nodes
            if (n.get("filePath") in verified_files)
            or any(c in str(n.get("name", "")) for c in affected_components)
        }
        graph_neighbors = [
            e
            for e in edges
            if e.get("sourceComponentId") in matching_node_ids
            or e.get("targetComponentId") in matching_node_ids
        ][:15]

        return SolutionContext(
            suggestion_id=suggestion_id,
            source_type=source_type,
            certainty_level=certainty,
            confidence=confidence,
            problem_statement=problem,
            relevant_metric=relevant_metric,
            affected_components=affected_components,
            evidence_refs=evidence_refs,
            supporting_evidence=supporting_evidence,
            repo_present=repo_present,
            workspace_files=workspace_files,
            verified_files=verified_files,
            code_snippets=code_snippets,
            frameworks=frameworks,
            dependencies=dependencies,
            api_routes=api_routes,
            database_entities=database_entities,
            related_findings=list(req.engineering_findings or [])[:15],
            previous_solutions=list(req.previous_solutions or [])[:10],
            telemetry_baselines=list(req.telemetry_baselines or [])[:10],
            goal=req.goal,
            loop=req.loop,
            graph_neighbors=graph_neighbors,
            engineering_context=dict(req.engineering_context or {}),
            source_profile=dict(req.source_profile or {}),
            analysis_mode=str((req.source_profile or {}).get("analysisMode") or "SOURCE_CODE_ONLY"),
        )


class SolutionEvidenceValidator:
    """3. Validates proposals against actual workspace files, detected stack, and evidence traceability."""

    def validate(self, ctx: SolutionContext, proposal: SolutionProposalCandidate) -> SolutionProposalCandidate:
        notes: list[str] = []
        files_verified = True

        if not ctx.repo_present:
            files_verified = False
            notes.append("Repository workspace not cloned locally; affected file paths could not be verified on disk.")
        elif not proposal.affected_files:
            files_verified = False
            notes.append("No concrete repository file paths were mapped for this proposal.")
        else:
            missing = [f for f in proposal.affected_files if f not in ctx.workspace_files]
            if missing:
                files_verified = False
                notes.append(f"Referenced file(s) not found in workspace: {', '.join(missing)}")
            else:
                notes.append(f"Verified {len(proposal.affected_files)} affected file(s) exist in workspace.")

        npm_deps = set((ctx.dependencies.get("npm") or {}).keys())
        py_deps = set((ctx.dependencies.get("python") or {}).keys())
        known_deps = npm_deps | py_deps
        new_deps = [d for d in proposal.dependencies if d not in known_deps]
        if new_deps:
            notes.append(f"Introduces new external dependency requirement(s): {', '.join(new_deps)}")

        if not proposal.supporting_evidence_refs:
            notes.append("Missing supporting evidence references.")

        if ctx.certainty_level == "HYPOTHESIS" or not ctx.repo_present or not files_verified:
            status = "HYPOTHETICAL_APPROACH" if (ctx.certainty_level == "HYPOTHESIS" or not ctx.repo_present) else "PROBABLE_APPROACH"
        elif new_deps or ctx.certainty_level == "PROBABLE":
            status = "PROBABLE_APPROACH"
        else:
            status = "VERIFIED_APPROACH"

        notes.append("Execution verification pending Phase F sandbox testing and post-deploy reflection.")

        return proposal.model_copy(
            update={
                "validation_status": status,
                "validation_notes": notes,
            }
        )


class ComparisonRecommendationEngine:
    """4. Compares alternatives across weighted engineering dimensions and produces an explainable recommendation."""

    def compare_and_recommend(
        self,
        ctx: SolutionContext,
        proposals: list[SolutionProposalCandidate],
        custom_weights: Optional[dict[str, float]] = None,
        single_solution_reason: Optional[str] = None,
    ) -> ExploreSolutionsResponse:
        weights = {**DEFAULT_WEIGHTS, **(custom_weights or {})}
        total_w = sum(weights.values()) or 1.0
        norm_weights = {k: round(v / total_w, 4) for k, v in weights.items()}

        scored: list[SolutionProposalCandidate] = []
        matrix: list[dict[str, Any]] = []

        goal_cat = str((ctx.goal or {}).get("category") or "").upper()

        for p in proposals:
            goal_align = 0.7
            if goal_cat == "LATENCY" and p.category in {"PERFORMANCE_OPTIMIZATION", "DATABASE_OPTIMIZATION", "ARCHITECTURAL_IMPROVEMENT"}:
                goal_align = 1.0
            elif goal_cat == "SECURITY" and p.category == "SECURITY_REMEDIATION":
                goal_align = 1.0
            elif goal_cat == "TEST_COVERAGE" and p.category == "RELIABILITY_IMPROVEMENT":
                goal_align = 1.0
            elif goal_cat in {"CONVERSION", "ACCESSIBILITY"} and p.category == "UX_AND_ACCESSIBILITY_IMPROVEMENT":
                goal_align = 1.0

            val_bonus = 0.08 if p.validation_status == "VERIFIED_APPROACH" else 0.03 if p.validation_status == "PROBABLE_APPROACH" else 0.0

            raw_score = (
                norm_weights["goal_alignment"] * goal_align
                + norm_weights["confidence"] * p.confidence_score
                + norm_weights["effort"] * BAND_SCORE.get(p.estimated_effort, 0.5)
                + norm_weights["complexity"] * BAND_SCORE.get(p.technical_complexity, 0.5)
                + norm_weights["regression_risk"] * BAND_SCORE.get(p.regression_risk, 0.5)
                + norm_weights["maintainability"] * IMPACT_SCORE.get(p.maintainability_impact, 0.6)
                + norm_weights["scalability"] * IMPACT_SCORE.get(p.scalability_impact, 0.6)
                + norm_weights["security"] * IMPACT_SCORE.get(p.security_impact, 0.6)
                + val_bonus
            )
            score_100 = round(min(100.0, raw_score * 100.0), 2)

            cat_avail = (ctx.source_profile or {}).get("categoryAvailability") or {}
            runtime_avail = (cat_avail.get("infrastructure_metrics") or {}).get("status") == "AVAILABLE" or (cat_avail.get("application_errors") or {}).get("status") == "AVAILABLE"
            prod_avail = (cat_avail.get("product_analytics") or {}).get("status") == "AVAILABLE"
            dep_avail = (cat_avail.get("deployment_outcomes") or {}).get("status") == "AVAILABLE"

            breakdown = {
                "code_verified": [f"file:{f}" for f in (p.affected_files or ctx.verified_files)],
                "runtime_verified": (
                    [f"baseline:{len(ctx.telemetry_baselines)}"] if (ctx.telemetry_baselines or runtime_avail) else []
                ),
                "product_analytics": (
                    ["posthog_funnel_signals"] if (ctx.source_type == "USER_BEHAVIOUR" and prod_avail) else []
                ),
                "deployment_evidence": (
                    ["deployment_provider_connected"] if dep_avail else []
                ),
                "hypotheses": (
                    [p.expected_outcome]
                    if (not runtime_avail and not ctx.telemetry_baselines)
                    else []
                ),
            }
            notes = list(p.validation_notes or [])
            if not runtime_avail and not ctx.telemetry_baselines:
                notes.append("Runtime impact is a static hypothesis until live monitoring telemetry is connected.")
            prior_failures = [
                ex for ex in ((ctx.engineering_context or {}).get("executionHistory") or [])
                if str(ex.get("status") or "").upper() == "FAILED"
            ]
            if prior_failures:
                notes.append(
                    f"Long-term memory recorded {len(prior_failures)} recent failed execution(s) on this project; confirm rollback and guardrails before running."
                )

            updated_p = p.model_copy(
                update={
                    "comparison_score": score_100,
                    "evidence_breakdown": breakdown,
                    "validation_notes": notes,
                }
            )
            scored.append(updated_p)
            matrix.append(
                {
                    "solution_id": updated_p.solution_id,
                    "title": updated_p.title,
                    "category": updated_p.category,
                    "validation_status": updated_p.validation_status,
                    "estimated_effort": updated_p.estimated_effort,
                    "technical_complexity": updated_p.technical_complexity,
                    "implementation_risk": updated_p.implementation_risk,
                    "regression_risk": updated_p.regression_risk,
                    "maintainability_impact": updated_p.maintainability_impact,
                    "scalability_impact": updated_p.scalability_impact,
                    "security_impact": updated_p.security_impact,
                    "dependencies_count": len(updated_p.dependencies),
                    "confidence_score": updated_p.confidence_score,
                    "comparison_score": score_100,
                }
            )

        scored.sort(key=lambda x: (-x.comparison_score, -x.confidence_score))
        recommended = scored[0] if scored else None

        rationale = (
            f"Recommended \"{recommended.title}\" (score {recommended.comparison_score}, "
            f"{recommended.validation_status}, effort={recommended.estimated_effort}, "
            f"regression_risk={recommended.regression_risk}) because it balances strong goal alignment "
            f"and verified evidence ({len(recommended.supporting_evidence_refs)} ref(s)) with controlled change scope."
            if recommended
            else "No viable solution proposals could be generated from current context."
        )
        if single_solution_reason and recommended:
            rationale += f" Single-solution rationale: {single_solution_reason}"

        uncertainty_notes: list[str] = []
        if not ctx.repo_present:
            uncertainty_notes.append("Local repository workspace was unavailable during exploration; file-level edits require repo sync.")
        if ctx.certainty_level != "CONFIRMED":
            uncertainty_notes.append(f"Originating suggestion certainty is {ctx.certainty_level}; root cause should be confirmed before implementation.")
        if not ctx.telemetry_baselines:
            uncertainty_notes.append("No formal MetricBaseline snapshot recorded yet; impact bands are qualitative until measured.")
        if ctx.analysis_mode == "SOURCE_CODE_ONLY":
            uncertainty_notes.append("Project is operating in SOURCE_CODE_ONLY mode; runtime and product analytics impacts cannot be claimed as verified.")

        return ExploreSolutionsResponse(
            suggestion_id=ctx.suggestion_id,
            context_summary={
                "repo_present": ctx.repo_present,
                "analysis_mode": ctx.analysis_mode,
                "verified_files": ctx.verified_files,
                "frameworks": ctx.frameworks,
                "api_routes_count": len(ctx.api_routes),
                "database_entities_count": len(ctx.database_entities),
                "related_findings_count": len(ctx.related_findings),
                "previous_solutions_count": len(ctx.previous_solutions),
                "telemetry_baselines_count": len(ctx.telemetry_baselines),
                "engineering_context_used": bool(ctx.engineering_context),
                "knowledge_entities_used": len((ctx.engineering_context or {}).get("relevantEntities") or []),
                "prior_memories_used": len((ctx.engineering_context or {}).get("historicalMemories") or []),
            },
            proposals=scored,
            comparison_matrix=matrix,
            recommended_solution_id=recommended.solution_id if recommended else None,
            recommendation_rationale=rationale,
            uncertainty_notes=uncertainty_notes,
            weights_used=norm_weights,
            single_solution_reason=single_solution_reason,
        )


class SolutionExplorationEngine:
    """2. Explores tailored single or multi-alternative solutions grounded in repo context and optional ModelRouter refinement."""

    def __init__(self) -> None:
        self.context_builder = SolutionContextBuilder()
        self.validator = SolutionEvidenceValidator()
        self.comparator = ComparisonRecommendationEngine()

    async def explore(self, req: ExploreSolutionsRequest) -> ExploreSolutionsResponse:
        ctx = self.context_builder.build(req)
        raw_proposals, single_reason = self._generate_grounded_candidates(ctx)

        # Optional LLM reasoning refinement when configured & org policy permits
        if raw_proposals and model_router.configured_providers(req.allow_external_llm):
            raw_proposals = await self._refine_with_llm(ctx, raw_proposals, req.allow_external_llm)

        validated = [self.validator.validate(ctx, p) for p in raw_proposals]
        return self.comparator.compare_and_recommend(
            ctx,
            validated,
            custom_weights=req.comparison_weights,
            single_solution_reason=single_reason,
        )

    def _generate_grounded_candidates(
        self, ctx: SolutionContext
    ) -> tuple[list[SolutionProposalCandidate], Optional[str]]:
        problem_low = ctx.problem_statement.lower()
        target_files = ctx.verified_files or [
            c.lstrip("/") for c in ctx.affected_components if "/" in c or "." in c
        ]
        target_label = ", ".join(ctx.affected_components) or "target module"
        has_redis = "ioredis" in (ctx.dependencies.get("npm") or {}) or "redis" in (ctx.dependencies.get("python") or {})
        has_db = bool(ctx.database_entities) or "MongoDB" in ctx.frameworks or "Prisma ORM" in ctx.frameworks

        # Case 1: Hardcoded credential -> single safe remediation only
        if "hardcoded credential" in problem_low or "hardcoded secret" in problem_low or "secret" in problem_low:
            single_reason = (
                "Only one safe approach is proposed: hardcoded credentials must be externalized to "
                "environment/vault configuration and rotated; obfuscation or fallback literals remain insecure."
            )
            return [
                SolutionProposalCandidate(
                    solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                    suggestion_id=ctx.suggestion_id,
                    category="SECURITY_REMEDIATION",
                    title="Externalize credential to environment config & rotate secret",
                    approach="Minimal configuration & secret-loading correction",
                    technical_explanation=(
                        f"Replace literal secret assignment in {target_label} with validated environment "
                        "variable lookup and add startup validation."
                    ),
                    root_cause_addressed="Plaintext credential embedded in version-controlled source code.",
                    affected_components=ctx.affected_components or ["config"],
                    affected_files=target_files,
                    implementation_steps=[
                        f"Inspect literal assignment in {', '.join(target_files) or target_label}",
                        "Replace literal value with required process.env / os.getenv lookup",
                        "Document variable name in .env.example and rotate exposed secret",
                    ],
                    dependencies=[],
                    prerequisites=["Provide secret value in deployment environment / vault"],
                    estimated_effort="LOW",
                    technical_complexity="LOW",
                    implementation_risk="LOW",
                    regression_risk="LOW",
                    maintainability_impact="POSITIVE",
                    scalability_impact="NEUTRAL",
                    security_impact="POSITIVE",
                    expected_outcome="Eliminates credential exposure in repository source and git history.",
                    assumptions=["Runtime deployment environment supports injecting environment variables."],
                    limitations=["Does not purge already-committed secret from git history without key rotation."],
                    supporting_evidence_refs=ctx.evidence_refs,
                    confidence_score=min(0.95, max(0.7, ctx.confidence)),
                    validation_status="PROBABLE_APPROACH",
                    advantages=["Minimal blast radius", "Directly eliminates secret exposure", "Zero new dependencies"],
                    disadvantages=["Requires secret rotation outside codebase"],
                    trade_offs="Requires coordinated env configuration update prior to deploy.",
                    testing_strategy="Verify startup validation fails when env var is missing and passes when provided.",
                    expected_metric_delta={"security_vulnerabilities": "qualitative_reduction"},
                )
            ], single_reason

        # Case 2: Latency / Performance degradation -> 3 genuine trade-off alternatives
        if ctx.source_type == "APPLICATION_METRICS" or "latency" in problem_low or "slow" in problem_low:
            proposals = [
                SolutionProposalCandidate(
                    solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                    suggestion_id=ctx.suggestion_id,
                    category="DATABASE_OPTIMIZATION" if has_db else "MINIMAL_CODE_CORRECTION",
                    title="Solution A: Targeted query projection & endpoint hot-path optimization",
                    approach="Minimal targeted fix on existing execution path",
                    technical_explanation=(
                        f"Audit handler and data queries for {target_label} ({', '.join(ctx.frameworks) or 'detected stack'}), "
                        "eliminate redundant round-trips/SELECT *, and add missing query indexes."
                    ),
                    root_cause_addressed=f"Unoptimized query or synchronous overhead inside {target_label}.",
                    affected_components=ctx.affected_components,
                    affected_files=target_files,
                    implementation_steps=[
                        f"Profile slow database/downstream calls inside {', '.join(target_files) or target_label}",
                        "Restrict queried fields to required columns/projections and add index definitions",
                        "Verify latency improvement with reproducible benchmark test",
                    ],
                    dependencies=[],
                    prerequisites=["Confirm slow query execution plan against representative dataset"],
                    estimated_effort="LOW",
                    technical_complexity="LOW",
                    implementation_risk="LOW",
                    regression_risk="LOW",
                    maintainability_impact="POSITIVE",
                    scalability_impact="POSITIVE",
                    security_impact="NEUTRAL",
                    expected_outcome="Reduces per-request processing overhead with minimal architectural change.",
                    assumptions=["Primary bottleneck resides within the inspected endpoint or its data query."],
                    limitations=["May not eliminate latency if bottleneck is an external third-party API."],
                    supporting_evidence_refs=ctx.evidence_refs,
                    confidence_score=round(min(0.92, max(0.65, ctx.confidence)), 2),
                    validation_status="PROBABLE_APPROACH",
                    advantages=["Lowest effort and regression risk", "No new infrastructure dependencies"],
                    disadvantages=["Limited ceiling if traffic growth requires read offloading"],
                    trade_offs="Fastest safe remediation; may need caching later under higher concurrency.",
                    testing_strategy="Run unit/integration suite plus latency benchmark before/after.",
                    expected_metric_delta={ctx.relevant_metric: "qualitative_improvement_band_medium"},
                ),
                SolutionProposalCandidate(
                    solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                    suggestion_id=ctx.suggestion_id,
                    category="PERFORMANCE_OPTIMIZATION",
                    title="Solution B: Read-through caching layer with explicit invalidation",
                    approach="Introduce bounded TTL/event-invalidated caching for hot reads",
                    technical_explanation=(
                        f"Cache frequent read responses for {target_label} using "
                        f"{'existing Redis/ioredis client' if has_redis else 'a Redis-backed cache adapter'} with explicit write invalidation."
                    ),
                    root_cause_addressed=f"Repeated expensive computation or database reads for {target_label}.",
                    affected_components=ctx.affected_components,
                    affected_files=target_files,
                    implementation_steps=[
                        "Identify cacheable read keys and safe TTL / mutation invalidation points",
                        "Wrap hot read path with cache lookup and fallback loader",
                        "Add cache hit/miss instrumentation and staleness tests",
                    ],
                    dependencies=[] if has_redis else ["ioredis"],
                    prerequisites=["Redis availability in runtime environment", "Define acceptable data staleness window"],
                    estimated_effort="MEDIUM",
                    technical_complexity="MEDIUM",
                    implementation_risk="MEDIUM",
                    regression_risk="MEDIUM",
                    maintainability_impact="NEUTRAL",
                    scalability_impact="POSITIVE",
                    security_impact="NEUTRAL",
                    expected_outcome="Substantially lowers repeated read latency and database load.",
                    assumptions=["Workload contains repeatable read queries tolerable of short TTL caching."],
                    limitations=["Adds cache invalidation complexity and potential stale-read edge cases."],
                    supporting_evidence_refs=ctx.evidence_refs,
                    confidence_score=round(min(0.88, max(0.6, ctx.confidence - 0.04)), 2),
                    validation_status="PROBABLE_APPROACH",
                    advantages=["Strong latency reduction on read-heavy endpoints", "Absorbs traffic spikes"],
                    disadvantages=["Cache invalidation bugs can introduce stale state"],
                    trade_offs="Trades state-sync simplicity for substantially higher read throughput.",
                    testing_strategy="Test cache miss, cache hit, and write-invalidation consistency paths.",
                    expected_metric_delta={ctx.relevant_metric: "qualitative_improvement_band_high"},
                ),
                SolutionProposalCandidate(
                    solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                    suggestion_id=ctx.suggestion_id,
                    category="ARCHITECTURAL_IMPROVEMENT",
                    title="Solution C: Decouple heavy synchronous work & optimize connection pooling",
                    approach="Architectural separation of slow downstream/write paths",
                    technical_explanation=(
                        f"Refactor {target_label} to offload non-critical work to async workers/queues and "
                        "tune database connection pooling and pagination boundaries."
                    ),
                    root_cause_addressed="Tightly coupled synchronous execution blocking HTTP request lifecycle.",
                    affected_components=ctx.affected_components,
                    affected_files=target_files,
                    implementation_steps=[
                        "Separate immediate response path from background side-effects",
                        "Configure bounded connection pool and paginated response contracts",
                        "Verify idempotency and backward compatibility for callers",
                    ],
                    dependencies=[],
                    prerequisites=["Confirm downstream consumers tolerate asynchronous completion where applicable"],
                    estimated_effort="HIGH",
                    technical_complexity="HIGH",
                    implementation_risk="MEDIUM",
                    regression_risk="HIGH",
                    maintainability_impact="POSITIVE",
                    scalability_impact="POSITIVE",
                    security_impact="NEUTRAL",
                    expected_outcome="Eliminates structural request-thread saturation at scale.",
                    assumptions=["Portions of endpoint work can execute asynchronously or via pooled reads."],
                    limitations=["Highest implementation surface area and regression risk."],
                    supporting_evidence_refs=ctx.evidence_refs,
                    confidence_score=round(min(0.82, max(0.55, ctx.confidence - 0.1)), 2),
                    validation_status="PROBABLE_APPROACH",
                    advantages=["Highest long-term scalability and resilience"],
                    disadvantages=["High implementation effort and multi-component regression surface"],
                    trade_offs="Best long-term architecture, but slower and riskier than Solution A or B.",
                    testing_strategy="Full integration, concurrency, and failure-recovery tests required.",
                    expected_metric_delta={ctx.relevant_metric: "qualitative_improvement_band_high"},
                ),
            ]
            return proposals, None

        # Case 3: Security injection / XSS -> 2 distinct approaches
        if ctx.source_type == "SECURITY_SCAN" or "eval" in problem_low or "xss" in problem_low or "injection" in problem_low:
            return [
                SolutionProposalCandidate(
                    solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                    suggestion_id=ctx.suggestion_id,
                    category="MINIMAL_CODE_CORRECTION",
                    title="Solution A: Replace unsafe primitive directly at call site",
                    approach="Minimal targeted security patch",
                    technical_explanation=(
                        f"Remove dynamic eval/HTML/shell execution in {target_label} and replace with safe "
                        "structured parsing or JSX rendering."
                    ),
                    root_cause_addressed="Direct invocation of unsafe dynamic evaluation/execution primitive.",
                    affected_components=ctx.affected_components,
                    affected_files=target_files,
                    implementation_steps=[
                        f"Locate unsafe call in {', '.join(target_files) or target_label}",
                        "Replace with safe JSON/expression parser or sanitized rendering",
                        "Add negative security unit test with malicious payload",
                    ],
                    dependencies=[],
                    prerequisites=[],
                    estimated_effort="LOW",
                    technical_complexity="LOW",
                    implementation_risk="LOW",
                    regression_risk="LOW",
                    maintainability_impact="POSITIVE",
                    scalability_impact="NEUTRAL",
                    security_impact="POSITIVE",
                    expected_outcome="Closes immediate injection vector with minimal diff.",
                    assumptions=["Call site does not require arbitrary Turing-complete expression evaluation."],
                    limitations=["Addresses only this call site; similar patterns elsewhere need separate checks."],
                    supporting_evidence_refs=ctx.evidence_refs,
                    confidence_score=round(min(0.95, max(0.75, ctx.confidence)), 2),
                    validation_status="PROBABLE_APPROACH",
                    advantages=["Immediate risk elimination", "Minimal diff and low regression risk"],
                    disadvantages=["Point fix only"],
                    trade_offs="Fastest remediation; does not add project-wide input validation middleware.",
                    testing_strategy="Add unit tests with crafted injection inputs asserting rejection.",
                    expected_metric_delta={"security_vulnerabilities": "qualitative_reduction"},
                ),
                SolutionProposalCandidate(
                    solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                    suggestion_id=ctx.suggestion_id,
                    category="SECURITY_REMEDIATION",
                    title="Solution B: Replace unsafe call + introduce strict schema validation boundary",
                    approach="Defense-in-depth input validation & policy enforcement",
                    technical_explanation=(
                        f"Fix {target_label} and enforce strict request/input validation schemas (e.g. Zod/Pydantic) "
                        "plus lint rule prohibiting unsafe primitives across the codebase."
                    ),
                    root_cause_addressed="Missing input validation boundary combined with unsafe evaluation primitive.",
                    affected_components=ctx.affected_components,
                    affected_files=target_files,
                    implementation_steps=[
                        "Replace unsafe call site with deterministic handler",
                        "Enforce strict schema validation on route inputs",
                        "Add static rule / test guard against reintroducing unsafe primitives",
                    ],
                    dependencies=[],
                    prerequisites=[],
                    estimated_effort="MEDIUM",
                    technical_complexity="MEDIUM",
                    implementation_risk="LOW",
                    regression_risk="MEDIUM",
                    maintainability_impact="POSITIVE",
                    scalability_impact="NEUTRAL",
                    security_impact="POSITIVE",
                    expected_outcome="Eliminates current vulnerability and prevents recurrence across endpoints.",
                    assumptions=["Existing callers conform to structured input schema."],
                    limitations=["Slightly broader change requiring validation of existing client payloads."],
                    supporting_evidence_refs=ctx.evidence_refs,
                    confidence_score=round(min(0.91, max(0.7, ctx.confidence - 0.03)), 2),
                    validation_status="PROBABLE_APPROACH",
                    advantages=["Systemic defense-in-depth", "Prevents regression"],
                    disadvantages=["Higher review scope than a point patch"],
                    trade_offs="Broader safety guarantee at moderate implementation effort.",
                    testing_strategy="Validate schema rejection on malformed inputs and run full API regression tests.",
                    expected_metric_delta={"security_vulnerabilities": "qualitative_reduction"},
                ),
            ], None

        # Case 4: General / Code Quality / Tests / Errors / UX -> 2 tailored alternatives
        cat_a = "RELIABILITY_IMPROVEMENT" if ctx.source_type in {"ERROR_MONITORING", "TEST_EXECUTION", "LOOP_EVENT"} else "UX_AND_ACCESSIBILITY_IMPROVEMENT" if ctx.source_type in {"USER_BEHAVIOUR", "PRODUCT_FEEDBACK"} else "MAINTAINABILITY_IMPROVEMENT"
        cat_b = "ARCHITECTURAL_IMPROVEMENT"

        return [
            SolutionProposalCandidate(
                solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                suggestion_id=ctx.suggestion_id,
                category=cat_a,  # type: ignore[arg-type]
                title=f"Solution A: Targeted remediation in {target_label}",
                approach="Minimal scoped change addressing verified evidence",
                technical_explanation=f"Apply a targeted fix in {target_label} aligned with {ctx.relevant_metric} and add focused regression tests.",
                root_cause_addressed=ctx.problem_statement,
                affected_components=ctx.affected_components or ["target_module"],
                affected_files=target_files,
                implementation_steps=[
                    f"Inspect context and evidence in {', '.join(target_files) or target_label}",
                    "Implement minimal fix preserving existing public contracts",
                    "Add verification test covering the failure mode",
                ],
                dependencies=[],
                prerequisites=[],
                estimated_effort="LOW",
                technical_complexity="LOW",
                implementation_risk="LOW",
                regression_risk="LOW",
                maintainability_impact="POSITIVE",
                scalability_impact="NEUTRAL",
                security_impact="NEUTRAL",
                expected_outcome=f"Directly addresses {ctx.problem_statement} with low regression risk.",
                assumptions=["Observed issue is localized to the identified component."],
                limitations=["Does not refactor surrounding cross-cutting modules."],
                supporting_evidence_refs=ctx.evidence_refs,
                confidence_score=round(min(0.9, max(0.55, ctx.confidence)), 2),
                validation_status="PROBABLE_APPROACH",
                advantages=["Low effort", "Fast review cycle", "Minimal regression risk"],
                disadvantages=["Local improvement only"],
                trade_offs="Prefers fast risk reduction over structural refactoring.",
                testing_strategy="Run targeted unit/integration tests verifying the specific defect or metric.",
                expected_metric_delta={ctx.relevant_metric: "qualitative_improvement_band_medium"},
            ),
            SolutionProposalCandidate(
                solution_id=f"sol_{uuid.uuid4().hex[:10]}",
                suggestion_id=ctx.suggestion_id,
                category=cat_b,
                title=f"Solution B: Structural refactoring & guardrails around {target_label}",
                approach="Broader architectural & observability hardening",
                technical_explanation=f"Refactor shared boundaries around {target_label}, strengthen error/telemetry instrumentation, and cover edge cases.",
                root_cause_addressed=f"Structural fragility contributing to: {ctx.problem_statement}",
                affected_components=ctx.affected_components or ["target_module"],
                affected_files=target_files,
                implementation_steps=[
                    "Extract cohesive boundary/service interfaces around affected components",
                    "Add structured telemetry and defensive error boundaries",
                    "Expand integration test suite across connected modules",
                ],
                dependencies=[],
                prerequisites=["Confirm scope alignment with project maintainers"],
                estimated_effort="MEDIUM",
                technical_complexity="MEDIUM",
                implementation_risk="MEDIUM",
                regression_risk="MEDIUM",
                maintainability_impact="POSITIVE",
                scalability_impact="POSITIVE",
                security_impact="NEUTRAL",
                expected_outcome="Improves long-term maintainability and prevents recurrence across related flows.",
                assumptions=["Team accepts moderate refactoring scope."],
                limitations=["Larger diff and longer verification cycle."],
                supporting_evidence_refs=ctx.evidence_refs,
                confidence_score=round(min(0.84, max(0.5, ctx.confidence - 0.06)), 2),
                validation_status="PROBABLE_APPROACH",
                advantages=["Stronger long-term maintainability", "Improves observability"],
                disadvantages=["Higher implementation effort and review time"],
                trade_offs="Higher upfront effort for broader structural resilience.",
                testing_strategy="Full module integration tests and regression verification.",
                expected_metric_delta={ctx.relevant_metric: "qualitative_improvement_band_medium"},
            ),
        ], None

    async def _refine_with_llm(
        self,
        ctx: SolutionContext,
        proposals: list[SolutionProposalCandidate],
        allow_external_llm: bool,
    ) -> list[SolutionProposalCandidate]:
        prompt = (
            f"Problem: {ctx.problem_statement}\n"
            f"Verified Files: {ctx.verified_files}\n"
            f"Frameworks: {ctx.frameworks}\n"
            f"Candidate Solutions: {json.dumps([{'title': p.title, 'approach': p.approach} for p in proposals])}\n"
            "Return JSON list of objects with keys `title` and `technical_explanation` grounded strictly in the verified files."
        )
        try:
            res = await model_router.complete(
                prompt=prompt,
                system_prompt="You are the PowerAI Solution Exploration Agent. Never invent files or dependencies.",
                tier="reasoning",
                allow_external_llm=allow_external_llm,
            )
            if not res:
                return proposals
            parsed = json.loads(res.content)
            if isinstance(parsed, list):
                refined = []
                for idx, p in enumerate(proposals):
                    extra = parsed[idx] if idx < len(parsed) and isinstance(parsed[idx], dict) else {}
                    expl = extra.get("technical_explanation")
                    refined.append(p.model_copy(update={"technical_explanation": str(expl)}) if expl else p)
                return refined
        except Exception:
            # Never fabricate or fail exploration if LLM output is malformed/unavailable
            return proposals
        return proposals


solution_engine = SolutionExplorationEngine()


async def explore_solutions(req: ExploreSolutionsRequest) -> ExploreSolutionsResponse:
    return await solution_engine.explore(req)
