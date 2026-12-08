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
from village.core.state import MAX_RETRIES, IllegalTransition, transition
from village.orchestrator.chief import create_plan, validate_plan
from village.orchestrator.dispatcher import (
    MAX_PARALLEL,
    approve_plan,
    approve_task,
    cancel_task,
    plan_tasks,
    recover,
    reject_task,
    run_plan,
)
from village.orchestrator.messages import MAX_QUESTIONS
from village.orchestrator.review import REVIEW_SCHEMA, risk_flags
from village.tools.git import git
from village.tools.worktree import worktree_path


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


def verdict(word, findings=""):
    return RunResult(Outcome.COMPLETED, data={"verdict": word, "findings": findings})


class Script:
    """A fake runner that plays one step per call: (result, files to write). Reviews are scripted apart."""

    def __init__(self, *steps, reviews=()):
        self.steps = [s if isinstance(s, tuple) else (s, {}) for s in steps]
        self.reviews = list(reviews)
        self.calls = []
        self.review_calls = []

    async def run(self, prompt, config, workdir, resume=None, schema=None):
        if schema is REVIEW_SCHEMA:
            self.review_calls.append({"prompt": prompt, "tools": config.tools, "persona": config.persona})
            yield self.reviews.pop(0) if self.reviews else verdict("pass")
            return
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
def repo(tmp_path, monkeypatch):
    monkeypatch.setenv("VILLAGE_WORKTREES", str(tmp_path / "worktrees"))
    path = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
    git(path, "commit", "-q", "--allow-empty", "-m", "start")
    return path


def accept(session, task, verify=passing):
    approve_task(session, task, verify)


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

    assert not (repo / "a.py").exists()  # nothing reaches the project before approval
    accept(session, first)
    assert (repo / "a.py").exists() and not worktree_path(repo, first.id).exists()
    runner = Script((DONE, {"b.py": "2"}))
    go(session, plan, runner)
    assert second.status == S.IN_REVIEW
    assert "title a: built it" in runner.calls[0]["prompt"]
    accept(session, second)
    assert go(session, plan, Script()) == "all tasks are finished"
    assert git(repo, "branch", "--list", "village/*").stdout == ""


def test_two_run_at_once_but_never_three(session, repo):
    plan, tasks = make(session, repo, item("a"), item("b"), item("c"))
    active, most = 0, 0

    class Slow:
        async def run(self, prompt, config, workdir, resume=None, schema=None):
            nonlocal active, most
            active, most = active + 1, max(most, active + 1)
            await asyncio.sleep(0.05)
            (Path(workdir) / f"{Path(workdir).name}.py").write_text("1")
            active -= 1
            yield DONE

    go(session, plan, Slow())
    assert most == MAX_PARALLEL == 2
    assert [t.status for t in tasks] == [S.IN_REVIEW] * 3
    for task in tasks:
        accept(session, task)
    assert len(list(repo.glob("task-*.py"))) == 3


def test_conflict_fails_the_task_and_retry_starts_fresh(session, repo):
    plan, [first, second] = make(session, repo, item("a"), item("b"))
    go(session, plan, Script((DONE, {"same.py": "one"}), (DONE, {"same.py": "two"})))
    accept(session, first)
    accept(session, second)
    assert second.status == S.FAILED
    assert (repo / "same.py").read_text() == "one"
    assert "task-2-old-0" in git(repo, "branch", "--list", "village/*").stdout

    transition(second, S.READY)
    runner = Script((DONE, {"same.py": "one two"}))
    go(session, plan, runner)
    assert "could not be merged" in runner.calls[0]["prompt"]
    accept(session, second)
    assert (repo / "same.py").read_text() == "one two"


def test_combined_work_is_tested_before_it_reaches_the_project(session, repo):
    plan, [first, second] = make(session, repo, item("a"), item("b"))
    go(session, plan, Script((DONE, {"a.py": "1"}), (DONE, {"b.py": "2"})))
    accept(session, first, failing)  # nothing else was merged, so no second test run
    assert first.status == S.DONE
    accept(session, second, failing)
    assert second.status == S.FAILED
    assert not (repo / "b.py").exists()


def test_stopped_docker_leaves_the_task_in_review(session, repo):
    plan, [first, second] = make(session, repo, item("a"), item("b"))
    go(session, plan, Script((DONE, {"a.py": "1"}), (DONE, {"b.py": "2"})))
    accept(session, first)

    def no_docker(_):
        raise RuntimeError("no docker")

    with pytest.raises(RuntimeError):
        accept(session, second, no_docker)
    assert second.status == S.IN_REVIEW and not (repo / "b.py").exists()
    accept(session, second, failing)  # the combination is still tested next time
    assert second.status == S.FAILED


