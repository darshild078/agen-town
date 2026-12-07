"""Read-only dashboard API. It only reads what the engine already saved, so the UI holds no logic.

uv run uvicorn village.api.app:app
"""

import asyncio
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from village.core.db import make_engine
from village.core.models import Agent, Event, Plan, Task
from village.core.usage import plan_usage

LOCAL_HOSTS = ["127.0.0.1", "localhost"]
POLL_SECONDS = 0.5
HISTORY = 200  # events a new viewer gets
WEB = Path(__file__).parents[2] / "web" / "dist"


def _event(e: Event) -> dict:
    return {"id": e.id, "task_id": e.task_id, "type": e.type, "payload": e.payload, "at": e.created_at.isoformat() + "Z"}


def _task(session: Session, task: Task, agents: dict[int, Agent]) -> dict:
    latest: dict[str, dict] = {}
    for event in session.scalars(select(Event).where(Event.task_id == task.id).order_by(Event.id)):
        latest[event.type] = event.payload
    agent = agents.get(task.agent_id)
    review = latest.get("REVIEW_COMPLETED")
    return {
        "id": task.id,
        "title": task.title,
        "brief": task.brief,
        "status": task.status,
        "retries": task.retries,
        "agent": agent.name if agent else None,
        "profession": agent.config.get("profession") if agent else None,
        "depends_on": [d.id for d in task.dependencies],
        "summary": latest.get("RUN_FINISHED", {}).get("text"),
        "commit": latest.get("CHANGES_COMMITTED", {}).get("commit"),
        "review": review and {"verdict": review["verdict"], "findings": review["findings"]},
        "risks": (review or latest.get("APPROVAL_REQUIRED", {})).get("risks")
        or latest.get("APPROVAL_REQUIRED", {}).get("reasons", []),
    }


def create_app(engine: Engine | None = None) -> FastAPI:
    engine = engine or make_engine()
    app = FastAPI(title="Project Village")
    # No accounts, so refuse other host names: this stops a website reaching the API by DNS rebinding.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=LOCAL_HOSTS)

    @app.get("/api/plans")
    def plans() -> list[dict]:
        with Session(engine) as session:
            agents = {a.id: a for a in session.scalars(select(Agent))}
            return [
                {
                    "id": plan.id,
                    "goal": plan.goal,
                    "approved": plan.approved_at is not None,
                    "usage": plan_usage(session, plan.id),
                    "tasks": [
                        _task(session, task, agents)
                        for task in session.scalars(select(Task).where(Task.plan_id == plan.id).order_by(Task.id))
                    ],
                }
                for plan in session.scalars(select(Plan).order_by(Plan.id.desc()).limit(20))
            ]

    def events_after(after: int) -> list[dict]:
        with Session(engine) as session:
            query = select(Event).order_by(Event.id.desc())
            if after:
                query = query.where(Event.id > after).order_by(None).order_by(Event.id)
                return [_event(e) for e in session.scalars(query.limit(500))]
            return [_event(e) for e in reversed(session.scalars(query.limit(HISTORY)).all())]

    @app.websocket("/ws/events")
    async def events(socket: WebSocket, after: int = 0) -> None:
        # Browsers let any website open a WebSocket to localhost, so check who is asking.
        origin = socket.headers.get("origin")
        if origin and urlsplit(origin).hostname not in LOCAL_HOSTS:
            await socket.close(code=1008)
            return
        await socket.accept()
        # Polling the table also catches events written by the CLI in another process.
        try:
            while True:
                if batch := events_after(after):
                    after = batch[-1]["id"]
                    await socket.send_json(batch)
                try:
                    # Waiting on the client is how a closed tab gets noticed.
                    await asyncio.wait_for(socket.receive_text(), POLL_SECONDS)
                except TimeoutError:
                    pass
        except WebSocketDisconnect:
            pass

    if WEB.is_dir():
        app.mount("/", StaticFiles(directory=WEB, html=True))
    return app


app = create_app()
