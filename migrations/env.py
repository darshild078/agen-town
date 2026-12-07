from logging.config import fileConfig

from alembic import context
from sqlalchemy import create_engine

from village.core.db import DATABASE_URL
from village.core.models import Base

fileConfig(context.config.config_file_name)

# Not make_engine: rebuilding a referenced SQLite table fails while foreign keys are enforced.
with create_engine(DATABASE_URL).connect() as connection:
    # render_as_batch: SQLite cannot ALTER most things in place.
    context.configure(connection=connection, target_metadata=Base.metadata, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()
