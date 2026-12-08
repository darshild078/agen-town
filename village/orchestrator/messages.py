"""The post office: villagers never talk directly, the orchestrator carries each message."""

from dataclasses import replace
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from village.agents.config import READ_ONLY, AgentConfig, latest_agent
from village.agents.runner import Outcome, Runner, RunResult
from village.core.models import Event, Message, Task
from village.core.models import TaskStatus as S
from village.core.state import transition

MAX_QUESTIONS = 3  # per task

# What a villager working on a planned task must answer with.
REPLY_SCHEMA = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["done", "needs_reply"]},
        "summary": {"type": "string"},
        "to": {"type": "string"},
        "question": {"type": "string"},
    },
    "required": ["status", "summary"],
    "additionalProperties": False,
}


def send(session: Session, message: Message) -> None:
    session.add(message)
    session.flush()
    session.add(
        Event(
            task_id=message.task_id,
            agent=None if message.sender == "Owner" else message.sender,
            type="MESSAGE_SENT",
            payload={"id": message.id, "type": message.type, "from": message.sender,
                     "to": message.receiver, "body": message.body[:2000]},
        )
    )  # fmt: skip


def ask(session: Session, task: Task, sender: str, to: str, question: str) -> str | None:
    """Save a question. Returns why it was refused, or None."""
    if not to or to in (sender, "Chief") or latest_agent(session, to) is None:
        return f"cannot ask {to!r}"
    if not question.strip():
        return "empty question"
    asked = session.scalar(
        select(func.count()).select_from(Message).where(Message.task_id == task.id, Message.type == "question")
    )
    if asked >= MAX_QUESTIONS:
        return f"question limit of {MAX_QUESTIONS} reached"
    send(session, Message(task_id=task.id, sender=sender, receiver=to, type="question", body=question))
    return None


async def answer_question(session: Session, task: Task, runner: Runner, workdir: Path) -> Outcome:
    """Give the asked villager one short read-only run. It cannot ask back, so no ping-pong."""
    question = session.scalars(
        select(Message).where(Message.task_id == task.id, Message.type == "question", Message.status == "pending")
    ).first()
    if question is None:  # the process died between saving the status and the question
        transition(task, S.FAILED)
        session.commit()
        return Outcome.FAILED
    config = replace(AgentConfig.from_dict(latest_agent(session, question.receiver).config), tools=READ_ONLY)
    prompt = (
        f"{question.sender} is working on the task '{task.title}' and asks you:\n\n{question.body}\n\n"
        "Answer briefly."
    )
    result = RunResult(Outcome.FAILED, text="runner returned no result")
    async for item in runner.run(prompt, config, workdir):
        if isinstance(item, RunResult):
            result = item
        else:
            session.add(Event(task_id=task.id, agent=question.receiver, type=item.type, payload=item.payload))
            session.commit()

    if result.outcome == Outcome.RATE_LIMITED:
        return result.outcome  # the question stays pending and the task keeps waiting
    if result.outcome != Outcome.COMPLETED or not result.text.strip():
        session.add(Event(task_id=task.id, agent=question.receiver, type="TASK_BLOCKED", payload={"reason": "no answer"}))
        transition(task, S.FAILED)
        session.commit()
        return Outcome.FAILED

    question.status = "answered"
    reply = Message(task_id=task.id, sender=question.receiver, receiver=question.sender, type="answer",
                    body=result.text, reply_to_id=question.id)  # fmt: skip
    session.add(reply)
    session.flush()
    session.add(
        Event(
            task_id=task.id,
            agent=reply.sender,
            type="MESSAGE_REPLIED",
            payload={"id": reply.id, "from": reply.sender, "to": reply.receiver,
                     "body": reply.body[:2000], "usage": result.usage},
        )
    )  # fmt: skip
    transition(task, S.READY)
    session.commit()
    return result.outcome
