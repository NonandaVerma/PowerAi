import json
from dataclasses import dataclass, field
from typing import Any, Optional, TypedDict
from app.engines.metrics_engine import (
    _safe_float,
    comparison_engine,
)
from app.engines.suggestions import generate_suggestions
from app.llm.router import model_router
from app.models.contracts import (
    CompareMetricsRequest,
    GenerateReflectionRequest,
    GenerateReflectionResponse,
    GenerateSuggestionsRequest,
    MetricComparisonItem,
    ReflectionFindingCandidate,
    RegressionItem,
)

try:
    from langgraph.graph import END, StateGraph
    HAS_LANGGRAPH = True
except Exception:
    HAS_LANGGRAPH = False


@dataclass
class ReflectionContext:
    req: GenerateReflectionRequest
    target_metric_names: list[str] = field(default_factory=list)
    goal_targets: dict[str, Any] = field(default_factory=dict)


class ReflectionContextBuilder:
    """1. Assembles goal, suggestion, solution, task, diff, tests, deployment, and metric series context."""

    def build(self, req: GenerateReflectionRequest) -> ReflectionContext:
        goal = req.improvement_goal or {}
        target_vals = dict(goal.get("targetValues") or goal.get("target_values") or {})
        target_metrics: list[str] = []

        mon_cfg = (req.improvement_loop or {}).get("monitoringConfig") or {}
        if mon_cfg.get("metricName"):
            target_metrics.append(str(mon_cfg["metricName"]))

        if req.suggestion and req.suggestion.get("relevantMetric"):
            target_metrics.append(str(req.suggestion["relevantMetric"]))

        for m in goal.get("successMetrics") or []:
            if isinstance(m, dict) and (m.get("metric") or m.get("name")):
                target_metrics.append(str(m.get("metric") or m.get("name")))

        for k in target_vals.keys():
            if k == "p95_ms" and "api_latency" not in target_metrics and "p95_latency_ms" not in target_metrics:
                target_metrics.append("api_latency")
            elif k not in target_metrics:
                target_metrics.append(str(k))

        for b in req.baselines:
            mname = b.get("metricName") or b.get("metric_name")
            if mname and mname not in target_metrics:
                target_metrics.append(str(mname))

        return ReflectionContext(
            req=req,
            target_metric_names=list(dict.fromkeys(target_metrics)),
            goal_targets=target_vals,
        )


class ImplementationOutcomeAnalyzer:
    """2. Evaluates whether the selected solution was actually edited, verified, committed, and approved."""

    def analyze(self, req: GenerateReflectionRequest) -> tuple[str, dict[str, Any]]:
        task = req.engineering_task or {}
        if not task:
            return "NOT_VERIFIED", {"reason": "No EngineeringTask associated with execution."}

        status = str(task.get("status") or "").upper()
        commit_sha = task.get("resultingCommitSha") or task.get("resulting_commit_sha")
        ver = task.get("verificationReport") or task.get("verification_report") or {}
        ver_passed = bool(ver.get("passed")) if isinstance(ver, dict) and "passed" in ver else None
        approvals = req.approval_requests or []
        approved = any(str(a.get("status")).upper() == "APPROVED" for a in approvals)
        changes_count = len(req.code_changes or [])

        evidence = {
            "task_id": task.get("id"),
            "task_status": status,
            "modified_files_count": changes_count,
            "commit_sha": commit_sha,
            "verification_passed": ver_passed,
            "human_approved": approved,
        }

        if status in {"FAILED", "CANCELLED"} or ver_passed is False:
            return "FAILED", evidence
        if changes_count > 0 and commit_sha and (ver_passed is not False) and status in {
            "AWAITING_APPROVAL",
            "APPROVED",
            "PR_OPENED",
            "COMPLETED",
        }:
            return ("SUCCESSFUL" if (approved or status in {"APPROVED", "PR_OPENED", "COMPLETED"}) else "PARTIALLY_SUCCESSFUL"), evidence
        if changes_count > 0 or commit_sha:
            return "PARTIALLY_SUCCESSFUL", evidence
        return "NOT_VERIFIED", evidence


