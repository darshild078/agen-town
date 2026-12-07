import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from starlette.websockets import WebSocketDisconnect

from village.agents.config import latest_agent, seed_villagers
from village.api.app import create_app
from village.core.db import make_engine
from village.core.models import Base, Event, Plan, Task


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


def test_api_cannot_change_anything(world):
    _, client = world
    assert client.post("/api/plans").status_code in (404, 405)
