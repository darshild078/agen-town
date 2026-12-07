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
from village.orchestrator.run_task import run_task
from village.tools.git import commit_all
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
    assert events == ["TASK_ASSIGNED", "AGENT_REPLY", "TESTS_RUN", "CHANGES_COMMITTED", "RUN_FINISHED"]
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
    assert "--network none" in args and "dst=/work,readonly" in args