class TechnicalOutcomeAnalyzer:
    """3. Evaluates unit/integration tests, verification hygiene, and static/security findings."""

    def analyze(self, req: GenerateReflectionRequest, impl_outcome: str) -> tuple[str, dict[str, Any]]:
        tests = req.test_executions or []
        task = req.engineering_task or {}
        ver = task.get("verificationReport") or task.get("verification_report") or {}
        ver_passed = ver.get("passed")

        if impl_outcome == "FAILED":
            return "FAILED", {"reason": "Implementation or sandbox verification failed."}

        if not tests:
            if ver_passed is True:
                return "INCONCLUSIVE", {"reason": "Static verification passed; no automated test executions recorded."}
            return "INCONCLUSIVE", {"reason": "No test execution evidence available."}

        latest_test = tests[0]
        t_status = str(latest_test.get("status") or "").upper()
        total = int(latest_test.get("totalTests") or latest_test.get("total_tests") or 0)
        passed = int(latest_test.get("passedTests") or latest_test.get("passed_tests") or 0)
        failed = int(latest_test.get("failedTests") or latest_test.get("failed_tests") or 0)

        sec_regressions = [
            f
            for f in (req.new_findings or [])
            if str(f.get("severity") or "").upper() in {"CRITICAL", "HIGH"}
        ]
        evidence = {
            "latest_test_status": t_status,
            "total_tests": total,
            "passed_tests": passed,
            "failed_tests": failed,
            "critical_high_new_findings": len(sec_regressions),
        }
        if t_status == "FAILED" or failed > 0:
            return "FAILED", evidence
        if t_status == "PASSED" and len(sec_regressions) == 0 and ver_passed is not False:
            return "PASSED", evidence
        if t_status == "PASSED" and len(sec_regressions) > 0:
            return "PARTIALLY_PASSED", evidence
        return "INCONCLUSIVE", evidence


class DeploymentOutcomeAnalyzer:
    """4. Strictly separates local Git commits and open PRs from actual runtime deployments."""

    def analyze(self, req: GenerateReflectionRequest) -> tuple[str, dict[str, Any]]:
        dep = req.deployment_info or {}
        dep_status = str(dep.get("status") or "").upper()
        env = dep.get("environment") or (req.improvement_loop or {}).get("environment") or None

        evidence = {
            "deployment_ref": dep.get("deploymentRef") or dep.get("deployment_ref"),
            "environment": env,
            "deployed_at": dep.get("deployedAt") or dep.get("deployed_at"),
            "pr_count": len(req.pull_requests or []),
            "local_commit_only": bool((req.engineering_task or {}).get("resultingCommitSha") and not dep_status),
        }

        if dep_status in {"DEPLOYED", "LIVE", "SUCCEEDED", "ACTIVE"}:
            return "DEPLOYED", evidence
        if dep_status in {"FAILED", "DEPLOYMENT_FAILED", "ERROR"}:
            return "DEPLOYMENT_FAILED", evidence
        if dep_status in {"ROLLED_BACK", "REVERTED"}:
            return "ROLLED_BACK", evidence
        if dep_status in {"NOT_DEPLOYED", "PENDING"} or (req.pull_requests and not dep_status):
            return "NOT_DEPLOYED", evidence
        if (req.engineering_task or {}).get("resultingCommitSha"):
            # Explicit rule: local commit is NOT a deployment
            return "NOT_DEPLOYED", evidence
        return "UNKNOWN", evidence


