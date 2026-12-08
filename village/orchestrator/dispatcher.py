"""Runs an approved plan, each task in its own worktree, and applies the owner's decisions."""

import asyncio
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.runner import Outcome, Runner
from village.core.models import Agent, Event, Message, Plan, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import MAX_RETRIES, IllegalTransition, transition
from village.orchestrator.messages import answer_question, send
from village.orchestrator.review import needs_review, review_task
from village.orchestrator.run_task import Verify, run_task
from village.tools.git import current_branch, git
from village.tools.sandbox import run_tests
from village.tools.worktree import (
    ahead,
    bases,
    branch_name,
    bring,
    combine_trees,
    copy_ignored,
    discard,
    ensure_worktree,
    snapshot,
    start_of,
    tree_of,
    worktree_path,
)

MAX_PARALLEL = 2  # Claude Code processes: the Pro plan limit is shared with normal use


def plan_tasks(session: Session, plan: Plan, *statuses: S) -> list[Task]:
    query = select(Task).where(Task.plan_id == plan.id).order_by(Task.id)
    return list(session.scalars(query.where(Task.status.in_(statuses)) if statuses else query))


def approve_plan(session: Session, plan: Plan) -> None:
    if plan.approved_at is None:
        plan.approved_at = datetime.now(UTC)
        session.add(Event(type="PLAN_APPROVED", payload={"plan_id": plan.id}))
        session.commit()


def recover(session: Session) -> None:
    """Fail tasks left running by a killed process. Call it only while holding the dispatcher lock."""
    for run in session.scalars(select(Run).where(Run.finished_at.is_(None))):
        run.outcome, run.finished_at = Outcome.FAILED, datetime.now(UTC)
    for task in session.scalars(select(Task).where(Task.status == S.RUNNING)):
        transition(task, S.FAILED)
    session.commit()


def _tests_failed(session: Session, task: Task) -> bool:
    """Did the last attempt end on a test failure that the villager could fix if it saw it?"""
    last = session.scalars(
        select(Event)
        .where(Event.task_id == task.id, Event.type.in_(["TASK_ASSIGNED", "TESTS_RUN"]))
        .order_by(Event.id.desc())
    ).first()
    return bool(last and last.type == "TESTS_RUN" and not last.payload["passed"])


def _workspace(session: Session, plan: Plan, task: Task) -> Path:
    has_runs = session.scalar(select(Run.id).where(Run.task_id == task.id).limit(1)) is not None
    return ensure_worktree(Path(plan.workspace), task.id, plan.base_branch, has_runs)


async def run_plan(session: Session, plan: Plan, runner: Runner, verify: Verify = run_tests) -> str:
    """Run every task that can run now, at most MAX_PARALLEL at once. Returns why it stopped."""
    if plan.approved_at is None:
        raise ValueError("the owner has not approved the plan")
    if plan.base_branch is None:
        raise ValueError("this plan was made before worktrees existed, make a new one")
    recover(session)
    # shortcut: no waiting for the reset, the owner runs the plan again later.
    for task in plan_tasks(session, plan, S.RATE_LIMITED):
        transition(task, S.READY)

    # The jobs share one session. That is safe because none of them awaits with unsaved changes.
    jobs: dict[asyncio.Task, int] = {}
    reviewed: set[int] = set()  # a review that failed is not retried until the next run of the plan
    stop = None
    try:
        while True:
            if not stop:
                for task in plan_tasks(session, plan, S.PENDING):
                    if all(d.status == S.DONE for d in task.dependencies):
                        transition(task, S.READY)
                session.commit()
                for task in plan_tasks(session, plan, S.WAITING_REPLY, S.READY, S.IN_REVIEW):
                    if len(jobs) >= MAX_PARALLEL:
                        break
                    review = task.status == S.IN_REVIEW
                    if task.id in jobs.values() or (
                        review and (task.id in reviewed or not needs_review(session, task))
                    ):
                        continue
                    workdir = _workspace(session, plan, task)
                    if review:
                        reviewed.add(task.id)
                        job = review_task(session, task, runner, workdir)
                    elif task.status == S.WAITING_REPLY:
                        job = answer_question(session, task, runner, workdir)
                    else:
                        agent = session.get(Agent, task.agent_id)
                        job = run_task(session, task, agent, runner, workdir, verify)
                    jobs[asyncio.create_task(job)] = task.id
            if not jobs:
                break
            finished, _ = await asyncio.wait(jobs, return_when=asyncio.FIRST_COMPLETED)
            for job in finished:
                task_id = jobs.pop(job)
                task = session.get(Task, task_id)
                # One automatic second try with the test output; after that the owner decides.
                if task.status == S.FAILED and task.retries == 0 and not job.exception() and _tests_failed(session, task):
                    transition(task, S.READY)
                    session.commit()
                if task.status == S.READY:
                    reviewed.discard(task_id)  # sent back: its next commit gets a review too
                try:
                    result = job.result()
                except Exception as error:  # run_task already failed the task; let the others finish
                    stop = f"task {task_id} crashed: {error!r}"
                    continue
                if getattr(result, "outcome", result) == Outcome.RATE_LIMITED:
                    stop = "usage limit reached, run the plan again after the reset"
    finally:
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)

    if stop:
        return stop
    if all(t.status in (S.DONE, S.CANCELLED) for t in plan_tasks(session, plan)):
        return "all tasks are finished"
    return "nothing can run: approve, reject or retry the tasks shown by status"


