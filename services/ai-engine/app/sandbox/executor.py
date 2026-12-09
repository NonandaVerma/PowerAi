import difflib
import json
import re
import shutil
import stat
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Optional
import httpx
from git import Repo
from app.analyzers.repo_ingestor import (
    _build_authenticated_url,
    ingest_repository,
    redact_secrets,
)
from app.core.config import settings
from app.models.contracts import (
    CodeChangeRecord,
    CreatePrRequest,
    CreatePrResponse,
    ExecuteTaskRequest,
    ExecuteTaskResponse,
    PublishBranchRequest,
    PublishBranchResponse,
    TestRunRequest,
    TestRunResult,
)

ALLOWED_SANDBOX_BINARIES = {"npm", "npm.cmd", "npx", "node", "pytest", "python", "python3", "git"}

IGNORED_GIT_ARTIFACTS = {
    "node_modules",
    ".pytest_cache",
    "__pycache__",
    ".next",
    "dist",
    "build",
    ".venv",
}


def _docker_available() -> bool:
    try:
        res = subprocess.run(
            ["docker", "image", "inspect", settings.sandbox_image],
            capture_output=True,
            timeout=3,
        )
        return res.returncode == 0
    except Exception:
        return False


def _validate_command_allowlist(command: list[str]) -> None:
    if not command or not isinstance(command, list):
        raise ValueError("Sandbox command must be a non-empty argument list.")
    binary_name = Path(command[0]).name.lower()
    base_name = binary_name[:-4] if binary_name.endswith(".exe") else binary_name
    if base_name not in ALLOWED_SANDBOX_BINARIES and binary_name not in ALLOWED_SANDBOX_BINARIES:
        raise PermissionError(
            f"Sandbox command binary '{command[0]}' is outside the security allowlist."
        )
    for token in command[1:]:
        if any(bad in str(token) for bad in ("&&", "||", ";", "`", "$(")):
            raise PermissionError("Shell metacharacters are forbidden in sandbox commands.")


def _normalize_container_command(command: list[str]) -> list[str]:
    binary = Path(command[0]).name.lower()
    if binary in {"npm", "npm.cmd"}:
        return ["npm", *command[1:]]
    if binary in {"python", "python.exe", "python3"}:
        return ["python3", *command[1:]]
    return command


def _normalize_host_command(command: list[str]) -> list[str]:
    binary = Path(command[0]).name.lower()
    if binary in {"npm", "npm.cmd"}:
        resolved = shutil.which("npm.cmd") or shutil.which("npm") or "npm"
        return [resolved, *command[1:]]
    if binary in {"npx", "npx.cmd"}:
        resolved = shutil.which("npx.cmd") or shutil.which("npx") or "npx"
        return [resolved, *command[1:]]
    if binary in {"python3", "python"}:
        return [sys.executable, *command[1:]]
    return command


