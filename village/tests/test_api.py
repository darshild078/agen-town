import asyncio
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from starlette.websockets import WebSocketDisconnect

from village.agents.config import latest_agent, seed_villagers
from village.agents.runner import AgentEvent, Outcome, RunResult
from village.api.app import create_app
from village.core.db import make_engine
from village.core.models import Base, Event, Plan, Task
from village.orchestrator.review import REVIEW_SCHEMA
from village.tools.git import git
from village.tools.lock import Busy, dispatcher_lock


@pytest.fixture
def world(tmp_path):
    engine = make_engine(f"sqlite:///{(tmp_path / 'api.db').as_posix()}")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        seed_villagers(session)
        plan = Plan(goal="g", workspace=str(tmp_path), base_branch="main")
        task = Task(title="t", plan=plan, agent_id=latest_agent(session, "Blacksmith").id)
        session.add(task)
        session.flush()
        session.add_all(
            [
                Event(task_id=task.id, type="RUN_FINISHED", payload={"text": "built it"}),
                Event(task_id=task.id, type="REVIEW_COMPLETED",
                      payload={"verdict": "pass", "findings": {"Judge": "ok"}, "risks": ["dependency change"]}),
            ]
        )  # fmt: skip
        session.commit()
    yield engine, TestClient(create_app(engine), base_url="http://localhost")
    engine.dispose()


def test_plans_show_what_the_owner_needs(world):
    _, client = world
    [plan] = client.get("/api/plans").json()
    [task] = plan["tasks"]
    assert (plan["approved"], task["agent"], task["status"]) == (False, "Blacksmith", "pending")
    assert plan["created"].endswith("Z") and task["phase"] is None
    assert task["summary"] == "built it"
    assert task["review"]["verdict"] == "pass" and task["risks"] == ["dependency change"]


def test_stream_sends_history_then_new_events(world):
    engine, client = world
    with client.websocket_connect("ws://localhost/ws/events") as socket:
        assert [e["type"] for e in socket.receive_json()] == ["RUN_FINISHED", "REVIEW_COMPLETED"]
        with Session(engine) as session:  # as the CLI would, from outside the API
            session.add(Event(type="PLAN_APPROVED", payload={"plan_id": 1}))
            session.commit()
        assert [e["type"] for e in socket.receive_json()] == ["PLAN_APPROVED"]
    with client.websocket_connect("ws://localhost/ws/events?after=2") as socket:
        assert [e["id"] for e in socket.receive_json()] == [3]


def test_other_websites_are_refused(world):
    _, client = world
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("ws://localhost/ws/events", headers={"origin": "https://evil.example"}) as socket:
            socket.receive_json()
    assert client.get("/api/plans", headers={"host": "evil.example"}).status_code == 400
    with client.websocket_connect("ws://localhost/ws/events", headers={"origin": "http://localhost:5173"}) as socket:
        assert socket.receive_json()


H = {"x-village": "1"}  # what the dashboard sends with every change


def test_changes_need_the_dashboard(world):
    _, client = world
    assert client.post("/api/plans", json={"workspace": "C:/x", "goal": "g"}).status_code == 403
    evil = {**H, "origin": "https://evil.example"}
    assert client.post("/api/stop", headers=evil).status_code == 403
    assert client.post("/api/stop", headers=H).status_code == 409  # allowed, but nothing is running


class Team:
    """A fake village: the Chief plans one task, the Blacksmith writes a file, the Judge passes it."""

    def __init__(self, delay=0.0):
        self.delay = delay

    async def run(self, prompt, config, workdir, resume=None, schema=None):
        await asyncio.sleep(self.delay)
        if schema is REVIEW_SCHEMA:
            yield AgentEvent("AGENT_REPLY", {"text": "Reading the change."})
            usage = {"usage": {"input_tokens": 10, "cache_read_input_tokens": 90, "output_tokens": 7}, "cost_usd": 0.01}
            yield RunResult(Outcome.COMPLETED, data={"verdict": "pass", "findings": "looks right"}, usage=usage)
        elif "tasks" in (schema or {}).get("properties", {}):
            yield AgentEvent("TOOL_EXECUTED", {"tool": "Glob", "target": "*"})
            task = {"key": "a", "title": "Add hello", "brief": "write hello.py", "agent": "Blacksmith", "depends_on": []}
            yield RunResult(Outcome.COMPLETED, data={"tasks": [task]})
        else:
            yield AgentEvent("AGENT_REPLY", {"text": "To the forge."})
            (Path(workdir) / "hello.py").write_text("print('hi')\n")
            yield AgentEvent("TOOL_EXECUTED", {"tool": "Write", "target": "hello.py"})
            usage = {"usage": {"input_tokens": 5, "output_tokens": 40}, "cost_usd": 0.02}
            yield RunResult(
                Outcome.COMPLETED, session_id="s", data={"status": "done", "summary": "wrote hello.py"}, usage=usage
            )