def reject_task(session: Session, task: Task, reason: str) -> None:
    """The owner sends reviewed work back. With no retries left the task fails instead."""
    if task.status != S.IN_REVIEW:
        raise IllegalTransition(f"only a task in review can be rejected, this one is {task.status}")
    if not reason.strip():
        raise ValueError("say what must change")
    author = session.get(Agent, task.agent_id).name
    send(session, Message(task_id=task.id, sender="Owner", receiver=author, type="review_findings", body=reason))
    transition(task, S.REJECTED)
    transition(task, S.READY if task.retries < MAX_RETRIES else S.FAILED)
    session.commit()


def cancel_task(session: Session, task: Task) -> list[Task]:
    """Cancel a task and everything that depends on it. Its work stays on a side branch."""
    if task.status == S.RUNNING:
        raise IllegalTransition("stop the run before cancelling a running task")
    transition(task, S.CANCELLED)
    if task.plan:
        folder = Path(task.plan.workspace)
        discard(folder, task.id, task.plan.base_branch, keep_as=f"{branch_name(task.id)}-cancelled")
    cancelled = [task]
    for dependent in session.scalars(select(Task).where(Task.dependencies.any(Task.id == task.id))).all():
        if dependent.status not in (S.DONE, S.CANCELLED):
            cancelled += cancel_task(session, dependent)
    session.commit()
    return cancelled


def approve_task(session: Session, task: Task, verify: Verify = run_tests) -> None:
    """The owner accepts reviewed work: put its changes in their folder, uncommitted, then hand its summary on.

    Raises ValueError, leaving the task in review, when the project folder is not ready.
    """
    if task.status != S.IN_REVIEW:
        raise IllegalTransition(f"only a task in review can be approved, this one is {task.status}")
    plan = task.plan
    folder = Path(plan.workspace) if plan else None
    branch = branch_name(task.id)
    # The repositories this task changed: (branch the owner must be on, where the task started).
    changed = {}
    for name, base in (bases(plan.base_branch) if plan else {}).items():
        start = start_of(folder / name, task.id, base)
        if ahead(folder / name, branch, start):
            changed[name] = (base, start)
    for name, (base, _) in changed.items():
        if current_branch(folder / name) != base or git(folder / name, "ls-files", "--unmerged").stdout:
            raise ValueError(f"check out {base} in {folder / name}, with no unfinished merge, first")

    transition(task, S.APPROVED)
    problem = None
    ready: dict[str, tuple[str, str]] = {}  # repository: (the folder now, the folder with the task's changes)
    # Every repository is combined and tested before any is written, so a failure leaves none half done.
    for name, (_, start) in changed.items():
        repo = folder / name
        now = snapshot(repo)
        tree, problem = combine_trees(repo, start, now, branch)
        if problem:
            break
        # If the folder changed since the task started, test the combination in the task's own worktree:
        # the project folder may hold ignored secrets that test code must not see.
        if tree_of(repo, now) != tree_of(repo, start):
            workdir = worktree_path(folder, task.id) / name
            git(workdir, "read-tree", "--reset", "-u", tree)  # uncommitted, so tests compare it with HEAD
            try:
                passed, report = verify(workdir)
            except BaseException:
                session.rollback()
                raise
            finally:
                git(workdir, "reset", "-q", "--hard", check=False)
            session.add(Event(task_id=task.id, type="TESTS_RUN", payload={"passed": passed, "output": report}))
            if not passed:
                problem = report
                break
        ready[name] = (now, tree)

    if problem:
        kept = f"{branch}-old-{task.retries}"
        discard(folder, task.id, plan.base_branch, keep_as=kept)  # a retry starts again from the current files
        session.add(Event(task_id=task.id, type="MERGE_FAILED", payload={"reason": problem, "kept_branch": kept}))
        transition(task, S.FAILED)
        session.commit()
        return

    # Testing takes minutes. Never write over something the owner edited meanwhile.
    for name, (now, _) in ready.items():
        if tree_of(folder / name, snapshot(folder / name)) != tree_of(folder / name, now):
            session.rollback()
            raise ValueError(f"your files in {folder / name} changed while this was being checked, approve again")
    for name, (now, tree) in ready.items():
        bring(folder / name, now, tree)
    skipped = copy_ignored(folder, task.id) if plan else []

    transition(task, S.DONE)
    if changed:
        into = ", ".join(f"{name}: {base}" if name else base for name, (base, _) in changed.items())
        session.add(Event(task_id=task.id, type="MERGE_COMPLETED", payload={"into": into, "not_copied": skipped}))
    if plan:
        discard(folder, task.id, plan.base_branch)
    session.add(Event(task_id=task.id, type="TASK_COMPLETED", payload={}))
    finished = session.scalars(
        select(Event).where(Event.task_id == task.id, Event.type == "RUN_FINISHED").order_by(Event.id.desc())
    ).first()
    for next_task in session.scalars(select(Task).where(Task.dependencies.any(Task.id == task.id))).all():
        send(
            session,
            Message(
                task_id=next_task.id,
                sender=session.get(Agent, task.agent_id).name,
                receiver=session.get(Agent, next_task.agent_id).name,
                type="handoff",
                body=f"{task.title}: {finished.payload['text'] if finished else ''}",
                status="delivered",
            ),
        )
    session.commit()
