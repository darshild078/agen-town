"""Compare one agent against the whole team on small repeatable tasks.

uv run python -m village.benchmark [--only slugify --only ledger]

Each task runs in a throwaway repository and is judged by a hidden test the agents never see.
This uses your Claude plan: the full set is many runs.
"""

import argparse
import asyncio
import os
import shutil
import tempfile
import time
from pathlib import Path

from sqlalchemy.orm import Session

from village.agents.claude_code import ClaudeCodeRunner
from village.agents.config import latest_agent, seed_villagers
from village.agents.runner import Runner
from village.core.db import make_engine
from village.core.models import Base, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import transition
from village.core.usage import plan_usage
from village.orchestrator.chief import create_plan
from village.orchestrator.dispatcher import approve_plan, approve_task, plan_tasks, run_plan
from village.orchestrator.run_task import Verify, run_task
from village.tools.git import git
from village.tools.sandbox import run_tests

# name: (goal, hidden test). The goal names every file and function the test needs.
CASES = {
    "slugify": (
        "Create slug.py with slugify(text): lowercase, runs of non-alphanumerics become one '-', no '-' at the ends.",
        "from slug import slugify\ndef test():\n    assert slugify('  Hello,  World! ') == 'hello-world'\n"
        "    assert slugify('--') == ''\n",
    ),
    "roman": (
        "Create roman.py with to_roman(n) and from_roman(s) for 1 to 3999, raising ValueError for anything invalid.",
        "import pytest\nfrom roman import from_roman, to_roman\ndef test():\n"
        "    assert all(from_roman(to_roman(n)) == n for n in range(1, 4000))\n"
        "    for bad in ('IIII', 'IC', '', 'abc'):\n        with pytest.raises(ValueError):\n"
        "            from_roman(bad)\n",
    ),
    "intervals": (
        "Create intervals.py with merge(intervals): merge overlapping or touching (start, end) tuples, sorted.",
        "from intervals import merge\ndef test():\n"
        "    assert merge([(5, 7), (1, 3), (3, 4), (6, 6)]) == [(1, 4), (5, 7)]\n    assert merge([]) == []\n",
    ),
    "lru": (
        "Create lru.py with class LRU(capacity) having get(key) (None if missing) and put(key, value).",
        "from lru import LRU\ndef test():\n    c = LRU(2)\n    c.put('a', 1); c.put('b', 2)\n"
        "    assert c.get('a') == 1\n    c.put('c', 3)\n    assert c.get('b') is None and c.get('a') == 1\n",
    ),
    "shop": (
        "Create money.py with format_cents(cents) giving '$12.05', then cart.py with class Cart having "
        "add(name, cents, quantity=1), total_cents() and receipt(), one line per item then 'Total $x.xx'.",
        "from cart import Cart\nfrom money import format_cents\ndef test():\n"
        "    assert format_cents(1205) == '$12.05'\n    c = Cart(); c.add('tea', 250, 2); c.add('cup', 5)\n"
        "    assert c.total_cents() == 505\n    assert c.receipt().splitlines()[-1] == 'Total $5.05'\n",
    ),
}

# Harder cases: existing code to change across files, with the requirements in its RULES.md.
# Each folder has start/ (what the agents get), hidden.py (the judge) and solution/ (proves the judge is fair).
FOLDERS = Path(__file__).with_name("benchmark_cases")
for _name, _goal in {
    "inventory": "Add reservations to this inventory code, following every rule in RULES.md.",
    "ledger": "Make this bank code follow every rule in RULES.md, including the daily limit and statements.",
    "settings": "Make this settings loader follow every rule in RULES.md.",
}.items():
    CASES[_name] = (_goal, (FOLDERS / _name / "hidden.py").read_text(encoding="utf-8"))


def new_repo(folder: Path, start: Path) -> Path:
    folder.mkdir()
    git(folder, "init", "-q", "-b", "main")
    if start.is_dir():
        shutil.copytree(start, folder, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
        git(folder, "add", "-A")
    git(folder, "commit", "-q", "--allow-empty", "-m", "start")
    return folder


async def single(session: Session, goal: str, repo: Path, runner: Runner, verify: Verify) -> dict:
    """One agent, one run, no planner and no reviewer."""
    task = Task(title=goal[:80], brief=goal)
    session.add(task)
    transition(task, S.READY)
    result = await run_task(session, task, latest_agent(session, "Blacksmith"), runner, repo, verify)
    usage = result.usage or {}
    return {"runs": 1, "output_tokens": (usage.get("usage") or {}).get("output_tokens", 0),
            "cost_usd": usage.get("cost_usd") or 0}  # fmt: skip


async def team(session: Session, goal: str, repo: Path, runner: Runner, verify: Verify) -> dict:
    """Chief, villagers and reviewers, with every finished task accepted automatically."""
    plan = await create_plan(session, goal, repo, runner)
    approve_plan(session, plan)
    while True:
        await run_plan(session, plan, runner, verify)
        waiting = plan_tasks(session, plan, S.IN_REVIEW)
        if not waiting:
            return plan_usage(session, plan.id)
        for task in waiting:
            approve_task(session, task, verify)


async def compare(names: list[str], runner: Runner, verify: Verify = run_tests) -> list[dict]:
    rows = []
    folder = Path(tempfile.mkdtemp(prefix="village-bench-"))
    previous = os.environ.get("VILLAGE_WORKTREES")
    os.environ["VILLAGE_WORKTREES"] = str(folder / "worktrees")
    try:
        for name in names:
            goal, hidden = CASES[name]
            for mode in (single, team):
                engine = make_engine("sqlite://")
                Base.metadata.create_all(engine)
                repo = new_repo(folder / f"{name}-{mode.__name__}", FOLDERS / name / "start")
                started = time.monotonic()
                with Session(engine) as session:
                    seed_villagers(session)
                    session.commit()
                    try:
                        used = await mode(session, goal, repo, runner, verify)
                        (repo / "test_hidden.py").write_text(hidden)
                        passed, _ = verify(repo)
                    except Exception as error:  # one broken case must not lose the others
                        print(f"{name} {mode.__name__}: {error!r}")
                        used = {"runs": session.query(Run).count(), "output_tokens": 0, "cost_usd": 0}
                        passed = False
                rows.append({"case": name, "mode": mode.__name__, "passed": passed,
                             "seconds": round(time.monotonic() - started), **used})  # fmt: skip
    finally:
        if previous is None:
            del os.environ["VILLAGE_WORKTREES"]
        else:
            os.environ["VILLAGE_WORKTREES"] = previous
        shutil.rmtree(folder, ignore_errors=True)
    return rows


def table(rows: list[dict]) -> str:
    head = "| Case | Mode | Passed | Seconds | Claude runs | Output tokens | USD at API prices |"
    lines = [head, "|---|---|---|---|---|---|---|"]
    lines += [
        f"| {r['case']} | {r['mode']} | {'yes' if r['passed'] else 'no'} | {r['seconds']} | {r['runs']} "
        f"| {r['output_tokens']} | {r['cost_usd']:.3f} |"
        for r in rows
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=CASES, action="append")
    args = parser.parse_args()
    print(table(asyncio.run(compare(args.only or list(CASES), ClaudeCodeRunner()))))
