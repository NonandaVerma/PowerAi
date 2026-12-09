from pathlib import Path
from fastapi.testclient import TestClient
from app.analyzers.code_quality import run_static_and_security_scan
from app.main import app
from app.core.config import settings

client = TestClient(app)
AUTH_HEADERS = {"Authorization": f"Bearer {settings.internal_service_token}"}


def _code_only_source_profile():
    return {
        "projectId": "p-src-only",
        "analysisMode": "SOURCE_CODE_ONLY",
        "categoryAvailability": {
            "source_code": {"status": "AVAILABLE", "reason": "GitHub repository linked"},
            "application_errors": {"status": "NOT_SELECTED", "reason": "Sentry not selected"},
            "product_analytics": {"status": "NOT_SELECTED", "reason": "PostHog not selected"},
            "infrastructure_metrics": {"status": "NOT_SELECTED", "reason": "Prometheus not selected"},
            "deployment_outcomes": {"status": "NOT_SELECTED", "reason": "Vercel not selected"},
        },
        "missingContext": [
            "Measured API latency unavailable (NOT_SELECTED).",
            "Production errors unavailable (NOT_SELECTED).",
        ],
    }


def test_code_only_n_plus_one_detection_and_no_invented_latency(tmp_path: Path):
    checkout_file = tmp_path / "checkout.js"
    checkout_file.write_text(
        "async function processCart(items, prisma) {\n"
        "  for (const item of items) {\n"
        "    const row = await prisma.product.findUnique({ where: { id: item.id } });\n"
        "  }\n"
        "}\n",
        encoding="utf-8",
    )
    findings = run_static_and_security_scan(tmp_path, [checkout_file])
    n_plus_one = [f for f in findings if f.category == "POTENTIAL_BOTTLENECK_N_PLUS_ONE"]
    assert len(n_plus_one) == 1
    assert "Runtime measurements are unavailable" in n_plus_one[0].description
    assert n_plus_one[0].affected_file == "checkout.js"

    # Suggestions engine turns this into a code-only hypothesis with missing evidence refs
    res = client.post(
        "/internal/v1/suggestions/generate",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p-src-only",
            "application_profile": {"id": "prof-1", "architectureType": "NODE_API", "identifiedRisks": []},
            "engineering_findings": [
                {
                    "id": "f1",
                    "category": "POTENTIAL_BOTTLENECK_N_PLUS_ONE",
                    "severity": "MEDIUM",
                    "title": n_plus_one[0].title,
                    "affectedFile": "checkout.js",
                    "startLine": 2,
                    "confidenceScore": 0.76,
                    "certaintyLevel": "PROBABLE",
                    "recommendedResolution": n_plus_one[0].recommended_resolution,
                }
            ],
            "source_profile": _code_only_source_profile(),
            "allow_external_llm": False,
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["analysis_mode"] == "SOURCE_CODE_ONLY"
    assert "source_code" in body["available_evidence_categories"]
    assert "infrastructure_metrics" in body["missing_evidence_categories"]

    perf_suggs = [s for s in body["suggestions"] if "N+1" in s["problem_statement"]]
    assert len(perf_suggs) == 1
    assert "runtime measurements unavailable" in perf_suggs[0]["problem_statement"].lower()
    assert "ms" not in perf_suggs[0]["problem_statement"].lower()
    assert perf_suggs[0]["certainty_level"] in {"HYPOTHESIS", "PROBABLE"}
    assert len(perf_suggs[0]["missing_evidence_to_confirm"]) >= 1

    # Also emits code-only test execution gap suggestion
    assert any("test execution" in s["problem_statement"].lower() for s in body["suggestions"])


def test_suggestions_respect_connected_sentry_prometheus_and_ignore_unselected_posthog():
    sp_hybrid = {
        "projectId": "p-hyb",
        "analysisMode": "HYBRID",
        "categoryAvailability": {
            "source_code": {"status": "AVAILABLE", "reason": "GitHub connected"},
            "application_errors": {"status": "AVAILABLE", "reason": "Sentry connected"},
            "product_analytics": {"status": "NOT_SELECTED", "reason": "PostHog skipped"},
            "infrastructure_metrics": {"status": "AVAILABLE", "reason": "Prometheus connected"},
            "deployment_outcomes": {"status": "NOT_SELECTED", "reason": "Vercel skipped"},
        },
    }
    res = client.post(
        "/internal/v1/suggestions/generate",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p-hyb",
            "error_events": [{"id": "err-1", "component": "payments.js", "title": "TypeError", "count": 12}],
            "recent_metrics": [{"id": "m1", "endpointOrService": "/api/pay", "p95Ms": 1450, "errorRate": 0.01, "isAnomalous": True}],
            "product_signals": [],
            "source_profile": sp_hybrid,
            "allow_external_llm": False,
        },
    )
    assert res.status_code == 200
    data = res.json()
    src_types = {s["source_type"] for s in data["suggestions"]}
    assert "ERROR_MONITORING" in src_types
    assert "APPLICATION_METRICS" in src_types
    assert "USER_BEHAVIOUR" not in src_types