class ProductImpactAnalyzer:
    """5 & 6. Evaluates before/after metric comparisons and secondary regressions into ProductOutcome."""

    def analyze(
        self,
        ctx: ReflectionContext,
        deployment_outcome: str,
    ) -> tuple[str, bool, list[MetricComparisonItem], list[RegressionItem]]:
        env = str(
            (ctx.req.deployment_info or {}).get("environment")
            or (ctx.req.after_observations[0].get("environment") if ctx.req.after_observations else None)
            or (ctx.req.before_observations[0].get("environment") if ctx.req.before_observations else None)
            or "production"
        )
        cmp_res = comparison_engine.compare(
            CompareMetricsRequest(
                organization_id=ctx.req.organization_id,
                project_id=ctx.req.project_id,
                target_metric_names=ctx.target_metric_names,
                baselines=ctx.req.baselines,
                before_observations=ctx.req.before_observations,
                after_observations=ctx.req.after_observations,
                metric_definitions=ctx.req.metric_definitions,
                environment=env,
                new_findings=ctx.req.new_findings,
            )
        )
        comparisons = cmp_res.comparisons
        regressions = cmp_res.regressions

        if not comparisons:
            sp = ctx.req.source_profile or {}
            cat_avail = sp.get("categoryAvailability") or {}
            has_runtime_sources = any(
                (cat_avail.get(k) or {}).get("status") == "AVAILABLE"
                for k in ("infrastructure_metrics", "application_errors", "product_analytics")
            )
            if sp and not has_runtime_sources:
                return "PRODUCT_IMPACT_UNVERIFIED", False, comparisons, regressions
            if deployment_outcome in {"NOT_DEPLOYED", "UNKNOWN"}:
                return "PENDING_DATA", False, comparisons, regressions
            return "INCONCLUSIVE", False, comparisons, regressions

        target_comps = [c for c in comparisons if c.is_target_metric] or comparisons
        target_statuses = {c.comparison_status for c in target_comps}

        if target_statuses <= {"POST_DEPLOYMENT_DATA_PENDING", "BASELINE_UNAVAILABLE"}:
            sp = ctx.req.source_profile or {}
            if sp.get("analysisMode") == "SOURCE_CODE_ONLY":
                return "PRODUCT_IMPACT_UNVERIFIED", False, comparisons, regressions
            return "PENDING_DATA", False, comparisons, regressions

        any_target_improved = any(c.comparison_status == "IMPROVED" for c in target_comps)
        all_targets_improved = all(c.comparison_status == "IMPROVED" for c in target_comps)
        any_target_regressed = any(c.comparison_status == "REGRESSED" for c in target_comps)
        any_secondary_regression = len(regressions) > 0

        goal_achieved = False
        if any_target_regressed:
            product_outcome = "MIXED" if any_target_improved else "REGRESSED"
        elif any_target_improved and any_secondary_regression:
            product_outcome = "MIXED"
        elif all_targets_improved:
            product_outcome = "IMPROVED"
            goal_achieved = self._check_goal_thresholds(target_comps, ctx.goal_targets)
        elif any_target_improved:
            product_outcome = "PARTIALLY_IMPROVED"
        elif "INSUFFICIENT_DATA" in target_statuses:
            product_outcome = "INCONCLUSIVE"
        elif target_statuses <= {"UNCHANGED"}:
            product_outcome = "NO_MEASURABLE_IMPROVEMENT"
        else:
            product_outcome = "INCONCLUSIVE"

        return product_outcome, goal_achieved, comparisons, regressions

    @staticmethod
    def _check_goal_thresholds(
        target_comps: list[MetricComparisonItem],
        goal_targets: dict[str, Any],
    ) -> bool:
        if not goal_targets:
            return True
        for k, target_raw in goal_targets.items():
            target = _safe_float(target_raw)
            if target is None:
                continue
            matched = next(
                (
                    c
                    for c in target_comps
                    if c.metric_name == k or (k == "p95_ms" and "latency" in c.metric_name)
                ),
                None,
            )
            if matched and matched.after_value is not None:
                if matched.direction == "LOWER_IS_BETTER" and matched.after_value > target:
                    return False
                if matched.direction == "HIGHER_IS_BETTER" and matched.after_value < target:
                    return False
        return True


class ConfidenceEvaluator:
    """7. Scores confidence strictly from verifiable evidence & statistical sample support."""

    def score(
        self,
        impl: str,
        tech: str,
        deploy: str,
        comparisons: list[MetricComparisonItem],
    ) -> float:
        base = 0.2
        if impl == "SUCCESSFUL":
            base += 0.2
        elif impl == "PARTIALLY_SUCCESSFUL":
            base += 0.1
        if tech == "PASSED":
            base += 0.2
        if deploy == "DEPLOYED":
            base += 0.15
        if comparisons:
            target_confs = [c.confidence for c in comparisons if c.is_target_metric] or [c.confidence for c in comparisons]
            avg_stat = sum(target_confs) / len(target_confs)
            base += 0.25 * avg_stat
        return round(min(0.98, max(0.05, base)), 2)


