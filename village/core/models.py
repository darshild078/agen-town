from datetime import datetime
from enum import StrEnum

from sqlalchemy import JSON, CheckConstraint, Column, Enum, ForeignKey, Table, UniqueConstraint, func
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class TaskStatus(StrEnum):
    PENDING = "pending"
    READY = "ready"
    RUNNING = "running"
    WAITING_REPLY = "waiting_reply"
    RATE_LIMITED = "rate_limited"
    IN_REVIEW = "in_review"
    APPROVED = "approved"
    REJECTED = "rejected"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"


class Base(DeclarativeBase):
    pass


task_dependencies = Table(
    "task_dependencies",
    Base.metadata,
    Column("task_id", ForeignKey("tasks.id"), primary_key=True),
    Column("depends_on_id", ForeignKey("tasks.id"), primary_key=True),
    CheckConstraint("task_id != depends_on_id", name="ck_no_self_dependency"),
)


class Agent(Base):
    __tablename__ = "agents"
    __table_args__ = (UniqueConstraint("name", "version"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    version: Mapped[int] = mapped_column(default=1)
    config: Mapped[dict] = mapped_column(JSON)


class Plan(Base):
    """One goal and the task graph the Chief proposed for it. Nothing runs until the owner approves."""

    __tablename__ = "plans"

    id: Mapped[int] = mapped_column(primary_key=True)
    goal: Mapped[str]
    workspace: Mapped[str]
    base_branch: Mapped[str | None]  # approved work is merged here
    approved_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Message(Base):
    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"))  # the task the message is for
    sender: Mapped[str]
    receiver: Mapped[str]
    type: Mapped[str]  # handoff | question | answer
    body: Mapped[str]
    reply_to_id: Mapped[int | None] = mapped_column(ForeignKey("messages.id"))
    status: Mapped[str] = mapped_column(default="pending")  # pending | answered | delivered
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Task(Base):
    __tablename__ = "tasks"

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str]
    brief: Mapped[str] = mapped_column(default="")
    status: Mapped[TaskStatus] = mapped_column(
        Enum(TaskStatus, native_enum=False, length=20, values_callable=lambda e: [s.value for s in e]),
        default=TaskStatus.PENDING,
    )
    retries: Mapped[int] = mapped_column(default=0)
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id"))
    plan_id: Mapped[int | None] = mapped_column(ForeignKey("plans.id", name="fk_tasks_plan_id"))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    plan: Mapped[Plan | None] = relationship()
    dependencies: Mapped[list["Task"]] = relationship(
        secondary=task_dependencies,
        primaryjoin=id == task_dependencies.c.task_id,
        secondaryjoin=id == task_dependencies.c.depends_on_id,
    )


class Run(Base):
    __tablename__ = "runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"))
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id"))
    session_id: Mapped[str | None]
    outcome: Mapped[str | None]
    usage: Mapped[dict | None] = mapped_column(JSON)
    started_at: Mapped[datetime] = mapped_column(server_default=func.now())
    finished_at: Mapped[datetime | None]


class Event(Base):
    __tablename__ = "events"

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("tasks.id"))
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id"))
    agent: Mapped[str | None]  # the villager who acted, when one did
    type: Mapped[str]
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
