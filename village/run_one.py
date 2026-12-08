"""Run one task in a git workspace and print its saved trace.

uv run python -m village.run_one <workspace> "<what to do>" [--agent Librarian]
"""

import argparse
import asyncio
import sys
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.claude_code import ClaudeCodeRunner
from village.agents.config import VILLAGERS, latest_agent, seed_villagers
from village.core.db import make_engine
from village.core.models import Event, Task
from village.core.models import TaskStatus as S
from village.core.state import transition
from village.orchestrator.run_task import run_task


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("workspace", type=Path)
    parser.add_argument("brief")
    parser.add_argument("--agent", default="Blacksmith", choices=[n for n in VILLAGERS if n != "Chief"])
    args = parser.parse_args()
    # Piped output on Windows uses a code page that cannot print everything a model writes.
    sys.stdout.reconfigure(errors="replace")

    with Session(make_engine()) as session:
        seed_villagers(session)
        agent = latest_agent(session, args.agent)
        task = Task(title=args.brief.splitlines()[0][:80], brief=args.brief)
        session.add(task)
        transition(task, S.READY)
        session.commit()

        await run_task(session, task, agent, ClaudeCodeRunner(), args.workspace.resolve())

        for event in session.scalars(select(Event).where(Event.task_id == task.id).order_by(Event.id)):
            print(event.type, event.payload)
        print("task status:", task.status)


if __name__ == "__main__":
    asyncio.run(main())
