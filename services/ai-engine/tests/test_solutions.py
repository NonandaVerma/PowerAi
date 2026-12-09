from pathlib import Path
from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
from app.core.config import settings
from app.main import app

client = TestClient(app)
AUTH_HEADERS = {"Authorization": f"Bearer {settings.internal_service_token}"}


def test_solutions_engine_multi_alternative_with_real_workspace(tmp_path: Path):
    project_id = "proj-sol-test-1"
    repo_dir = tmp_path / project_id / "repo"
    (repo_dir / "src").mkdir(parents=True, exist_ok=True)
    (repo_dir / "src" / "checkout.js").write_text(
        "export async function checkout(req, res) {\n  const items = await db.query('SELECT * FROM orders');\n  res.json(items);\n}\n",
        encoding="utf-8",
    )

    payload = {
        "organization_id": "org-1",
        "project_id": project_id,
        "suggestion": {
            "id": "sugg-lat-1",
            "sourceType": "APPLICATION_METRICS",
            "certaintyLevel": "CONFIRMED",
            "confidence": 0.9,
            "problemStatement": "p95 latency degraded to 950ms on /api/checkout database query",
            "relevantMetric": "api_latency",
            "affectedComponents": ["src/checkout.js"],
            "evidenceRefs": [{"type": "performance_metric", "file": "src/checkout.js", "p95Ms": 950}],
            "supportingEvidence": {"primary": {"p95Ms": 950}},
        },
        "goal": {"id": "goal-1", "category": "LATENCY", "name": "Keep checkout fast"},
        "application_profile": {
            "frameworks": ["express"],
            "dependencies": {"npm": {"express": "^4.18.0", "redis": "^4.6.0"}},
            "apiRoutes": [{"path": "/api/checkout", "file": "src/checkout.js"}],
        },
        "allow_external_llm": False,
    }

    with patch.object(settings, "workspace_root", tmp_path):
        resp = client.post("/internal/v1/solutions/explore", headers=AUTH_HEADERS, json=payload)

    assert resp.status_code == 200
    data = resp.json()
    assert data["suggestion_id"] == "sugg-lat-1"
    assert data["context_summary"]["repo_present"] is True
    assert "src/checkout.js" in data["context_summary"]["verified_files"]
    assert len(data["proposals"]) >= 2
    assert data["recommended_solution_id"] is not None
    assert data["single_solution_reason"] is None
    assert len(data["comparison_matrix"]) == len(data["proposals"])
    assert "VERIFIED_APPROACH" in {p["validation_status"] for p in data["proposals"]}


def test_solutions_engine_single_solution_hardcoded_secret(tmp_path: Path):
    project_id = "proj-sol-sec-1"
    repo_dir = tmp_path / project_id / "repo"
    repo_dir.mkdir(parents=True, exist_ok=True)
    (repo_dir / "config.js").write_text("export const API_KEY = 'sk-hardcoded';\n", encoding="utf-8")

    payload = {
        "organization_id": "org-1",
        "project_id": project_id,
        "suggestion": {
            "id": "sugg-sec-1",
            "sourceType": "SECURITY_SCAN",
            "certaintyLevel": "CONFIRMED",
            "confidence": 0.95,
            "problemStatement": "Hardcoded secret credential detected in config.js:1",
            "relevantMetric": "security_vulnerabilities",
            "affectedComponents": ["config.js"],
            "evidenceRefs": [{"type": "security_finding", "file": "config.js", "line": 1}],
        },
        "goal": {"id": "goal-sec-1", "category": "SECURITY"},
        "allow_external_llm": False,
    }

    with patch.object(settings, "workspace_root", tmp_path):
        resp = client.post("/internal/v1/solutions/explore", headers=AUTH_HEADERS, json=payload)

    assert resp.status_code == 200
    data = resp.json()
    assert len(data["proposals"]) == 1
    assert data["proposals"][0]["category"] == "SECURITY_REMEDIATION"
    assert data["proposals"][0]["validation_status"] == "VERIFIED_APPROACH"
    assert data["single_solution_reason"] is not None
    assert "Single-solution rationale" in data["recommendation_rationale"]


def test_solutions_engine_hypothetical_missing_repo_custom_weights_and_llm_fallback(tmp_path: Path):
    payload = {
        "organization_id": "org-1",
        "project_id": "missing-project-workspace",
        "suggestion": {
            "id": "sugg-hyp-1",
            "sourceType": "PRODUCT_FEEDBACK",
            "certaintyLevel": "HYPOTHESIS",
            "confidence": 0.65,
            "problemStatement": "Users report unclear validation feedback during signup",
            "relevantMetric": "signup_conversion",
            "affectedComponents": ["src/SignupForm.jsx"],
            "evidenceRefs": [{"type": "feedback_cluster", "mentions": 4}],
        },
        "comparison_weights": {
            "goal_alignment": 0.5,
            "confidence": 0.2,
            "effort": 0.1,
            "complexity": 0.05,
            "regression_risk": 0.05,
            "maintainability": 0.05,
            "scalability": 0.025,
            "security": 0.025,
        },
        "allow_external_llm": True,
    }

    with (
        patch.object(settings, "workspace_root", tmp_path),
        patch("app.engines.solutions.model_router.complete", new=AsyncMock(side_effect=RuntimeError("LLM quota exceeded"))),
    ):
        resp = client.post("/internal/v1/solutions/explore", headers=AUTH_HEADERS, json=payload)

    assert resp.status_code == 200
    data = resp.json()
    assert data["context_summary"]["repo_present"] is False
    assert all(p["validation_status"] == "HYPOTHETICAL_APPROACH" for p in data["proposals"])
    assert len(data["uncertainty_notes"]) >= 1
    assert data["weights_used"]["goal_alignment"] > 0.45