@pytest.fixture
def team(tmp_path, monkeypatch):
    monkeypatch.setenv("VILLAGE_WORKTREES", str(tmp_path / "worktrees"))
    engine = make_engine(f"sqlite:///{(tmp_path / 'team.db').as_posix()}")
    Base.metadata.create_all(engine)
    repo = tmp_path / "shop"
    subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
    git(repo, "commit", "-q", "--allow-empty", "-m", "start")

    def make(runner=None):
        app = create_app(engine, runner or Team(), verify=lambda _: (True, "1 passed"))
        return app, TestClient(app, base_url="http://localhost")

    yield engine, repo, make
    engine.dispose()


def settle(app):
    for _ in range(3):  # an owner decision can start the next run just as one ends
        app.state.jobs.wait()
        time.sleep(0.05)
    assert app.state.jobs.current is None


def test_a_goal_typed_in_the_dashboard_runs_to_a_merge(team):
    _, repo, make = team
    app, client = make()
    with client:  # runs startup, which seeds the villagers
        started = client.post("/api/plans", headers=H, json={"workspace": str(repo), "goal": "say hello"})
        assert started.status_code == 202, started.text
        settle(app)
        [plan] = client.get("/api/plans").json()
        assert not plan["approved"] and [t["title"] for t in plan["tasks"]] == ["Add hello"]
        chief = [e["type"] for e in client.get("/api/agents/Chief/events").json()]
        assert chief == ["PLAN_REQUESTED", "TOOL_EXECUTED", "PLAN_CREATED"]

        assert client.post(f"/api/plans/{plan['id']}/approve", headers=H).status_code == 200
        settle(app)
        [task] = client.get("/api/plans").json()[0]["tasks"]
        assert task["status"] == "in_review" and task["review"]["verdict"] == "pass"
        assert task["usage"]["Blacksmith"] == {"runs": 1, "input_tokens": 5, "cached_tokens": 0, "output_tokens": 40, "cost_usd": 0.02}
        assert task["usage"]["Judge"]["input_tokens"] == 100 and task["tests"]["passed"]
        meter = client.get("/api/usage").json()
        assert meter["total"] == meter["day"] and set(meter["agents"]) >= {"Blacksmith", "Judge"}
        assert meter["total"]["output_tokens"] == sum(a["output_tokens"] for a in meter["agents"].values())

        smith = {e["type"] for e in client.get("/api/agents/Blacksmith/events").json()}
        assert {"TASK_ASSIGNED", "AGENT_REPLY", "TOOL_EXECUTED", "TESTS_RUN", "CHANGES_COMMITTED"} <= smith
        judge = [e["type"] for e in client.get("/api/agents/Judge/events").json()]
        assert judge == ["AGENT_REPLY", "REVIEW_VERDICT"]
        changes = client.get(f"/api/tasks/{task['id']}/changes").json()
        assert changes["files"][0]["path"] == "hello.py" and "print('hi')" in changes["diff"]
        agents = {a["name"]: a for a in client.get("/api/agents").json()}
        assert agents["Blacksmith"]["task"]["id"] == task["id"] and not agents["Blacksmith"]["working"]

        assert client.post(f"/api/tasks/{task['id']}/approve", headers=H).json()["status"] == "done"
        settle(app)
        assert (repo / "hello.py").read_text() == "print('hi')\n"
        # Merged work is still shown, from its commit.
        assert "print('hi')" in client.get(f"/api/tasks/{task['id']}/changes").json()["diff"]


def test_one_job_at_a_time_and_the_owner_can_stop_it(team):
    _, repo, make = team
    app, client = make(Team(delay=2))
    with client:
        body = {"workspace": str(repo), "goal": "say hello"}
        assert client.post("/api/plans", headers=H, json=body).status_code == 202
        busy = client.post("/api/plans", headers=H, json=body)
        assert busy.status_code == 409 and "busy" in busy.json()["detail"]
        assert client.post("/api/stop", headers=H).status_code == 200
        settle(app)
        assert client.get("/api/job").json()["last"]["message"] == "stopped by the owner"
        assert client.get("/api/plans").json() == []


def test_folders_are_checked_before_any_work(team, tmp_path):
    _, repo, make = team
    _, client = make()
    plain = tmp_path / "plain"
    (plain / "src").mkdir(parents=True)
    (plain / "src" / "app.py").write_text("x = 1\n")
    look = lambda path: client.get("/api/folders", params={"path": str(path)}).json()  # noqa: E731
    assert "not a Git repository" in look(plain)["problem"]
    (repo / "lib").mkdir()
    assert "inside the Git repository" in look(repo / "lib")["problem"]
    refused = client.post("/api/plans", headers=H, json={"workspace": str(plain), "goal": "g"})
    assert refused.status_code == 409 and "not a Git repository" in refused.json()["detail"]
    assert client.post("/api/plans", headers=H, json={"workspace": "shop", "goal": "g"}).status_code == 409

    made = client.post("/api/folders/git-init", headers=H, json={"path": str(plain)}).json()
    assert made["is_git"] and made["problem"] is None
    assert git(plain, "ls-files").stdout.split() == ["src/app.py"]
    (plain / "new.txt").write_text("unsaved")
    assert look(plain)["problem"] is None  # uncommitted work is fine: nothing of it gets committed
    assert {"plain", "shop"} <= set(look(tmp_path)["folders"])


