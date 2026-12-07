"""Runs an approved plan one task at a time and applies the owner's decisions."""

from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.runner import Outcome, Runner
from village.core.models import Agent, Event, Message, Plan, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import transition
from village.orchestrator.messages import answer_question, send
from village.orchestrator.run_task import Verify, run_task
from village.tools.git import is_dirty
from village.tools.sandbox import run_tests


def plan_tasks(session: Session, plan: Plan, *statuses: S) -> list[Task]:
    query = select(Task).where(Task.plan_id == plan.id).order_by(Task.id)
    return list(session.scalars(query.where(Task.status.in_(statuses)) if statuses else query))


def approve_plan(session: Session, plan: Plan) -> None:
    if plan.approved_at is None:
        plan.approved_at = datetime.now(UTC)
        session.add(Event(type="PLAN_APPROVED", payload={"plan_id": plan.id}))
        session.commit()


def recover(session: Session) -> None:
    """Fail tasks left running by a killed process.

    shortcut: assumes only one dispatcher process, add a lock or heartbeat when the API runs it (Phase 7).
    """
    for run in session.scalars(select(Run).where(Run.finished_at.is_(None))):
        run.outcome, run.finished_at = Outcome.FAILED, datetime.now(UTC)
    for task in session.scalars(select(Task).where(Task.status == S.RUNNING)):
        transition(task, S.FAILED)
    session.commit()


def _owner_of_changes(session: Session, workspace: str) -> int | None:
    """The task whose run last touched this workspace."""
    return session.scalar(
        select(Run.task_id).join(Task).join(Plan).where(Plan.workspace == workspace).order_by(Run.id.desc())
    )


async def run_plan(session: Session, plan: Plan, runner: Runner, verify: Verify = run_tests) -> str:
    """Run every task that can run now. Returns why it stopped."""
    if plan.approved_at is None:
        raise ValueError("the owner has not approved the plan")
    workdir = Path(plan.workspace)
    recover(session)
    # shortcut: no waiting for the reset, the owner runs the plan again later.
    for task in plan_tasks(session, plan, S.RATE_LIMITED):
        transition(task, S.READY)

    while True:
        for task in plan_tasks(session, plan, S.WAITING_REPLY):
            if await answer_question(session, task, runner, workdir) == Outcome.RATE_LIMITED:
                return "usage limit reached, run the plan again after the reset"
        for task in plan_tasks(session, plan, S.PENDING):
            if all(d.status == S.DONE for d in task.dependencies):
                transition(task, S.READY)
        session.commit()

        ready = plan_tasks(session, plan, S.READY)
        # Uncommitted changes would be swept into the next commit, so only their own task may continue.
        if ready and is_dirty(workdir):
            owner = _owner_of_changes(session, plan.workspace)
            ready = [t for t in ready if t.id == owner]
            if not ready:
                return f"uncommitted changes in {workdir}: commit or remove them first"
        if not ready:
            if all(t.status == S.DONE for t in plan_tasks(session, plan)):
                return "all tasks are done"
            return "nothing can run: review or retry the tasks shown by status"

        task = ready[0]
        result = await run_task(session, task, session.get(Agent, task.agent_id), runner, workdir, verify)
        # Do not stack more work on a failed or interrupted task.
        if task.status == S.FAILED:
            return f"task {task.id} failed: {result.text[:300] or result.outcome}"
        if task.status == S.RATE_LIMITED:
            return "usage limit reached, run the plan again after the reset"


def approve_task(session: Session, task: Task) -> None:
    """The owner accepts reviewed work; its summary is handed to the tasks that were waiting for it."""
    transition(task, S.APPROVED)
    transition(task, S.DONE)
    session.add(Event(task_id=task.id, type="TASK_COMPLETED", payload={}))
    finished = session.scalars(
        select(Event).where(Event.task_id == task.id, Event.type == "RUN_FINISHED").order_by(Event.id.desc())
    ).first()
    dependents = session.scalars(select(Task).where(Task.dependencies.any(Task.id == task.id))).all()
    for next_task in dependents:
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
