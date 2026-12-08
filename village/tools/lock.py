"""One dispatcher at a time, across processes: the CLI and the dashboard must never run plans together.

The operating system drops the lock when the process dies, so a crash never leaves it stuck.
"""

import os
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import Engine


class Busy(RuntimeError):
    pass


def lock_path(engine: Engine) -> Path | None:
    database = engine.url.database
    if engine.dialect.name != "sqlite" or not database or database == ":memory:":
        return None  # an in-memory database belongs to one process anyway
    return Path(database).resolve().with_name(Path(database).name + ".dispatch.lock")


@contextmanager
def dispatcher_lock(engine: Engine):
    path = lock_path(engine)
    if path is None:
        yield
        return
    handle = open(path, "a+b")
    try:
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as held:
            raise Busy("another process is already running a plan") from held
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    finally:
        handle.close()