def test_the_cli_and_the_dashboard_never_run_plans_together(team):
    engine, _, _ = team
    with dispatcher_lock(engine):
        with pytest.raises(Busy):
            with dispatcher_lock(engine):
                pass
    with dispatcher_lock(engine):  # free again
        pass


class FullStack(Team):
    """The worker changes both repositories."""

    def __init__(self, stray=False):
        super().__init__()
        self.stray = stray

    async def run(self, prompt, config, workdir, resume=None, schema=None):
        if schema is REVIEW_SCHEMA or "tasks" in (schema or {}).get("properties", {}):
            async for item in super().run(prompt, config, workdir, resume, schema):
                yield item
            return
        assert "separate Git repositories: backend, frontend" in prompt
        (Path(workdir) / "backend" / "api.py").write_text("x = 1\n")
        (Path(workdir) / "frontend" / "app.js").write_text("let x = 1\n")
        if self.stray:
            (Path(workdir) / "notes.txt").write_text("outside")
        yield RunResult(Outcome.COMPLETED, data={"status": "done", "summary": "both sides"})


def pair(tmp_path):
    folder = tmp_path / "product"
    for name in ("backend", "frontend"):
        subprocess.run(["git", "init", "-q", "-b", "main", str(folder / name)], check=True)
        git(folder / name, "commit", "-q", "--allow-empty", "-m", "start")
    (folder / "README.md").write_text("not in any repository")
    return folder


def plan_and_run(app, client, folder):
    assert client.post("/api/plans", headers=H, json={"workspace": str(folder), "goal": "both"}).status_code == 202
    settle(app)
    [plan] = client.get("/api/plans").json()
    client.post(f"/api/plans/{plan['id']}/approve", headers=H)
    settle(app)
    return client.get("/api/plans").json()[0]


def test_a_parent_folder_of_two_repositories(team, tmp_path):
    _, _, make = team
    folder = pair(tmp_path)
    app, client = make(FullStack())
    with client:
        look = client.get("/api/folders", params={"path": str(folder)}).json()
        assert look["problem"] is None and look["repos"] == ["backend", "frontend"]
        assert client.post("/api/folders/git-init", headers=H, json={"path": str(folder)}).status_code == 409
        plan = plan_and_run(app, client, folder)
        [task] = plan["tasks"]
        assert plan["base_branch"] == "backend: main, frontend: main" and task["status"] == "in_review"
        paths = [f["path"] for f in client.get(f"/api/tasks/{task['id']}/changes").json()["files"]]
        assert paths == ["backend/api.py", "frontend/app.js"]
        assert client.post(f"/api/tasks/{task['id']}/approve", headers=H).json()["status"] == "done"
        settle(app)
        assert (folder / "backend" / "api.py").exists() and (folder / "frontend" / "app.js").exists()
        merged = client.get(f"/api/tasks/{task['id']}/changes").json()
        assert [f["path"] for f in merged["files"]] == ["backend/api.py", "frontend/app.js"]
        assert "b/frontend/app.js" in merged["diff"]


def test_work_outside_the_repositories_is_not_silently_lost(team, tmp_path):
    _, _, make = team
    folder = pair(tmp_path)
    app, client = make(FullStack(stray=True))
    with client:
        [task] = plan_and_run(app, client, folder)["tasks"]
        assert task["status"] == "failed"
        reasons = [e["payload"].get("reason", "") for e in client.get("/api/agents/Blacksmith/events").json()]
        assert any("outside the repositories: notes.txt" in r for r in reasons)


def test_a_repository_without_tests_passes_only_beside_a_tested_one():
    from village.tools.sandbox import combine

    assert combine({"b": (0, True, "1 passed"), "f": (5, False, "no tests ran")})[0]
    assert not combine({"f": (5, False, "no tests ran")})[0]
    assert not combine({"b": (1, False, "boom"), "f": (0, True, "ok")})[0]


def test_a_test_failure_goes_back_to_the_villager_once(team):
    _, repo, _ = team
    reports = iter([(False, "assert 1 == 2"), (True, "1 passed")])
    prompts = []

    class Watching(Team):
        async def run(self, prompt, config, workdir, resume=None, schema=None):
            prompts.append(prompt)
            async for item in super().run(prompt, config, workdir, resume, schema):
                yield item

    engine = team[0]
    app = create_app(engine, Watching(), verify=lambda _: next(reports))
    with TestClient(app, base_url="http://localhost") as client:
        [task] = plan_and_run(app, client, repo)["tasks"]
    assert (task["status"], task["retries"]) == ("in_review", 1)
    assert any("assert 1 == 2" in p for p in prompts)
