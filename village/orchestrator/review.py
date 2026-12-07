"""A reviewer reads each change and code flags the risky ones. Only the owner approves."""

import re
from dataclasses import replace
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from village.agents.config import READ_ONLY, AgentConfig, latest_agent
from village.agents.runner import Outcome, Runner, RunResult
from village.core.models import Agent, Event, Message, Task
from village.core.models import TaskStatus as S
from village.core.state import MAX_RETRIES, transition
from village.orchestrator.messages import send
from village.tools.git import git
from village.tools.worktree import branch_name

REVIEWERS = ("Judge", "Guard")  # with the owner, the only senders of review findings
DIFF_LIMIT = 60_000

REVIEW_SCHEMA = {
    "type": "object",
    "properties": {"verdict": {"type": "string", "enum": ["pass", "changes"]}, "findings": {"type": "string"}},
    "required": ["verdict", "findings"],
    "additionalProperties": False,
}

RISKS = {
    "database migration": r"(^|/)(migrations|alembic)/|\.sql$",
    "dependency change": r"(^|/)(pyproject\.toml|requirements[^/]*\.txt|package(-lock)?\.json|[^/]*\.lock|Dockerfile)$",
    "security or auth code": r"(?i)auth|security|secret|password|token|credential|\.env",
}
TEST_FILE = r"(^|/)(test_[^/]*\.py|[^/]*_test\.py|conftest\.py|pytest\.ini|tests/.*)$"


def risk_flags(changes: list[tuple[str, str]]) -> list[str]:
    """`changes` is (git status letter, path). Decided by code, so no model can talk its way past it."""
    flags = [name for name, pattern in RISKS.items() if any(re.search(pattern, path) for _, path in changes)]
    # New tests are expected; editing or deleting old ones can hide a broken change.
    if any(status != "A" and re.search(TEST_FILE, path) for status, path in changes):
        flags.append("existing tests changed")
    return flags


def _last_id(session: Session, task: Task, type: str) -> int:
    return session.scalar(select(func.max(Event.id)).where(Event.task_id == task.id, Event.type == type)) or 0


def needs_review(session: Session, task: Task) -> bool:
    """A task in review with a commit no reviewer has seen. Read-only answers go straight to the owner."""
    return task.status == S.IN_REVIEW and _last_id(session, task, "CHANGES_COMMITTED") > _last_id(
        session, task, "REVIEW_COMPLETED"
    )


async def review_task(session: Session, task: Task, runner: Runner, workdir: Path) -> Outcome:
    repo, base, branch = Path(task.plan.workspace), task.plan.base_branch, branch_name(task.id)
    span = f"{base}...{branch}"
    names = git(repo, "diff", "--name-status", "--no-renames", span).stdout.splitlines()
    risks = risk_flags([tuple(line.split("\t", 1)) for line in names])
    diff = git(repo, "diff", "--no-ext-diff", span).stdout
    if len(diff) > DIFF_LIMIT:
        diff = diff[:DIFF_LIMIT] + "\n[cut: read the files for the rest]"

    author = session.get(Agent, task.agent_id).name
    wanted = ["Judge"]
    if {"dependency change", "security or auth code"} & set(risks):
        wanted.append("Guard")
    # Nobody reviews their own work.
    reviewers = [name for name in wanted if name != author and latest_agent(session, name)]

    def record(type: str, payload: dict) -> None:
        session.add(Event(task_id=task.id, type=type, payload=payload))
        session.commit()

    record("REVIEW_STARTED", {"reviewers": reviewers})
    if risks:
        record("APPROVAL_REQUIRED", {"reasons": risks})

    verdicts: dict[str, dict] = {}
    usage: list[dict] = []
    for name in reviewers:
        config = replace(AgentConfig.from_dict(latest_agent(session, name).config), tools=READ_ONLY)
        prompt = (
            f"Review this change by the {author}. The tests already pass.\n\n"
            f"Task: {task.title}\n{task.brief}\n\n"
            "Use verdict 'changes' only for a real defect or a missed requirement, never for style. "
            f"Put what must change in findings.\n\n<diff>\n{diff}\n</diff>"
        )
        result = RunResult(Outcome.FAILED, text="runner returned no result")
        async for item in runner.run(prompt, config, workdir, schema=REVIEW_SCHEMA):
            if isinstance(item, RunResult):
                result = item
        if result.outcome == Outcome.RATE_LIMITED:
            return result.outcome  # reviewed on the next run of the plan
        verdict = result.data or {}
        if result.outcome != Outcome.COMPLETED or verdict.get("verdict") not in ("pass", "changes"):
            record("REVIEW_FAILED", {"reviewer": name, "text": result.text[:2000]})
            return Outcome.FAILED
        verdicts[name] = verdict
        if result.usage:
            usage.append(result.usage)

    rejecting = {n: v.get("findings", "") for n, v in verdicts.items() if v["verdict"] == "changes"}
    record(
        "REVIEW_COMPLETED",
        {
            "verdict": "changes" if rejecting else "pass",
            "findings": {n: v.get("findings", "")[:2000] for n, v in verdicts.items()},
            "risks": risks,
            "usage": usage,
        },
    )

    # One automatic rework per task. After that the owner decides, so a fussy reviewer cannot loop.
    reworked = session.scalar(
        select(Message.id).where(
            Message.task_id == task.id, Message.type == "review_findings", Message.sender.in_(REVIEWERS)
        )
    )
    if rejecting and not reworked and task.retries < MAX_RETRIES:
        for name, findings in rejecting.items():
            send(session, Message(task_id=task.id, sender=name, receiver=author, type="review_findings", body=findings))
        transition(task, S.REJECTED)
        transition(task, S.READY)
        session.commit()
    return Outcome.COMPLETED
