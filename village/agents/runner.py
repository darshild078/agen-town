from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Protocol

from village.agents.config import AgentConfig


class Outcome(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"
    RATE_LIMITED = "rate_limited"
    TIMED_OUT = "timed_out"
    STEP_LIMIT = "step_limit"


@dataclass(frozen=True)
class AgentEvent:
    type: str
    payload: dict = field(default_factory=dict)


@dataclass(frozen=True)
class RunResult:
    outcome: Outcome
    text: str = ""
    session_id: str | None = None
    usage: dict | None = None
    resets_at: int | None = None  # epoch seconds, when rate limited
    data: dict | None = None  # the structured answer, when a schema was given


class Runner(Protocol):
    def run(
        self,
        prompt: str,
        config: AgentConfig,
        workdir: Path,
        resume: str | None = None,
        schema: dict | None = None,
    ) -> AsyncIterator[AgentEvent | RunResult]:
        """Yield events as they happen, then exactly one RunResult."""
        ...


class FakeRunner:
    """Replays a script, so tests need no Claude usage. `edits` are files the pretend agent writes."""

    def __init__(self, script: list[AgentEvent | RunResult], edits: dict[str, str] | None = None):
        self.script = script
        self.edits = edits or {}

    async def run(self, prompt, config, workdir, resume=None, schema=None):
        for name, content in self.edits.items():
            (Path(workdir) / name).write_text(content)
        for item in self.script:
            yield item
