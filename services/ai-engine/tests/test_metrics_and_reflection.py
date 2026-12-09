from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
from app.core.config import settings
from app.llm.router import LlmResponse
from app.main import app

client = TestClient(app)
AUTH_HEADERS = {"Authorization": f"Bearer {settings.internal_service_token}"}


def test_metrics_normalization_and_provider_not_configured_semantics():
    norm = client.post(
        "/internal/v1/metrics/normalize",
        headers=AUTH_HEADERS,
        json={
            "source": "CUSTOM",
            "environment": "staging",
            "raw_payloads": [
                {"name": "p95_latency_ms", "value": 410.5, "dedupeKey": "k1"},
                {"name": "conversion_rate", "value": 44.0},
                {"name": "broken_missing_value"},
                {"eventId": "ev-otel-1", "metricName": "api", "p95Ms": 320, "errorRate": 0.02},
            ],
        },
    )
    assert norm.status_code == 200
    ndata = norm.json()
    assert ndata["skipped_invalid"] == 1
    names = [s["name"] for s in ndata["normalized_samples"]]
    assert "p95_latency_ms" in names
    assert "conversion_rate" in names
    assert "api_p95" in names
    assert "error_rate" in names

    # Missing Sentry credentials MUST explicitly report NOT_CONFIGURED without fabricating data
    sentry_res = client.post(
        "/internal/v1/metrics/collect",
        headers=AUTH_HEADERS,
        json={"organization_id": "o1", "project_id": "p1", "provider": "SENTRY", "config": {}},
    )
    assert sentry_res.status_code == 200
    assert sentry_res.json()["status"] == "NOT_CONFIGURED"
    assert sentry_res.json()["records_collected"] == 0


def test_baseline_management_aggregations_and_unavailability():
    # Empty observations -> BASELINE_UNAVAILABLE with null value (never fake 0)
    empty_b = client.post(
        "/internal/v1/baselines/compute",
        headers=AUTH_HEADERS,
        json={"organization_id": "o1", "project_id": "p1", "metric_name": "p95_latency_ms", "observations": []},
    )
    assert empty_b.status_code == 200
    assert empty_b.json()["status"] == "BASELINE_UNAVAILABLE"
    assert empty_b.json()["baseline_value"] is None

    # Insufficient samples (< min_samples=3)
    insuff = client.post(
        "/internal/v1/baselines/compute",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p1",
            "metric_name": "p95_latency_ms",
            "observations": [{"value": 400, "environment": "production"}],
            "min_samples": 3,
        },
    )
    assert insuff.status_code == 200
    assert insuff.json()["status"] == "INSUFFICIENT_DATA"

    # Percentile baseline (p95) & environment isolation
    pct = client.post(
        "/internal/v1/baselines/compute",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p1",
            "metric_name": "p95_latency_ms",
            "aggregation_type": "PERCENTILE",
            "percentile": 95,
            "environment": "production",
            "observations": [
                {"value": 100, "environment": "production"},
                {"value": 200, "environment": "production"},
                {"value": 500, "environment": "production"},
                {"value": 9999, "environment": "staging"},
            ],
        },
    )
    assert pct.status_code == 200
    assert pct.json()["status"] == "CAPTURED"
    assert pct.json()["baseline_value"] == 500.0
    assert pct.json()["sample_size"] == 3


