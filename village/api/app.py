"""Dashboard API: what the engine saved, plus the owner's controls. The UI holds no logic of its own.

uv run uvicorn village.api.app:app

Local only and single user. Every change needs the X-Village header and a local origin, so no website
the owner visits can press these buttons for them (DNS rebinding is stopped by the host check).
"""

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from village.agents.claude_code import ClaudeCodeRunner
from village.agents.config import AgentConfig, latest_agent, seed_villagers
from village.agents.skills import text as skill_text
from village.agents.runner import Runner
from village.api.jobs import Job, Jobs
from village.core.db import make_engine
from village.core.models import Agent, Event, Plan, Task
from village.core.models import TaskStatus as S
from village.core.state import IllegalTransition, transition
from village.core.usage import all_usage, plan_usage, task_usage
from village.orchestrator.chief import create_plan, workers
from village.orchestrator.dispatcher import approve_plan, approve_task, cancel_task, recover, reject_task, run_plan
from village.orchestrator.run_task import Verify
from village.tools.git import git
from village.tools.lock import Busy, dispatcher_lock
from village.tools.sandbox import run_tests
from village.tools.worktree import (
    applied_ref,
    bases,
    branch_name,
    folder_problem,
    repos,
    start_of,
    worktree_path,
)

LOCAL_HOSTS = ["127.0.0.1", "localhost"]
POLL_SECONDS = 0.5
HISTORY = 200  # events a new viewer gets
AGENT_HISTORY = 400
DIFF_LIMIT = 200_000
MAX_NEW_FILES = 5000  # a folder bigger than this needs a .gitignore before the village commits it
WEB = Path(__file__).parents[2] / "web" / "dist"
# The last thing each kind of work says; after it the villager is free again.
FINISHED = {"RUN_FINISHED", "REVIEW_VERDICT", "REVIEW_FAILED", "MESSAGE_REPLIED", "PLAN_CREATED", "PLAN_FAILED",
            "TASK_BLOCKED"}  # fmt: skip


def _event(e: Event) -> dict:
    return {"id": e.id, "task_id": e.task_id, "agent": e.agent, "type": e.type, "payload": e.payload,
            "at": e.created_at.isoformat() + "Z"}  # fmt: skip


PHASES = {
    "TASK_ASSIGNED": None,
    "TESTS_STARTED": "testing",
    "TESTS_RUN": "testing",
    "RUN_FINISHED": None,
    "REVIEW_STARTED": "reviewing",
    "REVIEW_COMPLETED": None,
}


def _task(session: Session, task: Task, agents: dict[int, Agent]) -> dict:
    latest: dict[str, dict] = {}
    phase = None  # testing and reviewing happen inside one status, so the events say which
    for event in session.scalars(select(Event).where(Event.task_id == task.id).order_by(Event.id)):
        latest[event.type] = event.payload
        if event.type in PHASES:
            phase = PHASES[event.type]
    agent = agents.get(task.agent_id)
    review = latest.get("REVIEW_COMPLETED")
    return {
        "id": task.id,
        "title": task.title,
        "brief": task.brief,
        "status": task.status,
        "phase": phase if task.status in (S.RUNNING, S.IN_REVIEW) else None,
        "retries": task.retries,
        "agent": agent.name if agent else None,
        "profession": agent.config.get("profession") if agent else None,
        "depends_on": [d.id for d in task.dependencies],
        "summary": latest.get("RUN_FINISHED", {}).get("text"),
        "commit": latest.get("CHANGES_COMMITTED", {}).get("commit"),
        "review": review and {"verdict": review["verdict"], "findings": review["findings"]},
        "risks": (review or latest.get("APPROVAL_REQUIRED", {})).get("risks")
        or latest.get("APPROVAL_REQUIRED", {}).get("reasons", []),
        "merge_problem": latest.get("MERGE_FAILED", {}).get("reason") if task.status == S.FAILED else None,
        "outcome": latest.get("RUN_FINISHED", {}).get("outcome"),
        "ignored": latest.get("CHANGES_COMMITTED", {}).get("ignored", []),
        "tests": latest.get("TESTS_RUN"),
        "usage": task_usage(session, task.id),
    }


class Refused(Exception):
    """An owner action the engine will not do, with the reason in plain words."""


def git_root(path: Path) -> Path | None:
    found = git(path, "rev-parse", "--show-toplevel", check=False)
    return Path(found.stdout.strip()).resolve() if found.returncode == 0 else None


