import os

from sqlalchemy import Engine, create_engine, event

DATABASE_URL = os.environ.get("VILLAGE_DATABASE_URL", "sqlite:///village.db")


def make_engine(url: str = DATABASE_URL) -> Engine:
    engine = create_engine(url)
    if engine.dialect.name == "sqlite":
        # SQLite ignores foreign keys unless asked on every connection.
        event.listen(engine, "connect", lambda conn, _: conn.execute("PRAGMA foreign_keys=ON"))
    return engine
