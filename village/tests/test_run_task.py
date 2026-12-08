import asyncio
import subprocess

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.runner import AgentEvent, FakeRunner, Outcome, RunResult
from village.core.db import make_engine
from village.core.models import Agent, Base, Event, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import transition
from village.orchestrator.review import risk_flags
from village.orchestrator.run_task import run_task
from village.tools.git import commit_all, git
from village.tools.sandbox import docker_args

DONE = RunResult(Outcome.COMPLETED, session_id="s1", usage={"turns": 1})


@pytest.fixture
def world(tmp_path):
    engine = make_engine("sqlite://")
    Base.metadata.create_all(engine)
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    with Session(engine) as session:
        agent = Agent(name="Blacksmith", config={"profession": "p", "persona": "x"})
        task = Task(title="add a file")
        session.add_all([agent, task])
        transition(task, S.READY)
        session.commit()
        yield session, task, agent, tmp_path


def go(world, runner, passed=True):
    session, task, agent, workdir = world
    asyncio.run(run_task(session, task, agent, runner, workdir, verify=lambda _: (passed, "report")))
    return [e.type for e in session.scalars(select(Event).where(Event.run_id.is_not(None)).order_by(Event.id))]


def test_success_is_committed_and_sent_to_review(world):
    events = go(world, FakeRunner([AgentEvent("AGENT_REPLY", {"text": "ok"}), DONE], {"a.py": "x = 1\n"}))
    assert events == ["TASK_ASSIGNED", "AGENT_REPLY", "TESTS_STARTED", "TESTS_RUN", "CHANGES_COMMITTED", "RUN_FINISHED"]
    assert world[1].status == S.IN_REVIEW


@pytest.mark.parametrize("edits,passed", [({"a.py": "x"}, False), ({}, True)])
def test_failing_tests_or_no_changes_fail(world, edits, passed):
    events = go(world, FakeRunner([DONE], edits), passed)
    assert "CHANGES_COMMITTED" not in events
    assert world[1].status == S.FAILED


@pytest.mark.parametrize("text,status", [("findings", S.IN_REVIEW), (" ", S.FAILED)])
def test_read_only_agent_is_judged_on_its_answer(world, text, status):
    session, task, agent, _ = world
    agent.config = {**agent.config, "tools": ["Read"]}
    events = go(world, FakeRunner([RunResult(Outcome.COMPLETED, text=text)]), passed=False)
    assert "TESTS_RUN" not in events and "CHANGES_COMMITTED" not in events
    assert task.status == status


def test_bad_config_leaves_task_ready(world):
    session, task, agent, _ = world
    agent.config = {**agent.config, "tools": ["Bash"]}
    with pytest.raises(ValueError):
        go(world, FakeRunner([DONE]))
    assert task.status == S.READY


def test_rate_limited_then_resumed(world):
    session, task, *_ = world
    go(world, FakeRunner([RunResult(Outcome.RATE_LIMITED, session_id="s1")]))
    assert task.status == S.RATE_LIMITED
    transition(task, S.READY)

    seen = []

    class Spy(FakeRunner):
        def run(self, prompt, config, workdir, resume=None, schema=None):
            seen.append(resume)
            return super().run(prompt, config, workdir, resume, schema)

    go(world, Spy([DONE], {"a.py": "x"}))
    assert seen == ["s1"]
    assert len(session.scalars(select(Run)).all()) == 2


def test_runner_crash_never_leaves_task_running(world):
    class Broken(FakeRunner):
        async def run(self, *args):
            raise OSError("no claude")
            yield

    with pytest.raises(OSError):
        go(world, Broken([]))
    assert world[1].status == S.FAILED


def test_commit_refuses_folder_without_its_own_repo(tmp_path):
    with pytest.raises(ValueError):
        commit_all(tmp_path, "nope")


def test_sandbox_is_locked_down(tmp_path):
    args = " ".join(docker_args(tmp_path, "n"))
    assert "--network none" in args and "dst=/src,readonly" in args


