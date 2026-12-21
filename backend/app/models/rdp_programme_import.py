from sqlalchemy import JSON, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base_class import Base, TimestampMixin


class RDPProgrammeImport(Base, TimestampMixin):
    """Audit receipt for a committed create-only import, retained after draft deletion."""

    __tablename__ = "rdp_programme_imports"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    bundle_sha256: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    actor_user_id: Mapped[int] = mapped_column(Integer, nullable=False)
    programme_id: Mapped[int] = mapped_column(Integer, nullable=False)
    programme_slug: Mapped[str] = mapped_column(String(255), nullable=False)
    version_id: Mapped[int] = mapped_column(Integer, nullable=False)
    row_counts: Mapped[dict[str, int]] = mapped_column(JSON, nullable=False)
