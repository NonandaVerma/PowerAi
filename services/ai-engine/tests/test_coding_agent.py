import hashlib
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch
import pytest
from fastapi.testclient import TestClient
from git import Repo
from app.agents.coding_agent import RepositoryInspector
from app.core.config import settings
from app.llm.router import LlmResponse
from app.main import app
from app.models.contracts import TestRunRequest
from app.sandbox.executor import _docker_available, run_project_tests

client = TestClient(app)
AUTH_HEADERS = {"Authorization": f"Bearer {settings.internal_service_token}"}


def _dir_hashes(root: Path) -> dict[str, str]:
    out = {}
    for p in sorted(root.rglob("*")):
        if p.is_file() and ".git" not in p.parts:
            out[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def test_coding_agent_multi_file_secret_fix_preserves_original_repo_and_runs_docker_sandbox(tmp_path: Path):
    source_repo = tmp_path / "orig_secret_app"
    source_repo.mkdir(parents=True, exist_ok=True)
    (source_repo / "config.py").write_text(
        'API_KEY = "sk_live_secretvalue1234567890"\n', encoding="utf-8"
    )
    (source_repo / "test_config.py").write_text(
        "import os\nimport config\n\ndef test_no_literal_secret():\n    assert 'sk_live_' not in config.API_KEY\n",
        encoding="utf-8",
    )
    repo = Repo.init(source_repo)
    repo.index.add(["config.py", "test_config.py"])
    repo.index.commit("initial secret bug")

    before_hashes = _dir_hashes(source_repo)
    ws_root = tmp_path / "workspaces"
    ws_root.mkdir(parents=True, exist_ok=True)

    with patch.object(settings, "workspace_root", ws_root):
        resp = client.post(
            "/internal/v1/engineering/execute",
            headers=AUTH_HEADERS,
            json={
                "task_id": "aaaa1111-2222-3333-4444-555566667777",
                "organization_id": "org-f",
                "project_id": "proj-sec-f",
                "title": "Externalize hardcoded API_KEY secret",
                "description": "Move API_KEY to env and add .env.example",
                "solution_proposal": {
                    "id": "sol-1",
                    "title": "Externalize credential to env config",
                    "affectedFiles": ["config.py"],
                },
                "repository": {"clone_url": str(source_repo), "provider": "LOCAL", "branch": "master"},
                "allow_external_llm": False,
            },
        )

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "AWAITING_APPROVAL"
    assert data["resulting_commit_sha"] is not None
    assert data["resulting_commit_sha"] != data["base_commit_sha"]
    assert data["verification_report"]["passed"] is True
    assert data["test_result"]["passed"] is True
    # Confirm tests ran strictly inside task_dir, NOT base repo
    assert "sandboxes" in (data["test_result"]["executed_workdir"] or "")
    assert _docker_available() is False or data["test_result"]["sandbox_mode"] == "docker-isolated"

    # Multi-file check: modified config.py AND created .env.example
    changed_paths = {c["file_path"]: c["change_type"] for c in data["code_changes"]}
    assert changed_paths.get("config.py") == "MODIFY"
    assert changed_paths.get(".env.example") == "CREATE"

    # Original repository MUST be 100% untouched byte-for-byte
    assert _dir_hashes(source_repo) == before_hashes
    base_copy = ws_root / "proj-sec-f" / "repo"
    assert _dir_hashes(base_copy) == before_hashes


def test_run_project_tests_rejects_base_repo_as_task_dir(tmp_path: Path):
    ws_root = tmp_path / "workspaces"
    base_repo = ws_root / "proj-guard" / "repo"
    base_repo.mkdir(parents=True, exist_ok=True)
    with patch.object(settings, "workspace_root", ws_root):
        with pytest.raises(PermissionError, match="task_dir"):
            run_project_tests(
                TestRunRequest(
                    project_id="proj-guard",
                    organization_id="org-1",
                    task_dir=str(base_repo),
                )
            )


def test_boundary_validation_blocks_path_traversal(tmp_path: Path):
    sandbox_dir = tmp_path / "sbx"
    sandbox_dir.mkdir(parents=True, exist_ok=True)
    with pytest.raises(PermissionError):
        RepositoryInspector.safe_resolve(sandbox_dir, "../outside.js")
    with pytest.raises(PermissionError):
        RepositoryInspector.safe_resolve(sandbox_dir, "/etc/passwd")
    with pytest.raises(PermissionError):
        RepositoryInspector.safe_resolve(sandbox_dir, ".git/config")


def test_bounded_repair_iterations_fix_bug_via_model_router_then_pass(tmp_path: Path):
    source_repo = tmp_path / "buggy_calc"
    source_repo.mkdir(parents=True, exist_ok=True)
    (source_repo / "calc.py").write_text(
        "def apply_discount(price: float, rate: float) -> float:\n    return price + (price * rate)\n",
        encoding="utf-8",
    )
    (source_repo / "test_calc.py").write_text(
        "from calc import apply_discount\n\ndef test_discount():\n    assert apply_discount(100.0, 0.2) == 80.0\n",
        encoding="utf-8",
    )
    repo = Repo.init(source_repo)
    repo.index.add(["calc.py", "test_calc.py"])
    repo.index.commit("initial buggy discount")

    ws_root = tmp_path / "workspaces"
    ws_root.mkdir(parents=True, exist_ok=True)

    # First LLM response still fails test; second repair iteration fixes it cleanly
    responses = [
        LlmResponse(
            content=json.dumps({
                "edits": [{"file_path": "calc.py", "action": "MODIFY", "content": "def apply_discount(price, rate):\n    return price * rate\n"}],
                "explanation": "Attempt 1",
                "remaining_risks": [],
            }),
            provider="mock",
            model="coder",
        ),
        LlmResponse(
            content=json.dumps({
                "edits": [{"file_path": "calc.py", "action": "MODIFY", "content": "def apply_discount(price, rate):\n    return round(price - (price * rate), 2)\n"}],
                "explanation": "Fixed discount formula after test feedback",
                "remaining_risks": [],
            }),
            provider="mock",
            model="coder",
        ),
    ]

    with (
        patch.object(settings, "workspace_root", ws_root),
        patch("app.agents.coding_agent.model_router.configured_providers", return_value=["mock"]),
        patch("app.agents.coding_agent.model_router.complete", new=AsyncMock(side_effect=responses)),
    ):
        resp = client.post(
            "/internal/v1/engineering/execute",
            headers=AUTH_HEADERS,
            json={
                "task_id": "bbbb1111-2222-3333-4444-555566667777",
                "organization_id": "org-f",
                "project_id": "proj-repair-f",
                "title": "Fix discount calculation",
                "description": "Discount should subtract percentage from price",
                "solution_proposal": {"affectedFiles": ["calc.py"]},
                "repository": {"clone_url": str(source_repo), "provider": "LOCAL", "branch": "master"},
                "max_iterations": 3,
                "allow_external_llm": True,
            },
        )

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "AWAITING_APPROVAL"
    assert data["iteration_count"] == 2
    assert data["test_result"]["passed"] is True
    assert data["resulting_commit_sha"] is not None


def test_failing_tests_and_secret_patch_report_failed_never_fake_success(tmp_path: Path):
    source_repo = tmp_path / "failing_app"
    source_repo.mkdir(parents=True, exist_ok=True)
    (source_repo / "app.py").write_text("VALUE = 1\n", encoding="utf-8")
    (source_repo / "test_app.py").write_text(
        "import app\n\ndef test_always_requires_42():\n    assert app.VALUE == 42\n",
        encoding="utf-8",
    )
    repo = Repo.init(source_repo)
    repo.index.add(["app.py", "test_app.py"])
    repo.index.commit("initial")

    ws_root = tmp_path / "workspaces"
    ws_root.mkdir(parents=True, exist_ok=True)

    # Inject a patch introducing a hardcoded secret + bad value -> verifier must reject & roll back!
    bad_llm = AsyncMock(
        return_value=LlmResponse(
            content=json.dumps({
                "edits": [{"file_path": "app.py", "action": "MODIFY", "content": 'API_SECRET = "ghp_1234567890abcdefghij123456"\nVALUE = 2\n'}],
                "explanation": "Oops added secret",
                "remaining_risks": [],
            }),
            provider="mock",
            model="coder",
        )
    )

    with (
        patch.object(settings, "workspace_root", ws_root),
        patch("app.agents.coding_agent.model_router.configured_providers", return_value=["mock"]),
        patch("app.agents.coding_agent.model_router.complete", new=bad_llm),
    ):
        resp = client.post(
            "/internal/v1/engineering/execute",
            headers=AUTH_HEADERS,
            json={
                "task_id": "cccc1111-2222-3333-4444-555566667777",
                "organization_id": "org-f",
                "project_id": "proj-fail-f",
                "title": "Fix VALUE",
                "description": "Should fail safely on secret detection",
                "solution_proposal": {"affectedFiles": ["app.py"]},
                "repository": {"clone_url": str(source_repo), "provider": "LOCAL", "branch": "master"},
                "max_iterations": 2,
                "allow_external_llm": True,
            },
        )

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "FAILED"
    assert data["resulting_commit_sha"] is None
    assert data["iteration_count"] == 2
    assert data["verification_report"]["passed"] is False
    assert any("Secret pattern" in iss for iss in data["verification_report"]["issues"])
