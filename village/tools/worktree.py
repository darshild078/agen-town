"""One worktree and branch per task, kept outside the project folder.

The village commits only on its own task branches. Approved work reaches the owner's folder as ordinary
uncommitted changes: their branch, index and history are never touched.

A project is one repository, or a plain folder with repositories directly inside it (backend, frontend).
"""

import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

from village.tools.git import commit_all, current_branch, git, is_dirty


# Project rules kept beside the repositories. Workers get a copy to read; it is never committed.
RULES = ("CLAUDE.md", "AGENTS.md", ".claude/rules")


def branch_name(task_id: int) -> str:
    return f"village/task-{task_id}"


def worktree_path(repo: Path, task_id: int) -> Path:
    root = Path(os.environ.get("VILLAGE_WORKTREES") or Path.home() / ".village" / "worktrees")
    return root / hashlib.sha1(str(repo).encode()).hexdigest()[:8] / f"task-{task_id}"


def repos(folder: Path) -> dict[str, Path]:
    """The project's repositories by name. A folder that is itself a repository has the one name ""."""
    folder = Path(folder)
    if (folder / ".git").exists():
        return {"": folder}
    return {c.name: c for c in sorted(folder.iterdir()) if c.is_dir() and (c / ".git").exists()}


def current_bases(folder: Path) -> str:
    """The branch each repository is on, as saved on a plan: "main", or JSON for several repositories."""
    found = repos(folder)
    if not found:
        raise ValueError(f"{folder} is not a Git repository and has none inside it")
    branches = {name: current_branch(repo) for name, repo in found.items()}
    return branches[""] if "" in branches else json.dumps(branches)


def bases(saved: str) -> dict[str, str]:
    return json.loads(saved) if saved.startswith("{") else {"": saved}


def folder_problem(folder: Path) -> str | None:
    """Why the village cannot work on this folder yet, or None."""
    if not folder.is_dir():
        return "There is no such folder."
    root = git(folder, "rev-parse", "--show-toplevel", check=False)
    if root.returncode == 0 and Path(root.stdout.strip()).resolve() != folder:
        return f"This folder is inside the Git repository {Path(root.stdout.strip()).resolve()}. Choose that folder instead."
    if worktree_path(folder, 0).parents[1] in folder.parents:
        return "This is one of the village's own task workspaces."
    found = repos(folder)
    if not found:
        return "This folder is not a Git repository yet."
    for name, repo in found.items():
        which = f"{name}: t" if name else "T"
        try:
            current_branch(repo)
        except ValueError:
            return f"{which}he repository needs a branch with at least one commit."
        if git(repo, "ls-files", "--unmerged").stdout:
            return f"{which}here is an unfinished merge. Resolve it first."
    return None


def _exists(repo: Path, ref: str) -> bool:
    return git(repo, "rev-parse", "--verify", "--quiet", ref, check=False).returncode == 0


def fork_ref(task_id: int) -> str:
    """Where the task started: the owner's files at that moment."""
    return f"refs/village/fork-{task_id}"


def applied_ref(task_id: int) -> str:
    """The task's last commit, kept after approval so its work can be looked up (hidden from `git branch`)."""
    return f"refs/village/applied-{task_id}"


def start_of(repo: Path, task_id: int, base: str) -> str:
    return fork_ref(task_id) if _exists(repo, fork_ref(task_id)) else base


def snapshot(repo: Path) -> str:
    """A commit of the folder as it is now, uncommitted work included, without touching branch or index."""
    with tempfile.TemporaryDirectory(prefix="village-index-") as tmp:
        index = Path(tmp) / "index"
        real = repo / git(repo, "rev-parse", "--git-path", "index").stdout.strip()
        if real.is_file():
            shutil.copyfile(real, index)
        env = {**os.environ, "GIT_INDEX_FILE": str(index)}
        git(repo, "add", "-A", env=env)
        tree = git(repo, "write-tree", env=env).stdout.strip()
    if tree == tree_of(repo, "HEAD"):
        return git(repo, "rev-parse", "HEAD").stdout.strip()
    return git(repo, "commit-tree", tree, "-p", "HEAD", "-m", "Village: your folder when the task started").stdout.strip()


def tree_of(repo: Path, commit: str) -> str:
    return git(repo, "rev-parse", f"{commit}^{{tree}}").stdout.strip()


