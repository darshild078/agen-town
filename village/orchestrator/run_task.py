import asyncio
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.config import AgentConfig
from village.agents.runner import Outcome, Runner, RunResult
from village.core.models import Agent, Event, Message, Run, Task
from village.core.models import TaskStatus as S
from village.core.state import transition
from village.orchestrator.messages import REPLY_SCHEMA, ask
from village.tools.sandbox import run_tests
from village.tools.worktree import bases, commit_work, ignored_files

Verify = Callable[[Path], tuple[bool, str]]


def build_prompt(session: Session, task: Task, agent: Agent) -> tuple[str, str | None, Message | None]:
    """What the villager is told: the prompt, the session to resume, and the answer it delivers."""
    previous = session.scalars(select(Run).where(Run.task_id == task.id).order_by(Run.id.desc())).first()
    answer = session.scalars(
        select(Message).where(Message.task_id == task.id, Message.type == "answer", Message.status == "pending")
    ).first()
    if answer and previous and previous.session_id:
        return f"{answer.sender} answered your question:\n\n{answer.body}", previous.session_id, answer
    cut_off = (Outcome.RATE_LIMITED, Outcome.STEP_LIMIT, Outcome.TIMED_OUT)
    if previous and previous.outcome in cut_off and previous.session_id:
        # Resuming keeps everything it already read, instead of paying to read it again.
        return "You were stopped before finishing. Continue the task; do not read again what you know.", previous.session_id, None

    reply_rule = ""
    if task.plan:
        others = sorted(set(session.scalars(select(Agent.name))) - {agent.name, "Chief"})
        reply_rule = (
            "End with status 'done' and a summary of what you did. Only if you cannot continue without "
            f"another villager's knowledge, use status 'needs_reply' with 'to' (one of {others}) and 'question'."
        )
    parts = [f"{task.title}\n\n{task.brief}"]
    if task.plan:
        parts.append(f"This is one step of a larger goal: {task.plan.goal}")
    names = [n for n in bases(task.plan.base_branch) if n] if task.plan and task.plan.base_branch else []
    if names:
        parts.append(
            f"Your folder holds separate Git repositories: {', '.join(names)}. Put every file inside one of them. "
            "Each is tested on its own, from its own root, so a test cannot read another repository."
        )
    handoffs = session.scalars(
        select(Message).where(Message.task_id == task.id, Message.type == "handoff").order_by(Message.id)
    )
    parts += [f"Handoff from {m.sender}:\n{m.body}" for m in handoffs]
    feedback = []  # what went wrong with the last attempt
    failed_tests = session.scalars(
        select(Event).where(Event.task_id == task.id, Event.type == "TESTS_RUN").order_by(Event.id.desc())
    ).first()
    if failed_tests and not failed_tests.payload["passed"]:
        feedback.append(
            "Your previous attempt failed these tests. Your changes are still in the files.\n"
            + failed_tests.payload["output"]
        )
    findings = session.scalars(
        select(Message)
        .where(Message.task_id == task.id, Message.type == "review_findings", Message.status == "pending")
        .order_by(Message.id)
    ).all()
    if findings:
        feedback.append(
            "Your work was sent back. It is still committed in the files; fix what the review says.\n"
            + "\n".join(f"{m.sender}: {m.body}" for m in findings)
        )
    merge_failed = session.scalars(
        select(Event).where(Event.task_id == task.id, Event.type == "MERGE_FAILED").order_by(Event.id.desc())
    ).first()
    # Fixing resumes the same session, so the villager does not pay to read the code again.
    # After a failed approval the files are new, so that starts fresh.
    if feedback and not merge_failed and previous and previous.session_id and previous.outcome == Outcome.COMPLETED:
        return "\n\n".join([*feedback, reply_rule]).strip(), previous.session_id, None
    parts += feedback
    if merge_failed:
        parts.append(
            "Your earlier work could not be merged, so you start again on the current code. The problem was:\n"
            + merge_failed.payload["reason"]
        )
    parts.append(
        "If this project has written rules (CLAUDE.md, AGENTS.md, .claude/rules, here or in a repository), read "
        "only the ones covering files you will change (a rule file lists its paths at the top), and follow them. "
        "Read as little else as the task needs."
    )
    parts.append(reply_rule)
    return "\n\n".join(p for p in parts if p), None, None


