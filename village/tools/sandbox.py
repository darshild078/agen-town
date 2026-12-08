"""Run agent-written tests in a throwaway container, never on the host.

Build the image once: docker build -t village-sandbox -f village/tools/sandbox.Dockerfile village/tools

A project with Python or npm dependencies gets its own image with them installed, built on first use.
A repository with a package.json is also type checked and built.
"""

import hashlib
import json
import re
import subprocess
import tempfile
import tomllib
import uuid
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

from village.tools.git import git, is_dirty
from village.tools.worktree import repos

IMAGE = "village-sandbox"
TIMEOUT_SECONDS = 300
REPORT_CHARS = 4000
BUILD_TIMEOUT_SECONDS = 900
WEB_SCRIPTS = ("typecheck", "type-check", "build")  # run in this order when package.json has them


def _project(workdir: Path) -> Path:
    """The owner's repository that this task worktree belongs to."""
    return Path(git(workdir, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()).parent


def _committed(project: Path, name: str) -> str:
    """A file as the owner committed it. Never the agent's copy: installing packages runs their code."""
    shown = git(project, "show", f"HEAD:{name}", check=False)
    return shown.stdout if shown.returncode == 0 else ""


def requirements(project: Path) -> str:
    text = _committed(project, "requirements.txt")
    if not text and (toml := _committed(project, "pyproject.toml")):
        text = "\n".join(tomllib.loads(toml).get("project", {}).get("dependencies", []))
    return text.strip()


def python_version(project: Path) -> str:
    """The version of the project's own virtual environment, if it has one."""
    config = project / ".venv" / "pyvenv.cfg"
    found = config.is_file() and re.search(r"^version(?:_info)?\s*=\s*(\d+\.\d+)", config.read_text(), re.M)
    return found.group(1) if found else "3.14"


def example_env(project: Path) -> list[str]:
    """Placeholder settings from .env.example, so the app can be imported. The real .env is never read."""
    pairs = []
    for line in _committed(project, ".env.example").splitlines():
        if found := re.match(r"\s*([A-Za-z_]\w*)\s*=(.*)", line):
            value = re.sub(r"\s+#.*$", "", found.group(2)).strip().strip("\"'")
            if value:
                pairs.append(f"{found.group(1)}={value}")
    return pairs


def _image(project: Path, dockerfile: str, files: dict[str, str]) -> str:
    """The cached image for exactly these files, building it the first time."""
    key = dockerfile + "".join(files.values())
    tag = f"{IMAGE}-deps:{hashlib.sha256(key.encode()).hexdigest()[:16]}"
    if subprocess.run(["docker", "image", "inspect", tag], capture_output=True).returncode == 0:
        return tag
    with tempfile.TemporaryDirectory(prefix="village-deps-") as tmp:
        for name, text in {**files, "Dockerfile": dockerfile}.items():
            (Path(tmp) / name).write_text(text, encoding="utf-8", newline="\n")
        built = subprocess.run(
            ["docker", "build", "-t", tag, tmp],
            capture_output=True, encoding="utf-8", errors="replace", timeout=BUILD_TIMEOUT_SECONDS,
        )  # fmt: skip
    if built.returncode:
        raise RuntimeError(f"could not install the dependencies of {project}:\n{built.stderr[-2000:]}")
    return tag


def image_for(project: Path) -> str:
    wanted = requirements(project)
    if not wanted:
        return IMAGE
    dockerfile = (
        f"FROM python:{python_version(project)}-slim\n"
        "COPY requirements.txt /deps.txt\n"
        "RUN pip install --no-cache-dir -r /deps.txt && (python -m pytest --version || pip install --no-cache-dir pytest)\n"
        "USER nobody\n"
    )
    return _image(project, dockerfile, {"requirements.txt": wanted + "\n"})


def web_scripts(project: Path) -> list[str]:
    """The checks the owner's committed package.json offers."""
    try:
        scripts = json.loads(_committed(project, "package.json") or "{}").get("scripts", {})
    except json.JSONDecodeError:
        return []
    return [name for name in WEB_SCRIPTS if name in scripts]


def node_version(project: Path) -> str:
    wanted = _committed(project, ".nvmrc").strip().lstrip("v").split(".")[0]
    found = re.search(r"^FROM\s+node:(\d+)", _committed(project, "Dockerfile"), re.M)
    return wanted if wanted.isdigit() else found.group(1) if found else "22"


def web_image(project: Path) -> str:
    files = {name: _committed(project, name) for name in ("package.json", "package-lock.json")}
    files = {name: text for name, text in files.items() if text}
    dockerfile = (
        f"FROM node:{node_version(project)}-slim\n"
        "RUN mkdir /app && chown node:node /app\n"
        "USER node\n"
        "WORKDIR /app\n"
        "COPY --chown=node:node package*.json ./\n"
        # No install scripts: they expect a Git checkout (hook installers) and are not needed to build.
        f"RUN npm {'ci' if 'package-lock.json' in files else 'install'} --ignore-scripts --no-audit --no-fund\n"
    )
    return _image(project, dockerfile, files)


def docker_args(workdir: Path, name: str, image: str = IMAGE, env: list[str] = ()) -> list[str]:
    return [
        "docker", "run", "--rm", "--name", name,
        "--network", "none",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--memory", "1g", "--cpus", "1", "--pids-limit", "256",
        "--read-only", "--tmpfs", "/tmp",
        # Read-only, so test code cannot rewrite .git and reach the host through the next commit.
        "--mount", f"type=bind,src={Path(workdir).resolve()},dst=/src,readonly",
        *(part for pair in env for part in ("--env", pair)),
        # Apps write beside their code (logs, uploads), so they run on a copy that dies with the container.
        # A module that cannot import must not stop every other test from running.
        image, "sh", "-c",
        "cp -r /src /tmp/work && cd /tmp/work && exec python -B -m pytest -q -p no:cacheprovider"
        " --continue-on-collection-errors",
    ]  # fmt: skip


def failures(output: str) -> set[str]:
    """The test ids pytest lists as FAILED or ERROR in its short summary."""
    return set(re.findall(r"^(?:FAILED|ERROR) (\S+)", output, re.M))


def _pytest(workdir: Path, timeout: int, image: str, env: list[str]) -> tuple[int | None, str]:
    """pytest's exit code and output, or None as the code when it timed out."""
    name = f"village-{uuid.uuid4().hex[:12]}"
    try:
        done = subprocess.run(
            docker_args(workdir, name, image, env), capture_output=True, encoding="utf-8", errors="replace", timeout=timeout
        )
    except subprocess.TimeoutExpired:
        # Killing the docker client leaves the container running.
        subprocess.run(["docker", "kill", name], capture_output=True)
        return None, f"tests timed out after {timeout}s"
    return done.returncode, done.stdout + done.stderr


@contextmanager
def _last_commit(workdir: Path):
    """A throwaway checkout of the workdir without its uncommitted changes, or None."""
    with tempfile.TemporaryDirectory(prefix="village-before-") as tmp:
        path = Path(tmp) / "before"
        if git(workdir, "worktree", "add", "-q", "--detach", str(path), "HEAD", check=False).returncode:
            yield None
            return
        try:
            yield path
        finally:
            git(workdir, "worktree", "remove", "--force", str(path), check=False)


def _before(workdir: Path, timeout: int, image: str, env: list[str]) -> tuple[int | None, str] | None:
    """The same tests on the last commit."""
    with _last_commit(workdir) as path:
        return _pytest(path, timeout, image, env) if path else None


def web_args(workdir: Path, name: str, image: str, script: str, env: list[str] = ()) -> list[str]:
    return [
        "docker", "run", "--rm", "--name", name,
        "--network", "none",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--memory", "2g", "--cpus", "2", "--pids-limit", "512",
        "--mount", f"type=bind,src={Path(workdir).resolve()},dst=/src,readonly",
        *(part for pair in env for part in ("--env", pair)),
        # Build tools write caches beside node_modules, so this one's own filesystem is writable; it is discarded.
        image, "sh", "-c", f"cp -r /src/. /app/ && cd /app && exec npm run {script}",
    ]  # fmt: skip


def _npm(workdir: Path, timeout: int, image: str, script: str, env: list[str]) -> tuple[int | None, str]:
    name = f"village-{uuid.uuid4().hex[:12]}"
    try:
        done = subprocess.run(
            web_args(workdir, name, image, script, env),
            capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
        )  # fmt: skip
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "kill", name], capture_output=True)
        return None, f"timed out after {timeout}s"
    return done.returncode, done.stdout + done.stderr


