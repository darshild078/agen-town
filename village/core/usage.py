"""What the Claude runs of a plan used, added up from the saved runs and events."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.core.models import Event, Run, Task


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

    records = [r for r in records if r]
    return {
        "runs": len(records),
        "output_tokens": sum((r.get("usage") or {}).get("output_tokens", 0) for r in records),
        "cost_usd": round(sum(r.get("cost_usd") or 0 for r in records), 4),
    }