def test_metric_comparison_directions_percentage_points_and_mixed_regression():
    res = client.post(
        "/internal/v1/metrics/compare",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p1",
            "target_metric_names": ["p95_latency_ms", "conversion_rate"],
            "metric_definitions": [
                {"name": "p95_latency_ms", "category": "PERFORMANCE", "direction": "LOWER_IS_BETTER", "unit": "ms"},
                {"name": "conversion_rate", "category": "PRODUCT_UX", "direction": "HIGHER_IS_BETTER", "unit": "%"},
                {"name": "memory_utilization", "category": "INFRASTRUCTURE", "direction": "LOWER_IS_BETTER", "unit": "%"},
                {"name": "cpu_utilization", "category": "INFRASTRUCTURE", "direction": "TARGET_RANGE", "unit": "%", "thresholdConfig": {"min": 10, "max": 75}},
                {"name": "requests_per_second", "category": "PERFORMANCE", "direction": "HIGHER_IS_BETTER", "unit": "rps"},
            ],
            "before_observations": [
                {"metricName": "p95_latency_ms", "value": 850}, {"metricName": "p95_latency_ms", "value": 850}, {"metricName": "p95_latency_ms", "value": 850},
                {"metricName": "conversion_rate", "value": 42.0}, {"metricName": "conversion_rate", "value": 42.0}, {"metricName": "conversion_rate", "value": 42.0},
                {"metricName": "memory_utilization", "value": 40.0}, {"metricName": "memory_utilization", "value": 40.0}, {"metricName": "memory_utilization", "value": 40.0},
                {"metricName": "cpu_utilization", "value": 82.0}, {"metricName": "cpu_utilization", "value": 82.0}, {"metricName": "cpu_utilization", "value": 82.0},
                {"metricName": "requests_per_second", "value": 100.0}, {"metricName": "requests_per_second", "value": 100.0}, {"metricName": "requests_per_second", "value": 100.0},
            ],
            "after_observations": [
                {"metricName": "p95_latency_ms", "value": 510}, {"metricName": "p95_latency_ms", "value": 510}, {"metricName": "p95_latency_ms", "value": 510},
                {"metricName": "conversion_rate", "value": 48.0}, {"metricName": "conversion_rate", "value": 48.0}, {"metricName": "conversion_rate", "value": 48.0},
                {"metricName": "memory_utilization", "value": 58.0}, {"metricName": "memory_utilization", "value": 58.0}, {"metricName": "memory_utilization", "value": 58.0},
                {"metricName": "cpu_utilization", "value": 50.0}, {"metricName": "cpu_utilization", "value": 50.0}, {"metricName": "cpu_utilization", "value": 50.0},
                {"metricName": "requests_per_second", "value": 100.4}, {"metricName": "requests_per_second", "value": 100.4}, {"metricName": "requests_per_second", "value": 100.4},
            ],
        },
    )
    assert res.status_code == 200
    data = res.json()
    by_name = {c["metric_name"]: c for c in data["comparisons"]}

    # p95: 850 -> 510 (-340ms, -40%, IMPROVED)
    assert by_name["p95_latency_ms"]["comparison_status"] == "IMPROVED"
    assert by_name["p95_latency_ms"]["absolute_change"] == -340.0
    assert by_name["p95_latency_ms"]["percentage_change"] == -40.0

    # conversion: 42% -> 48% (+6pp, +14.29%, IMPROVED)
    assert by_name["conversion_rate"]["comparison_status"] == "IMPROVED"
    assert by_name["conversion_rate"]["percentage_point_change"] == 6.0
    assert round(by_name["conversion_rate"]["percentage_change"], 2) == 14.29

    # memory: 40% -> 58% (+45% adverse => REGRESSED)
    assert by_name["memory_utilization"]["comparison_status"] == "REGRESSED"
    # cpu target range 10..75: 82 -> 50 => IMPROVED
    assert by_name["cpu_utilization"]["comparison_status"] == "IMPROVED"
    # rps +0.4% inside 1% tolerance => UNCHANGED
    assert by_name["requests_per_second"]["comparison_status"] == "UNCHANGED"

    # Secondary regression caught => summary MIXED + regression entry
    assert data["summary_status"] == "MIXED"
    assert len(data["regressions"]) == 1
    assert data["regressions"][0]["metric_name"] == "memory_utilization"