async def run_task(
    session: Session, task: Task, agent: Agent, runner: Runner, workdir: Path, verify: Verify = run_tests
) -> RunResult:
    """One execution attempt of a ready task. Every event is committed as it arrives."""
    config = AgentConfig.from_dict(agent.config)  # a bad config fails here, before the task moves
    prompt, resume, answer = build_prompt(session, task, agent)
    # Only planned tasks may ask questions: nobody would answer a single run_one task.
    schema = REPLY_SCHEMA if task.plan_id else None

    transition(task, S.RUNNING)
    task.agent_id = agent.id
    run = Run(task_id=task.id, agent_id=agent.id, session_id=resume)
    session.add(run)
    session.flush()

    def record(type: str, payload: dict) -> None:
        session.add(Event(task_id=task.id, run_id=run.id, agent=agent.name, type=type, payload=payload))
        session.commit()

    record("TASK_ASSIGNED", {"agent": agent.name, "brief": task.brief[:200]})

    result = RunResult(Outcome.FAILED, text="runner returned no result")
    summary = ""
    status = S.FAILED
    try:
        async for item in runner.run(prompt, config, workdir, resume, schema):
            if isinstance(item, RunResult):
                result = item
            else:
                record(item.type, item.payload)
        reply = result.data or {}
        summary = reply.get("summary") or result.text
        if result.outcome == Outcome.RATE_LIMITED:
            status = S.RATE_LIMITED
        elif result.outcome != Outcome.COMPLETED:
            pass
        elif schema and reply.get("status") not in ("done", "needs_reply"):
            record("TASK_BLOCKED", {"reason": "the run gave no structured result"})
        elif schema and reply["status"] == "needs_reply":
            if refused := ask(session, task, agent.name, reply.get("to", ""), reply.get("question", "")):
                record("TASK_BLOCKED", {"reason": refused})
            else:
                status = S.WAITING_REPLY
        elif not config.can_write:
            # A read-only agent's answer is the work itself; the review judges it.
            if summary.strip():
                status = S.IN_REVIEW
        else:
            # The agent saying it finished is not enough: the tests decide.
            record("TESTS_STARTED", {})
            passed, report = await asyncio.to_thread(verify, workdir)
            record("TESTS_RUN", {"passed": passed, "output": report})
            if passed:
                try:
                    commits = commit_work(workdir, f"{agent.name}: {task.title}")
                except ValueError as lost:
                    commits = {}
                    record("TASK_BLOCKED", {"reason": str(lost)})
                if commits:
                    record(
                        "CHANGES_COMMITTED",
                        {
                            "commit": next(iter(commits.values())),
                            "commits": commits,
                            "ignored": ignored_files(workdir)[:50],
                        },
                    )
                    status = S.IN_REVIEW
    except BaseException as error:  # includes cancellation: never leave a task stuck in running
        result = RunResult(Outcome.FAILED, text=repr(error), session_id=result.session_id)
        summary = result.text
        raise
    finally:
        run.outcome = result.outcome
        run.session_id = result.session_id or run.session_id
        run.usage = result.usage
        run.finished_at = datetime.now(UTC)
        if answer and result.outcome != Outcome.RATE_LIMITED:
            answer.status = "delivered"
        if status == S.IN_REVIEW:
            # Delivered only once the rework succeeded, so a retry still sees them.
            for message in session.scalars(
                select(Message).where(Message.task_id == task.id, Message.type == "review_findings")
            ):
                message.status = "delivered"
        record("RUN_FINISHED", {"outcome": result.outcome, "text": summary[:2000], "resets_at": result.resets_at})
        transition(task, status)
        session.commit()
    return result
