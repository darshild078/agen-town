from sqlalchemy.orm import object_session

from village.core.models import Event, Task
from village.core.models import TaskStatus as S

MAX_RETRIES = 2

ALLOWED: dict[S, set[S]] = {
    S.PENDING: {S.READY},
    S.READY: {S.RUNNING},
    S.RUNNING: {S.IN_REVIEW, S.WAITING_REPLY, S.RATE_LIMITED, S.FAILED},
    # Back to ready, not running, so the dispatcher keeps the process limit.
    S.WAITING_REPLY: {S.READY, S.FAILED},
    S.RATE_LIMITED: {S.READY},
    S.IN_REVIEW: {S.APPROVED, S.REJECTED},
    S.APPROVED: {S.DONE, S.FAILED},
    S.REJECTED: {S.READY, S.FAILED},
    S.FAILED: {S.READY},
    S.DONE: set(),
    S.CANCELLED: set(),
}
for _status, _targets in ALLOWED.items():
    if _status not in (S.DONE, S.CANCELLED):
        _targets.add(S.CANCELLED)


class IllegalTransition(Exception):
    pass


def transition(task: Task, new_status: S) -> None:
    """The only place task status changes. The caller commits, so status and event are saved together."""
    session = object_session(task)
    if session is None:
        raise ValueError("task must belong to a session")
    session.flush()  # a new task needs its status default and id
    old = task.status

    if new_status not in ALLOWED[old]:
        raise IllegalTransition(f"{old} -> {new_status}")
    if old == S.PENDING and new_status == S.READY and any(d.status != S.DONE for d in task.dependencies):
        raise IllegalTransition("dependencies are not done")
    if old == S.PENDING and new_status == S.READY and task.plan and task.plan.approved_at is None:
        raise IllegalTransition("the owner has not approved the plan")
    if old in (S.FAILED, S.REJECTED) and new_status == S.READY:
        if task.retries >= MAX_RETRIES:
            raise IllegalTransition("retry limit reached")
        task.retries += 1

    task.status = new_status
    session.add(Event(task_id=task.id, type="TASK_STATUS_CHANGED", payload={"from": old, "to": new_status}))