class FollowUpRecommendationGenerator:
    """8. Generates structured reflection findings and delegates follow-up suggestions to Phase D."""

    async def generate(
        self,
        ctx: ReflectionContext,
        overall_outcome: str,
        comparisons: list[MetricComparisonItem],
        regressions: list[RegressionItem],
        impl: str,
        tech: str,
        deploy: str,
    ) -> tuple[list[ReflectionFindingCandidate], list[str], list[str], list[str], list[dict[str, Any]]]:
        findings: list[ReflectionFindingCandidate] = []
        recommendations: list[str] = []
        risks: list[str] = []
        limitations: list[str] = []
        follow_ups: list[dict[str, Any]] = []

        for c in comparisons:
            if c.comparison_status == "IMPROVED":
                chg = f"{c.absolute_change:+.2f} {c.unit} ({c.percentage_change:+.1f}%)" if c.absolute_change is not None and c.percentage_change is not None else "improved"
                findings.append(
                    ReflectionFindingCandidate(
                        finding_type="IMPROVEMENT_EVIDENCE",
                        severity="INFO",
                        title=f"Positive movement in {c.metric_name}: {chg}",
                        description=(
                            f"Observed {c.metric_name} move from {c.before_value} to {c.after_value} {c.unit} "
                            f"(n_before={c.before_sample_size}, n_after={c.after_sample_size}). "
                            "Consistent with intended improvement; correlation does not prove sole causation."
                        ),
                        metric_name=c.metric_name,
                        before_value=c.before_value,
                        after_value=c.after_value,
                        observed_change=chg,
                        evidence_source="metric_comparison",
                        evidence_refs=c.evidence_refs,
                        confidence=c.confidence,
                        recommendation="Continue monitoring stability over subsequent cycles.",
                    )
                )
            elif c.comparison_status in {"BASELINE_UNAVAILABLE", "POST_DEPLOYMENT_DATA_PENDING", "INSUFFICIENT_DATA"}:
                limitations.append(
                    f"{c.metric_name}: {c.comparison_status} (before n={c.before_sample_size}, after n={c.after_sample_size})."
                )

        for reg in regressions:
            findings.append(
                ReflectionFindingCandidate(
                    finding_type="REGRESSION",
                    severity=reg.severity,
                    title=reg.title,
                    description=reg.description,
                    metric_name=reg.metric_name,
                    before_value=reg.before_value,
                    after_value=reg.after_value,
                    observed_change=reg.observed_change,
                    expected_threshold=reg.expected_threshold,
                    evidence_source=reg.evidence_source,
                    evidence_refs=reg.evidence_refs,
                    confidence=reg.confidence,
                    recommendation=reg.recommendation,
                )
            )
            risks.append(reg.title)

        if deploy in {"NOT_DEPLOYED", "UNKNOWN"}:
            risks.append("Deployment status is unconfirmed or pending; production impact cannot be verified from local commits alone.")
            recommendations.append("Deploy approved change to target environment and collect post-deployment observations.")
        sp = ctx.req.source_profile or {}
        for missing_msg in sp.get("missingContext") or []:
            limitations.append(str(missing_msg))

        if overall_outcome == "FAILED_IMPLEMENTATION":
            recommendations.append("Inspect sandbox test failure logs and explore an alternative SolutionProposal or retry execution.")
        elif regressions:
            recommendations.append("Investigate detected regression metrics and assess mitigation or human-approved rollback if severity warrants.")
        elif overall_outcome == "SUCCESSFUL_IMPROVEMENT":
            recommendations.append("Goal criteria satisfied; retain baseline and continue routine monitoring for long-term drift.")
        elif overall_outcome in {"PARTIAL_SUCCESS", "NO_MEASURABLE_IMPROVEMENT"}:
            recommendations.append("Generate targeted follow-up investigation for remaining gap against goal targets.")

        # Reuse Phase D Suggestions Engine for follow-up suggestions on regressions or partial outcomes
        if overall_outcome in {"REGRESSION_DETECTED", "PARTIAL_SUCCESS", "NO_MEASURABLE_IMPROVEMENT"}:
            sugg_res = generate_suggestions(
                GenerateSuggestionsRequest(
                    organization_id=ctx.req.organization_id,
                    project_id=ctx.req.project_id,
                    goal_id=(ctx.req.improvement_goal or {}).get("id"),
                    loop_id=(ctx.req.improvement_loop or {}).get("id"),
                    execution_id=(ctx.req.loop_execution or {}).get("id"),
                    goal=ctx.req.improvement_goal,
                    recent_metrics=[
                        {
                            "metricName": r.metric_name,
                            "endpointOrService": "post_deploy_reflection",
                            "p95Ms": r.after_value if "latency" in r.metric_name else None,
                            "errorRate": (r.after_value / 100.0) if "error" in r.metric_name and r.after_value is not None else None,
                            "isAnomalous": True,
                        }
                        for r in regressions
                    ],
                    engineering_findings=ctx.req.new_findings,
                    allow_external_llm=False,
                )
            )
            follow_ups = [s.model_dump() for s in sugg_res.suggestions[:5]]

        eng_ctx = dict(ctx.req.engineering_context or {})
        hist_outcomes = list(eng_ctx.get("operationalHistory") or [])
        unresolved = list(eng_ctx.get("unresolvedQuestions") or [])
        if hist_outcomes:
            recommendations.append(
                f"Review {len(hist_outcomes)} prior historical outcome(s) in long-term engineering memory before declaring steady-state improvement."
            )
        if unresolved:
            limitations.append(
                f"Long-term memory tracks {len(unresolved)} unresolved engineering item(s) across related modules; causal attribution remains constrained by available telemetry."
            )

        return findings, recommendations, risks, limitations, follow_ups