def _run_in_sandbox(workdir: Path, command: list[str], timeout_sec: int = 90) -> tuple[int, str, str]:
    """
    Runs an allowlisted command inside an isolated Docker container (--network=none,
    non-root, --cap-drop=ALL, --security-opt=no-new-privileges, read-only rootfs,
    CPU/memory/PID quotas) when Docker + sandbox image are available; otherwise executes
    in a bounded subprocess strictly rooted inside `workdir`.
    """
    _validate_command_allowlist(command)
    resolved_workdir = workdir.resolve()
    workspace_root = settings.workspace_root.resolve()
    try:
        resolved_workdir.relative_to(workspace_root)
    except ValueError as exc:
        raise PermissionError(
            f"Refusing sandbox execution outside workspace root: {resolved_workdir}"
        ) from exc

    if _docker_available():
        container_cmd = _normalize_container_command(command)
        docker_cmd = [
            "docker",
            "run",
            "--rm",
            "--network=none",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--read-only",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=128m",
            "-e",
            "HOME=/tmp",
            "-e",
            "npm_config_cache=/tmp/.npm",
            "--cpus=1.0",
            "--memory=1g",
            "--pids-limit=128",
            "-v",
            f"{resolved_workdir}:/workspace",
            "-w",
            "/workspace",
            settings.sandbox_image,
            *container_cmd,
        ]
        try:
            proc = subprocess.run(docker_cmd, capture_output=True, text=True, timeout=timeout_sec)
            return proc.returncode, redact_secrets(proc.stdout + proc.stderr), "docker-isolated"
        except subprocess.TimeoutExpired:
            return 124, f"Docker sandbox execution timed out after {timeout_sec}s.", "docker-isolated"
        except Exception as exc:
            return 1, redact_secrets(str(exc)), "docker-isolated"

    host_cmd = _normalize_host_command(command)
    try:
        proc = subprocess.run(
            host_cmd,
            cwd=str(resolved_workdir),
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            shell=False,
        )
        return proc.returncode, redact_secrets(proc.stdout + proc.stderr), "local-workspace-subprocess"
    except subprocess.TimeoutExpired:
        return 124, f"Sandbox execution timed out after {timeout_sec}s.", "local-workspace-subprocess"


def _parse_test_counts(output: str, passed: bool) -> tuple[int, int, int, int]:
    total = passed_c = failed_c = skipped_c = 0

    # Pytest summary: e.g. "3 passed, 1 failed, 1 skipped in 0.25s"
    p_m = re.search(r"(\d+)\s+passed", output)
    f_m = re.search(r"(\d+)\s+failed", output)
    s_m = re.search(r"(\d+)\s+skipped", output)
    if p_m or f_m:
        passed_c = int(p_m.group(1)) if p_m else 0
        failed_c = int(f_m.group(1)) if f_m else 0
        skipped_c = int(s_m.group(1)) if s_m else 0
        total = passed_c + failed_c + skipped_c
        return total, passed_c, failed_c, skipped_c

    # Node --test TAP / spec output: "# tests 4", "# pass 3", "# fail 1"
    nt_m = re.search(r"(?:ℹ|#)\s*tests\s+(\d+)", output)
    np_m = re.search(r"(?:ℹ|#)\s*pass\s+(\d+)", output)
    nf_m = re.search(r"(?:ℹ|#)\s*fail\s+(\d+)", output)
    if nt_m:
        total = int(nt_m.group(1))
        passed_c = int(np_m.group(1)) if np_m else (total if passed else 0)
        failed_c = int(nf_m.group(1)) if nf_m else (0 if passed else max(1, total - passed_c))
        return total, passed_c, failed_c, 0

    # Vitest / Jest: "Tests  4 passed (4)" or "Tests  1 failed | 3 passed (4)"
    vf_m = re.search(r"Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed\s*\((\d+)\)", output)
    if vf_m:
        failed_c = int(vf_m.group(1) or 0)
        passed_c = int(vf_m.group(2) or 0)
        total = int(vf_m.group(3) or (passed_c + failed_c))
        return total, passed_c, failed_c, 0

    return (1, 1, 0, 0) if passed else (1, 0, 1, 0)


