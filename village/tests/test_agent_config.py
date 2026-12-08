import pytest
from sqlalchemy.orm import Session

from village.agents.claude_code import build_args
from village.agents.config import VILLAGERS, AgentConfig, latest_agent, save_agent, seed_villagers
from village.core.db import make_engine
from village.core.models import Base

GOOD = {"profession": "p", "persona": "x"}


@pytest.fixture
def session():
    engine = make_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        yield s


@pytest.mark.parametrize(
    "bad",
    [
        {"tools": ["Bash"]},
        {"tools": ["Read", "WebFetch"]},
        {"tools": []},
        {"tools": "Read"},
        {"model": "gpt"},
        {"persona": " "},
        {"max_steps": 0},
        {"max_steps": "5"},
        {"timeout_seconds": 100_000},
        {"allow_shell": True},
    ],
)
def test_bad_config_rejected(bad):
    with pytest.raises(ValueError):
        AgentConfig.from_dict({**GOOD, **bad})


def test_missing_key_rejected():
    with pytest.raises(ValueError):
        AgentConfig.from_dict({"persona": "x"})


def test_versions_only_grow_on_change(session):
    first = save_agent(session, "A", AgentConfig(**GOOD))
    assert save_agent(session, "A", AgentConfig(**GOOD)) is first
    second = save_agent(session, "A", AgentConfig(**GOOD, model="haiku"))
    assert (second.version, first.config["model"]) == (2, "sonnet")
    assert latest_agent(session, "A") is second
    assert AgentConfig.from_dict(second.config) == AgentConfig(**GOOD, model="haiku")


def test_seed_keeps_database_edits(session):
    save_agent(session, "Judge", AgentConfig(**GOOD))
    seed_villagers(session)
    seed_villagers(session)
    assert latest_agent(session, "Judge").config["persona"] == "x"
    assert all(latest_agent(session, name).version == 1 for name in VILLAGERS)


def test_villagers_differ_on_the_command_line():
    smith, librarian = (build_args(VILLAGERS[n]) for n in ("Blacksmith", "Librarian"))
    assert "Read,Edit,Write,Grep,Glob" in smith and "sonnet" in smith
    assert "Read,Grep,Glob" in librarian and "haiku" in librarian
    assert smith[-1] != librarian[-1]  # system prompt


def test_a_villager_gets_its_installed_skills_and_nothing_else(tmp_path, monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    skill = tmp_path / "plugins/marketplaces/ponytail/skills/ponytail/SKILL.md"
    skill.parent.mkdir(parents=True)
    lines = ["---", "name: ponytail", "---", "# Ponytail", "Reuse first.", "## Levels", "lite", "## Rules", "Small."]
    skill.write_text(chr(10).join(lines))
    config = AgentConfig("p", "x", skills=("ponytail", "impeccable"))  # impeccable is not installed here
    prompt = config.system_prompt
    assert "Reuse first." in prompt and "Small." in prompt and "rules and your task win" in prompt
    assert "lite" not in prompt and "name: ponytail" not in prompt and "<impeccable>" not in prompt
    assert AgentConfig.from_dict(config.to_dict()) == config
    with pytest.raises(ValueError):
        AgentConfig("p", "x", skills=("anything",))
