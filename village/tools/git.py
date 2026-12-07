import os
import subprocess
from pathlib import Path


def is_dirty(workdir: Path) -> bool:
    done = subprocess.run(
        ["git", "-C", str(workdir), "status", "--porcelain"], check=True, capture_output=True, text=True
    )
    return bool(done.stdout.strip())


def commit_all(workdir: Path, message: str) -> str | None:
    """Commit everything in the agent's workspace. Returns the commit id, or None if nothing changed."""
    # Without its own .git, git would walk up and commit into whatever repo contains the folder.
    if not (Path(workdir) / ".git").exists():
        raise ValueError(f"not a git workspace: {workdir}")

    def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["git", "-C", str(workdir), "-c", f"core.hooksPath={os.devnull}", "-c", "commit.gpgsign=false",
             "-c", "user.name=Village", "-c", "user.email=village@localhost", *args],
            check=check, capture_output=True, text=True,
        )  # fmt: skip

    git("add", "-A")
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        return None
    git("commit", "-q", "-m", message)
    return git("rev-parse", "HEAD").stdout.strip()