def test_refused_on_another_branch(session, repo):
    plan, [task] = make(session, repo, item("a"))
    go(session, plan, Script((DONE, {"a.py": "1"})))
    git(repo, "switch", "-q", "-c", "feature")
    with pytest.raises(ValueError):
        accept(session, task)
    assert task.status == S.IN_REVIEW


def test_leftover_workspace_is_not_reused(session, repo):
    plan, [task] = make(session, repo, item("a"))
    git(repo, "branch", f"village/task-{task.id}")
    with pytest.raises(ValueError):
        go(session, plan, Script())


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


def test_failure_does_not_block_others_and_retry_sees_the_test_output(session, repo):
    plan, [first, other] = make(session, repo, item("a"), item("b"))
    verdicts = {"task-1": failing, "task-2": passing}
    go(session, plan, Script((DONE, {"a.py": "bad"}), (DONE, {"b.py": "2"})), lambda d: verdicts[d.name](d))
    assert (first.status, other.status) == (S.FAILED, S.IN_REVIEW)
    # The failed attempt's files stay in its own worktree and reach nobody else.
    assert (worktree_path(repo, first.id) / "a.py").exists()
    assert not (worktree_path(repo, other.id) / "a.py").exists()

    transition(first, S.READY)
    runner = Script((DONE, {"a.py": "good"}))
    go(session, plan, runner)
    assert "assert 1 == 2" in runner.calls[0]["prompt"]
    assert first.status == S.IN_REVIEW


def events_of(session, type):
    return [e.payload for e in session.scalars(select(Event).where(Event.type == type).order_by(Event.id))]


def test_every_commit_is_reviewed_read_only(session, repo):
    plan, [task] = make(session, repo, item("a"))
    runner = Script((DONE, {"a.py": "answer = 42"}))
    go(session, plan, runner)
    assert task.status == S.IN_REVIEW
    [review] = runner.review_calls
    assert "answer = 42" in review["prompt"] and "Judge" in review["persona"]
    assert "Write" not in review["tools"]
    assert events_of(session, "REVIEW_COMPLETED")[0]["verdict"] == "pass"
    assert go(session, plan, Script()) and len(events_of(session, "REVIEW_STARTED")) == 1


def test_findings_are_fixed_once_then_left_to_the_owner(session, repo):
    plan, [task] = make(session, repo, item("a"))
    runner = Script(
        (DONE, {"a.py": "1"}),
        (DONE, {"a.py": "2"}),
        reviews=[verdict("changes", "handle zero"), verdict("changes", "still wrong")],
    )
    go(session, plan, runner)
    assert "handle zero" in runner.calls[1]["prompt"]
    assert (task.status, task.retries) == (S.IN_REVIEW, 1)
    assert [r["verdict"] for r in events_of(session, "REVIEW_COMPLETED")] == ["changes", "changes"]
    accept(session, task)  # the owner may overrule the reviewer
    assert task.status == S.DONE and (repo / "a.py").read_text() == "2"
    fix = [c for c in runner.calls if "sent back" in c["prompt"]]
    # The fix continues the same session and is told only what changed.
    assert [c["resume"] for c in fix] == ["s1"] and "written rules" not in fix[0]["prompt"]


def test_failed_review_leaves_the_task_for_the_owner(session, repo):
    plan, [task] = make(session, repo, item("a"))
    runner = Script((DONE, {"a.py": "1"}), reviews=[RunResult(Outcome.FAILED, text="boom")])
    go(session, plan, runner)
    assert task.status == S.IN_REVIEW and len(runner.review_calls) == 1
    assert events_of(session, "REVIEW_FAILED") and not events_of(session, "REVIEW_COMPLETED")


def test_risky_change_calls_the_guard(session, repo):
    plan, [task] = make(session, repo, item("a"))
    runner = Script((DONE, {"auth.py": "1"}))
    go(session, plan, runner)
    assert ["Guard" in c["persona"] for c in runner.review_calls] == [False, True]
    assert events_of(session, "APPROVAL_REQUIRED") == [{"reasons": ["security or auth code"]}]


@pytest.mark.parametrize(
    "changes,flags",
    [
        ([("A", "app.py"), ("A", "test_app.py")], []),
        ([("M", "tests/test_app.py")], ["existing tests changed"]),
        ([("D", "conftest.py")], ["existing tests changed"]),
        ([("A", "migrations/versions/1.py")], ["database migration"]),
        ([("M", "pyproject.toml")], ["dependency change"]),
        ([("M", "src/Auth/login.py")], ["security or auth code"]),
    ],
)
def test_risk_flags(changes, flags):
    assert risk_flags(changes) == flags


