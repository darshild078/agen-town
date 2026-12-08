"""The Chief proposes a task graph. Code validates it; the owner approves it before anything runs."""

from dataclasses import replace
from graphlib import TopologicalSorter
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from village.agents.config import READ_ONLY, AgentConfig, latest_agent
from village.agents.runner import Outcome, Runner, RunResult
from village.core.models import Agent, Event, Plan, Task
from village.tools.worktree import current_bases, repos

MAX_TASKS = 8
ATTEMPTS = 2

TEXT = {"type": "string"}
PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "tasks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "key": TEXT,
                    "title": TEXT,
                    "brief": TEXT,
                    "agent": TEXT,
                    "depends_on": {"type": "array", "items": TEXT},
                },
                "required": ["key", "title", "brief", "agent", "depends_on"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["tasks"],
    "additionalProperties": False,
}


def workers(session: Session) -> dict[str, Agent]:
    """The latest version of every agent that can be given a task."""
    names = session.scalars(select(func.distinct(Agent.name)).where(Agent.name != "Chief")).all()
    return {name: latest_agent(session, name) for name in sorted(names)}


def validate_plan(data: dict | None, agent_names: set[str]) -> list[dict]:
    """The schema is enforced by the engine, but code does not take its word for it."""
    tasks = (data or {}).get("tasks")
    if not isinstance(tasks, list) or not 0 < len(tasks) <= MAX_TASKS:
        raise ValueError(f"a plan needs 1 to {MAX_TASKS} tasks")
    for task in tasks:
        if not isinstance(task, dict) or not all(
            isinstance(task.get(k), str) and task[k].strip() for k in ("key", "title", "brief", "agent")
        ):
            raise ValueError("every task needs a key, title, brief and agent")
        if task["agent"] not in agent_names:
            raise ValueError(f"unknown agent: {task['agent']}")
        if not isinstance(task.get("depends_on"), list):
            raise ValueError("depends_on must be a list")
    keys = [t["key"] for t in tasks]
    if len(set(keys)) != len(keys):
        raise ValueError("task keys must be unique")
    for task in tasks:
        if unknown := set(task["depends_on"]) - set(keys):
            raise ValueError(f"unknown dependency: {sorted(unknown)}")
    # Raises CycleError, a ValueError, for any cycle including a task depending on itself.
    TopologicalSorter({t["key"]: t["depends_on"] for t in tasks}).prepare()
    return tasks


def _prompt(goal: str, agents: dict[str, Agent]) -> str:
    roster = "\n".join(
        f"- {name}: {a.config['profession']}"
        f" ({'can change files' if AgentConfig.from_dict(a.config).can_write else 'read only'})"
        for name, a in agents.items()
    )
    return f"""Plan this goal for the repository in your working directory.

Goal: {goal}

Villagers:
{roster}

Rules:
- Use as few tasks as possible, at most {MAX_TASKS}. One task is fine for a small goal.
- A task starts only after the tasks in depends_on are finished and approved.
- Each brief must be understandable on its own and say what done looks like.
- Every task that changes Python code must also add pytest tests. They run offline with the project's Python dependencies: no database, network or secrets.
- JavaScript and TypeScript changes are checked by the project's type check and build. Do not ask for pytest tests that read their source.
- Do not add review tasks; the owner reviews every task.
- A task for a read-only villager asks one focused question about named files or folders. Never ask anyone to read the whole repository; you have already looked at it."""


async def create_plan(session: Session, goal: str, workspace: Path, runner: Runner) -> Plan:
    base_branch = current_bases(workspace)  # fails before any Claude usage
    chief = latest_agent(session, "Chief")
    # Whatever the database says, planning never writes.
    config = replace(AgentConfig.from_dict(chief.config), tools=READ_ONLY)
    agents = workers(session)
    prompt = _prompt(goal, agents)
    inner = repos(workspace)
    if "" not in inner:
        prompt += (
            f"\n\nThe folder holds separate Git repositories: {', '.join(inner)}. Workers see only those, not other "
            "files here. Name paths from this folder. Each repository is tested on its own, from its own root."
        )

    def record(type: str, payload: dict) -> None:
        session.add(Event(agent="Chief", type=type, payload=payload))
        session.commit()

    record("PLAN_REQUESTED", {"goal": goal, "workspace": str(workspace)})
    error = ""
    for _ in range(ATTEMPTS):
        result = RunResult(Outcome.FAILED, text="runner returned no result")
        retry_note = f"\n\nYour last plan was rejected: {error}. Fix it." if error else ""
        async for item in runner.run(prompt + retry_note, config, workspace, schema=PLAN_SCHEMA):
            if isinstance(item, RunResult):
                result = item
            else:
                record(item.type, item.payload)  # what the Chief read and said while planning
        if result.outcome != Outcome.COMPLETED:
            record("PLAN_FAILED", {"outcome": result.outcome, "text": result.text[:2000]})
            raise RuntimeError(f"the Chief run ended as {result.outcome}: {result.text[:500]}")
        try:
            proposed = validate_plan(result.data, set(agents))
            break
        except ValueError as invalid:
            error = str(invalid)
            record("PLAN_REJECTED", {"error": error})
    else:
        raise RuntimeError(f"the Chief gave no valid plan: {error}")

    plan = Plan(goal=goal, workspace=str(workspace), base_branch=base_branch)
    created = {
        t["key"]: Task(title=t["title"][:120], brief=t["brief"], agent_id=agents[t["agent"]].id, plan=plan)
        for t in proposed
    }
    for t in proposed:
        created[t["key"]].dependencies = [created[k] for k in dict.fromkeys(t["depends_on"])]
    session.add_all(created.values())
    session.flush()
    given = sorted({t["agent"] for t in proposed})
    record("PLAN_CREATED", {"plan_id": plan.id, "tasks": len(created), "agents": given, "usage": result.usage})
    return plan
