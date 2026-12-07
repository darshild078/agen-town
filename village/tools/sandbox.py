"""Run agent-written tests in a throwaway container, never on the host.

Build the image once: docker build -t village-sandbox -f village/tools/sandbox.Dockerfile village/tools
"""

import subprocess
import uuid
from pathlib import Path

IMAGE = "village-sandbox"
TIMEOUT_SECONDS = 300


def docker_args(workdir: Path, name: str) -> list[str]:
    return [
        "docker", "run", "--rm", "--name", name,
        "--network", "none",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--memory", "512m", "--cpus", "1", "--pids-limit", "256",
        "--read-only", "--tmpfs", "/tmp",
        # Read-only, so test code cannot rewrite .git and reach the host through the next commit.
        "--mount", f"type=bind,src={Path(workdir).resolve()},dst=/work,readonly",
        "--workdir", "/work",
        IMAGE, "python", "-B", "-m", "pytest", "-q", "-p", "no:cacheprovider",
    ]  # fmt: skip


def run_tests(workdir: Path, timeout: int = TIMEOUT_SECONDS) -> tuple[bool, str]:
    # A stopped Docker must not look like failing tests.
    if subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True).returncode:
        raise RuntimeError(f"Docker is not running or the {IMAGE} image is not built")
    name = f"village-{uuid.uuid4().hex[:12]}"
    try:
        done = subprocess.run(
            docker_args(workdir, name), capture_output=True, text=True, errors="replace", timeout=timeout
        )
    except subprocess.TimeoutExpired:
        # Killing the docker client leaves the container running.
        subprocess.run(["docker", "kill", name], capture_output=True)
        return False, f"tests timed out after {timeout}s"
    return done.returncode == 0, (done.stdout + done.stderr)[-4000:]
