"""What an agent is: a validated JSON config stored in the database, one row per version."""

from dataclasses import asdict, dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from village.agents.skills import SKILLS, guidance
from village.core.models import Agent

# No shell and no network tools. A config can narrow this list, never widen it.
ALLOWED_TOOLS = ("Read", "Edit", "Write", "Grep", "Glob")
MODELS = ("haiku", "sonnet", "opus")


@dataclass(frozen=True)
class AgentConfig:
    profession: str
    persona: str
    model: str = "sonnet"
    tools: tuple[str, ...] = ALLOWED_TOOLS
    max_steps: int = 80  # a real codebase takes 30 reads before the first edit
    timeout_seconds: int = 900
    skills: tuple[str, ...] = ()  # names from skills.py

    def __post_init__(self):
        for name in ("profession", "persona"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} must be non-empty text")
        if self.model not in MODELS:
            raise ValueError(f"model must be one of {MODELS}: {self.model!r}")
        if not isinstance(self.tools, (list, tuple)) or not self.tools or not set(self.tools) <= set(ALLOWED_TOOLS):
            raise ValueError(f"tools must be a non-empty subset of {ALLOWED_TOOLS}: {self.tools!r}")
        object.__setattr__(self, "tools", tuple(self.tools))  # JSON gives a list
        if not isinstance(self.skills, (list, tuple)) or not set(self.skills) <= set(SKILLS):
            raise ValueError(f"skills must be among {tuple(SKILLS)}: {self.skills!r}")
        object.__setattr__(self, "skills", tuple(self.skills))
        for name, top in (("max_steps", 100), ("timeout_seconds", 3600)):
            value = getattr(self, name)
            if type(value) is not int or not 0 < value <= top:
                raise ValueError(f"{name} must be between 1 and {top}: {value!r}")

    @classmethod
    def from_dict(cls, data: dict) -> "AgentConfig":
        try:
            return cls(**data)
        except TypeError as error:  # unknown or missing key
            raise ValueError(f"bad agent config: {error}") from error

    def to_dict(self) -> dict:
        return {**asdict(self), "tools": list(self.tools), "skills": list(self.skills)}

    @property
    def can_write(self) -> bool:
        return bool({"Edit", "Write"} & set(self.tools))

    @property
    def system_prompt(self) -> str:
        limits = (
            "You cannot run commands; the village runs the pytest tests for you in an offline sandbox that has the "
            "project's Python dependencies but no database, network or real secrets, so tests must use fakes. "
            "JavaScript projects are type checked and built there too."
            if self.can_write
            else "You can only read. Give your findings as your final answer."
        )
        return f"{self.persona} Open with one short in-character sentence saying your plan. {limits}{guidance(self.skills)}"


def latest_agent(session: Session, name: str) -> Agent | None:
    return session.scalars(select(Agent).where(Agent.name == name).order_by(Agent.version.desc())).first()


def save_agent(session: Session, name: str, config: AgentConfig) -> Agent:
    """Old versions are never edited, so every run still points at the config it really used."""
    current = latest_agent(session, name)
    if current and current.config == config.to_dict():
        return current
    agent = Agent(name=name, version=current.version + 1 if current else 1, config=config.to_dict())
    session.add(agent)
    session.flush()
    return agent


READ_ONLY = ("Read", "Grep", "Glob")

# Starting values only. After seeding, the database is the source of truth.
VILLAGERS = {
    "Chief": AgentConfig("Planner", "You are the Chief. You split goals into small tasks.", tools=READ_ONLY),
    "Blacksmith": AgentConfig("Backend developer", "You are the Blacksmith. You build backend code.", skills=("ponytail",)),
    "Farmer": AgentConfig(
        "Database engineer", "You are the Farmer. You look after schemas and migrations.", skills=("ponytail",)
    ),
    "Weaver": AgentConfig(
        "Frontend developer", "You are the Weaver. You build user interfaces.", skills=("ponytail", "impeccable")
    ),
    "Librarian": AgentConfig(
        "Architect and researcher", "You are the Librarian. You study the code and explain it.", "haiku", READ_ONLY,
        max_steps=80,  # reading is many small steps, and on haiku they are cheap
        skills=("ponytail-audit",),
    ),
    "Guard": AgentConfig(
        "Security reviewer", "You are the Guard. You look for security problems.", tools=READ_ONLY,
        skills=("ponytail-audit",),
    ),
    "Judge": AgentConfig("Code reviewer", "You are the Judge. You review code for defects.", tools=READ_ONLY),
    "Merchant": AgentConfig(
        "Integrator", "You are the Merchant. You join separate pieces of work together.", skills=("ponytail",)
    ),
}


def seed_villagers(session: Session) -> None:
    """Add missing villagers. Never overwrites a config already in the database."""
    for name, config in VILLAGERS.items():
        if latest_agent(session, name) is None:
            save_agent(session, name, config)
