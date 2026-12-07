import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from village.core.db import make_engine
from village.core.models import Base, Event, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import ALLOWED, MAX_RETRIES, IllegalTransition, transition


@pytest.fixture
def session():
    engine = make_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        yield s


def new_task(session, status=S.PENDING, **kwargs):
    task = Task(title="t", status=status, **kwargs)
    session.add(task)
    session.flush()
    return task


def events(session):
    return session.scalars(select(Event).order_by(Event.id)).all()


@pytest.mark.parametrize("old", S)
@pytest.mark.parametrize("new", S)
def test_every_pair(session, old, new):
    task = new_task(session, old)
    if new in ALLOWED[old]:
        transition(task, new)
        assert task.status == new
        assert [e.payload for e in events(session)] == [{"from": old, "to": new}]
    else:
        with pytest.raises(IllegalTransition):
            transition(task, new)
        assert task.status == old
        assert events(session) == []


def test_happy_path_survives_commit(session):
    task = Task(title="t")
    session.add(task)  # not flushed yet
    for status in (S.READY, S.RUNNING, S.IN_REVIEW, S.APPROVED, S.DONE):
        transition(task, status)
    session.commit()
    assert task.status == S.DONE
    assert len(events(session)) == 5


def test_ready_only_when_dependencies_done(session):
    first = new_task(session)
    second = new_task(session, dependencies=[first])
    with pytest.raises(IllegalTransition):
        transition(second, S.READY)
    first.status = S.DONE
    transition(second, S.READY)


@pytest.mark.parametrize("old", [S.FAILED, S.REJECTED])
def test_retry_limit(session, old):
    task = new_task(session, old, retries=MAX_RETRIES - 1)
    transition(task, S.READY)
    task.status = old
    with pytest.raises(IllegalTransition):
        transition(task, S.READY)


def test_detached_task_rejected():
    with pytest.raises(ValueError):
        transition(Task(title="t", status=S.PENDING), S.READY)


def test_foreign_keys_enforced(session):
    session.add(Run(task_id=999, agent_id=999))
    with pytest.raises(IntegrityError):
        session.flush()
