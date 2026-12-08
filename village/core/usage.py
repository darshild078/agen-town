"""What the Claude runs used, added up from the saved runs and events."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.core.models import Agent, Event, Run, Task


def totals(records: list[dict | None]) -> dict:
    records = [r for r in records if r]
    tokens = [r.get("usage") or {} for r in records]
    return {
        "runs": len(records),
        # Claude Code counts cached prompt reads apart; all of it was sent to the model.
        "input_tokens": sum(
            t.get("input_tokens", 0) + t.get("cache_read_input_tokens", 0) + t.get("cache_creation_input_tokens", 0)
            for t in tokens
        ),
        # The part of input that was only re-read from cache, which costs about a tenth.
        "cached_tokens": sum(t.get("cache_read_input_tokens", 0) for t in tokens),
        "output_tokens": sum(t.get("output_tokens", 0) for t in tokens),
        "cost_usd": round(sum(r.get("cost_usd") or 0 for r in records), 4),
    }


def plan_usage(session: Session, plan_id: int) -> dict:
    task_ids = select(Task.id).where(Task.plan_id == plan_id)
    records = list(session.scalars(select(Run.usage).where(Run.task_id.in_(task_ids))))
    # Reviews and answers have no run row of their own, and the Chief's plan has no task.
    replies = select(Event.payload).where(
        Event.task_id.in_(task_ids), Event.type.in_(["REVIEW_COMPLETED", "MESSAGE_REPLIED"])
    )
    planning = (
        p for p in session.scalars(select(Event.payload).where(Event.type == "PLAN_CREATED")) if p["plan_id"] == plan_id
    )
    for payload in [*session.scalars(replies), *planning]:
        usage = payload.get("usage")
        records += usage if isinstance(usage, list) else [usage]
    return totals(records)


def task_usage(session: Session, task_id: int) -> dict[str, dict]:
    """What each villager used on one task: its own runs, its reviews and its answers."""
    by: dict[str, list] = {}
    runs = select(Agent.name, Run.usage).join(Agent, Run.agent_id == Agent.id).where(Run.task_id == task_id)
    others = select(Event.agent, Event.payload).where(
        Event.task_id == task_id, Event.type.in_(["REVIEW_VERDICT", "MESSAGE_REPLIED"])
    )
    for name, usage in session.execute(runs):
        by.setdefault(name, []).append(usage)
    for name, payload in session.execute(others):
        by.setdefault(name or "unknown", []).append(payload.get("usage"))
    return {name: totals(records) for name, records in by.items() if any(records)}


def all_usage(session: Session) -> dict:
    """Everything the village has used: in total, in the last 24 hours and per villager."""
    since = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1)
    runs = select(Agent.name, Run.usage, Run.started_at).join(Agent, Run.agent_id == Agent.id)
    # Plans, reviews and answers have no run row of their own.
    events = select(Event.agent, Event.payload, Event.created_at).where(
        Event.type.in_(["PLAN_CREATED", "REVIEW_VERDICT", "MESSAGE_REPLIED"])
    )
    rows = [*session.execute(runs), *((n, p.get("usage"), at) for n, p, at in session.execute(events))]
    by: dict[str, list] = {}
    for name, usage, _ in rows:
        if usage:
            by.setdefault(name or "unknown", []).append(usage)
    return {
        "total": totals([usage for _, usage, _ in rows]),
        "day": totals([usage for _, usage, at in rows if at >= since]),
        "agents": {name: totals(records) for name, records in sorted(by.items())},
    }