def run_tests_in_workdir(workdir: Path) -> TestRunResult:
    """Executes project tests strictly inside the supplied `workdir`."""
    t0 = time.perf_counter()
    resolved = workdir.resolve()
    if not resolved.exists():
        return TestRunResult(
            passed=False,
            output=f"Workspace directory does not exist: {resolved}",
            executed_workdir=str(resolved),
            failure_analysis={"reason": "MISSING_WORKSPACE"},
        )

    cmd: Optional[list[str]] = None
    pkg_json = resolved / "package.json"
    has_npm_test = False
    if pkg_json.exists():
        try:
            pkg_data = json.loads(pkg_json.read_text(encoding="utf-8", errors="ignore"))
            test_script = str((pkg_data.get("scripts") or {}).get("test") or "").strip()
            has_npm_test = bool(test_script and "no test specified" not in test_script.lower())
        except Exception:
            has_npm_test = False

    if has_npm_test:
        cmd = ["npm", "test", "--if-present"]
    elif (
        (resolved / "pytest.ini").exists()
        or (resolved / "requirements.txt").exists()
        or any(
            p.name.startswith("test_")
            and not any(ig in p.parts for ig in IGNORED_GIT_ARTIFACTS)
            for p in resolved.rglob("test_*.py")
        )
    ):
        cmd = ["python3", "-m", "pytest", "-q"]
    elif list(resolved.glob("**/*.test.js")) or list(resolved.glob("**/*.test.mjs")):
        test_files = [
            p.relative_to(resolved).as_posix()
            for p in list(resolved.glob("**/*.test.js")) + list(resolved.glob("**/*.test.mjs"))
            if "node_modules" not in p.parts
        ]
        if test_files:
            cmd = ["node", "--test", *test_files[:20]]

    if not cmd:
        return TestRunResult(
            passed=False,
            output="No supported test runner (package.json / pytest / node:test) detected in sandbox workspace.",
            executed_workdir=str(resolved),
            failure_analysis={"reason": "NO_TEST_RUNNER"},
        )

    code, output, mode = _run_in_sandbox(
        resolved, cmd, timeout_sec=settings.sandbox_timeout_seconds
    )
    duration_ms = int((time.perf_counter() - t0) * 1000)
    passed = code == 0
    total, passed_c, failed_c, skipped_c = _parse_test_counts(output, passed)
    return TestRunResult(
        passed=passed,
        total_tests=total,
        passed_tests=passed_c,
        failed_tests=failed_c,
        skipped_tests=skipped_c,
        output=output[:8000],
        duration_ms=duration_ms,
        executed_workdir=str(resolved),
        sandbox_mode=mode,
        failure_analysis=None if passed else {"exit_code": code, "excerpt": output[-1500:]},
    )


def run_project_tests(req: TestRunRequest) -> TestRunResult:
    """
    Executes repository tests. When `task_dir` or `sandbox_id` is supplied, runs strictly
    inside that isolated sandbox directory and NEVER against the base repo directory.
    """
    if req.task_dir:
        candidate = Path(req.task_dir).resolve()
        workspace_root = settings.workspace_root.resolve()
        try:
            candidate.relative_to(workspace_root)
        except ValueError as exc:
            raise PermissionError("task_dir must reside inside WORKSPACE_ROOT.") from exc
        base_repo = (workspace_root / req.project_id / "repo").resolve()
        if candidate == base_repo:
            raise PermissionError("Sandbox test execution must target task_dir, not base repo.")
        workdir = candidate
    elif req.sandbox_id:
        workdir = (settings.workspace_root / req.project_id / "sandboxes" / req.sandbox_id).resolve()
    else:
        workdir = (settings.workspace_root / req.project_id / "repo").resolve()
        if not workdir.exists() and req.clone_url:
            workdir, _ = ingest_repository(req.project_id, req.clone_url, branch=req.branch)

    return run_tests_in_workdir(workdir)


