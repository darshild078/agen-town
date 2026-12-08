"""Working guidance a villager gets with its persona, read from the skills installed on the owner's machine.

Only the text is used. Loading real plugins would pull in every skill and hook, and cost far more per run.
Nothing is copied into this repository.
"""

import os
import re
from pathlib import Path

# name: (file under the Claude config folder, headings whose sections are not useful to a villager)
SKILLS = {
    "ponytail": ("plugins/marketplaces/ponytail/skills/ponytail/SKILL.md", ("Levels",)),
    "ponytail-review": ("plugins/marketplaces/ponytail/skills/ponytail-review/SKILL.md", ("4. Output",)),
    "ponytail-audit": ("plugins/marketplaces/ponytail/skills/ponytail-audit/SKILL.md", ()),
    # impeccable's quality checklist only: its commands need a shell and a browser, which villagers lack.
    "impeccable": ("skills/impeccable/reference/craft-floor.md", ()),
}
MAX_CHARS = 8000  # per skill: it is sent with every turn, and Windows limits a command line


def _root() -> Path:
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")


def text(name: str) -> str:
    """The skill's guidance, or "" when it is not installed here."""
    path, drop = SKILLS[name]
    try:
        body = (_root() / path).read_text(encoding="utf-8")
    except OSError:
        return ""
    body = re.sub(r"\A---\n.*?\n---\n", "", body, flags=re.S)
    for heading in drop:
        body = re.sub(rf"^## {re.escape(heading)}\n.*?(?=^## |\Z)", "", body, flags=re.S | re.M)
    return body.strip()[:MAX_CHARS]


def guidance(names: tuple[str, ...]) -> str:
    found = [f"<{name}>\n{body}\n</{name}>" for name in names if (body := text(name))]
    if not found:
        return ""
    return (
        "\n\nWorking guidance follows. The project's own written rules and your task win over it. "
        "Keep your final answer short.\n\n" + "\n\n".join(found)
    )