def test_owner_rejects_until_retries_run_out(session, repo):
    plan, [task] = make(session, repo, item("a"))
    go(session, plan, Script((DONE, {"a.py": "0"})))
    with pytest.raises(ValueError):
        reject_task(session, task, " ")
    for attempt in range(1, MAX_RETRIES + 1):
        reject_task(session, task, f"redo {attempt}")
        assert task.status == S.READY
        runner = Script((DONE, {"a.py": str(attempt)}))
        go(session, plan, runner)
        assert f"Owner: redo {attempt}" in runner.calls[0]["prompt"]
        assert f"redo {attempt - 1}" not in runner.calls[0]["prompt"]
    reject_task(session, task, "no")
    assert task.status == S.FAILED


def test_cancel_takes_dependents_and_keeps_the_work(session, repo):
    plan, [first, second, other] = make(session, repo, item("a"), item("b", depends_on=["a"]), item("c"))
    go(session, plan, Script((DONE, {"a.py": "1"}), (DONE, {"c.py": "3"})))
    assert cancel_task(session, first) == [first, second]
    assert (first.status, second.status) == (S.CANCELLED, S.CANCELLED)
    assert f"task-{first.id}-cancelled" in git(repo, "branch", "--list", "village/*").stdout
    assert not (repo / "a.py").exists()
    accept(session, other)
    assert go(session, plan, Script()) == "all tasks are finished"
    with pytest.raises(IllegalTransition):
        cancel_task(session, other)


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


def owner_state(repo):
    return git(repo, "rev-parse", "HEAD").stdout, git(repo, "diff", "--cached", "--name-status").stdout


def test_approving_writes_files_but_never_commits_or_stages(session, repo):
    (repo / "app.py").write_bytes(b"one\r\ntwo\r\nthree\r\n")
    (repo / "old.py").write_text("bye\n")
    (repo / ".gitignore").write_text("tests/\n")
    git(repo, "config", "core.autocrlf", "true")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "base")
    (repo / "mine.txt").write_text("my own uncommitted work")
    (repo / "staged.txt").write_text("staged by me")
    git(repo, "add", "staged.txt")
    before = owner_state(repo)
    plan, [first, second] = make(session, repo, item("a"), item("b", depends_on=["a"]))

    class Edits:
        seen = []

        async def run(self, prompt, config, workdir, resume=None, schema=None):
            work = Path(workdir)
            if not self.seen:
                assert (work / "mine.txt").exists()  # the villager sees the owner's uncommitted files
                (work / "app.py").write_text("one\nTWO\nthree\n")
                (work / "old.py").unlink()
                (work / "tests").mkdir()
                (work / "tests" / "test_new.py").write_text("x = 1\n")
            else:
                assert "TWO" in (work / "app.py").read_text()  # and the work approved before it
                (work / "b.py").write_text("2\n")
            self.seen.append(1)
            yield DONE

    runner = Edits()
    go(session, plan, runner)
    accept(session, first)
    assert first.status == S.DONE and owner_state(repo) == before
    assert (repo / "app.py").read_bytes() == b"one\r\nTWO\r\nthree\r\n" and not (repo / "old.py").exists()
    assert (repo / "tests" / "test_new.py").exists()  # ignored by Git, but not lost
    assert (repo / "mine.txt").read_text() == "my own uncommitted work"
    go(session, plan, runner)
    accept(session, second)
    assert second.status == S.DONE and (repo / "b.py").exists() and owner_state(repo) == before


def test_the_owners_edit_of_the_same_lines_is_never_overwritten(session, repo):
    (repo / "app.py").write_text("one\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "base")
    plan, [task] = make(session, repo, item("a"))
    go(session, plan, Script((DONE, {"app.py": "theirs\n"})))
    (repo / "app.py").write_text("mine\n")
    accept(session, task)
    assert task.status == S.FAILED and (repo / "app.py").read_text() == "mine\n"


def test_a_run_cut_off_at_the_step_limit_resumes_where_it_was(session, repo):
    plan, [task] = make(session, repo, item("a"))
    go(session, plan, Script(RunResult(Outcome.STEP_LIMIT, session_id="s1")))
    transition(task, S.READY)
    runner = Script((DONE, {"a.py": "1"}))
    go(session, plan, runner)
    assert runner.calls[0]["resume"] == "s1" and "Continue the task" in runner.calls[0]["prompt"]