class GitWorkspaceManager:
    """Manages isolated sandbox cloning, branching, diff extraction, commits, and approval-gated pushes."""

    @staticmethod
    def _force_rmtree(path: Path) -> None:
        if not path.exists():
            return

        def _on_exc(func, p, _exc):
            Path(p).chmod(stat.S_IWRITE)
            func(p)

        shutil.rmtree(path, onexc=_on_exc)

    def prepare_sandbox(
        self,
        project_id: str,
        task_id: str,
        repo_info: dict,
        github_token: Optional[str] = None,
    ) -> tuple[Path, Path, str, str, Optional[str]]:
        sandbox_id = f"sbx_{uuid.uuid4().hex[:10]}"
        branch_name = f"powerai/task-{task_id[:8]}"

        base_repo_path, base_sha = ingest_repository(
            project_id,
            repo_info.get("clone_url", ""),
            provider=repo_info.get("provider", "GITHUB"),
            branch=repo_info.get("branch", "main"),
            github_token=github_token,
        )

        task_dir = (settings.workspace_root / project_id / "sandboxes" / sandbox_id).resolve()
        self._force_rmtree(task_dir)
        shutil.copytree(base_repo_path, task_dir)

        git_repo = self._ensure_git_repo(task_dir)
        try:
            # Ensure any pre-existing untracked/modified files in copied repo are captured in baseline snapshot
            if git_repo.untracked_files or git_repo.is_dirty(index=True, working_tree=True, untracked_files=False):
                git_repo.git.add(all=True)
                git_repo.index.commit("chore: baseline workspace snapshot")
            if not base_sha:
                try:
                    base_sha = git_repo.head.commit.hexsha
                except Exception:
                    base_sha = None

            if branch_name in [h.name for h in git_repo.heads]:
                git_repo.git.checkout(branch_name)
            else:
                git_repo.git.checkout("-b", branch_name)
        finally:
            git_repo.close()

        return base_repo_path, task_dir, sandbox_id, branch_name, base_sha

    @staticmethod
    def _ensure_git_repo(workdir: Path) -> Repo:
        if (workdir / ".git").exists():
            repo = Repo(workdir)
        else:
            repo = Repo.init(workdir)
        with repo.config_writer() as cfg:
            cfg.set_value("user", "name", "PowerAI Coding Agent")
            cfg.set_value("user", "email", "agent@powerai.local")
        if not repo.head.is_valid():
            repo.git.add(all=True)
            repo.index.commit("chore: baseline workspace snapshot")
        return repo

    @staticmethod
    def snapshot_hashes(workdir: Path) -> dict[str, str]:
        import hashlib

        hashes: dict[str, str] = {}
        for p in sorted(workdir.rglob("*")):
            if not p.is_file():
                continue
            if any(part in IGNORED_GIT_ARTIFACTS or part == ".git" for part in p.parts):
                continue
            rel = p.relative_to(workdir).as_posix()
            hashes[rel] = hashlib.sha256(p.read_bytes()).hexdigest()
        return hashes

    @staticmethod
    def compute_diff(workdir: Path) -> tuple[list[CodeChangeRecord], str, dict[str, int]]:
        repo = GitWorkspaceManager._ensure_git_repo(workdir)
        try:
            records: list[CodeChangeRecord] = []
            full_diff_parts: list[str] = []
            created = modified = deleted = total_add = total_del = 0

            # Track existing files + new untracked files outside ignored dirs
            untracked = [
                f
                for f in repo.untracked_files
                if not any(part in IGNORED_GIT_ARTIFACTS for part in Path(f).parts)
            ]
            changed_tracked = [item.a_path for item in repo.index.diff(None)]

            for rel in sorted(set(changed_tracked)):
                raw_diff = repo.git.diff("--", rel)
                adds = sum(
                    1 for ln in raw_diff.splitlines() if ln.startswith("+") and not ln.startswith("+++")
                )
                dels = sum(
                    1 for ln in raw_diff.splitlines() if ln.startswith("-") and not ln.startswith("---")
                )
                is_deleted = not (workdir / rel).exists()
                ctype = "DELETE" if is_deleted else "MODIFY"
                if is_deleted:
                    deleted += 1
                else:
                    modified += 1
                total_add += adds
                total_del += dels
                records.append(
                    CodeChangeRecord(
                        file_path=rel,
                        change_type=ctype,
                        diff_patch=raw_diff,
                        additions=adds,
                        deletions=dels,
                    )
                )
                full_diff_parts.append(raw_diff)

            for rel in sorted(set(untracked)):
                fpath = workdir / rel
                content = fpath.read_text(encoding="utf-8", errors="ignore")
                lines = content.splitlines(keepends=True)
                diff_text = "".join(
                    difflib.unified_diff(
                        [],
                        lines,
                        fromfile="/dev/null",
                        tofile=f"b/{rel}",
                    )
                )
                adds = len(lines)
                created += 1
                total_add += adds
                records.append(
                    CodeChangeRecord(
                        file_path=rel,
                        change_type="CREATE",
                        diff_patch=diff_text,
                        additions=adds,
                        deletions=0,
                    )
                )
                full_diff_parts.append(diff_text)

            summary = {
                "total_files": len(records),
                "created": created,
                "modified": modified,
                "deleted": deleted,
                "additions": total_add,
                "deletions": total_del,
            }
            return records, "\n".join(full_diff_parts), summary
        finally:
            repo.close()

    @staticmethod
    def rollback_uncommitted(workdir: Path) -> None:
        if not (workdir / ".git").exists():
            return
        repo = Repo(workdir)
        try:
            repo.git.checkout("--", ".")
            repo.git.clean("-fd")
        finally:
            repo.close()

    @staticmethod
    def commit_validated_changes(workdir: Path, message: str) -> str:
        repo = GitWorkspaceManager._ensure_git_repo(workdir)
        try:
            repo.git.add(all=True)
            if repo.is_dirty(index=True, working_tree=True, untracked_files=True):
                repo.index.commit(message)
            return repo.head.commit.hexsha
        finally:
            repo.close()


