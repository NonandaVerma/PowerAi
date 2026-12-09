import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Optional
from app.models.contracts import (
    GenerateSuggestionsRequest,
    GenerateSuggestionsResponse,
    SuggestionCandidate,
)

SEVERITY_WEIGHT = {
    "CRITICAL": 40.0,
    "HIGH": 30.0,
    "MEDIUM": 20.0,
    "LOW": 10.0,
    "INFO": 4.0,
}

IMPACT_WEIGHT = {
    "HIGH": 25.0,
    "MEDIUM": 15.0,
    "LOW": 8.0,
}

EFFORT_BONUS = {
    "LOW": 10.0,
    "MEDIUM": 5.0,
    "HIGH": 0.0,
}

SEVERITY_RANK = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1, "INFO": 0}
CERTAINTY_RANK = {"CONFIRMED": 3, "PROBABLE": 2, "HYPOTHESIS": 1}


@dataclass
class AggregatedEvidenceBundle:
    goals: list[dict[str, Any]] = field(default_factory=list)
    loops: list[dict[str, Any]] = field(default_factory=list)
    loop_events: list[dict[str, Any]] = field(default_factory=list)
    profile: Optional[dict[str, Any]] = None
    metrics: list[dict[str, Any]] = field(default_factory=list)
    error_events: list[dict[str, Any]] = field(default_factory=list)
    security_findings: list[dict[str, Any]] = field(default_factory=list)
    test_executions: list[dict[str, Any]] = field(default_factory=list)
    engineering_findings: list[dict[str, Any]] = field(default_factory=list)
    product_signals: list[dict[str, Any]] = field(default_factory=list)
    feedback_items: list[dict[str, Any]] = field(default_factory=list)
    sources_inspected: int = 0
    analysis_mode: str = "SOURCE_CODE_ONLY"
    source_profile: dict[str, Any] = field(default_factory=dict)
    available_categories: list[str] = field(default_factory=list)
    missing_categories: list[str] = field(default_factory=list)


@dataclass
class DetectedOpportunity:
    source_type: str
    dedupe_key: str
    problem_statement: str
    supporting_evidence: dict[str, Any]
    evidence_refs: list[dict[str, Any]]
    affected_components: list[str]
    severity: str
    certainty_level: str
    confidence: float
    expected_impact: str
    impact_tier: str
    effort_tier: str
    relevant_metric: str
    recommended_action: str
    goal_id: Optional[str] = None
    loop_id: Optional[str] = None
    source_provenance: Optional[str] = None
    missing_evidence_to_confirm: list[str] = field(default_factory=list)


def make_dedupe_key(
    category: str,
    affected_components: list[str],
    relevant_metric: str,
) -> str:
    normalized = "|".join(
        [
            category.strip().lower(),
            ",".join(sorted(c.strip().lower() for c in affected_components if c)),
            relevant_metric.strip().lower(),
        ]
    )
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:24]


class EvidenceAggregator:
    """1. Aggregates and normalizes verifiable evidence across all platform signal sources."""

    def aggregate(self, req: GenerateSuggestionsRequest) -> AggregatedEvidenceBundle:
        goals = list(req.active_goals or [])
        if req.goal and req.goal not in goals:
            goals.insert(0, req.goal)

        sp = dict(req.source_profile or {})
        cat_avail = sp.get("categoryAvailability") or {}
        analysis_mode = str(sp.get("analysisMode") or "SOURCE_CODE_ONLY")
        available_categories = [
            k for k, v in cat_avail.items()
            if isinstance(v, dict) and v.get("status") in {"AVAILABLE", "PARTIALLY_AVAILABLE"}
        ]
        missing_categories = [
            k for k, v in cat_avail.items()
            if isinstance(v, dict) and v.get("status") not in {"AVAILABLE", "PARTIALLY_AVAILABLE"}
        ]

        # When source_profile explicitly shows a category unavailable in SOURCE_CODE_ONLY mode,
        # avoid treating phantom/stale external signal arrays as live connected evidence.
        err_status = (cat_avail.get("application_errors") or {}).get("status")
        prod_status = (cat_avail.get("product_analytics") or {}).get("status")
        infra_status = (cat_avail.get("infrastructure_metrics") or {}).get("status")

        metrics = (
            [] if (cat_avail and infra_status in {"NOT_SELECTED", "NOT_CONFIGURED"} and analysis_mode == "SOURCE_CODE_ONLY")
            else list(req.recent_metrics or [])
        )
        errors = (
            [] if (cat_avail and err_status in {"NOT_SELECTED", "NOT_CONFIGURED"} and analysis_mode == "SOURCE_CODE_ONLY")
            else list(req.error_events or [])
        )
        products = (
            [] if (cat_avail and prod_status in {"NOT_SELECTED", "NOT_CONFIGURED"} and analysis_mode == "SOURCE_CODE_ONLY")
            else list(req.product_signals or [])
        )

        sources_count = sum(
            1
            for item in [
                metrics,
                errors,
                req.application_profile,
                req.security_findings,
                req.test_executions,
                req.engineering_findings,
                products,
                req.feedback_items,
                req.loop_events,
            ]
            if item
        )

        return AggregatedEvidenceBundle(
            goals=goals,
            loops=list(req.active_loops or []),
            loop_events=list(req.loop_events or []),
            profile=req.application_profile,
            metrics=metrics,
            error_events=errors,
            security_findings=list(req.security_findings or []),
            test_executions=list(req.test_executions or []),
            engineering_findings=list(req.engineering_findings or []),
            product_signals=products,
            feedback_items=list(req.feedback_items or []),
            sources_inspected=sources_count,
            analysis_mode=analysis_mode,
            source_profile=sp,
            available_categories=available_categories,
            missing_categories=missing_categories,
        )


