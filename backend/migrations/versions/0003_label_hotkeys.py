"""Add project-scoped keyboard shortcuts to labels."""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("labels", sa.Column("hotkey", sa.String(1), nullable=True))
    op.create_unique_constraint("uq_labels_project_id_hotkey", "labels", ["project_id", "hotkey"])


def downgrade():
    op.drop_constraint("uq_labels_project_id_hotkey", "labels", type_="unique")
    op.drop_column("labels", "hotkey")
