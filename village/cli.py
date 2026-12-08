"""The owner's controls, as commands. The dashboard offers the same ones.

uv run python -m village.cli plan <git workspace> "<goal>"
uv run python -m village.cli approve-plan <plan id>
uv run python -m village.cli run <plan id>
uv run python -m village.cli status <plan id>
uv run python -m village.cli approve <task id>           (merge the work of a task in review)
uv run python -m village.cli reject <task id> "<why>"    (send it back to be fixed)
uv run python -m village.cli retry <task id>
uv run python -m village.cli cancel <task id>            (also cancels the tasks depending on it)
"""

import argparse
import asyncio
import sys
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.claude_code import ClaudeCodeRunner
from village.agents.config import seed_villagers
from village.core.db import make_engine
from village.core.models import Agent, Event, Plan, Task
from village.core.models import TaskStatus as S
from village.core.state import IllegalTransition, transition
from village.orchestrator.chief import create_plan
from village.orchestrator.dispatcher import (
    approve_plan,
    approve_task,
    cancel_task,
    plan_tasks,
    reject_task,
    run_plan,
)
from village.tools.lock import Busy, dispatcher_lock
from village.tools.worktree import folder_problem


def latest(session: Session, task: Task, type: str) -> dict | None:
    event = session.scalars(
        select(Event).where(Event.task_id == task.id, Event.type == type).order_by(Event.id.desc())
    ).first()
    return event.payload if event else None


def show(session: Session, plan: Plan) -> None:
    print(f"plan {plan.id} ({'approved' if plan.approved_at else 'NOT approved'}): {plan.goal}")
    for task in plan_tasks(session, plan):
        needs = f" after {[d.id for d in task.dependencies]}" if task.dependencies else ""
        print(f"  task {task.id} [{task.status}] {session.get(Agent, task.agent_id).name}: {task.title}{needs}")
        if not plan.approved_at:
            print(f"      {task.brief}")
        if task.status not in (S.IN_REVIEW, S.FAILED):
            continue
        if finished := latest(session, task, "RUN_FINISHED"):
            print(f"      {finished['text'][:600]}")
        if committed := latest(session, task, "CHANGES_COMMITTED"):
            print(f"      commit {committed['commit']}")
        if review := latest(session, task, "REVIEW_COMPLETED"):
            print(f"      review: {review['verdict'].upper()}")
            for name, findings in review["findings"].items():
                print(f"        {name}: {findings[:600]}")
            if review["risks"]:
                print(f"      CHECK CAREFULLY: {', '.join(review['risks'])}")
        elif committed:
            print("      not reviewed yet")


def find(session: Session, model, key: int):
    item = session.get(model, key)
    if item is None:
        raise SystemExit(f"no {model.__name__.lower()} {key}")
    return item


async def main() -> None:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    planning = commands.add_parser("plan")
    planning.add_argument("workspace", type=Path)
    planning.add_argument("goal")
    for name in ("approve-plan", "run", "status", "approve", "reject", "retry", "cancel"):
        command = commands.add_parser(name)
        command.add_argument("id", type=int)
        if name == "reject":
            command.add_argument("reason")
    args = parser.parse_args()
    # Windows consoles default to a code page that cannot print everything a model writes.
    sys.stdout.reconfigure(errors="replace")

    engine = make_engine()
    with Session(engine) as session:
        seed_villagers(session)
        session.commit()
        if args.command == "plan":
            workspace = args.workspace.resolve()
            if problem := folder_problem(workspace):
                raise SystemExit(problem)
            show(session, await create_plan(session, args.goal, workspace, ClaudeCodeRunner()))
        elif args.command in ("approve-plan", "run", "status"):
            plan = find(session, Plan, args.id)
            if args.command == "approve-plan":
                approve_plan(session, plan)
            elif args.command == "run":
                if not plan.approved_at:
                    raise SystemExit("approve the plan first")
                try:
                    with dispatcher_lock(engine):
                        print(await run_plan(session, plan, ClaudeCodeRunner()))
                except Busy as busy:
                    raise SystemExit(f"{busy}; stop it in the dashboard first") from busy
            show(session, plan)
        else:
            task = find(session, Task, args.id)
            try:
                if args.command == "approve":
                    approve_task(session, task)
                    if task.status == S.FAILED:
                        print("the merge failed; retry the task to redo it on the current code")
                elif args.command == "reject":
                    reject_task(session, task, args.reason)
                elif args.command == "cancel":
                    print(f"cancelled tasks {[t.id for t in cancel_task(session, task)]}")
                elif task.status == S.FAILED:
                    transition(task, S.READY)
                    session.commit()
                else:
                    raise SystemExit(f"only a failed task can be retried, this one is {task.status}")
            except (IllegalTransition, ValueError, RuntimeError) as refused:
                raise SystemExit(str(refused)) from refused
            print(f"task {task.id} is now {task.status}")


if __name__ == "__main__":
    asyncio.run(main())
