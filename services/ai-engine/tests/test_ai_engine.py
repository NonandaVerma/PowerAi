import json
from pathlib import Path
from fastapi.testclient import TestClient
from app.core.config import settings
from app.main import app

client = TestClient(app)
AUTH_HEADERS = {"Authorization": f"Bearer {settings.internal_service_token}"}


def _create_sample_mern_repo(base: Path) -> Path:
    (base / "frontend" / "components").mkdir(parents=True, exist_ok=True)
    (base / "backend" / "routes").mkdir(parents=True, exist_ok=True)
    (base / "backend" / "models").mkdir(parents=True, exist_ok=True)

    (base / "package.json").write_text(
        json.dumps(
            {
                "name": "sample-mern-app",
                "dependencies": {
                    "next": "14.2.0",
                    "react": "18.3.0",
                    "express": "4.19.0",
                    "mongoose": "8.0.0",
                },
            }
        ),
        encoding="utf-8",
    )
    (base / "frontend" / "components" / "LoginForm.jsx").write_text(
        'export function LoginForm() {\n  return fetch("/api/auth/login");\n}\n',
        encoding="utf-8",
    )
    (base / "backend" / "routes" / "auth.js").write_text(
        'const express = require("express");\n'
        'const router = express.Router();\n'
        'router.post("/api/auth/login", (req, res) => {\n'
        '  const result = eval(req.body.expr);\n'
        '  res.json({ result });\n'
        '});\n',
        encoding="utf-8",
    )
    (base / "backend" / "models" / "User.js").write_text(
        'const mongoose = require("mongoose");\n'
        'module.exports = mongoose.model("User", new mongoose.Schema({ email: String }));\n',
        encoding="utf-8",
    )
    return base


def test_health_endpoint():
    resp = client.get("/internal/v1/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "powerai-ai-engine"


def test_internal_auth_required():
    resp = client.post(
        "/internal/v1/intelligence/analyze",
        json={
            "organization_id": "org1",
            "project_id": "proj1",
            "repository_id": "repo1",
            "clone_url": ".",
        },
    )
    assert resp.status_code == 401


def test_analyze_local_mern_repo_and_supervisor(tmp_path):
    sample_repo = _create_sample_mern_repo(tmp_path / "sample-app")

    analyze_resp = client.post(
        "/internal/v1/intelligence/analyze",
        headers=AUTH_HEADERS,
        json={
            "organization_id": "org-test",
            "project_id": "proj-test-mern",
            "repository_id": "repo-test",
            "clone_url": str(sample_repo),
            "provider": "LOCAL",
            "allow_external_llm": False,
        },
    )
    assert analyze_resp.status_code == 200
    data = analyze_resp.json()
    assert "Next.js" in data["frameworks"]
    assert "Express.js" in data["frameworks"]
    assert "MongoDB" in data["frameworks"]
    assert len(data["api_routes"]) >= 1
    assert len(data["database_entities"]) == 1
    assert len(data["components"]) >= 3
    assert any(f["category"] == "CODE_INJECTION_RISK" for f in data["initial_findings"])

    # Verify Supervisor Agent workflow on the analyzed workspace
    sup_resp = client.post(
        "/internal/v1/agents/supervisor/run",
        headers=AUTH_HEADERS,
        json={
            "session_id": "sess-1",
            "organization_id": "org-test",
            "project_id": "proj-test-mern",
            "goal": "Analyze my application and identify its five most important engineering problems.",
            "shared_context": {"applicationProfile": {"frameworks": data["frameworks"]}},
            "allow_external_llm": False,
        },
    )
    assert sup_resp.status_code == 200
    sup_data = sup_resp.json()
    assert sup_data["status"] == "COMPLETED"
    assert len(sup_data["executions"]) >= 4
    assert len(sup_data["findings"]) >= 1
    assert sup_data["findings"][0]["affected_file"] == "backend/routes/auth.js"


def test_evidence_verifier_rejects_hallucinated_paths(tmp_path):
    from app.analyzers.code_quality import verify_finding_against_repo
    from app.models.contracts import VerifiedFinding

    sample_repo = _create_sample_mern_repo(tmp_path / "verify-app")
    hallucinated = VerifiedFinding(
        source_module="CODE_INTELLIGENCE",
        category="BUG",
        severity="HIGH",
        title="Fabricated bug",
        description="Claimed in non-existent file",
        technical_explanation="Test",
        affected_file="nonexistent/fake_file.js",
        start_line=10,
        confidence_score=0.95,
        certainty_level="CONFIRMED",
        recommended_resolution="N/A",
    )
    checked = verify_finding_against_repo(sample_repo, hallucinated)
    assert checked.affected_file is None
    assert checked.certainty_level == "HYPOTHESIS"
    assert checked.confidence_score <= 0.3


def test_engineering_task_sandbox_execution(tmp_path):
    from git import Repo

    sample_repo = _create_sample_mern_repo(tmp_path / "exec-app")
    (sample_repo / "test_sample.py").write_text("def test_ok():\n    assert 1 + 1 == 2\n", encoding="utf-8")
    git_repo = Repo.init(sample_repo)
    git_repo.index.add(["package.json", "test_sample.py"])
    git_repo.index.commit("initial commit")

    resp = client.post(
        "/internal/v1/engineering/execute",
        headers=AUTH_HEADERS,
        json={
            "task_id": "12345678-abcd-ef00-1111-222233334444",
            "organization_id": "org-test",
            "project_id": "proj-exec-test",
            "title": "Fix eval in auth route",
            "description": "Replace eval in backend/routes/auth.js",
            "finding": {"affected_file": "backend/routes/auth.js"},
            "repository": {"clone_url": str(sample_repo), "provider": "LOCAL", "branch": "master"},
            "allow_external_llm": False,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["branch_name"] == "powerai/task-12345678"
    assert len(body["code_changes"]) == 1
    assert body["code_changes"][0]["file_path"] == "backend/routes/auth.js"
    assert body["test_result"]["passed"] is True

