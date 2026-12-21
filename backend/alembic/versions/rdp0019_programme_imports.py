"""Store audit receipts for Programme Builder CSV imports."""

import sqlalchemy as sa

from alembic import op

revision = "rdp0019_programme_imports"
down_revision = "rdp0018_learning_resource_lifecycle"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "rdp_programme_imports",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("bundle_sha256", sa.String(64), nullable=False, unique=True),
        sa.Column("actor_user_id", sa.Integer(), nullable=False),
        sa.Column("programme_id", sa.Integer(), nullable=False),
        sa.Column("programme_slug", sa.String(255), nullable=False),
        sa.Column("version_id", sa.Integer(), nullable=False),
        sa.Column("row_counts", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("rdp_programme_imports")
