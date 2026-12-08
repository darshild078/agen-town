import asyncio
import json
import os
import shutil
import subprocess
import tempfile

from village.agents.config import AgentConfig
from village.agents.runner import AgentEvent, Outcome, RunResult


def clean_env(env: dict[str, str]) -> dict[str, str]:
    """Drop API keys and the variables a parent Claude session sets, so the run uses the plan login."""
    return {
        k: v
        for k, v in env.items()
        if not k.upper().startswith(("ANTHROPIC", "CLAUDE")) or k.upper() == "CLAUDE_CONFIG_DIR"
    }


def build_args(config: AgentConfig, resume: str | None = None, schema: dict | None = None) -> list[str]:
    args = [
        "-p",
        "--output-format", "stream-json",
        "--verbose",
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "--tools", ",".join(config.tools),
        "--permission-mode", "acceptEdits",
        "--permission-prompts", "none",
        "--model", config.model,
        "--append-system-prompt", config.system_prompt,
    ]  # fmt: skip
    if schema:
        args += ["--json-schema", json.dumps(schema)]
    if resume:
        args += ["--resume", resume]
    return args


class StreamParser:
    """Turns stream-json messages into events. Holds what is needed to judge the final result."""

    def __init__(self):
        self.session_id: str | None = None
        self.resets_at: int | None = None
        self.limited = False
        self.steps = 0
        self.result: RunResult | None = None
        self._tokens: dict[str, dict] = {}  # message id: its usage, for runs killed before the result line

    def partial_usage(self) -> dict | None:
        """What a run used when it was stopped, so the meter does not forget the most expensive runs."""
        keys = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens")
        if not self._tokens:
            return None
        return {"usage": {k: sum(u.get(k) or 0 for u in self._tokens.values()) for k in keys}, "cost_usd": None}

    def feed(self, line: str) -> list[AgentEvent]:
        try:
            msg = json.loads(line)
            kind = msg["type"]
        except (ValueError, KeyError, TypeError):
            return []
        self.session_id = msg.get("session_id", self.session_id)

        if kind == "system" and msg.get("subtype") == "init":
            if msg.get("apiKeySource") != "none":
                raise RuntimeError("Claude Code is using an API key, not the plan login")
        elif kind == "system" and msg.get("subtype") == "permission_denied":
            return [AgentEvent("TOOL_DENIED", {"tool": msg.get("tool_name")})]
        elif kind == "assistant":
            if usage := msg["message"].get("usage"):
                self._tokens[msg["message"].get("id") or str(len(self._tokens))] = usage
            return self._assistant(msg["message"].get("content", []))
        elif kind == "rate_limit_event":
            info = msg.get("rate_limit_info", {})
            if info.get("status") == "rejected":
                self.limited, self.resets_at = True, info.get("resetsAt")
        elif kind == "result":
            self.result = self._result(msg)
        return []

    def _assistant(self, blocks: list[dict]) -> list[AgentEvent]:
        events = []
        for block in blocks:
            if block.get("type") == "text":
                events.append(AgentEvent("AGENT_REPLY", {"text": block["text"]}))
            elif block.get("type") == "tool_use" and block.get("name") != "StructuredOutput":
                self.steps += 1
                tool_input = block.get("input", {})
                # Only where the tool pointed, never file contents, which may hold secrets.
                target = tool_input.get("file_path") or tool_input.get("path") or tool_input.get("pattern")
                events.append(AgentEvent("TOOL_EXECUTED", {"tool": block["name"], "target": target}))
        return events

    def _result(self, msg: dict) -> RunResult:
        if not msg.get("is_error") and msg.get("subtype") == "success":
            outcome = Outcome.COMPLETED
        elif self.limited or msg.get("api_error_status") == 429:
            outcome = Outcome.RATE_LIMITED
        else:
            outcome = Outcome.FAILED
        return RunResult(
            outcome,
            text=msg.get("result") or msg.get("subtype", ""),
            session_id=self.session_id,
            usage={"usage": msg.get("usage"), "cost_usd": msg.get("total_cost_usd"), "turns": msg.get("num_turns")},
            resets_at=self.resets_at if outcome == Outcome.RATE_LIMITED else None,
            data=msg.get("structured_output"),
        )


def _kill_tree(pid: int) -> None:
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True)
    else:
        os.kill(pid, 9)


class ClaudeCodeRunner:
    def __init__(self, command: list[str] | None = None):
        self.command = command or [shutil.which("claude") or "claude"]

    async def run(self, prompt, config, workdir, resume=None, schema=None):
        # Windows runs .cmd shims through cmd.exe, which mangles (and can execute) arguments.
        if self.command[0].lower().endswith((".cmd", ".bat")):
            raise RuntimeError("the native claude executable is needed, not a .cmd shim")
        args = build_args(config, resume, schema)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + config.timeout_seconds
        parser = StreamParser()

        # stderr goes to a file so a full pipe can never stall the process.
        with tempfile.TemporaryFile() as stderr:
            proc = await asyncio.create_subprocess_exec(
                *self.command,
                *args,
                cwd=workdir,
                env=clean_env(dict(os.environ)),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=stderr,
                limit=32 * 1024 * 1024,  # one JSON line can hold a whole file
            )
            try:
                proc.stdin.write(prompt.encode())
                proc.stdin.close()
                while True:
                    try:
                        line = await asyncio.wait_for(proc.stdout.readline(), max(deadline - loop.time(), 0))
                    except TimeoutError:
                        yield RunResult(Outcome.TIMED_OUT, session_id=parser.session_id, usage=parser.partial_usage())
                        return
                    if not line:
                        break
                    for event in parser.feed(line.decode(errors="replace")):
                        yield event
                    if parser.steps > config.max_steps:
                        yield RunResult(Outcome.STEP_LIMIT, session_id=parser.session_id, usage=parser.partial_usage())
                        return
                    if parser.result:
                        yield parser.result
                        return
                await proc.wait()
                stderr.seek(0)
                tail = stderr.read()[-2000:].decode(errors="replace")
                yield RunResult(Outcome.FAILED, text=f"exit {proc.returncode}: {tail}", session_id=parser.session_id)
            finally:
                if proc.returncode is None:
                    try:
                        await asyncio.wait_for(proc.wait(), 5 if parser.result else 0)
                    except TimeoutError:
                        _kill_tree(proc.pid)
                        await proc.wait()
