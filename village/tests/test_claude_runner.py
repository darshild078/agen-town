import asyncio
import json
import sys
from pathlib import Path

import pytest

from village.agents.claude_code import ClaudeCodeRunner, StreamParser, clean_env
from village.agents.config import AgentConfig
from village.agents.runner import Outcome, RunResult

FIXTURE = Path(__file__).parent / "fixtures" / "claude_run.jsonl"  # trimmed from a real run

# Stands in for the claude binary: prints a file, then optionally hangs.
FAKE_CLI = """
import sys, time
sys.stdin.read()
sys.stdout.write(open(sys.argv[1], encoding="utf-8").read())
sys.stdout.flush()
time.sleep(float(sys.argv[2]))
"""


def collect(tmp_path, output: str, config=None, sleep=0.0):
    (tmp_path / "cli.py").write_text(FAKE_CLI)
    (tmp_path / "out.jsonl").write_text(output, encoding="utf-8")
    runner = ClaudeCodeRunner([sys.executable, str(tmp_path / "cli.py"), str(tmp_path / "out.jsonl"), str(sleep)])

    async def go():
        agent = AgentConfig("p", "x", **(config or {}))
        return [item async for item in runner.run("do it", agent, tmp_path)]

    items = asyncio.run(go())
    assert [isinstance(i, RunResult) for i in items].count(True) == 1
    return items[:-1], items[-1]


def test_real_run(tmp_path):
    events, result = collect(tmp_path, FIXTURE.read_text(encoding="utf-8"))
    assert [e.type for e in events] == ["AGENT_REPLY", "TOOL_EXECUTED", "TOOL_EXECUTED", "TOOL_DENIED", "AGENT_REPLY"]
    assert events[1].payload["tool"] == "Write"
    assert "content" not in events[1].payload
    assert result.outcome == Outcome.COMPLETED
    assert result.session_id and result.usage["turns"] == 3


def lines(*messages) -> str:
    return "".join(json.dumps(m) + "\n" for m in messages)


def test_usage_limit():
    parser = StreamParser()
    parser.feed(lines({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": 123}}))
    parser.feed(lines({"type": "result", "subtype": "success", "is_error": True}))
    assert (parser.result.outcome, parser.result.resets_at) == (Outcome.RATE_LIMITED, 123)


def test_api_key_stops_the_run(tmp_path):
    with pytest.raises(RuntimeError):
        collect(tmp_path, lines({"type": "system", "subtype": "init", "apiKeySource": "ANTHROPIC_API_KEY"}), sleep=30)


def test_process_dies_without_result(tmp_path):
    _, result = collect(tmp_path, "not json\n")
    assert result.outcome == Outcome.FAILED


def test_timeout(tmp_path):
    _, result = collect(tmp_path, "", {"timeout_seconds": 1}, sleep=30)
    assert result.outcome == Outcome.TIMED_OUT


def test_step_limit(tmp_path):
    step = {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {}}]}}
    events, result = collect(tmp_path, lines(step, step, step), {"max_steps": 2}, sleep=30)
    assert result.outcome == Outcome.STEP_LIMIT
    assert len(events) == 3


def test_structured_answer_is_not_a_tool_step():
    parser = StreamParser()
    block = {"type": "tool_use", "name": "StructuredOutput", "input": {}}
    assert parser.feed(lines({"type": "assistant", "message": {"content": [block]}})) == []
    parser.feed(lines({"type": "result", "subtype": "success", "structured_output": {"status": "done"}}))
    assert parser.steps == 0 and parser.result.data == {"status": "done"}


def test_cmd_shim_refused(tmp_path):
    async def go():
        return [i async for i in ClaudeCodeRunner(["claude.CMD"]).run("x", AgentConfig("p", "x"), tmp_path)]

    with pytest.raises(RuntimeError):
        asyncio.run(go())


def test_env_has_no_keys_or_parent_session():
    env = clean_env({"PATH": "p", "ANTHROPIC_API_KEY": "k", "Claude_Code_Simple": "1", "CLAUDE_CONFIG_DIR": "d"})
    assert env == {"PATH": "p", "CLAUDE_CONFIG_DIR": "d"}


def test_a_stopped_run_still_reports_what_it_used():
    parser = StreamParser()
    assert parser.partial_usage() is None
    # The CLI repeats a message once per content block, so the id decides what is counted.
    for id in ("m1", "m1", "m2"):
        usage = {"input_tokens": 2, "output_tokens": 10}
        parser.feed(lines({"type": "assistant", "message": {"id": id, "content": [], "usage": usage}}))
    assert parser.partial_usage()["usage"]["output_tokens"] == 20
