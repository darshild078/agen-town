"""One worktree and branch per task, kept outside the project folder."""

import hashlib
import os
from pathlib import Path

from village.tools.git import git


def branch_name(task_id: int) -> str:
    return f"village/task-{task_id}"


def worktree_path(repo: Path, task_id: int) -> Path:
    root = Path(os.environ.get("VILLAGE_WORKTREES") or Path.home() / ".village" / "worktrees")
    return root / hashlib.sha1(str(repo).encode()).hexdigest()[:8] / f"task-{task_id}"


def _exists(repo: Path, branch: str) -> bool:
    return git(repo, "rev-parse", "--verify", f"refs/heads/{branch}", check=False).returncode == 0


def ensure_worktree(repo: Path, task_id: int, base: str, has_runs: bool) -> Path:
    """The task's own checkout, cut from the base branch the first time and reused after that."""
    path, branch = worktree_path(repo, task_id), branch_name(task_id)
    # Task ids restart if the database is deleted: never hand a new task an old task's files.
    if not has_runs and (path.exists() or _exists(repo, branch)):
        raise ValueError(f"leftover workspace for task {task_id}: remove {path} and branch {branch}")
    if path.exists():
        return path
    git(repo, "worktree", "prune")
    start = [str(path), branch] if _exists(repo, branch) else ["-b", branch, str(path), base]
    git(repo, "worktree", "add", "-q", *start)
    return path


def ahead(repo: Path, source: str, target: str) -> bool:
    """Does `source` have commits that `target` lacks?"""
    return git(repo, "rev-list", "--count", f"{target}..{source}").stdout.strip() != "0"


def merge(workdir: Path, branch: str) -> str | None:
    """Merge `branch` into what is checked out in `workdir`. On conflict undo it and return the reason."""
    done = git(workdir, "merge", "--no-ff", "--no-edit", branch, check=False)
    if done.returncode == 0:
        return None
    git(workdir, "merge", "--abort", check=False)
    return (done.stdout + done.stderr)[-2000:]


def discard(repo: Path, task_id: int, keep_as: str | None = None) -> None:
    """Remove the task's checkout. Its branch is deleted once merged, or renamed so no work is lost."""
    path, branch = worktree_path(repo, task_id), branch_name(task_id)
    if path.exists():
        # No --force: if something uncommitted is in there, leave it for the owner.
        git(repo, "worktree", "remove", str(path), check=False)
    if keep_as:
        git(repo, "branch", "-m", branch, keep_as, check=False)
    else:
        git(repo, "branch", "-d", branch, check=False)