def test_git_output_is_read_as_utf8(tmp_path):
    """Reviewers read diffs from here; the Windows code page would garble them."""
    git(tmp_path, "init", "-q")
    (tmp_path / "a.txt").write_text("héllo 密码 ✓", encoding="utf-8")
    commit_all(tmp_path, "add")
    assert git(tmp_path, "show", "HEAD:a.txt").stdout == "héllo 密码 ✓"


def test_non_english_file_names_still_raise_risk_flags(tmp_path):
    git(tmp_path, "init", "-q")
    (tmp_path / "données.sql").write_text("1")
    commit_all(tmp_path, "add")
    names = git(tmp_path, "show", "--name-status", "--format=", "HEAD").stdout.splitlines()
    assert risk_flags([tuple(line.split("\t", 1)) for line in names]) == ["database migration"]


def test_failures_that_were_already_there_do_not_count():
    from village.tools.sandbox import judge

    old = "ERROR scripts/test_rag.py\nFAILED t/test_a.py::test_x - assert 1\n"
    passed, report = judge((1, old + "FAILED t/test_new.py::test_y - boom\n"), (1, old))
    assert not passed and report.startswith("New failures: t/test_new.py::test_y\n")
    passed, report = judge((1, old), (1, old))
    assert passed and "scripts/test_rag.py" in report
    assert judge((1, old), (5, "no tests ran"))[0] is False  # nothing failed before: all of these are new
    assert judge((None, "timed out"), (1, old))[0] is False
    assert judge((1, "something odd"), (1, "something odd"))[0] is False  # nothing to compare: fail safe
    assert judge((1, old), None)[0] is False


def test_dependencies_and_settings_come_from_what_the_owner_committed(tmp_path):
    from village.tools.sandbox import example_env, python_version, requirements

    git(tmp_path, "init", "-q")
    (tmp_path / "requirements.txt").write_text("fastapi==1\n")
    (tmp_path / ".env.example").write_text("# c\nDATABASE_URL=\"postgresql://x\"  # note\nEMPTY=\n")
    commit_all(tmp_path, "add")
    (tmp_path / "requirements.txt").write_text("evil-package\n")  # not committed, so never installed
    (tmp_path / ".venv").mkdir()
    (tmp_path / ".venv" / "pyvenv.cfg").write_text("home = x\nversion = 3.11.9\n")
    assert requirements(tmp_path) == "fastapi==1"
    assert example_env(tmp_path) == ["DATABASE_URL=postgresql://x"]
    assert python_version(tmp_path) == "3.11"


def test_web_checks_come_from_the_committed_package_json(tmp_path):
    from village.tools.sandbox import node_version, web_args, web_scripts

    git(tmp_path, "init", "-q")
    (tmp_path / "package.json").write_text('{"scripts": {"build": "vite build", "typecheck": "tsc", "dev": "vite"}}')
    (tmp_path / "Dockerfile").write_text("FROM node:20-alpine AS builder\n")
    commit_all(tmp_path, "add")
    (tmp_path / "package.json").write_text("{}")  # an agent removing the scripts does not remove the checks
    assert web_scripts(tmp_path) == ["typecheck", "build"] and node_version(tmp_path) == "20"
    args = " ".join(web_args(tmp_path, "n", "img", "build"))
    assert "--network none" in args and "dst=/src,readonly" in args


def test_only_new_type_errors_fail_a_change():
    from village.tools.sandbox import judge_web

    old = "src/a.ts(3,1): error TS2322: bad\n"
    moved = "src/a.ts(9,1): error TS2322: bad\n"
    assert judge_web("build", (0, ""), None)[0]
    assert judge_web("typecheck", (2, moved), (2, old))[0]  # the same error on another line
    assert not judge_web("typecheck", (2, moved + "src/b.ts(1,1): error TS2304: new\n"), (2, old))[0]
    assert not judge_web("typecheck", (2, moved), (0, ""))[0]
    assert not judge_web("build", (1, "vite: cannot resolve"), (2, old))[0]  # broke it differently
    assert not judge_web("build", (None, "timed out"), (1, "x"))[0]
