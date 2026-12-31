"""Add module-scoped guest lecturer assignments table."""

import sqlalchemy as sa
from alembic import op

revision = "rdp0020_guest_lecturers"
down_revision = "rdp0019_programme_imports"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "rdp_guest_lecturer_assignments",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("cohort_id", sa.Integer(), sa.ForeignKey("rdp_cohorts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("module_id", sa.Integer(), sa.ForeignKey("rdp_curriculum_modules.id", ondelete="CASCADE"), nullable=False),
        sa.Column("can_assess", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("can_upload_drafts", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("access_starts_at", sa.DateTime(), nullable=True),
        sa.Column("access_expires_at", sa.DateTime(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("assigned_by_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("user_id", "cohort_id", "module_id", name="uq_rdp_guest_lecturer_assignment"),
    )
    op.create_index("ix_rdp_guest_lecturer_assignments_user_id", "rdp_guest_lecturer_assignments", ["user_id"])
    op.create_index("ix_rdp_guest_lecturer_assignments_cohort_id", "rdp_guest_lecturer_assignments", ["cohort_id"])
    op.create_index("ix_rdp_guest_lecturer_assignments_module_id", "rdp_guest_lecturer_assignments", ["module_id"])


def downgrade():
    op.drop_index("ix_rdp_guest_lecturer_assignments_module_id", table_name="rdp_guest_lecturer_assignments")
    op.drop_index("ix_rdp_guest_lecturer_assignments_cohort_id", table_name="rdp_guest_lecturer_assignments")
    op.drop_index("ix_rdp_guest_lecturer_assignments_user_id", table_name="rdp_guest_lecturer_assignments")
    op.drop_table("rdp_guest_lecturer_assignments")
