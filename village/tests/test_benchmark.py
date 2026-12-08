import asyncio
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from village.agents.runner import Outcome, RunResult
from village.benchmark import FOLDERS, compare, table
from village.orchestrator.chief import PLAN_SCHEMA
from village.orchestrator.review import REVIEW_SCHEMA

USAGE = {"usage": {"output_tokens": 10}, "cost_usd": 0.01, "turns": 1}


class Fake:
    async def run(self, prompt, config, workdir, resume=None, schema=None):
        if schema is PLAN_SCHEMA:
            data = {"tasks": [{"key": "a", "title": "t", "brief": "b", "agent": "Blacksmith", "depends_on": []}]}
        elif schema is REVIEW_SCHEMA:
            data = {"verdict": "pass", "findings": ""}
        else:
            (Path(workdir) / "slug.py").write_text("x = 1")
            data = {"status": "done", "summary": "s"}
        yield RunResult(Outcome.COMPLETED, usage=USAGE, data=data)


def test_both_modes_are_measured():
    rows = asyncio.run(compare(["slugify"], Fake(), verify=lambda d: ((Path(d) / "slug.py").exists(), "")))
    assert [(r["mode"], r["passed"], r["runs"]) for r in rows] == [("single", True, 1), ("team", True, 3)]
    assert rows[1]["output_tokens"] == 30 and rows[1]["cost_usd"] == 0.03
    assert "| slugify | team | yes |" in table(rows)


def pytest_passes(folder: Path) -> bool:
    args = [sys.executable, "-B", "-m", "pytest", "-q", "-p", "no:cacheprovider", "--rootdir", ".", "-c", "pytest.ini"]
    return subprocess.run(args, cwd=folder, capture_output=True).returncode == 0


@pytest.mark.parametrize("name", sorted(p.name for p in FOLDERS.iterdir() if p.is_dir()))
def test_hidden_test_is_fair(name, tmp_path):
    """The starting code passes its own tests but not the hidden one; a correct solution passes both."""
    work = tmp_path / name
    shutil.copytree(FOLDERS / name / "start", work)
    (work / "pytest.ini").write_text("[pytest]\n")
    assert pytest_passes(work)
    shutil.copy(FOLDERS / name / "hidden.py", work / "test_hidden.py")
    assert not pytest_passes(work)
    shutil.copytree(FOLDERS / name / "solution", work, dirs_exist_ok=True)
    assert pytest_passes(work)


def test_agents_get_the_starting_files_only():
    seen = []

    def verify(folder):
        seen.append(sorted(p.name for p in Path(folder).iterdir() if p.is_file() and p.name != ".git"))
        return True, ""

    asyncio.run(compare(["settings"], Fake(), verify=verify))
    assert {"RULES.md", "app.py", "config.py"} <= set(seen[0])
    assert not any("hidden" in name or "solution" in name for name in seen[0])
