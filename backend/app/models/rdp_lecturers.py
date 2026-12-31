"""Module-scoped Guest Lecturer / Visiting Facilitator assignments."""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base_class import Base, TimestampMixin


class RDPGuestLecturerAssignment(Base, TimestampMixin):
    __tablename__ = "rdp_guest_lecturer_assignments"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "cohort_id",
            "module_id",
            name="uq_rdp_guest_lecturer_assignment",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    cohort_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("rdp_cohorts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    module_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("rdp_curriculum_modules.id", ondelete="CASCADE"), nullable=False, index=True
    )
    can_assess: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    can_upload_drafts: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    access_starts_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    access_expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    assigned_by_user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    user = relationship("User", foreign_keys=[user_id], lazy="selectin")
    cohort = relationship("RDPCohort", lazy="selectin")
    module = relationship("RDPCurriculumModule", lazy="selectin")
