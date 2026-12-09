import gc
import os
import re
import shutil
import stat
import time
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse, urlunparse
from git import Repo
from app.core.config import settings

IGNORED_DIRS = {
    ".git",
    "node_modules",
    ".next",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    "venv",
    ".pytest_cache",
    "coverage",
}

SECRET_PATTERNS = [
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"sk-[A-Za-z0-9\-_]{20,}"),
    re.compile(r"AIza[0-9A-Za-z\-_]{30,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
]


def redact_secrets(text: str) -> str:
    output = text
    for pattern in SECRET_PATTERNS:
        output = pattern.sub("[REDACTED_SECRET]", output)
    return output


def _build_authenticated_url(clone_url: str, github_token: Optional[str]) -> str:
    if not github_token or not clone_url.startswith("https://"):
        return clone_url
    parsed = urlparse(clone_url)
    netloc = f"x-access-token:{github_token}@{parsed.netloc}"
    return urlunparse(parsed._replace(netloc=netloc))


def _force_rmtree(path: Path) -> None:
    if not path.exists():
        return
    gc.collect()

    def _on_exc(func, p, _exc):
        os.chmod(p, stat.S_IWRITE)
        try:
            func(p)
        except PermissionError:
            time.sleep(0.1)
            gc.collect()
            func(p)

    shutil.rmtree(path, onexc=_on_exc)


def ingest_repository(
    project_id: str,
    clone_url: str,
    provider: str = "GITHUB",
    branch: str = "main",
    github_token: Optional[str] = None,
) -> tuple[Path, Optional[str]]:
    """
    Clones or copies a repository into an isolated project workspace and returns
    (workspace_path, commit_sha).
    """
    target_dir = settings.workspace_root / project_id / "repo"
    target_dir.parent.mkdir(parents=True, exist_ok=True)

    # Support local filesystem repositories directly for testing or local projects
    local_candidate = Path(clone_url)
    if provider == "LOCAL" or local_candidate.exists():
        src = local_candidate.resolve()
        if not src.exists():
            raise FileNotFoundError(f"Local repository path not found: {clone_url}")
        _force_rmtree(target_dir)
        shutil.copytree(
            src,
            target_dir,
            ignore=shutil.ignore_patterns("node_modules", ".next", "__pycache__", ".venv", "dist"),
        )
        commit_sha = None
        if (target_dir / ".git").exists():
            repo = None
            try:
                repo = Repo(target_dir)
                commit_sha = repo.head.commit.hexsha
            except Exception:
                commit_sha = None
            finally:
                if repo is not None:
                    repo.close()
        return target_dir, commit_sha

    _force_rmtree(target_dir)

    auth_url = _build_authenticated_url(clone_url, github_token)
    repo = None
    try:
        try:
            repo = Repo.clone_from(auth_url, target_dir, branch=branch, depth=1)
        except Exception:
            # Retry default remote HEAD if specified branch differs
            repo = Repo.clone_from(auth_url, target_dir, depth=1)

        # Strip embedded credentials from git remote config immediately after clone
        try:
            repo.remotes.origin.set_url(clone_url)
        except Exception:
            pass

        commit_sha = repo.head.commit.hexsha if repo.head.is_valid() else None
        return target_dir, commit_sha
    finally:
        if repo is not None:
            repo.close()


def list_source_files(repo_path: Path, max_files: int = 1500) -> list[Path]:
    files: list[Path] = []
    for root, dirs, filenames in os.walk(repo_path):
        dirs[:] = [d for d in dirs if d not in IGNORED_DIRS]
        for fname in filenames:
            fpath = Path(root) / fname
            if fpath.is_file():
                files.append(fpath)
                if len(files) >= max_files:
                    return files
    return files
