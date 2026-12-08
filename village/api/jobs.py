"""Work the dashboard starts: one job at a time, in its own thread and event loop, so the server stays quick."""

import asyncio
import os
import threading
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from village.core.models import Event
from village.tools.lock import Busy


@dataclass
class Job:
    kind: str  # "plan" or "run"
    plan_id: int | None
    started: str
    finished: str | None = None
    ok: bool | None = None
    message: str = ""


Work = Callable[[Session, Job], Awaitable[str]]


def _now() -> str:
    return datetime.now(UTC).isoformat()


class Jobs:
    def __init__(self, engine: Engine):
        self.engine = engine
        self.current: Job | None = None
        self.last: Job | None = None
        self.again = threading.Event()  # the owner decided something while a run was going: look again
        self._guard = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._task: asyncio.Task | None = None
        self._thread: threading.Thread | None = None

    def start(self, kind: str, plan_id: int | None, work: Work) -> Job:
        with self._guard:
            if self.current:
                what = "planning" if self.current.kind == "plan" else f"running plan {self.current.plan_id}"
                raise Busy(f"the village is busy {what}; wait or stop it first")
            job = self.current = Job(kind, plan_id, _now())
            self.again.clear()
        self._thread = threading.Thread(target=self._main, args=(job, work), daemon=True, name=f"village-{kind}")
        self._thread.start()
        return job

    def _main(self, job: Job, work: Work) -> None:
        # Subprocesses need the proactor loop on Windows, whatever loop the web server chose.
        loop = asyncio.ProactorEventLoop() if os.name == "nt" else asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            with Session(self.engine) as session:
                self._record(session, "JOB_STARTED", job)
                try:
                    with self._guard:
                        self._loop, self._task = loop, loop.create_task(work(session, job))
                    job.message = loop.run_until_complete(self._task)
                    job.ok = True
                except asyncio.CancelledError:
                    job.ok, job.message = False, "stopped by the owner"
                except Exception as error:  # shown to the owner; the engine already saved what it could
                    job.ok, job.message = False, str(error) or repr(error)
                session.rollback()
                job.finished = _now()
                self._record(session, "JOB_FINISHED", job)
        finally:
            with self._guard:
                self.current, self.last, self._loop, self._task = None, job, None, None
            loop.close()

    def _record(self, session: Session, type: str, job: Job) -> None:
        session.add(Event(type=type, payload=asdict(job)))
        session.commit()

    def stop(self) -> bool:
        with self._guard:
            if not self._task:
                return False
            self._loop.call_soon_threadsafe(self._task.cancel)
            return True

    def wait(self, timeout: float = 30) -> None:
        """For tests: block until the current job is over."""
        if self._thread:
            self._thread.join(timeout)