def type_errors(output: str) -> Counter:
    """TypeScript errors without their line numbers, which shift when code above them changes."""
    return Counter(re.findall(r"^(.+?)\(\d+,\d+\): error (TS\d+: .*)$", output, re.M))


def judge_web(script: str, after: tuple[int | None, str], before: tuple[int | None, str] | None) -> tuple[bool, str]:
    code, output = after
    tail = output[-1500:]
    if code == 0:
        return True, f"npm run {script}: passed"
    if code is None or before is None or before[0] in (0, None):
        return False, f"npm run {script} FAILED\n{tail}"
    now, old = type_errors(output), type_errors(before[1])
    new = now - old
    if new or (old and not now):  # new type errors, or a different kind of failure than before
        listed = "\n".join(f"{path}: {error}" for path, error in list(new)[:20])
        return False, f"npm run {script} FAILED with new errors\n{listed or tail}"
    return True, f"npm run {script}: already failing before this change, no new type errors"


def check_web(workdir: Path, project: Path, timeout: int) -> tuple[bool, str] | None:
    """Type check and build, or None when the project has neither."""
    scripts = web_scripts(project)
    if not scripts:
        return None
    image, env = web_image(project), example_env(project)
    passed, reports = True, []
    for script in scripts:
        after = _npm(workdir, timeout, image, script, env)
        before = None
        if after[0]:
            with _last_commit(workdir) as path:
                before = _npm(path, timeout, image, script, env) if path else None
        ok, report = judge_web(script, after, before)
        passed, reports = passed and ok, [*reports, report]
        if not ok:
            break  # the build would only repeat the same errors
    return passed, "\n".join(reports)


