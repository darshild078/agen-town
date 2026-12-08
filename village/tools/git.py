import os
import subprocess
from pathlib import Path


def git(repo: Path, *args: str, check: bool = True, env: dict | None = None) -> subprocess.CompletedProcess:
    """Git as the village: no hooks, no signing, its own name."""
    return subprocess.run(
        ["git", "-C", str(repo), "-c", f"core.hooksPath={os.devnull}", "-c", "commit.gpgsign=false",
         # quotepath off: a quoted, escaped file name would slip past the risk patterns.
         "-c", "core.quotepath=off", "-c", "user.name=Village", "-c", "user.email=village@localhost", *args],
        check=check, env=env, capture_output=True, encoding="utf-8", errors="replace",
    )  # fmt: skip


def is_dirty(workdir: Path) -> bool:
    return bool(git(workdir, "status", "--porcelain").stdout.strip())


def current_branch(repo: Path) -> str:
    branch = git(repo, "symbolic-ref", "--short", "HEAD", check=False)
    if branch.returncode or git(repo, "rev-parse", "--verify", "HEAD", check=False).returncode:
        raise ValueError(f"{repo} needs a branch with at least one commit")
    return branch.stdout.strip()


def commit_all(workdir: Path, message: str) -> str | None:
    """Commit everything in the agent's workspace. Returns the commit id, or None if nothing changed."""
    # Without its own .git, git would walk up and commit into whatever repo contains the folder.
    if not (Path(workdir) / ".git").exists():
        raise ValueError(f"not a git workspace: {workdir}")
    git(workdir, "add", "-A")
    if git(workdir, "diff", "--cached", "--quiet", check=False).returncode == 0:
        return None
    git(workdir, "commit", "-q", "-m", message)
    return git(workdir, "rev-parse", "HEAD").stdout.strip()
