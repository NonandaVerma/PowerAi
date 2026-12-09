from fastapi.testclient import TestClient
from app.core.config import settings
from app.main import app

client = TestClient(app)
AUTH_HEADERS = {"Authorization": f"Bearer {settings.internal_service_token}"}


def test_suggestions_engine_multi_source_traceability_certainty_and_prioritization():
    payload = {
        "organization_id": "org-1",
        "project_id": "proj-1",
        "active_goals": [
            {
                "id": "goal-lat-1",
                "name": "Keep checkout fast",
                "category": "LATENCY",
                "targetValues": {"p95_ms": 300},
            }
        ],
        "active_loops": [
            {
                "id": "loop-lat-1",
                "goalId": "goal-lat-1",
                "monitoringConfig": {"metricName": "api_latency"},
            }
        ],
        "loop_events": [
            {
                "id": "le-1",
                "loopId": "loop-lat-1",
                "toStatus": "FAILED",
                "summary": "Timeout inspecting DB trace",
            }
        ],
        "application_profile": {
            "id": "prof-1",
            "commitSha": "abc123",
            "architectureType": "FULLSTACK_MODULAR_MONOREPO",
            "identifiedRisks": ["No dedicated test configuration detected in root config files."],
        },
        "recent_metrics": [
            {"id": "m-1", "metricName": "api_latency", "endpointOrService": "/api/checkout", "p95Ms": 950, "errorRate": 0.02, "isAnomalous": True},
            {"id": "m-2", "metricName": "api_latency", "endpointOrService": "/api/checkout", "p95Ms": 880, "errorRate": 0.01, "isAnomalous": True},
            {"id": "m-3", "metricName": "api_latency", "endpointOrService": "/api/health", "p95Ms": 40, "errorRate": 0.0, "isAnomalous": False},
        ],
        "error_events": [
            {"id": "err-1", "component": "src/auth.js", "title": "TypeError: Cannot read properties of undefined", "count": 14},
            {"id": "err-2", "component": "noisy.js", "title": "Transient single warning", "count": 1},
        ],
        "security_findings": [
            {
                "id": "sec-1",
                "ruleId": "HARDCODED_SECRET_RE",
                "scanner": "AI_AUTH_ANALYZER",
                "severity": "CRITICAL",
                "title": "Potential hardcoded credential in config.js:12",
                "filePath": "config.js",
                "lineNumber": 12,
                "remediation": "Move secret to env vault",
            }
        ],
        "test_executions": [
            {"id": "test-1", "status": "FAILED", "failedTests": 2, "suiteId": "api-suite"},
        ],
        "product_signals": [
            {"id": "ps-1", "screen": "/signup/password", "dropOffPercent": 22, "metric": "signup_conversion"},
            {"id": "ps-2", "screen": "/footer", "dropOffPercent": 1, "metric": "scroll"},
        ],
        "feedback_items": [
            {"id": "fb-1", "area": "/signup/password", "mentions": 6, "summary": "Password validation error unclear"},
            {"id": "fb-2", "area": "misc", "mentions": 1, "summary": "One-off typo comment"},
        ],
        "engineering_findings": [
            {
                "id": "ef-1",
                "category": "QUERY_ANTI_PATTERN",
                "severity": "LOW",
                "affectedFile": "src/users.js",
                "startLine": 18,
                "title": "Wildcard SELECT * in users.js:18",
                "confidenceScore": 0.85,
                "certaintyLevel": "CONFIRMED",
                "recommendedResolution": "Select explicit columns",
            }
        ],
    }

    resp = client.post("/internal/v1/suggestions/generate", headers=AUTH_HEADERS, json=payload)
    assert resp.status_code == 200
    body = resp.json()

    assert body["suppressed_noise_count"] == 3
    assert body["deduplicated_count"] >= 1
    assert body["evidence_sources_inspected"] == 9

    suggestions = body["suggestions"]
    assert len(suggestions) == 9

    scores = [s["priority_score"] for s in suggestions]
    assert scores == sorted(scores, reverse=True)
    assert suggestions[0]["source_type"] == "SECURITY_SCAN"
    assert suggestions[0]["certainty_level"] == "CONFIRMED"

    # Goal and Loop association check for api_latency suggestion
    metric_sugg = next(s for s in suggestions if s["source_type"] == "APPLICATION_METRICS")
    assert metric_sugg["goal_id"] == "goal-lat-1"
    assert metric_sugg["loop_id"] == "loop-lat-1"
    assert metric_sugg["certainty_level"] == "CONFIRMED"
    assert any(ref["id"] == "m-1" for ref in metric_sugg["evidence_refs"])

    # Uncorroborated UX / feedback clusters are tagged as HYPOTHESIS, not CONFIRMED
    feedback_sugg = next(s for s in suggestions if s["source_type"] == "PRODUCT_FEEDBACK")
    assert feedback_sugg["certainty_level"] == "HYPOTHESIS"

    for s in suggestions:
        assert s["problem_statement"]
        assert s["supporting_evidence"]
        assert len(s["evidence_refs"]) >= 1
        assert len(s["affected_components"]) >= 1
        assert 0.45 <= s["confidence"] <= 1.0
        assert s["certainty_level"] in {"CONFIRMED", "PROBABLE", "HYPOTHESIS"}
        assert s["expected_impact"]
        assert s["relevant_metric"]
        assert s["recommended_action"]