def judge(after: tuple[int | None, str], before: tuple[int | None, str] | None) -> tuple[bool, str]:
    """Pass when nothing fails that did not already fail before the change.

    A project's own tests often need packages the offline sandbox lacks; those failures are not the agent's.
    """
    code, output = after
    if code == 0:
        return True, output[-REPORT_CHARS:]
    now = failures(output)
    # 1 means some tests failed; anything else (timeout, crash, no tests at all) is a plain failure.
    if code != 1 or not now or before is None or before[0] not in (0, 1, 5):
        return False, output[-REPORT_CHARS:]
    new = now - failures(before[1])
    if new:
        return False, "New failures: " + ", ".join(sorted(new)) + "\n\n" + output[-REPORT_CHARS:]
    old = "\n".join(f"  {f}" for f in sorted(now))
    note = f"Passed. These failed before this change too, so they are not counted:\n{old}\n\n"
    return True, note + output[-REPORT_CHARS:]


def run_tests(workdir: Path, timeout: int = TIMEOUT_SECONDS) -> tuple[bool, str]:
    # A stopped Docker must not look like failing tests.
    if subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True).returncode:
        raise RuntimeError(f"Docker is not running or the {IMAGE} image is not built")
    inner = repos(workdir)
    if not inner or "" in inner:
        return _check(workdir, timeout)[1:]
    # Several repositories: test the changed ones, each on its own.
    changed = {name: repo for name, repo in inner.items() if is_dirty(repo)} or inner
    results = {name: _check(repo, timeout) for name, repo in changed.items()}
    return combine(results)


def _check(workdir: Path, timeout: int) -> tuple[int | None, bool, str]:
    project = _project(workdir)
    image, env = image_for(project), example_env(project)
    after = _pytest(workdir, timeout, image, env)
    before = _before(workdir, timeout, image, env) if after[0] == 1 else None
    code, (passed, report) = after[0], judge(after, before)
    web = check_web(workdir, project, timeout)
    if web is None:
        return code, passed, report
    if code == 5:  # no Python tests here: the type check and build decide
        return 0, *web
    return code, passed and web[0], f"{web[1]}\n\n{report}"


def combine(results: dict[str, tuple[int | None, bool, str]]) -> tuple[bool, str]:
    """A repository with no tests at all (exit code 5) is accepted only when another one was really tested."""
    tested = any(code != 5 for code, _, _ in results.values())
    passed = tested and all(ok or code == 5 for code, ok, _ in results.values())
    report = "\n\n".join(f"== {name} ==\n{text[-REPORT_CHARS // len(results):]}" for name, (_, _, text) in results.items())
    return passed, report
