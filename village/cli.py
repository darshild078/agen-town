"""The owner's controls until the dashboard exists.

uv run python -m village.cli plan <git workspace> "<goal>"
uv run python -m village.cli approve-plan <plan id>
uv run python -m village.cli run <plan id>
uv run python -m village.cli status <plan id>
uv run python -m village.cli approve <task id>      (accept the work of a task in review)
uv run python -m village.cli retry <task id>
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
from village.orchestrator.dispatcher import approve_plan, approve_task, plan_tasks, run_plan
from village.tools.git import is_dirty


def show(session: Session, plan: Plan) -> None:
    print(f"plan {plan.id} ({'approved' if plan.approved_at else 'NOT approved'}): {plan.goal}")
    for task in plan_tasks(session, plan):
        needs = f" after {[d.id for d in task.dependencies]}" if task.dependencies else ""
        print(f"  task {task.id} [{task.status}] {session.get(Agent, task.agent_id).name}: {task.title}{needs}")
        if not plan.approved_at:
            print(f"      {task.brief}")
        if task.status in (S.IN_REVIEW, S.FAILED):
            events = session.scalars(
                select(Event)
                .where(Event.task_id == task.id, Event.type.in_(["RUN_FINISHED", "CHANGES_COMMITTED"]))
                .order_by(Event.id.desc())
                .limit(2)
            )
            for event in events:
                print(f"      {event.payload.get('commit') or event.payload.get('text', '')[:600]}")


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
    for name in ("approve-plan", "run", "status", "approve", "retry"):
        commands.add_parser(name).add_argument("id", type=int)
    args = parser.parse_args()
    # Windows consoles default to a code page that cannot print everything a model writes.
    sys.stdout.reconfigure(errors="replace")

    with Session(make_engine()) as session:
        seed_villagers(session)
        session.commit()
        if args.command == "plan":
            workspace = args.workspace.resolve()
            if not (workspace / ".git").exists() or is_dirty(workspace):
                raise SystemExit("the workspace must be a git repository with no uncommitted changes")
            show(session, await create_plan(session, args.goal, workspace, ClaudeCodeRunner()))
        elif args.command in ("approve-plan", "run", "status"):
            plan = find(session, Plan, args.id)
            if args.command == "approve-plan":
                approve_plan(session, plan)
            elif args.command == "run":
                if not plan.approved_at:
                    raise SystemExit("approve the plan first")
                print(await run_plan(session, plan, ClaudeCodeRunner()))
            show(session, plan)
        else:
            task = find(session, Task, args.id)
            try:
                if args.command == "approve":
                    approve_task(session, task)
                elif task.status == S.FAILED:
                    transition(task, S.READY)
                    session.commit()
                else:
                    raise SystemExit(f"only a failed task can be retried, this one is {task.status}")
            except IllegalTransition as refused:
                raise SystemExit(str(refused)) from refused
            print(f"task {task.id} is now {task.status}")


if __name__ == "__main__":
    asyncio.run(main())