def test_solutions_evidence_breakdown_and_metrics_and_reflection_uncertainty():
    # Solutions Explorer tags code_verified vs runtime hypotheses
    sol_res = client.post(
        "/internal/v1/solutions/explore",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p-src-only",
            "suggestion": {
                "id": "s1",
                "sourceType": "HISTORICAL_FINDING",
                "certaintyLevel": "PROBABLE",
                "confidence": 0.78,
                "problemStatement": "Potential static N+1 query bottleneck in checkout.js",
                "relevantMetric": "api_p95_latency",
                "affectedComponents": ["checkout.js"],
                "evidenceRefs": [{"file": "checkout.js"}],
            },
            "source_profile": _code_only_source_profile(),
            "allow_external_llm": False,
        },
    )
    assert sol_res.status_code == 200
    sdata = sol_res.json()
    assert sdata["context_summary"]["analysis_mode"] == "SOURCE_CODE_ONLY"
    assert any("SOURCE_CODE_ONLY" in note for note in sdata["uncertainty_notes"])
    assert len(sdata["proposals"][0]["evidence_breakdown"]["hypotheses"]) >= 1

    # Metrics BaselineUnavailable returns honest missing_evidence_explanation
    base_res = client.post(
        "/internal/v1/baselines/compute",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p-src-only",
            "metric_name": "api_latency",
            "observations": [],
            "source_profile": _code_only_source_profile(),
        },
    )
    assert base_res.status_code == 200
    bdata = base_res.json()
    assert bdata["status"] == "BASELINE_UNAVAILABLE"
    assert bdata["baseline_value"] is None
    assert "NOT_SELECTED" in (bdata["missing_evidence_explanation"] or "")

    # Reflection Engine returns PRODUCT_IMPACT_UNVERIFIED when no production metrics exist
    ref_res = client.post(
        "/internal/v1/reflections/generate",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p-src-only",
            "engineering_task": {
                "id": "t1",
                "status": "PR_OPENED",
                "resultingCommitSha": "abc123",
                "verificationReport": {"passed": True},
            },
            "code_changes": [{"file_path": "checkout.js"}],
            "test_executions": [{"status": "PASSED", "totalTests": 2, "passedTests": 2, "failedTests": 0}],
            "approval_requests": [{"status": "APPROVED"}],
            "source_profile": _code_only_source_profile(),
            "allow_external_llm": False,
        },
    )
    assert ref_res.status_code == 200
    rdata = ref_res.json()
    assert rdata["implementation_outcome"] == "SUCCESSFUL"
    assert rdata["technical_outcome"] == "PASSED"
    assert rdata["product_outcome"] == "PRODUCT_IMPACT_UNVERIFIED"
    assert rdata["overall_outcome"] == "TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED"
    assert rdata["goal_achieved"] is False
