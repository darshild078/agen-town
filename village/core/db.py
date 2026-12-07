import os

from sqlalchemy import Engine, create_engine, event

DATABASE_URL = os.environ.get("VILLAGE_DATABASE_URL", "sqlite:///village.db")


def make_engine(url: str = DATABASE_URL) -> Engine:
    engine = create_engine(url)
    if engine.dialect.name == "sqlite":
        def setup(conn, _) -> None:
            conn.execute("PRAGMA foreign_keys=ON")  # SQLite ignores foreign keys unless asked
            conn.execute("PRAGMA journal_mode=WAL")  # lets the dashboard read while a run writes

        event.listen(engine, "connect", setup)
    return engine