class ImpactConfidenceScorer:
    """3. Scores priority, certainty, and grounded impact without fabricating metrics."""

    def compute_priority(
        self,
        severity: str,
        impact_tier: str,
        confidence: float,
        effort_tier: str,
    ) -> float:
        sev = SEVERITY_WEIGHT.get(severity, 15.0)
        imp = IMPACT_WEIGHT.get(impact_tier, 15.0)
        conf = max(0.0, min(1.0, confidence)) * 25.0
        eff = EFFORT_BONUS.get(effort_tier, 5.0)
        return round(sev + imp + conf + eff, 2)


class OpportunityDetector:
    """2. Detects grounded improvement opportunities and suppresses low-signal noise."""

    def _match_goal_and_loop(
        self,
        req: GenerateSuggestionsRequest,
        bundle: AggregatedEvidenceBundle,
        category_hints: set[str],
        metric_name: str,
    ) -> tuple[Optional[str], Optional[str], Optional[dict[str, Any]]]:
        if req.loop_id:
            loop = next((l for l in bundle.loops if l.get("id") == req.loop_id), None)
            goal = next((g for g in bundle.goals if g.get("id") == (req.goal_id or (loop or {}).get("goalId"))), req.goal)
            return (goal or {}).get("id") or req.goal_id, req.loop_id, goal

        for loop in bundle.loops:
            goal = next((g for g in bundle.goals if g.get("id") == loop.get("goalId")), None)
            mon_metric = (loop.get("monitoringConfig") or {}).get("metricName")
            if mon_metric and mon_metric == metric_name:
                return (goal or {}).get("id"), loop.get("id"), goal
            if goal and goal.get("category") in category_hints:
                return goal.get("id"), loop.get("id"), goal

        for goal in bundle.goals:
            if goal.get("category") in category_hints:
                return goal.get("id"), None, goal

        return req.goal_id, None, req.goal

    def detect(
        self,
        req: GenerateSuggestionsRequest,
        bundle: AggregatedEvidenceBundle,
    ) -> tuple[list[DetectedOpportunity], int, int]:
        opportunities: list[DetectedOpportunity] = []
        suppressed_noise = 0
        pre_dedup = 0

        goal_targets: dict[str, Any] = {}
        for g in bundle.goals:
            tv = g.get("targetValues") or g.get("target_values") or {}
            goal_targets.update(tv)
        target_p95 = goal_targets.get("p95_ms")
        target_err = goal_targets.get("error_rate")

        # 1. Application Metrics
        anomalous_by_endpoint: dict[str, list[dict[str, Any]]] = {}
        for m in bundle.metrics:
            p95 = m.get("p95Ms") if m.get("p95Ms") is not None else m.get("p95_ms")
            err = m.get("errorRate") if m.get("errorRate") is not None else m.get("error_rate")
            breached_goal = (
                (isinstance(target_p95, (int, float)) and isinstance(p95, (int, float)) and p95 > target_p95)
                or (isinstance(target_err, (int, float)) and isinstance(err, (int, float)) and err > target_err)
            )
            is_anom = bool(m.get("isAnomalous") or m.get("is_anomalous"))
            if is_anom or breached_goal:
                ep = m.get("endpointOrService") or m.get("endpoint_or_service") or "api"
                anomalous_by_endpoint.setdefault(ep, []).append(m)

        for ep, samples in anomalous_by_endpoint.items():
            if len(samples) > 1:
                pre_dedup += len(samples) - 1
            latest = samples[0]
            p95 = latest.get("p95Ms") if latest.get("p95Ms") is not None else latest.get("p95_ms")
            err = latest.get("errorRate") if latest.get("errorRate") is not None else latest.get("error_rate")
            sev = "CRITICAL" if (isinstance(err, (int, float)) and err >= 0.2) or (isinstance(p95, (int, float)) and p95 >= 2000) else "HIGH"
            certainty = "CONFIRMED" if len(samples) >= 2 or (isinstance(target_p95, (int, float)) and isinstance(p95, (int, float)) and p95 > target_p95) else "PROBABLE"
            conf = min(0.97, 0.72 + 0.08 * min(3, len(samples)))
            metric_name = latest.get("metricName") or latest.get("metric_name") or "api_p95_latency"
            goal_id, loop_id, matched_goal = self._match_goal_and_loop(req, bundle, {"LATENCY", "ERROR_RATE", "RELIABILITY"}, metric_name)

            target_note = f" toward target p95 <= {target_p95}ms" if isinstance(target_p95, (int, float)) else ""
            observed_note = f" (observed p95={p95}ms)" if p95 is not None else ""
            refs = [
                {
                    "type": "performance_metric",
                    "id": s.get("id"),
                    "endpoint": ep,
                    "p95Ms": s.get("p95Ms") if s.get("p95Ms") is not None else s.get("p95_ms"),
                    "windowStart": s.get("windowStart"),
                }
                for s in samples[:5]
            ]

            opportunities.append(
                DetectedOpportunity(
                    source_type="APPLICATION_METRICS",
                    dedupe_key=make_dedupe_key("performance_degradation", [ep], metric_name),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=f"Latency/error degradation observed on {ep}{observed_note}, errorRate={err}",
                    supporting_evidence={"primary": latest, "anomalous_samples": len(samples), "matched_goal": (matched_goal or {}).get("name")},
                    evidence_refs=refs,
                    affected_components=[ep],
                    severity=sev,
                    certainty_level=certainty,
                    confidence=conf,
                    expected_impact=f"Bring {ep} back within measured baseline{target_note}",
                    impact_tier="HIGH",
                    effort_tier="MEDIUM",
                    relevant_metric=metric_name,
                    recommended_action=f"Investigate traces, slow queries, and downstream dependencies for {ep}",
                )
            )

        # 2. Error Monitoring
        for ev in bundle.error_events:
            occurrences = int(ev.get("count", ev.get("occurrences", 1)))
            if occurrences < 2 and not ev.get("fatal", False):
                suppressed_noise += 1
                continue
            comp = ev.get("component") or ev.get("culprit") or ev.get("file") or "backend"
            msg = ev.get("title") or ev.get("message") or "Unhandled runtime exception"
            sev = "CRITICAL" if ev.get("fatal") or occurrences >= 25 else "HIGH"
            conf = min(0.95, 0.7 + 0.01 * min(25, occurrences))
            certainty = "CONFIRMED" if occurrences >= 5 or ev.get("fatal") else "PROBABLE"
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"ERROR_RATE", "RELIABILITY"}, "error_rate")
            opportunities.append(
                DetectedOpportunity(
                    source_type="ERROR_MONITORING",
                    dedupe_key=make_dedupe_key("runtime_error", [comp], "error_rate"),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=f"Recurring runtime exception in {comp}: {msg} ({occurrences} events)",
                    supporting_evidence={"primary": ev, "occurrences": occurrences},
                    evidence_refs=[{"type": "error_event", "id": ev.get("id"), "component": comp, "count": occurrences}],
                    affected_components=[comp],
                    severity=sev,
                    certainty_level=certainty,
                    confidence=conf,
                    expected_impact=f"Eliminate {occurrences} observed runtime failures in {comp}",
                    impact_tier="HIGH",
                    effort_tier="LOW",
                    relevant_metric="error_rate",
                    recommended_action=f"Inspect stacktrace and propose defensive handling in {comp}",
                )
            )

        # 3. Repository Analysis (ApplicationProfile)
        profile = bundle.profile or {}
        profile_id = profile.get("id")
        for risk in profile.get("identifiedRisks") or profile.get("identified_risks") or []:
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"CODE_QUALITY", "RELIABILITY"}, "architecture_health")
            opportunities.append(
                DetectedOpportunity(
                    source_type="REPOSITORY_ANALYSIS",
                    dedupe_key=make_dedupe_key("arch_risk", [str(risk)[:60]], "architecture_health"),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=f"Architectural & configuration gap: {risk}",
                    supporting_evidence={"primary": {"risk": risk, "architecture_type": profile.get("architectureType")}},
                    evidence_refs=[{"type": "application_profile", "id": profile_id, "commitSha": profile.get("commitSha")}],
                    affected_components=["repository_configuration"],
                    severity="MEDIUM",
                    certainty_level="CONFIRMED" if profile_id else "PROBABLE",
                    confidence=0.82,
                    expected_impact="Improve repository verification readiness and configuration hygiene",
                    impact_tier="MEDIUM",
                    effort_tier="LOW",
                    relevant_metric="architecture_health",
                    recommended_action=f"Address structural configuration risk: {risk}",
                )
            )

        # 4. Security Scanning
        for sf in bundle.security_findings:
            if sf.get("status") in {"FIXED", "FALSE_POSITIVE"}:
                continue
            comp = sf.get("filePath") or sf.get("file_path") or sf.get("affectedComponent") or sf.get("affected_component") or "repository"
            sev = sf.get("severity") or "HIGH"
            rule = sf.get("ruleId") or sf.get("rule_id") or sf.get("title") or "security_rule"
            has_loc = bool(sf.get("filePath") or sf.get("file_path"))
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"SECURITY"}, "security_vulnerabilities")
            opportunities.append(
                DetectedOpportunity(
                    source_type="SECURITY_SCAN",
                    dedupe_key=make_dedupe_key(f"security_{rule}", [comp], "security_vulnerabilities"),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=sf.get("title") or f"Security finding in {comp}",
                    supporting_evidence={"primary": sf},
                    evidence_refs=[{"type": "security_finding", "id": sf.get("id"), "file": comp, "line": sf.get("lineNumber"), "scanner": sf.get("scanner")}],
                    affected_components=[comp],
                    severity=sev,
                    certainty_level="CONFIRMED" if has_loc else "PROBABLE",
                    confidence=0.92 if has_loc else 0.78,
                    expected_impact=f"Remediate {sev} security exposure in {comp}",
                    impact_tier="HIGH" if sev in {"CRITICAL", "HIGH"} else "MEDIUM",
                    effort_tier="LOW",
                    relevant_metric="security_vulnerabilities",
                    recommended_action=sf.get("remediation") or f"Explore remediation options for {comp}",
                )
            )

        # 5. Test Execution
        for te in bundle.test_executions:
            status = te.get("status")
            cov = te.get("coveragePercent") if te.get("coveragePercent") is not None else te.get("coverage_percent")
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"TEST_COVERAGE", "RELIABILITY"}, "test_pass_rate")
            if status in {"FAILED", "ERROR"}:
                opportunities.append(
                    DetectedOpportunity(
                        source_type="TEST_EXECUTION",
                        dedupe_key=make_dedupe_key("test_failure", [te.get("suiteId") or "test_suite"], "test_pass_rate"),
                        goal_id=goal_id,
                        loop_id=loop_id,
                        problem_statement=f"Automated test suite failure ({te.get('failedTests', 1)} failed tests)",
                        supporting_evidence={"primary": te},
                        evidence_refs=[{"type": "test_execution", "id": te.get("id"), "status": status, "failedTests": te.get("failedTests")}],
                        affected_components=[te.get("suiteId") or "test_suite"],
                        severity="HIGH",
                        certainty_level="CONFIRMED",
                        confidence=0.95,
                        expected_impact="Restore passing verification suite before further changes",
                        impact_tier="HIGH",
                        effort_tier="MEDIUM",
                        relevant_metric="test_pass_rate",
                        recommended_action="Investigate failing test assertions and environment dependencies",
                    )
                )
            elif isinstance(cov, (int, float)) and cov < 60.0:
                opportunities.append(
                    DetectedOpportunity(
                        source_type="TEST_EXECUTION",
                        dedupe_key=make_dedupe_key("coverage_gap", ["test_suite"], "test_coverage"),
                        goal_id=goal_id,
                        loop_id=loop_id,
                        problem_statement=f"Measured test coverage below 60% ({cov:.1f}%)",
                        supporting_evidence={"primary": te},
                        evidence_refs=[{"type": "test_execution", "id": te.get("id"), "coveragePercent": cov}],
                        affected_components=["test_suite"],
                        severity="MEDIUM",
                        certainty_level="CONFIRMED",
                        confidence=0.88,
                        expected_impact="Increase verified test coverage on core paths",
                        impact_tier="MEDIUM",
                        effort_tier="MEDIUM",
                        relevant_metric="test_coverage",
                        recommended_action="Identify uncovered routes/modules and propose test suite additions",
                    )
                )

        # 6. User Behaviour (hypotheses until correlated with engineering metrics/code)
        for ps in bundle.product_signals:
            drop_pct = ps.get("dropOffPercent", ps.get("drop_off_percent", 0))
            if isinstance(drop_pct, (int, float)) and drop_pct < 5:
                suppressed_noise += 1
                continue
            screen = ps.get("screen") or ps.get("funnelStep") or ps.get("endpoint") or "user_flow"
            metric = ps.get("metric") or "conversion_rate"
            sev = "HIGH" if drop_pct >= 15 else "MEDIUM"
            has_corroboration = any(screen in ep for ep in anomalous_by_endpoint)
            certainty = "PROBABLE" if has_corroboration else "HYPOTHESIS"
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"CONVERSION", "ACCESSIBILITY"}, metric)
            opportunities.append(
                DetectedOpportunity(
                    source_type="USER_BEHAVIOUR",
                    dedupe_key=make_dedupe_key("ux_dropoff", [screen], metric),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=f"User funnel drop-off of {drop_pct}% observed at {screen}",
                    supporting_evidence={"primary": ps},
                    evidence_refs=[{"type": "product_signal", "id": ps.get("id"), "screen": screen, "dropOffPercent": drop_pct}],
                    affected_components=[screen],
                    severity=sev,
                    certainty_level=certainty,
                    confidence=float(ps.get("confidence", 0.72 if certainty == "HYPOTHESIS" else 0.85)),
                    expected_impact=f"Investigate potential UX or API bottlenecks affecting {metric} at {screen}",
                    impact_tier="HIGH" if drop_pct >= 15 else "MEDIUM",
                    effort_tier="MEDIUM",
                    relevant_metric=metric,
                    recommended_action=f"Correlate frontend errors, API latency, and UX friction on {screen}",
                )
            )

        # 7. Product Feedback (hypothesis cluster until validated against code/telemetry)
        for fb in bundle.feedback_items:
            mentions = int(fb.get("mentions", 1))
            if mentions < 2:
                suppressed_noise += 1
                continue
            area = fb.get("area") or fb.get("component") or "product_experience"
            summary = fb.get("summary") or "Repeated user feedback cluster"
            conf = min(0.88, 0.60 + 0.03 * min(9, mentions))
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"CONVERSION", "RELIABILITY", "ACCESSIBILITY"}, "user_satisfaction")
            opportunities.append(
                DetectedOpportunity(
                    source_type="PRODUCT_FEEDBACK",
                    dedupe_key=make_dedupe_key("user_feedback", [area], "user_satisfaction"),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=f"User feedback cluster ({mentions} reports) on {area}: {summary}",
                    supporting_evidence={"primary": fb},
                    evidence_refs=[{"type": "feedback_cluster", "id": fb.get("id"), "area": area, "mentions": mentions}],
                    affected_components=[area],
                    severity="MEDIUM" if mentions < 10 else "HIGH",
                    certainty_level="HYPOTHESIS",
                    confidence=conf,
                    expected_impact=f"Address reported friction across {mentions} user feedback items on {area}",
                    impact_tier="MEDIUM",
                    effort_tier="MEDIUM",
                    relevant_metric="user_satisfaction",
                    recommended_action=f"Validate feedback reports against logs and UI components for {area}",
                )
            )

        # 8. Historical Engineering Findings (with source-code-only caveat when runtime telemetry is absent)
        infra_available = "infrastructure_metrics" in bundle.available_categories or bool(bundle.metrics)
        for ef in bundle.engineering_findings:
            if ef.get("status") in {"RESOLVED", "DISMISSED"}:
                continue
            comp = ef.get("affectedFile") or ef.get("affected_file") or ef.get("category") or "codebase"
            cat = ef.get("category") or "CODE_QUALITY"
            sev = ef.get("severity") or "MEDIUM"
            conf = float(ef.get("confidenceScore") or ef.get("confidence_score") or 0.8)
            certainty = ef.get("certaintyLevel") or ef.get("certainty_level") or ("CONFIRMED" if ef.get("affectedFile") or ef.get("affected_file") else "PROBABLE")
            is_perf_hypothesis = any(tok in str(cat).upper() for tok in ("LATENCY", "BOTTLENECK", "N_PLUS_ONE", "QUERY"))
            metric = "api_p95_latency" if is_perf_hypothesis else "code_quality_score"
            missing_to_confirm: list[str] = []
            statement = ef.get("title") or f"Open engineering finding in {comp}"
            expected = ef.get("estimatedImpact") or ef.get("estimated_impact") or f"Resolve verified finding in {comp}"
            if is_perf_hypothesis and not infra_available:
                certainty = "HYPOTHESIS" if certainty == "CONFIRMED" else certainty
                if "Runtime measurements are unavailable" not in statement:
                    statement = f"{statement} (Potential static bottleneck; runtime measurements unavailable)"
                missing_to_confirm.append("Connect Prometheus, OpenTelemetry, or ingest runtime API latency telemetry to measure actual production impact.")
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"CODE_QUALITY", "LATENCY", "SECURITY"}, metric)
            opportunities.append(
                DetectedOpportunity(
                    source_type="HISTORICAL_FINDING",
                    dedupe_key=make_dedupe_key(cat, [comp], metric),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement=statement,
                    supporting_evidence={"primary": ef, "analysis_mode": bundle.analysis_mode},
                    evidence_refs=[{
                        "type": "engineering_finding",
                        "id": ef.get("id"),
                        "file": ef.get("affectedFile") or ef.get("affected_file"),
                        "startLine": ef.get("startLine") or ef.get("start_line"),
                    }],
                    affected_components=[comp],
                    severity=sev,
                    certainty_level=certainty,
                    confidence=conf,
                    expected_impact=expected,
                    impact_tier="HIGH" if sev in {"CRITICAL", "HIGH"} else "MEDIUM",
                    effort_tier="LOW" if sev in {"LOW", "MEDIUM"} else "MEDIUM",
                    relevant_metric=metric,
                    recommended_action=ef.get("recommendedResolution") or ef.get("recommended_resolution") or f"Explore solutions for {comp}",
                    source_provenance="REPOSITORY_SOURCE_CODE" if is_perf_hypothesis and not infra_available else "REPOSITORY_AND_FINDINGS",
                    missing_evidence_to_confirm=missing_to_confirm,
                )
            )

        # 8b. Source-code-only missing test execution check (only when operating in SOURCE_CODE_ONLY with ApplicationProfile & zero tests)
        if bundle.source_profile and bundle.analysis_mode == "SOURCE_CODE_ONLY" and bundle.profile and not bundle.test_executions:
            goal_id, loop_id, _ = self._match_goal_and_loop(req, bundle, {"TEST_COVERAGE", "RELIABILITY"}, "test_pass_rate")
            opportunities.append(
                DetectedOpportunity(
                    source_type="REPOSITORY_ANALYSIS",
                    dedupe_key=make_dedupe_key("missing_test_executions", ["repository"], "test_pass_rate"),
                    goal_id=goal_id,
                    loop_id=loop_id,
                    problem_statement="No automated test execution reports recorded in repository-only analysis mode.",
                    supporting_evidence={"analysis_mode": bundle.analysis_mode, "application_profile_id": profile_id},
                    evidence_refs=[{"type": "application_profile", "id": profile_id, "testExecutionsCount": 0}],
                    affected_components=["testing_pipeline"],
                    severity="MEDIUM",
                    certainty_level="CONFIRMED",
                    confidence=0.86,
                    expected_impact="Verify code changes deterministically inside isolated sandbox containers.",
                    impact_tier="MEDIUM",
                    effort_tier="LOW",
                    relevant_metric="test_pass_rate",
                    recommended_action="Run automated test execution via PowerAI sandbox or add unit/integration test scripts.",
                    source_provenance="REPOSITORY_SOURCE_CODE",
                    missing_evidence_to_confirm=["Execute project test suite in sandbox to establish baseline pass rate."],
                )
            )

        # 9. Historical Loop Events (failed/unsuccessful loop triggers without recent resolution)
        for le in bundle.loop_events:
            ev_type = le.get("eventType") or le.get("event_type") or ""
            to_status = le.get("toStatus") or le.get("to_status") or ""
            if to_status == "FAILED" or ev_type == "LOOP_FAILED":
                lid = le.get("loopId") or le.get("loop_id")
                opportunities.append(
                    DetectedOpportunity(
                        source_type="LOOP_EVENT",
                        dedupe_key=make_dedupe_key("loop_failure", [lid or "loop"], "loop_reliability"),
                        goal_id=req.goal_id,
                        loop_id=lid or req.loop_id,
                        problem_statement=f"Improvement loop execution failure recorded: {le.get('summary', 'execution failed')}",
                        supporting_evidence={"primary": le},
                        evidence_refs=[{"type": "loop_event", "id": le.get("id"), "loopId": lid}],
                        affected_components=[f"loop:{lid or 'unknown'}"],
                        severity="HIGH",
                        certainty_level="CONFIRMED",
                        confidence=0.90,
                        expected_impact="Restore continuous loop execution reliability",
                        impact_tier="MEDIUM",
                        effort_tier="LOW",
                        relevant_metric="loop_reliability",
                        recommended_action="Inspect failed activity logs and Temporal history for root cause",
                    )
                )

        return opportunities, suppressed_noise, pre_dedup