git_workspace_manager = GitWorkspaceManager()


def push_approved_branch(req: PublishBranchRequest) -> PublishBranchResponse:
    task_dir = (settings.workspace_root / req.project_id / "sandboxes" / req.sandbox_id).resolve()
    if not task_dir.exists():
        raise FileNotFoundError(f"Sandbox workspace not found: {req.sandbox_id}")

    repo = Repo(task_dir)
    commit_sha = repo.head.commit.hexsha if repo.head.is_valid() else None
    auth_url = _build_authenticated_url(req.clone_url, req.github_token)
    try:
        repo.git.push(auth_url, f"HEAD:refs/heads/{req.branch_name}")
        return PublishBranchResponse(
            pushed=True,
            branch_name=req.branch_name,
            commit_sha=commit_sha,
            message=f"Pushed validated branch '{req.branch_name}' to remote origin.",
        )
    except Exception as exc:
        raise RuntimeError(f"Git push failed: {redact_secrets(str(exc))}") from exc


async def execute_engineering_task(req: ExecuteTaskRequest) -> ExecuteTaskResponse:
    from app.agents.coding_agent import coding_execution_manager

    return await coding_execution_manager.execute(req)


async def create_github_pull_request(req: CreatePrRequest) -> CreatePrResponse:
    if req.sandbox_id:
        sandbox_dir = (settings.workspace_root / req.project_id / "sandboxes" / req.sandbox_id).resolve()
        if sandbox_dir.exists():
            push_approved_branch(
                PublishBranchRequest(
                    task_id=req.task_id,
                    project_id=req.project_id,
                    sandbox_id=req.sandbox_id,
                    branch_name=req.head_branch,
                    base_branch=req.base_branch,
                    clone_url=req.clone_url,
                    github_token=req.github_token,
                )
            )

    url = f"https://api.github.com/repos/{req.repository_full_name}/pulls"
    headers = {
        "Authorization": f"Bearer {req.github_token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "PowerAI-Platform",
    }
    payload = {
        "title": req.title,
        "body": req.body or f"Automated engineering task `{req.task_id}` created via PowerAI.",
        "head": req.head_branch,
        "base": req.base_branch,
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(url, headers=headers, json=payload)
        resp.raise_for_status()
        data = resp.json()
        return CreatePrResponse(
            pr_number=data["number"],
            title=data["title"],
            body=data.get("body") or "",
            head_branch=req.head_branch,
            base_branch=req.base_branch,
            pr_url=data["html_url"],
        )