def test_reflection_engine_dimensions_commit_vs_deploy_regression_and_llm_guard():
    base_task = {
        "id": "task-1",
        "status": "PR_OPENED",
        "resultingCommitSha": "sha1234",
        "verificationReport": {"passed": True},
    }

    # 1. Local commit + passing tests WITHOUT deployment -> NOT marked DEPLOYED or SUCCESSFUL_IMPROVEMENT
    no_deploy = client.post(
        "/internal/v1/reflections/generate",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p1",
            "engineering_task": base_task,
            "code_changes": [{"file_path": "src/checkout.js"}],
            "test_executions": [{"status": "PASSED", "totalTests": 4, "passedTests": 4, "failedTests": 0}],
            "approval_requests": [{"status": "APPROVED"}],
            "allow_external_llm": False,
        },
    )
    assert no_deploy.status_code == 200
    nd = no_deploy.json()
    assert nd["implementation_outcome"] == "SUCCESSFUL"
    assert nd["technical_outcome"] == "PASSED"
    assert nd["deployment_outcome"] == "NOT_DEPLOYED"
    assert nd["overall_outcome"] == "TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED"
    assert nd["goal_achieved"] is False

    # 2. Failed implementation
    failed_impl = client.post(
        "/internal/v1/reflections/generate",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p1",
            "engineering_task": {"id": "t-fail", "status": "FAILED", "verificationReport": {"passed": False}},
            "test_executions": [{"status": "FAILED", "totalTests": 2, "passedTests": 1, "failedTests": 1}],
            "allow_external_llm": False,
        },
    )
    assert failed_impl.status_code == 200
    assert failed_impl.json()["overall_outcome"] == "FAILED_IMPLEMENTATION"
    assert failed_impl.json()["goal_achieved"] is False

    # 3. Deployed WITH improved target metric meeting goal -> SUCCESSFUL_IMPROVEMENT & goal_achieved=True
    good_deploy = client.post(
        "/internal/v1/reflections/generate",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "o1",
            "project_id": "p1",
            "improvement_goal": {"id": "g1", "category": "LATENCY", "targetValues": {"p95_ms": 550}},
            "engineering_task": base_task,
            "code_changes": [{"file_path": "src/checkout.js"}],
            "test_executions": [{"status": "PASSED", "totalTests": 4, "passedTests": 4, "failedTests": 0}],
            "approval_requests": [{"status": "APPROVED"}],
            "deployment_info": {"status": "DEPLOYED", "environment": "production"},
            "before_observations": [{"metricName": "api_latency", "value": 850}, {"metricName": "api_latency", "value": 860}, {"metricName": "api_latency", "value": 840}],
            "after_observations": [{"metricName": "api_latency", "value": 420}, {"metricName": "api_latency", "value": 430}, {"metricName": "api_latency", "value": 410}],
            "allow_external_llm": False,
        },
    )
    assert good_deploy.status_code == 200
    gd = good_deploy.json()
    assert gd["generation_mode"] == "DETERMINISTIC"
    assert gd["deployment_outcome"] == "DEPLOYED"
    assert gd["product_outcome"] == "IMPROVED"
    assert gd["overall_outcome"] == "SUCCESSFUL_IMPROVEMENT"
    assert gd["goal_achieved"] is True

    # 4. Contradictory LLM narrative must NEVER override deterministic REGRESSION_DETECTED outcome
    contradictory_llm = AsyncMock(
        return_value=LlmResponse(
            content="Everything was a complete success and metrics improved significantly!",
            provider="mock",
            model="reasoning",
        )
    )
    with (
        patch("app.engines.reflection.model_router.configured_providers", return_value=["mock"]),
        patch("app.engines.reflection.model_router.complete", new=contradictory_llm),
    ):
        regressed = client.post(
            "/internal/v1/reflections/generate",
            headers=AUTH_HEADERS,
            json={
                "organization_id": "o1",
                "project_id": "p1",
                "engineering_task": base_task,
                "code_changes": [{"file_path": "src/checkout.js"}],
                "test_executions": [{"status": "PASSED", "totalTests": 4, "passedTests": 4, "failedTests": 0}],
                "approval_requests": [{"status": "APPROVED"}],
                "deployment_info": {"status": "DEPLOYED", "environment": "production"},
                "before_observations": [{"metricName": "api_latency", "value": 300}, {"metricName": "api_latency", "value": 310}, {"metricName": "api_latency", "value": 290}],
                "after_observations": [{"metricName": "api_latency", "value": 720}, {"metricName": "api_latency", "value": 740}, {"metricName": "api_latency", "value": 710}],
                "allow_external_llm": True,
            },
        )
    assert regressed.status_code == 200
    rg = regressed.json()
    assert rg["overall_outcome"] == "REGRESSION_DETECTED"
    assert rg["generation_mode"] == "DETERMINISTIC"  # Rejected contradictory LLM text
    assert len(rg["follow_up_suggestions"]) >= 1