def ensure_worktree(folder: Path, task_id: int, base: str, has_runs: bool) -> Path:
    """The task's own checkout, cut from the base branch the first time and reused after that.

    With several repositories it is a folder holding one worktree of each, named like the originals.
    """
    root, branch = worktree_path(folder, task_id), branch_name(task_id)
    wanted = bases(base)
    # Task ids restart if the database is deleted: never hand a new task an old task's files.
    if not has_runs and (root.exists() or any(_exists(folder / name, f"refs/heads/{branch}") for name in wanted)):
        raise ValueError(f"leftover workspace for task {task_id}: remove {root} and branch {branch}")
    for name, base_branch in wanted.items():
        repo, path = folder / name, root / name
        if path.exists():
            continue
        git(repo, "worktree", "prune")
        if _exists(repo, f"refs/heads/{branch}"):
            git(repo, "worktree", "add", "-q", str(path), branch)
            continue
        here = git(repo, "symbolic-ref", "--short", "HEAD", check=False).stdout.strip()
        # Only the planned branch's folder is worth copying; if the owner switched away, use the branch itself.
        point = snapshot(repo) if here == base_branch else git(repo, "rev-parse", base_branch).stdout.strip()
        git(repo, "update-ref", fork_ref(task_id), point)
        git(repo, "worktree", "add", "-q", "-b", branch, str(path), point)
    if "" not in wanted:
        for rule in RULES:
            source, copy = folder / rule, root / rule
            if source.is_file():
                shutil.copyfile(source, copy)
            elif source.is_dir():
                shutil.copytree(source, copy, dirs_exist_ok=True)
    return root


def commit_work(workdir: Path, message: str) -> dict[str, str]:
    """Commit what changed, per repository. Returns {repository name: commit id}."""
    inner = repos(workdir)
    if not inner:
        commit_all(workdir, message)  # raises: not a git workspace
    if "" not in inner:
        # Anything beside the repositories belongs to none of them and would be lost.
        ours = {rule.split("/")[0] for rule in RULES}
        stray = sorted(e.name for e in Path(workdir).iterdir() if e.name not in inner and e.name not in ours)
        if stray:
            raise ValueError(f"files were written outside the repositories: {', '.join(stray)}")
    made = {name: commit_all(repo, message) for name, repo in inner.items()}
    return {name: commit for name, commit in made.items() if commit}


def ignored_files(workdir: Path) -> list[str]:
    """Files written in the task's workspace that .gitignore keeps out of the commit."""
    found = []
    for name, repo in repos(workdir).items():
        listed = git(repo, "ls-files", "--others", "--ignored", "--exclude-standard").stdout.splitlines()
        found += [f"{name}/{path}" if name else path for path in listed if "__pycache__" not in path]
    return found


def ahead(repo: Path, source: str, target: str) -> bool:
    """Does `source` have commits that `target` lacks?"""
    return git(repo, "rev-list", "--count", f"{target}..{source}").stdout.strip() != "0"


def combine_trees(repo: Path, fork: str, now: str, branch: str) -> tuple[str | None, str | None]:
    """The owner's current files plus the task's changes, as a tree, or why they cannot be combined."""
    done = git(repo, "merge-tree", "--write-tree", f"--merge-base={fork}", now, branch, check=False)
    if done.returncode:
        return None, "Your files and the task changed the same lines:\n" + (done.stdout + done.stderr)[-2000:]
    return done.stdout.split()[0], None


def bring(repo: Path, now: str, tree: str) -> None:
    """Write the difference into the owner's working files only: nothing is staged or committed."""
    fields = git(repo, "diff", "--name-status", "--no-renames", "-z", now, tree).stdout.split("\0")
    changed = list(zip(fields[::2], fields[1::2]))
    for status, path in changed:
        if status == "D":
            (repo / path).unlink(missing_ok=True)
    wanted = [path for status, path in changed if status != "D"]
    for i in range(0, len(wanted), 100):  # keeps the command line short enough for Windows
        git(repo, "--literal-pathspecs", "restore", f"--source={tree}", "--worktree", "--", *wanted[i : i + 100])


def copy_ignored(folder: Path, task_id: int) -> list[str]:
    """Copy the task's .gitignore'd files too. Returns the ones left alone because the owner has their own."""
    root, kept = worktree_path(folder, task_id), []
    for path in ignored_files(root) if root.is_dir() else []:
        source, target = root / path, folder / path
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        elif target.read_bytes() != source.read_bytes():
            kept.append(path)
    return kept


def discard(folder: Path, task_id: int, base: str, keep_as: str | None = None) -> None:
    """Remove the task's checkout. An approved task's branch goes; other work is renamed so none is lost."""
    root, branch = worktree_path(folder, task_id), branch_name(task_id)
    for name in bases(base):
        repo, path = folder / name, root / name
        if path.exists():
            # No --force: if something uncommitted is in there, leave it for the owner.
            git(repo, "worktree", "remove", str(path), check=False)
        if keep_as:
            git(repo, "branch", "-m", branch, keep_as, check=False)
        elif _exists(repo, f"refs/heads/{branch}"):
            git(repo, "update-ref", applied_ref(task_id), f"refs/heads/{branch}")
            git(repo, "branch", "-D", branch, check=False)
    if "" not in bases(base) and root.is_dir():
        for rule in RULES:  # our own copies
            top = root / rule.split("/")[0]
            shutil.rmtree(top, ignore_errors=True) if top.is_dir() else top.unlink(missing_ok=True)
    if root.is_dir() and not any(root.iterdir()):
        root.rmdir()
