import asyncio
import subprocess
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.config import seed_villagers
from village.agents.runner import Outcome, RunResult
from village.core.db import make_engine
from village.core.models import Base, Event, Message, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import IllegalTransition, transition
from village.orchestrator.chief import create_plan, validate_plan
from village.orchestrator.dispatcher import approve_plan, approve_task, plan_tasks, recover, run_plan
from village.orchestrator.messages import MAX_QUESTIONS


def item(key, agent="Blacksmith", depends_on=()):
    return {"key": key, "title": f"title {key}", "brief": "do it", "agent": agent, "depends_on": list(depends_on)}


def proposal(*tasks):
    return RunResult(Outcome.COMPLETED, data={"tasks": list(tasks)})


DONE = RunResult(Outcome.COMPLETED, session_id="s1", data={"status": "done", "summary": "built it"})
ASK = RunResult(
    Outcome.COMPLETED,
    session_id="s1",
    data={"status": "needs_reply", "summary": "", "to": "Librarian", "question": "which format?"},
)


class Script:
    """A fake runner that plays one step per call: (result, files to write)."""

    def __init__(self, *steps):
        self.steps = [s if isinstance(s, tuple) else (s, {}) for s in steps]
        self.calls = []

    async def run(self, prompt, config, workdir, resume=None, schema=None):
        self.calls.append({"prompt": prompt, "tools": config.tools, "resume": resume, "schema": schema})
        result, edits = self.steps.pop(0)
        for name, text in edits.items():
            (Path(workdir) / name).write_text(text)
        yield result


def passing(_):
    return True, "ok"


def failing(_):
    return False, "assert 1 == 2"


@pytest.fixture
def session():
    engine = make_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        seed_villagers(s)
        s.commit()
        yield s


@pytest.fixture
def repo(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    return tmp_path


def make(session, repo, *tasks, approve=True):
    plan = asyncio.run(create_plan(session, "goal", repo, Script(proposal(*tasks))))
    if approve:
        approve_plan(session, plan)
    return plan, plan_tasks(session, plan)


def go(session, plan, runner, verify=passing):
    return asyncio.run(run_plan(session, plan, runner, verify))


@pytest.mark.parametrize(
    "tasks",
    [
        [],
        [item("a", depends_on=["a"])],
        [item("a", depends_on=["b"]), item("b", depends_on=["a"])],
        [item("a"), item("a")],
        [item("a", depends_on=["zz"])],
        [item("a", agent="Chief")],
        [{**item("a"), "brief": " "}],
        [item(str(i)) for i in range(9)],
    ],
)
def test_invalid_plans_are_rejected(tasks):
    with pytest.raises(ValueError):
        validate_plan({"tasks": tasks}, {"Blacksmith"})


def test_chief_gets_one_retry_and_cannot_write(session, repo):
    chief = Script(proposal(item("a", agent="Wizard")), proposal(item("a"), item("b", depends_on=["a"])))
    plan = asyncio.run(create_plan(session, "goal", repo, chief))
    first, second = plan_tasks(session, plan)
    assert second.dependencies == [first]
    assert "unknown agent" in chief.calls[1]["prompt"]
    assert "Write" not in chief.calls[0]["tools"]


def test_two_bad_plans_create_nothing(session, repo):
    bad = proposal(item("a", agent="Wizard"))
    with pytest.raises(RuntimeError):
        asyncio.run(create_plan(session, "goal", repo, Script(bad, bad)))
    assert session.scalars(select(Task)).all() == []


def test_nothing_runs_before_the_plan_is_approved(session, repo):
    plan, [task] = make(session, repo, item("a"), approve=False)
    with pytest.raises(ValueError):
        go(session, plan, Script())
    with pytest.raises(IllegalTransition):
        transition(task, S.READY)


def test_dependency_waits_for_approval_then_gets_a_handoff(session, repo):
    plan, [first, second] = make(session, repo, item("a"), item("b", depends_on=["a"]))
    go(session, plan, Script((DONE, {"a.py": "1"})))
    assert (first.status, second.status) == (S.IN_REVIEW, S.PENDING)

    approve_task(session, first)
    runner = Script((DONE, {"b.py": "2"}))
    go(session, plan, runner)
    assert second.status == S.IN_REVIEW
    assert "title a: built it" in runner.calls[0]["prompt"]
    approve_task(session, second)
    assert go(session, plan, Script()) == "all tasks are done"


def test_question_is_answered_read_only_and_resumed(session, repo):
    plan, [task] = make(session, repo, item("a"))
    answer = RunResult(Outcome.COMPLETED, text="use JSON")
    runner = Script((ASK, {"half.py": "1"}), answer, (DONE, {"rest.py": "2"}))
    go(session, plan, runner)
    assert task.status == S.IN_REVIEW
    assert "Write" not in runner.calls[1]["tools"] and runner.calls[1]["schema"] is None
    assert runner.calls[2]["resume"] == "s1" and "use JSON" in runner.calls[2]["prompt"]
    assert [(m.type, m.status) for m in session.scalars(select(Message).order_by(Message.id))] == [
        ("question", "answered"),
        ("answer", "delivered"),
    ]
    types = set(session.scalars(select(Event.type)))
    assert {"MESSAGE_SENT", "MESSAGE_REPLIED"} <= types


def test_questions_are_limited(session, repo):
    plan, [task] = make(session, repo, item("a"))
    answer = RunResult(Outcome.COMPLETED, text="no idea")
    go(session, plan, Script(*[ASK, answer] * MAX_QUESTIONS, ASK))
    assert task.status == S.FAILED


def test_failure_stops_the_plan_and_retry_sees_the_test_output(session, repo):
    plan, [first, other] = make(session, repo, item("a"), item("b"))
    go(session, plan, Script((DONE, {"a.py": "bad"})), failing)
    assert (first.status, other.status) == (S.FAILED, S.READY)

    # The leftover file belongs to the failed task, so the other task must not commit it.
    assert "uncommitted changes" in go(session, plan, Script())
    assert other.status == S.READY

    transition(first, S.READY)
    runner = Script((DONE, {"a.py": "good"}), (DONE, {"b.py": "2"}))
    go(session, plan, runner)
    assert "assert 1 == 2" in runner.calls[0]["prompt"]
    assert (first.status, other.status) == (S.IN_REVIEW, S.IN_REVIEW)


def test_usage_limit_stops_then_resumes(session, repo):
    plan, [task] = make(session, repo, item("a"))
    go(session, plan, Script(RunResult(Outcome.RATE_LIMITED, session_id="s9")))
    assert task.status == S.RATE_LIMITED
    runner = Script((DONE, {"a.py": "1"}))
    go(session, plan, runner)
    assert runner.calls[0]["resume"] == "s9"
    assert task.status == S.IN_REVIEW


def test_orphaned_runs_are_failed(session, repo):
    _, [task] = make(session, repo, item("a"))
    transition(task, S.READY)
    transition(task, S.RUNNING)
    session.add(Run(task_id=task.id, agent_id=task.agent_id))
    session.commit()
    recover(session)
    assert task.status == S.FAILED
    assert session.scalars(select(Run)).one().outcome == Outcome.FAILED