def full_path(text: str) -> Path:
    path = Path(text.strip().strip('"')).expanduser()
    if not path.is_absolute():
        raise Refused("Give the full path of the folder, for example C:\\Projects\\shop.")
    return path.resolve()


class NewPlan(BaseModel):
    workspace: str = Field(min_length=1, max_length=1000)
    goal: str = Field(min_length=1, max_length=4000)


class Folder(BaseModel):
    path: str = Field(min_length=1, max_length=1000)


class Reason(BaseModel):
    reason: str = Field(min_length=1, max_length=4000)


def owner(request: Request) -> None:
    """Only the dashboard may change things: a custom header cannot be sent cross-site without CORS."""
    origin = request.headers.get("origin")
    if request.headers.get("x-village") != "1" or (origin and urlsplit(origin).hostname not in LOCAL_HOSTS):
        raise HTTPException(403, "only the local dashboard can do this")


def create_app(engine: Engine | None = None, runner: Runner | None = None, verify: Verify = run_tests) -> FastAPI:
    engine = engine or make_engine()
    runner = runner or ClaudeCodeRunner()
    jobs = Jobs(engine)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        with Session(engine) as session:
            seed_villagers(session)
            session.commit()
            # A run cut off by a restart is failed now, unless the CLI is running plans right this moment.
            try:
                with dispatcher_lock(engine):
                    recover(session)
            except Busy:
                pass
        yield
        jobs.stop()

    app = FastAPI(title="AGENTOWN", lifespan=lifespan)
    app.state.jobs = jobs
    # No accounts, so refuse other host names: this stops a website reaching the API by DNS rebinding.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=LOCAL_HOSTS)

    @app.exception_handler(Refused)
    async def refused(_: Request, error: Refused) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status_code=409)

    def find(session: Session, model, key: int):
        item = session.get(model, key)
        if item is None:
            raise HTTPException(404, f"no {model.__name__.lower()} {key}")
        return item

    def start(kind: str, plan_id: int | None, work) -> dict:
        try:
            return vars(jobs.start(kind, plan_id, work))
        except Busy as busy:
            raise Refused(str(busy)) from busy

    def start_run(plan_id: int) -> dict:
        async def work(session: Session, job: Job) -> str:
            with dispatcher_lock(engine):
                while True:
                    jobs.again.clear()
                    reason = await run_plan(session, find(session, Plan, plan_id), runner, verify)
                    # The owner approved, rejected or retried something meanwhile: there may be more to do.
                    if not jobs.again.is_set():
                        return reason

        return start("run", plan_id, work)

    def carry_on(plan_id: int | None) -> None:
        """After an owner decision, keep the plan moving without another click."""
        if plan_id is None:
            return
        current = jobs.current
        if current and current.kind == "run" and current.plan_id == plan_id:
            jobs.again.set()
        elif current is None:
            try:
                start_run(plan_id)
            except Refused:
                pass  # something else started meanwhile; the owner can press Run later

    # ------------------------------------------------------------ reading

    @app.get("/api/plans")
    def plans() -> list[dict]:
        with Session(engine) as session:
            agents = {a.id: a for a in session.scalars(select(Agent))}
            return [
                {
                    "id": plan.id,
                    "goal": plan.goal,
                    "workspace": plan.workspace,
                    "base_branch": plan.base_branch
                    and ", ".join(f"{n}: {b}" if n else b for n, b in bases(plan.base_branch).items()),
                    "approved": plan.approved_at is not None,
                    "created": plan.created_at.isoformat() + "Z",
                    "usage": plan_usage(session, plan.id),
                    "tasks": [
                        _task(session, task, agents)
                        for task in session.scalars(select(Task).where(Task.plan_id == plan.id).order_by(Task.id))
                    ],
                }
                for plan in session.scalars(select(Plan).order_by(Plan.id.desc()).limit(20))
            ]

    @app.get("/api/usage")
    def usage() -> dict:
        with Session(engine) as session:
            return all_usage(session)

    @app.get("/api/job")
    def job() -> dict:
        return {"current": jobs.current and vars(jobs.current), "last": jobs.last and vars(jobs.last)}

    @app.get("/api/agents")
    def agents() -> list[dict]:
        busy = jobs.current is not None
        with Session(engine) as session:
            out = []
            for name, agent in {"Chief": latest_agent(session, "Chief"), **workers(session)}.items():
                config = AgentConfig.from_dict(agent.config)
                last = session.scalars(select(Event).where(Event.agent == name).order_by(Event.id.desc())).first()
                task = session.get(Task, last.task_id) if last and last.task_id else None
                out.append(
                    {
                        "name": name,
                        "version": agent.version,
                        "profession": config.profession,
                        "model": config.model,
                        "tools": list(config.tools),
                        "skills": [{"name": s, "installed": bool(skill_text(s))} for s in config.skills],
                        "can_write": config.can_write,
                        "working": busy and last is not None and last.type not in FINISHED,
                        "task": task and {"id": task.id, "title": task.title, "status": task.status},
                        "last": last and _event(last),
                    }
                )
            return out

    @app.get("/api/agents/{name}/events")
    def agent_events(name: str) -> list[dict]:
        with Session(engine) as session:
            query = select(Event).where(Event.agent == name).order_by(Event.id.desc()).limit(AGENT_HISTORY)
            return [_event(e) for e in reversed(session.scalars(query).all())]

    @app.get("/api/tasks/{task_id}/changes")
    def changes(task_id: int) -> dict:
        """What the task's villager changed: committed work, and edits still in progress in its workspace."""
        with Session(engine) as session:
            task = find(session, Task, task_id)
            plan = task.plan
            if plan is None or plan.base_branch is None:
                return {"source": "none", "files": [], "diff": "", "truncated": False}
            folder, branch = Path(plan.workspace), branch_name(task.id)
            commit = session.scalars(
                select(Event).where(Event.task_id == task.id, Event.type == "CHANGES_COMMITTED").order_by(Event.id.desc())
            ).first()
            wanted = bases(plan.base_branch)
        if not folder.is_dir():
            raise Refused(f"the project folder {folder} is gone")
        made = (commit.payload.get("commits") or {"": commit.payload["commit"]}) if commit else {}
        files: list[dict] = []
        parts: list[str] = []
        source = "none"
        for name, base in wanted.items():
            repo, workdir = folder / name, worktree_path(folder, task_id) / name
            prefix = f"{name}/" if name else ""
            flags = ["--no-ext-diff", f"--src-prefix=a/{prefix}", f"--dst-prefix=b/{prefix}"]

            def add(lines: str, committed: bool = True) -> None:
                for line in lines.splitlines():
                    if "\t" in line:
                        status, path = line.split("\t", 1)
                        files.append({"status": status, "path": prefix + path, "committed": committed})

            exists = lambda ref: git(repo, "rev-parse", "--verify", "--quiet", ref, check=False).returncode == 0
            ref = next((r for r in (f"refs/heads/{branch}", applied_ref(task_id)) if exists(r)), None)
            if ref:
                span = f"{start_of(repo, task_id, base)}...{ref}"
                source = "merged" if ref == applied_ref(task_id) else "branch"
                add(git(repo, "diff", "--name-status", "--no-renames", span).stdout)
                parts.append(git(repo, "diff", *flags, span).stdout)
            elif name in made:  # approved before approvals stopped making commits
                source = "merged"
                add(git(repo, "show", "--no-ext-diff", "--format=", "--name-status", made[name], check=False).stdout)
                parts.append(git(repo, "show", *flags, "--format=", made[name], check=False).stdout)
            if workdir.is_dir():
                source = "workspace" if source == "none" else source
                for line in git(workdir, "status", "--porcelain", "-uall").stdout.splitlines():
                    files.append({"status": line[:2].strip() or "M", "path": prefix + line[3:], "committed": False})
                parts.append(git(workdir, "diff", *flags, "HEAD").stdout)
                for path in git(workdir, "ls-files", "--others", "--exclude-standard").stdout.splitlines()[:30]:
                    parts.append(git(workdir, "diff", "--no-index", *flags, os.devnull, path, check=False).stdout)
        diff = "".join(parts)
        return {"source": source, "files": files, "diff": diff[:DIFF_LIMIT], "truncated": len(diff) > DIFF_LIMIT}

    @app.get("/api/folders")
    def folders(path: str = "") -> dict:
        """Browse the owner's folders to pick a project. Local only, like everything here."""
        here = full_path(path) if path else Path.home().resolve()
        if not here.is_dir():
            raise Refused("There is no such folder.")
        try:
            names = sorted(
                (e.name for e in os.scandir(here) if e.is_dir(follow_symlinks=False) and not e.name.startswith(".")),
                key=str.lower,
            )
        except PermissionError as denied:
            raise Refused("You do not have permission to open this folder.") from denied
        return {
            "path": str(here),
            "parent": str(here.parent) if here.parent != here else None,
            "folders": names[:500],
            "problem": folder_problem(here),
            "is_git": git_root(here) == here,
            "repos": [name for name in repos(here) if name],
        }

    # ------------------------------------------------------------ the owner's controls

    @app.post("/api/folders/git-init", dependencies=[Depends(owner)])
    def git_init(body: Folder) -> dict:
        """Make a plain folder into a repository, committing what is there, so the village has a base."""
        here = full_path(body.path)
        if not here.is_dir():
            raise Refused("There is no such folder.")
        if git_root(here) is not None:
            raise Refused("This folder is already inside a Git repository.")
        if repos(here):
            raise Refused("This folder already has Git repositories inside it; it can be used as it is.")
        count = 0
        for root, dirs, names in os.walk(here):
            dirs[:] = [d for d in dirs if d != ".git"]
            count += len(names)
            if count > MAX_NEW_FILES:
                raise Refused(
                    f"This folder has more than {MAX_NEW_FILES} files. Add a .gitignore (for example for "
                    "node_modules or .venv), or make the repository yourself."
                )
        git(here, "init", "-q", "-b", "main")
        git(here, "add", "-A")
        git(here, "commit", "-q", "--allow-empty", "-m", "Start: the folder as it was")
        return folders(str(here))

    @app.post("/api/plans", dependencies=[Depends(owner)], status_code=202)
    def new_plan(body: NewPlan) -> dict:
        workspace = full_path(body.workspace)
        if problem := folder_problem(workspace):
            raise Refused(problem)
        goal = body.goal.strip()

        async def work(session: Session, job: Job) -> str:
            plan = await create_plan(session, goal, workspace, runner)
            job.plan_id = plan.id
            session.commit()
            count = len(plan_tasks_ids(session, plan))
            return f"plan {plan.id} has {count} task{'' if count == 1 else 's'}, waiting for your approval"

        return start("plan", None, work)

    def plan_tasks_ids(session: Session, plan: Plan) -> list[int]:
        return list(session.scalars(select(Task.id).where(Task.plan_id == plan.id)))

    @app.post("/api/plans/{plan_id}/approve", dependencies=[Depends(owner)])
    def approve_and_run(plan_id: int) -> dict:
        with Session(engine) as session:
            approve_plan(session, find(session, Plan, plan_id))
        return start_run(plan_id)

    @app.post("/api/plans/{plan_id}/run", dependencies=[Depends(owner)])
    def run(plan_id: int) -> dict:
        with Session(engine) as session:
            if find(session, Plan, plan_id).approved_at is None:
                raise Refused("Approve the plan first.")
        return start_run(plan_id)

    @app.post("/api/stop", dependencies=[Depends(owner)])
    def stop() -> dict:
        if not jobs.stop():
            raise Refused("Nothing is running.")
        return {"stopping": True}

    def decide(task_id: int, action) -> dict:
        with Session(engine) as session:
            task = find(session, Task, task_id)
            try:
                action(session, task)
            except (IllegalTransition, ValueError, RuntimeError) as refused:
                session.rollback()
                raise Refused(str(refused)) from refused
            result = {"id": task.id, "status": task.status}
            plan_id = task.plan_id
        if result["status"] in (S.READY, S.DONE):
            carry_on(plan_id)
        return result

    @app.post("/api/tasks/{task_id}/approve", dependencies=[Depends(owner)])
    def approve(task_id: int) -> dict:
        return decide(task_id, lambda session, task: approve_task(session, task, verify))

    @app.post("/api/tasks/{task_id}/reject", dependencies=[Depends(owner)])
    def reject(task_id: int, body: Reason) -> dict:
        return decide(task_id, lambda session, task: reject_task(session, task, body.reason))

    @app.post("/api/tasks/{task_id}/retry", dependencies=[Depends(owner)])
    def retry(task_id: int) -> dict:
        def again(session: Session, task: Task) -> None:
            if task.status != S.FAILED:
                raise ValueError(f"only a failed task can be retried, this one is {task.status}")
            transition(task, S.READY)
            session.commit()

        return decide(task_id, again)

    @app.post("/api/tasks/{task_id}/cancel", dependencies=[Depends(owner)])
    def cancel(task_id: int) -> dict:
        return decide(task_id, lambda session, task: cancel_task(session, task))

    # ------------------------------------------------------------ live events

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
                if batch := await asyncio.to_thread(events_after, after):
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