class ReflectionState(TypedDict):
    ctx: ReflectionContext
    impl_outcome: str
    impl_ev: dict[str, Any]
    tech_outcome: str
    tech_ev: dict[str, Any]
    deploy_outcome: str
    deploy_ev: dict[str, Any]
    product_outcome: str
    goal_achieved: bool
    comparisons: list[MetricComparisonItem]
    regressions: list[RegressionItem]
    overall_outcome: str
    status: str
    confidence: float
    findings: list[ReflectionFindingCandidate]
    recommendations: list[str]
    risks: list[str]
    limitations: list[str]
    follow_ups: list[dict[str, Any]]
    summary: str
    generation_mode: str


class ReflectionReportGenerator:
    """9. Orchestrates the 5-dimension Reflection Engine using LangGraph with deterministic authority & optional ModelRouter."""

    def __init__(self) -> None:
        self.ctx_builder = ReflectionContextBuilder()
        self.impl_analyzer = ImplementationOutcomeAnalyzer()
        self.tech_analyzer = TechnicalOutcomeAnalyzer()
        self.deploy_analyzer = DeploymentOutcomeAnalyzer()
        self.product_analyzer = ProductImpactAnalyzer()
        self.confidence_eval = ConfidenceEvaluator()
        self.followup_gen = FollowUpRecommendationGenerator()

    async def generate(self, req: GenerateReflectionRequest) -> GenerateReflectionResponse:
        ctx = self.ctx_builder.build(req)
        init_state: ReflectionState = {
            "ctx": ctx,
            "impl_outcome": "NOT_VERIFIED",
            "impl_ev": {},
            "tech_outcome": "INCONCLUSIVE",
            "tech_ev": {},
            "deploy_outcome": "UNKNOWN",
            "deploy_ev": {},
            "product_outcome": "PENDING_DATA",
            "goal_achieved": False,
            "comparisons": [],
            "regressions": [],
            "overall_outcome": "INSUFFICIENT_EVIDENCE",
            "status": "COMPLETED",
            "confidence": 0.1,
            "findings": [],
            "recommendations": [],
            "risks": [],
            "limitations": [],
            "follow_ups": [],
            "summary": "",
            "generation_mode": "DETERMINISTIC",
        }

        if HAS_LANGGRAPH:
            g = StateGraph(ReflectionState)
            g.add_node("analyze_outcomes", self._node_analyze)
            g.add_node("synthesize_report", self._node_synthesize)
            g.set_entry_point("analyze_outcomes")
            g.add_edge("analyze_outcomes", "synthesize_report")
            g.add_edge("synthesize_report", END)
            compiled = g.compile()
            final = await compiled.ainvoke(init_state)
        else:
            st = await self._node_analyze(init_state)
            final = await self._node_synthesize(st)

        return GenerateReflectionResponse(
            status=final["status"],  # type: ignore[arg-type]
            generation_mode=final["generation_mode"],  # type: ignore[arg-type]
            implementation_outcome=final["impl_outcome"],  # type: ignore[arg-type]
            technical_outcome=final["tech_outcome"],  # type: ignore[arg-type]
            deployment_outcome=final["deploy_outcome"],  # type: ignore[arg-type]
            product_outcome=final["product_outcome"],  # type: ignore[arg-type]
            overall_outcome=final["overall_outcome"],  # type: ignore[arg-type]
            goal_achieved=final["goal_achieved"],
            confidence=final["confidence"],
            summary=final["summary"],
            evidence={
                "implementation": final["impl_ev"],
                "technical": final["tech_ev"],
                "deployment": final["deploy_ev"],
                "target_metrics": ctx.target_metric_names,
            },
            comparisons=final["comparisons"],
            regressions=final["regressions"],
            findings=final["findings"],
            remaining_risks=final["risks"],
            recommendations=final["recommendations"],
            limitations=final["limitations"],
            follow_up_suggestions=final["follow_ups"],
        )

    async def _node_analyze(self, state: ReflectionState) -> ReflectionState:
        ctx = state["ctx"]
        impl_outcome, impl_ev = self.impl_analyzer.analyze(ctx.req)
        tech_outcome, tech_ev = self.tech_analyzer.analyze(ctx.req, impl_outcome)
        deploy_outcome, deploy_ev = self.deploy_analyzer.analyze(ctx.req)
        product_outcome, goal_achieved, comparisons, regressions = self.product_analyzer.analyze(
            ctx, deploy_outcome
        )
        overall_outcome, status = self._classify_overall(
            impl_outcome, tech_outcome, deploy_outcome, product_outcome, regressions
        )
        # Never mark goal achieved if deployment wasn't confirmed when product metrics rely on runtime deploy
        if deploy_outcome in {"NOT_DEPLOYED", "UNKNOWN", "DEPLOYMENT_FAILED", "ROLLED_BACK"} and overall_outcome != "SUCCESSFUL_IMPROVEMENT":
            goal_achieved = False

        confidence = self.confidence_eval.score(impl_outcome, tech_outcome, deploy_outcome, comparisons)
        return {
            **state,
            "impl_outcome": impl_outcome,
            "impl_ev": impl_ev,
            "tech_outcome": tech_outcome,
            "tech_ev": tech_ev,
            "deploy_outcome": deploy_outcome,
            "deploy_ev": deploy_ev,
            "product_outcome": product_outcome,
            "goal_achieved": goal_achieved,
            "comparisons": comparisons,
            "regressions": regressions,
            "overall_outcome": overall_outcome,
            "status": status,
            "confidence": confidence,
        }

    async def _node_synthesize(self, state: ReflectionState) -> ReflectionState:
        ctx = state["ctx"]
        findings, recommendations, risks, limitations, follow_ups = await self.followup_gen.generate(
            ctx,
            state["overall_outcome"],
            state["comparisons"],
            state["regressions"],
            state["impl_outcome"],
            state["tech_outcome"],
            state["deploy_outcome"],
        )

        det_summary = (
            f"Overall: {state['overall_outcome']}. Implementation={state['impl_outcome']}, "
            f"Technical={state['tech_outcome']}, Deployment={state['deploy_outcome']}, "
            f"Product={state['product_outcome']}."
        )
        summary = det_summary
        mode = "DETERMINISTIC"

        if model_router.configured_providers(ctx.req.allow_external_llm):
            prompt = json.dumps({
                "deterministic_outcomes": {
                    "implementation": state["impl_outcome"],
                    "technical": state["tech_outcome"],
                    "deployment": state["deploy_outcome"],
                    "product": state["product_outcome"],
                    "overall": state["overall_outcome"],
                },
                "comparisons": [c.model_dump() for c in state["comparisons"][:8]],
                "regressions": [r.model_dump() for r in state["regressions"][:5]],
                "instruction": "Write a concise 2-3 sentence factual summary matching the deterministic outcomes. Never fabricate metrics or assert causation without evidence.",
            })
            res = await model_router.complete(
                prompt=prompt,
                system_prompt="You are the PowerAI Reflection Narrator. Obey deterministic outcomes strictly.",
                tier="reasoning",
                allow_external_llm=ctx.req.allow_external_llm,
            )
            if res and res.content:
                cand = res.content.strip()
                if not self._llm_contradicts_deterministic(cand, state["product_outcome"], state["overall_outcome"]):
                    summary = cand
                    mode = "HYBRID"

        return {
            **state,
            "findings": findings,
            "recommendations": recommendations,
            "risks": risks,
            "limitations": limitations,
            "follow_ups": follow_ups,
            "summary": summary,
            "generation_mode": mode,
        }

    @staticmethod
    def _classify_overall(
        impl: str,
        tech: str,
        deploy: str,
        product: str,
        regressions: list[RegressionItem],
    ) -> tuple[str, str]:
        if impl == "FAILED" or tech == "FAILED" or deploy == "DEPLOYMENT_FAILED":
            return "FAILED_IMPLEMENTATION", "FAILED"
        if deploy == "ROLLED_BACK" or product == "REGRESSED":
            return "REGRESSION_DETECTED", "COMPLETED"
        if product == "MIXED" or len(regressions) > 0:
            # Critical/high secondary regression escalates to REGRESSION_DETECTED; minor mixed to PARTIAL_SUCCESS
            severe = any(r.severity in {"CRITICAL", "HIGH"} for r in regressions)
            return ("REGRESSION_DETECTED" if severe else "PARTIAL_SUCCESS"), "COMPLETED"
        if product == "PRODUCT_IMPACT_UNVERIFIED":
            if impl == "SUCCESSFUL" and tech == "PASSED":
                return "TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED", "COMPLETED"
            return "INSUFFICIENT_EVIDENCE", "COMPLETED"
        if deploy in {"NOT_DEPLOYED", "UNKNOWN"}:
            if impl == "SUCCESSFUL" and tech == "PASSED":
                return "TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED", "AWAITING_DEPLOYMENT"
            return "AWAITING_DEPLOYMENT", "AWAITING_DEPLOYMENT"
        if product == "PENDING_DATA":
            return "AWAITING_METRICS", "AWAITING_METRICS"
        if product == "IMPROVED" and impl == "SUCCESSFUL" and tech == "PASSED":
            return "SUCCESSFUL_IMPROVEMENT", "COMPLETED"
        if product in {"IMPROVED", "PARTIALLY_IMPROVED"}:
            return "PARTIAL_SUCCESS", "COMPLETED"
        if product == "NO_MEASURABLE_IMPROVEMENT":
            return "NO_MEASURABLE_IMPROVEMENT", "COMPLETED"
        if impl == "SUCCESSFUL" and tech == "PASSED":
            return "TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED", "COMPLETED"
        return "INSUFFICIENT_EVIDENCE", "COMPLETED"

    @staticmethod
    def _llm_contradicts_deterministic(text: str, product_outcome: str, overall_outcome: str) -> bool:
        low = text.lower()
        if product_outcome in {"REGRESSED", "PENDING_DATA", "NO_MEASURABLE_IMPROVEMENT"} or overall_outcome == "FAILED_IMPLEMENTATION":
            if any(phrase in low for phrase in ("successfully improved", "goal achieved", "metrics improved significantly", "complete success")):
                return True
        return False


reflection_engine = ReflectionReportGenerator()


async def generate_reflection(req: GenerateReflectionRequest) -> GenerateReflectionResponse:
    return await reflection_engine.generate(req)