class StructuredSuggestionGenerator:
    """4. Deduplicates, merges corroborating evidence, and emits prioritized suggestions."""

    def __init__(self) -> None:
        self.aggregator = EvidenceAggregator()
        self.detector = OpportunityDetector()
        self.scorer = ImpactConfidenceScorer()

    def run(self, req: GenerateSuggestionsRequest) -> GenerateSuggestionsResponse:
        bundle = self.aggregator.aggregate(req)
        opportunities, suppressed_noise, pre_dedup = self.detector.detect(req, bundle)

        bucket: dict[str, SuggestionCandidate] = {}
        merge_dedup = 0

        for opp in opportunities:
            if opp.confidence < 0.45 or not opp.evidence_refs:
                suppressed_noise += 1
                continue

            score = self.scorer.compute_priority(opp.severity, opp.impact_tier, opp.confidence, opp.effort_tier)
            candidate = SuggestionCandidate(
                source_type=opp.source_type,  # type: ignore[arg-type]
                dedupe_key=opp.dedupe_key,
                goal_id=opp.goal_id,
                loop_id=opp.loop_id,
                problem_statement=opp.problem_statement,
                supporting_evidence=opp.supporting_evidence,
                evidence_refs=opp.evidence_refs,
                affected_components=opp.affected_components,
                severity=opp.severity,  # type: ignore[arg-type]
                certainty_level=opp.certainty_level,  # type: ignore[arg-type]
                confidence=opp.confidence,
                expected_impact=opp.expected_impact,
                impact_tier=opp.impact_tier,  # type: ignore[arg-type]
                effort_tier=opp.effort_tier,  # type: ignore[arg-type]
                relevant_metric=opp.relevant_metric,
                priority_score=score,
                recommended_action=opp.recommended_action,
                source_provenance=opp.source_provenance or opp.source_type,
                missing_evidence_to_confirm=opp.missing_evidence_to_confirm,
            )

            existing = bucket.get(candidate.dedupe_key)
            if not existing:
                bucket[candidate.dedupe_key] = candidate
                continue

            merge_dedup += 1
            merged_sources = list(existing.supporting_evidence.get("corroborating_sources", [existing.source_type]))
            if candidate.source_type not in merged_sources:
                merged_sources.append(candidate.source_type)

            merged_signals = list(existing.supporting_evidence.get("signals", [existing.supporting_evidence]))
            merged_signals.append(candidate.supporting_evidence)

            new_conf = min(0.99, round(max(existing.confidence, candidate.confidence) + 0.05, 2))
            new_sev = candidate.severity if SEVERITY_RANK.get(candidate.severity, 0) > SEVERITY_RANK.get(existing.severity, 0) else existing.severity
            new_cert = candidate.certainty_level if CERTAINTY_RANK.get(candidate.certainty_level, 0) > CERTAINTY_RANK.get(existing.certainty_level, 0) else existing.certainty_level
            new_impact = candidate.impact_tier if IMPACT_WEIGHT.get(candidate.impact_tier, 0) > IMPACT_WEIGHT.get(existing.impact_tier, 0) else existing.impact_tier

            bucket[candidate.dedupe_key] = SuggestionCandidate(
                source_type=existing.source_type,
                dedupe_key=existing.dedupe_key,
                goal_id=existing.goal_id or candidate.goal_id,
                loop_id=existing.loop_id or candidate.loop_id,
                problem_statement=existing.problem_statement,
                supporting_evidence={
                    "primary": existing.supporting_evidence.get("primary", existing.supporting_evidence),
                    "corroborating_sources": merged_sources,
                    "signals": merged_signals[:10],
                },
                evidence_refs=[*existing.evidence_refs, *candidate.evidence_refs][:15],
                affected_components=sorted(set([*existing.affected_components, *candidate.affected_components])),
                severity=new_sev,
                certainty_level=new_cert,
                confidence=new_conf,
                expected_impact=existing.expected_impact,
                impact_tier=new_impact,
                effort_tier=existing.effort_tier,
                relevant_metric=existing.relevant_metric,
                priority_score=self.scorer.compute_priority(new_sev, new_impact, new_conf, existing.effort_tier),
                recommended_action=existing.recommended_action,
            )

        ranked = sorted(bucket.values(), key=lambda s: (-s.priority_score, -s.confidence))

        # Phase J: Annotate novelty (NEW / RECURRING / KNOWN / REAPPEARED / STALE_EVIDENCE) using engineering_context
        eng_ctx = dict(req.engineering_context or {})
        prior_memories = (
            list(eng_ctx.get("historicalMemories") or [])
            + list(eng_ctx.get("unresolvedQuestions") or [])
        )
        prior_suggestions = list(eng_ctx.get("previousSuggestions") or [])
        related_entities = list(eng_ctx.get("relevantEntities") or [])
        stale_files = {
            str(e.get("filePath") or "")
            for e in related_entities
            if str(e.get("validityStatus") or "") in {"HISTORICAL", "INVALIDATED", "SUPERSEDED"}
        }
        for s_item in eng_ctx.get("staleOrOutdatedFacts") or []:
            if s_item.get("name"):
                stale_files.add(str(s_item["name"]).lstrip("/"))

        annotated: list[SuggestionCandidate] = []
        for cand in ranked:
            matched_mems: list[dict[str, Any]] = []
            matched_suggs: list[dict[str, Any]] = []
            cand_files = {c.lstrip("/") for c in cand.affected_components if "/" in c or "." in c}

            for mem in prior_memories:
                m_key = str(mem.get("memoryKey") or "")
                m_title = str(mem.get("title") or "").lower()
                m_content = json.dumps(mem.get("content") or {}).lower() if isinstance(mem.get("content"), dict) else str(mem.get("content") or "").lower()
                m_files = {str(f).lstrip("/") for f in (mem.get("relatedFilePaths") or [])}
                if (
                    cand.dedupe_key in m_key
                    or (cand_files and cand_files & m_files)
                    or (cand.relevant_metric.lower() in m_content and cand.relevant_metric.lower() in m_title)
                ):
                    matched_mems.append(mem)

            for ps in prior_suggestions:
                ps_key = str(ps.get("dedupeKey") or "")
                ps_files = {str(c).lstrip("/") for c in (ps.get("affectedComponents") or [])}
                if ps_key == cand.dedupe_key or (cand_files and cand_files & ps_files):
                    matched_suggs.append(ps)

            novelty = "NEW"
            reappeared = False
            recurrence_count = 1
            missing_list = list(cand.missing_evidence_to_confirm or [])

            if matched_mems or matched_suggs:
                recurrence_count = 1 + len(matched_mems) + len(matched_suggs)
                statuses = [
                    str((m.get("content") or {}).get("status") or (m.get("content") or {}).get("overallOutcome") or "").upper()
                    for m in matched_mems
                ] + [str(ps.get("status") or "").upper() for ps in matched_suggs]
                categories = [str(m.get("category") or "").upper() for m in matched_mems]
                if any(st in {"DISMISSED", "IMPLEMENTED", "SUCCESSFUL", "SUCCESSFUL_IMPROVEMENT"} for st in statuses):
                    novelty = "REAPPEARED"
                    reappeared = True
                elif any(cat in {"UNRESOLVED", "EXECUTION"} for cat in categories) or len(matched_suggs) > 1:
                    novelty = "RECURRING"
                else:
                    novelty = "KNOWN"

            if cand_files and stale_files and cand_files.issubset(stale_files) and cand.source_type == "REPOSITORY_ANALYSIS":
                novelty = "STALE_EVIDENCE"
                missing_list.append("Knowledge Graph marks referenced source file(s) as historical/invalidated; re-index repository.")

            mem_refs = [
                {
                    "memoryId": m.get("id"),
                    "memoryKey": m.get("memoryKey"),
                    "category": m.get("category"),
                    "title": m.get("title"),
                }
                for m in matched_mems[:4]
            ]
            ev = dict(cand.supporting_evidence or {})
            if mem_refs:
                ev["engineering_memory_context"] = mem_refs

            annotated.append(
                cand.model_copy(
                    update={
                        "novelty_status": novelty,
                        "recurrence_count": recurrence_count,
                        "reappeared": reappeared,
                        "memory_refs": mem_refs,
                        "supporting_evidence": ev,
                        "missing_evidence_to_confirm": missing_list,
                    }
                )
            )

        return GenerateSuggestionsResponse(
            suggestions=annotated,
            suppressed_noise_count=suppressed_noise,
            deduplicated_count=pre_dedup + merge_dedup,
            evidence_sources_inspected=bundle.sources_inspected,
            analysis_mode=bundle.analysis_mode,
            available_evidence_categories=bundle.available_categories,
            missing_evidence_categories=bundle.missing_categories,
        )


suggestion_generator = StructuredSuggestionGenerator()


def generate_suggestions(req: GenerateSuggestionsRequest) -> GenerateSuggestionsResponse:
    return suggestion_generator.run(req)
