"""event agent

Revision ID: 4b8d2f6a9c11
Revises: 9221f25afe17
Create Date: 2026-12-08 18:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '4b8d2f6a9c11'
down_revision: Union[str, Sequence[str], None] = '9221f25afe17'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('events', schema=None) as batch_op:
        batch_op.add_column(sa.Column('agent', sa.String(), nullable=True))
    # Older events: a run says who acted, and planning was always the Chief.
    op.execute(
        "UPDATE events SET agent = (SELECT agents.name FROM runs JOIN agents ON agents.id = runs.agent_id "
        "WHERE runs.id = events.run_id) WHERE run_id IS NOT NULL"
    )
    op.execute(
        "UPDATE events SET agent = 'Chief' "
        "WHERE type IN ('PLAN_REQUESTED', 'PLAN_CREATED', 'PLAN_REJECTED', 'PLAN_FAILED')"
    )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('events', schema=None) as batch_op:
        batch_op.drop_column('agent')
