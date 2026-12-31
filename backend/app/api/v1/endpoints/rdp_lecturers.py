"""Module-scoped Guest Lecturer / Visiting Facilitator management and portal APIs.

Design principles (standard LMS least-privilege):
- Guest lecturers can access ONLY their actively assigned, non-expired modules.
- They can read both participant and staff/facilitator materials inside the
  protected watermarked reader (no access to other modules or cohorts).
- When `can_upload_drafts` is enabled on an assignment, they can upload
  supplementary PDF/DOCX slides or readings into that module ONLY; uploads are
  always saved as `is_published = False` (unpublished draft) until Admin
  reviews and publishes them in Learning Documents.
- When `can_assess` is enabled on an assignment, they can view and review
  participant curriculum submissions and submit rubric evaluations ONLY for
  that assigned cohort & module, while Admin retains final completion sign-off
  and certificate issuance.
"""
from __future__ import annotations

import json
import re
import secrets
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_active_admin, get_current_rdp_lecturer
from app.auth.jwt import create_password_reset_token
from app.auth.password import hash_password
from app.core.config import settings
from app.db.session import get_db
from app.models.rdp import RDPCohort, RDPEnrollment, RDPProgrammeEvent
from app.models.rdp_completion import (
    RDPAssessmentCriterion,
    RDPAssessmentEvaluation,
    RDPCurriculumProgress,
)
from app.models.rdp_curriculum import RDPCurriculumItem, RDPCurriculumModule
from app.models.rdp_learning_resources import RDPLearningResource, RDPLearningResourceAudit
from app.models.rdp_lecturers import RDPGuestLecturerAssignment
from app.models.user import User
from app.services.email import send_email
from app.services.rdp_protected_files import MAX_BYTES, create_file, mime_for_key, read_path, root_dir

router = APIRouter(prefix="/rdp", tags=["guest-lecturers"])
Db = Annotated[AsyncSession, Depends(get_db)]
Admin = Annotated[User, Depends(get_current_active_admin)]
Lecturer = Annotated[User, Depends(get_current_rdp_lecturer)]


class AssignGuestLecturerIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=255)
    email: EmailStr
    cohort_id: int = Field(gt=0)
    module_ids: list[int] = Field(min_length=1, max_length=20)
    can_assess: bool = False
    can_upload_drafts: bool = True
    access_starts_at: datetime | None = None
    access_expires_at: datetime | None = None
    notes: str | None = Field(default=None, max_length=2000)
    send_invite_email: bool = True


class UpdateAssignmentIn(BaseModel):
    can_assess: bool | None = None
    can_upload_drafts: bool | None = None
    is_active: bool | None = None
    access_starts_at: datetime | None = None
    access_expires_at: datetime | None = None
    clear_expiry: bool = False
    notes: str | None = Field(default=None, max_length=2000)


class LecturerStatusIn(BaseModel):
    is_active: bool


class LecturerReviewIn(BaseModel):
    status: Literal["reviewed", "needs_work"]
    feedback: str = Field(min_length=5, max_length=10000)


class LecturerEvaluationIn(BaseModel):
    criterion_id: int = Field(gt=0)
    score: int = Field(ge=0, le=1000)
    evidence: str = Field(min_length=10, max_length=15000)
    feedback: str = Field(min_length=5, max_length=10000)


def _normalize_naive_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.replace(tzinfo=None)
    return dt


def _is_assignment_currently_valid(a: RDPGuestLecturerAssignment, now: datetime) -> bool:
    if not a.is_active:
        return False
    if a.access_starts_at is not None and a.access_starts_at > now:
        return False
    if a.access_expires_at is not None and a.access_expires_at < now:
        return False
    return True


def _serialize_assignment(a: RDPGuestLecturerAssignment, now: datetime) -> dict:
    return {
        "id": a.id,
        "user_id": a.user_id,
        "cohort_id": a.cohort_id,
        "cohort_label": a.cohort.label if a.cohort else f"Cohort #{a.cohort_id}",
        "cohort_slug": a.cohort.slug if a.cohort else "",
        "programme_version_id": a.cohort.programme_version_id if a.cohort else None,
        "module_id": a.module_id,
        "module_sequence": a.module.sequence_number if a.module else 0,
        "module_title": a.module.title if a.module else f"Module #{a.module_id}",
        "can_assess": a.can_assess,
        "can_upload_drafts": a.can_upload_drafts,
        "is_active": a.is_active,
        "currently_valid": _is_assignment_currently_valid(a, now),
        "access_starts_at": a.access_starts_at.isoformat() if a.access_starts_at else None,
        "access_expires_at": a.access_expires_at.isoformat() if a.access_expires_at else None,
        "notes": a.notes,
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


def _resource_meta(r: RDPLearningResource) -> dict:
    return {
        "id": r.id,
        "programme_version_id": r.programme_version_id,
        "module_id": r.module_id,
        "resource_code": r.resource_code,
        "title": r.title,
        "audience": r.audience,
        "original_filename": r.original_filename,
        "size_bytes": r.size_bytes,
        "sha256": r.sha256,
        "is_published": r.is_published,
        "is_archived": r.is_archived,
        "file_revision": r.file_revision,
    }


async def _send_lecturer_invite(user: User, cohort_label: str, module_titles: list[str]) -> tuple[str, bool]:
    token = create_password_reset_token(subject=user.email)
    base_url = settings.FRONTEND_URL.rstrip("/")
    invite_url = f"{base_url}/set-password?token={token}"
    login_url = f"{base_url}/lecturer/login"
    modules_html = "".join(f"<li>{title}</li>" for title in module_titles)
    html = (
        f"<p>Hello {user.full_name or user.email},</p>"
        f"<p>You have been invited as a <strong>Guest Lecturer</strong> for <strong>{cohort_label}</strong> "
        f"on the Ungozu R &amp; D Researcher Development Programme.</p>"
        f"<p><strong>Assigned module(s):</strong></p><ul>{modules_html}</ul>"
        f"<p>Step 1 — Set your password using this secure link:</p>"
        f"<p><a href=\"{invite_url}\">{invite_url}</a></p>"
        f"<p>Step 2 — Sign in to the Guest Lecturer Portal:</p>"
        f"<p><a href=\"{login_url}\">{login_url}</a></p>"
        f"<p>Your assigned module materials open inside the protected watermarked reader, "
        f"and any supplementary slides you upload are saved as drafts for programme administrator review.</p>"
    )
    plain = (
        f"Hello {user.full_name or user.email},\n\n"
        f"You have been invited as a Guest Lecturer for {cohort_label}.\n"
        f"Assigned module(s): {', '.join(module_titles)}\n\n"
        f"1. Set your password: {invite_url}\n"
        f"2. Sign in to the Guest Lecturer Portal: {login_url}\n"
    )
    sent = await send_email(
        to=user.email,
        subject=f"Guest Lecturer Invitation — {cohort_label} (Ungozu RDP)",
        html_body=html,
        plain_body=plain,
    )
    return invite_url, sent


async def _active_assignments_for(db: AsyncSession, user_id: int) -> list[RDPGuestLecturerAssignment]:
    now = datetime.utcnow()
    rows = (
        await db.execute(
            select(RDPGuestLecturerAssignment)
            .where(
                RDPGuestLecturerAssignment.user_id == user_id,
                RDPGuestLecturerAssignment.is_active.is_(True),
                or_(
                    RDPGuestLecturerAssignment.access_starts_at.is_(None),
                    RDPGuestLecturerAssignment.access_starts_at <= now,
                ),
                or_(
                    RDPGuestLecturerAssignment.access_expires_at.is_(None),
                    RDPGuestLecturerAssignment.access_expires_at >= now,
                ),
            )
            .order_by(RDPGuestLecturerAssignment.cohort_id, RDPGuestLecturerAssignment.module_id)
        )
    ).scalars().all()
    return list(rows)


# ---------------------------------------------------------------------------
# ADMIN ENDPOINTS (proxied via /api/rdp-admin/lecturers...)
# ---------------------------------------------------------------------------

@router.get("/admin/lecturers")
async def admin_list_guest_lecturers(db: Db, admin: Admin):
    now = datetime.utcnow()
    assignments = (
        await db.execute(
            select(RDPGuestLecturerAssignment).order_by(
                RDPGuestLecturerAssignment.created_at.desc(),
                RDPGuestLecturerAssignment.id.desc(),
            )
        )
    ).scalars().all()

    by_user: dict[int, dict] = {}
    for a in assignments:
        u = a.user
        if u is None:
            continue
        if u.id not in by_user:
            by_user[u.id] = {
                "user_id": u.id,
                "full_name": u.full_name or u.email,
                "email": u.email,
                "role": u.role,
                "is_active": u.is_active,
                "assignments": [],
            }
        by_user[u.id]["assignments"].append(_serialize_assignment(a, now))

    # Also return cohorts with their curriculum modules so the admin assignment form is self-contained.
    cohorts = (
        await db.execute(select(RDPCohort).order_by(RDPCohort.start_date.desc(), RDPCohort.id.desc()))
    ).scalars().all()
    version_ids = [c.programme_version_id for c in cohorts if c.programme_version_id is not None]
    modules_by_version: dict[int, list[dict]] = {}
    if version_ids:
        mods = (
            await db.execute(
                select(RDPCurriculumModule)
                .where(RDPCurriculumModule.programme_version_id.in_(version_ids))
                .order_by(RDPCurriculumModule.programme_version_id, RDPCurriculumModule.sequence_number)
            )
        ).scalars().all()
        for m in mods:
            modules_by_version.setdefault(m.programme_version_id, []).append(
                {
                    "id": m.id,
                    "sequence_number": m.sequence_number,
                    "title": m.title,
                    "status": m.status,
                }
            )

    cohort_options = [
        {
            "id": c.id,
            "label": c.label,
            "slug": c.slug,
            "status": c.status,
            "programme_version_id": c.programme_version_id,
            "modules": modules_by_version.get(c.programme_version_id, []) if c.programme_version_id else [],
        }
        for c in cohorts
        if c.programme_version_id is not None
    ]

    return {
        "lecturers": list(by_user.values()),
        "cohorts": cohort_options,
    }


@router.post("/admin/lecturers", status_code=201)
async def admin_assign_guest_lecturer(payload: AssignGuestLecturerIn, db: Db, admin: Admin):
    cohort = await db.get(RDPCohort, payload.cohort_id)
    if cohort is None or cohort.programme_version_id is None:
        raise HTTPException(404, "Cohort or its programme version was not found.")

    unique_module_ids = list(dict.fromkeys(payload.module_ids))
    modules = (
        await db.execute(
            select(RDPCurriculumModule).where(
                RDPCurriculumModule.id.in_(unique_module_ids),
                RDPCurriculumModule.programme_version_id == cohort.programme_version_id,
            )
        )
    ).scalars().all()
    if len(modules) != len(unique_module_ids):
        raise HTTPException(422, "One or more selected modules do not belong to this cohort's programme version.")

    starts_at = _normalize_naive_utc(payload.access_starts_at)
    expires_at = _normalize_naive_utc(payload.access_expires_at)
    if starts_at and expires_at and expires_at <= starts_at:
        raise HTTPException(422, "Access expiry date must be after the start date.")

    email_norm = payload.email.strip().lower()
    user = (await db.execute(select(User).where(User.email == email_norm))).scalar_one_or_none()
    if user is None:
        user = User(
            email=email_norm,
            full_name=payload.full_name.strip(),
            hashed_password=hash_password(secrets.token_urlsafe(24)),
            role="guest_lecturer",
            is_active=True,
            is_admin=False,
        )
        db.add(user)
        await db.flush()
    else:
        if not user.full_name and payload.full_name.strip():
            user.full_name = payload.full_name.strip()
        if not user.is_active:
            user.is_active = True

    created_or_updated: list[RDPGuestLecturerAssignment] = []
    for mod in modules:
        existing = (
            await db.execute(
                select(RDPGuestLecturerAssignment).where(
                    RDPGuestLecturerAssignment.user_id == user.id,
                    RDPGuestLecturerAssignment.cohort_id == cohort.id,
                    RDPGuestLecturerAssignment.module_id == mod.id,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            assignment = RDPGuestLecturerAssignment(
                user_id=user.id,
                cohort_id=cohort.id,
                module_id=mod.id,
                can_assess=payload.can_assess,
                can_upload_drafts=payload.can_upload_drafts,
                is_active=True,
                access_starts_at=starts_at,
                access_expires_at=expires_at,
                notes=payload.notes.strip() if payload.notes else None,
                assigned_by_user_id=admin.id,
            )
            db.add(assignment)
            created_or_updated.append(assignment)
        else:
            existing.can_assess = payload.can_assess
            existing.can_upload_drafts = payload.can_upload_drafts
            existing.is_active = True
            existing.access_starts_at = starts_at
            existing.access_expires_at = expires_at
            existing.notes = payload.notes.strip() if payload.notes else existing.notes
            existing.assigned_by_user_id = admin.id
            created_or_updated.append(existing)

    # Snapshot values BEFORE commit so AsyncSession expiration never triggers lazy loads.
    user_id = user.id
    user_email = user.email
    user_full_name = user.full_name or user.email
    cohort_label = cohort.label
    module_titles = [
        f"Module {m.sequence_number}: {m.title}"
        for m in sorted(modules, key=lambda x: x.sequence_number)
    ]

    await db.flush()
    assignment_ids = [a.id for a in created_or_updated]
    await db.commit()

    refreshed_assignments = (
        await db.execute(
            select(RDPGuestLecturerAssignment).where(
                RDPGuestLecturerAssignment.id.in_(assignment_ids)
            )
        )
    ).scalars().all()
    refreshed_user = await db.get(User, user_id)

    invite_url = ""
    email_sent = False
    if payload.send_invite_email and refreshed_user is not None:
        invite_url, email_sent = await _send_lecturer_invite(refreshed_user, cohort_label, module_titles)
    else:
        token = create_password_reset_token(subject=user_email)
        invite_url = f"{settings.FRONTEND_URL.rstrip('/')}/set-password?token={token}"

    now = datetime.utcnow()
    return {
        "user_id": user_id,
        "full_name": user_full_name,
        "email": user_email,
        "invite_url": invite_url,
        "email_sent": email_sent,
        "assignments": [_serialize_assignment(a, now) for a in refreshed_assignments],
    }


@router.put("/admin/lecturers/assignments/{assignment_id}")
async def admin_update_assignment(assignment_id: int, payload: UpdateAssignmentIn, db: Db, admin: Admin):
    assignment = await db.get(RDPGuestLecturerAssignment, assignment_id)
    if assignment is None:
        raise HTTPException(404, "Guest lecturer assignment not found.")
    if payload.can_assess is not None:
        assignment.can_assess = payload.can_assess
    if payload.can_upload_drafts is not None:
        assignment.can_upload_drafts = payload.can_upload_drafts
    if payload.is_active is not None:
        assignment.is_active = payload.is_active
    if payload.access_starts_at is not None:
        assignment.access_starts_at = _normalize_naive_utc(payload.access_starts_at)
    if payload.clear_expiry:
        assignment.access_expires_at = None
    elif payload.access_expires_at is not None:
        assignment.access_expires_at = _normalize_naive_utc(payload.access_expires_at)
    if assignment.access_starts_at and assignment.access_expires_at and assignment.access_expires_at <= assignment.access_starts_at:
        raise HTTPException(422, "Access expiry date must be after the start date.")
    if payload.notes is not None:
        assignment.notes = payload.notes.strip() or None
    await db.commit()
    refreshed = (
        await db.execute(
            select(RDPGuestLecturerAssignment).where(RDPGuestLecturerAssignment.id == assignment_id)
        )
    ).scalar_one()
    return _serialize_assignment(refreshed, datetime.utcnow())


@router.delete("/admin/lecturers/assignments/{assignment_id}", status_code=204)
async def admin_delete_assignment(assignment_id: int, db: Db, admin: Admin):
    assignment = await db.get(RDPGuestLecturerAssignment, assignment_id)
    if assignment is None:
        raise HTTPException(404, "Guest lecturer assignment not found.")
    await db.delete(assignment)
    await db.commit()


@router.post("/admin/lecturers/{user_id}/resend-invite")
async def admin_resend_lecturer_invite(user_id: int, db: Db, admin: Admin):
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "Guest lecturer user not found.")
    assignments = (
        await db.execute(
            select(RDPGuestLecturerAssignment).where(RDPGuestLecturerAssignment.user_id == user.id)
        )
    ).scalars().all()
    if not assignments:
        raise HTTPException(404, "This user has no guest lecturer assignments.")
    cohort_label = assignments[0].cohort.label if assignments[0].cohort else "Ungozu RDP"
    module_titles = [
        f"Module {a.module.sequence_number}: {a.module.title}"
        for a in assignments
        if a.module is not None
    ]
    invite_url, email_sent = await _send_lecturer_invite(user, cohort_label, module_titles)
    return {"invite_url": invite_url, "email_sent": email_sent}


@router.put("/admin/lecturers/{user_id}/status")
async def admin_set_lecturer_status(user_id: int, payload: LecturerStatusIn, db: Db, admin: Admin):
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found.")
    if user.is_admin:
        raise HTTPException(409, "Cannot modify administrator account status from Guest Lecturers.")
    user.is_active = payload.is_active
    await db.commit()
    return {"user_id": user_id, "is_active": payload.is_active}


# ---------------------------------------------------------------------------
# GUEST LECTURER PORTAL ENDPOINTS (proxied via /api/rdp-lecturer/...)
# ---------------------------------------------------------------------------

@router.get("/lecturer/dashboard")
async def lecturer_dashboard(db: Db, lecturer: Lecturer):
    now = datetime.utcnow()
    assignments = await _active_assignments_for(db, lecturer.id)
    if not assignments:
        raise HTTPException(403, "No active module assignments found.")

    module_ids = list({a.module_id for a in assignments})
    cohort_ids = list({a.cohort_id for a in assignments})
    version_ids = list({a.cohort.programme_version_id for a in assignments if a.cohort and a.cohort.programme_version_id})

    items = (
        await db.execute(
            select(RDPCurriculumItem)
            .where(RDPCurriculumItem.module_id.in_(module_ids), RDPCurriculumItem.status == "active")
            .order_by(RDPCurriculumItem.module_id, RDPCurriculumItem.sequence_number)
        )
    ).scalars().all()
    items_by_module: dict[int, list[dict]] = {}
    for item in items:
        items_by_module.setdefault(item.module_id, []).append(
            {
                "id": item.id,
                "module_id": item.module_id,
                "sequence_number": item.sequence_number,
                "item_type": item.item_type,
                "title": item.title,
                "description": item.description,
                "instructions": item.instructions,
                "estimated_minutes": item.estimated_minutes,
                "completion_required": item.completion_required,
            }
        )

    criteria_by_version: dict[int, list[dict]] = {}
    if version_ids:
        criteria = (
            await db.execute(
                select(RDPAssessmentCriterion)
                .where(RDPAssessmentCriterion.programme_version_id.in_(version_ids))
                .order_by(RDPAssessmentCriterion.sort_order, RDPAssessmentCriterion.id)
            )
        ).scalars().all()
        for c in criteria:
            criteria_by_version.setdefault(c.programme_version_id, []).append(
                {
                    "id": c.id,
                    "code": c.code,
                    "title": c.title,
                    "description": c.description,
                    "category": c.category,
                    "max_score": c.max_score,
                    "pass_score": c.pass_score,
                    "required": c.required,
                }
            )

    events = (
        await db.execute(
            select(RDPProgrammeEvent)
            .where(
                RDPProgrammeEvent.cohort_id.in_(cohort_ids),
                RDPProgrammeEvent.is_published.is_(True),
            )
            .order_by(RDPProgrammeEvent.starts_at.asc())
        )
    ).scalars().all()

    enriched_assignments = []
    for a in assignments:
        mod = a.module
        ver_id = a.cohort.programme_version_id if a.cohort else None
        enriched_assignments.append(
            {
                **_serialize_assignment(a, now),
                "module_summary": mod.summary if mod else None,
                "learning_outcomes": mod.learning_outcomes if mod else None,
                "completion_criteria": mod.completion_criteria if mod else None,
                "curriculum_items": items_by_module.get(a.module_id, []),
                "assessment_criteria": criteria_by_version.get(ver_id, []) if ver_id else [],
            }
        )

    return {
        "lecturer": {
            "id": lecturer.id,
            "full_name": lecturer.full_name or lecturer.email,
            "email": lecturer.email,
        },
        "assignments": enriched_assignments,
        "events": [
            {
                "id": e.id,
                "cohort_id": e.cohort_id,
                "title": e.title,
                "event_type": e.event_type,
                "starts_at": e.starts_at.isoformat(),
                "ends_at": e.ends_at.isoformat() if e.ends_at else None,
                "delivery_mode": e.delivery_mode,
                "meeting_url": e.meeting_url,
                "description": e.description,
            }
            for e in events
        ],
    }


@router.get("/lecturer/resources")
async def lecturer_list_resources(db: Db, lecturer: Lecturer):
    assignments = await _active_assignments_for(db, lecturer.id)
    module_ids = list({a.module_id for a in assignments})
    if not module_ids:
        return []
    # Guest lecturers see BOTH participant and staff/facilitator resources for their assigned modules ONLY,
    # including unpublished drafts (e.g. supplementary slides awaiting Admin approval).
    rows = (
        await db.execute(
            select(RDPLearningResource)
            .where(
                RDPLearningResource.module_id.in_(module_ids),
                RDPLearningResource.is_archived.is_(False),
            )
            .order_by(RDPLearningResource.module_id, RDPLearningResource.resource_code)
        )
    ).scalars().all()
    return [_resource_meta(r) for r in rows]


@router.get("/lecturer/resources/{resource_id}/download")
async def lecturer_download_resource(resource_id: int, db: Db, lecturer: Lecturer):
    assignments = await _active_assignments_for(db, lecturer.id)
    allowed_module_ids = {a.module_id for a in assignments}
    resource = await db.get(RDPLearningResource, resource_id)
    if (
        resource is None
        or resource.is_archived
        or resource.module_id not in allowed_module_ids
    ):
        raise HTTPException(404, "Learning resource not found in your assigned modules.")
    path = read_path(resource.storage_key)
    if not path.is_file():
        raise HTTPException(404, "Stored document is unavailable.")
    return FileResponse(
        path,
        media_type=mime_for_key(resource.storage_key),
        filename=resource.original_filename.replace("/", "_").replace("\\", "_"),
    )


@router.post("/lecturer/resources/upload", status_code=201)
async def lecturer_upload_draft_resource(
    db: Db,
    lecturer: Lecturer,
    module_id: int,
    title: str,
    original_filename: str,
    request: Request,
    audience: str = "participant",
):
    if audience not in {"participant", "staff"}:
        raise HTTPException(422, "Audience must be participant or staff.")
    clean_title = title.strip()
    if len(clean_title) < 3 or len(clean_title) > 255:
        raise HTTPException(422, "Title must be between 3 and 255 characters.")
    if not re.match(r"^[^/\\\x00-\x1f]+\.(docx|pdf)$", original_filename, re.IGNORECASE):
        raise HTTPException(422, "Only PDF or DOCX files are supported.")

    assignments = await _active_assignments_for(db, lecturer.id)
    matching = [a for a in assignments if a.module_id == module_id and a.can_upload_drafts]
    if not matching:
        raise HTTPException(403, "You do not have draft upload permission for this module.")

    module = await db.get(RDPCurriculumModule, module_id)
    if module is None:
        raise HTTPException(404, "Assigned module not found.")

    buffer = bytearray()
    async for chunk in request.stream():
        if len(buffer) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "File exceeds maximum size (15 MiB).")
        buffer.extend(chunk)
    content = bytes(buffer)
    if not content:
        raise HTTPException(400, "Uploaded file is empty.")

    slug_base = re.sub(r"[^a-z0-9]+", "-", clean_title.lower()).strip("-")[:45] or "slides"
    resource_code = f"guest-m{module.sequence_number}-{slug_base}-{secrets.token_hex(3)}"

    key, checksum, length = create_file(content, original_filename)
    obj = RDPLearningResource(
        programme_version_id=module.programme_version_id,
        module_id=module.id,
        resource_code=resource_code,
        title=clean_title,
        audience=audience,
        original_filename=original_filename,
        storage_key=key,
        sha256=checksum,
        size_bytes=length,
        is_published=False,  # ALWAYS unpublished draft until Admin reviews and publishes!
    )
    db.add(obj)
    try:
        await db.flush()
        db.add(
            RDPLearningResourceAudit(
                resource_id=obj.id,
                action="lecturer_draft_upload",
                actor_user_id=lecturer.id,
                details_json=json.dumps(
                    {
                        "lecturer_email": lecturer.email,
                        "lecturer_name": lecturer.full_name,
                        "module_id": module.id,
                        "original_filename": original_filename,
                        "status": "draft_pending_admin_review",
                    }
                ),
            )
        )
        await db.commit()
        await db.refresh(obj)
    except IntegrityError as e:
        await db.rollback()
        (root_dir() / key).unlink(missing_ok=True)
        raise HTTPException(409, "Could not save resource due to a code conflict. Please retry.") from e
    except BaseException:
        await db.rollback()
        (root_dir() / key).unlink(missing_ok=True)
        raise

    return _resource_meta(obj)


# ---------------------------------------------------------------------------
# MODULE-SCOPED ASSESSMENTS (ONLY when can_assess=True on assignment)
# ---------------------------------------------------------------------------

async def _require_assessment_assignment(
    db: AsyncSession, lecturer_id: int, cohort_id: int, module_id: int
) -> RDPGuestLecturerAssignment:
    assignments = await _active_assignments_for(db, lecturer_id)
    match = next(
        (
            a
            for a in assignments
            if a.cohort_id == cohort_id and a.module_id == module_id and a.can_assess
        ),
        None,
    )
    if match is None:
        raise HTTPException(403, "Assessment permission is not enabled for this module.")
    return match


@router.get("/lecturer/assessments/{cohort_id}/{module_id}")
async def lecturer_module_assessments(cohort_id: int, module_id: int, db: Db, lecturer: Lecturer):
    assignment = await _require_assessment_assignment(db, lecturer.id, cohort_id, module_id)
    cohort = assignment.cohort
    if cohort is None or cohort.programme_version_id is None:
        raise HTTPException(404, "Cohort version not found.")

    items = (
        await db.execute(
            select(RDPCurriculumItem)
            .where(RDPCurriculumItem.module_id == module_id, RDPCurriculumItem.status == "active")
            .order_by(RDPCurriculumItem.sequence_number)
        )
    ).scalars().all()
    item_ids = [i.id for i in items]

    enrollments = (
        await db.execute(
            select(RDPEnrollment)
            .where(
                RDPEnrollment.cohort_id == cohort_id,
                RDPEnrollment.status.in_(["active_payment_plan", "active_paid", "completed"]),
            )
            .order_by(RDPEnrollment.id.asc())
        )
    ).scalars().all()
    enrollment_ids = [e.id for e in enrollments]

    progress_rows = []
    if item_ids and enrollment_ids:
        progress_rows = (
            await db.execute(
                select(RDPCurriculumProgress).where(
                    RDPCurriculumProgress.enrollment_id.in_(enrollment_ids),
                    RDPCurriculumProgress.item_id.in_(item_ids),
                )
            )
        ).scalars().all()
    progress_by_pair = {(p.enrollment_id, p.item_id): p for p in progress_rows}

    criteria = (
        await db.execute(
            select(RDPAssessmentCriterion)
            .where(RDPAssessmentCriterion.programme_version_id == cohort.programme_version_id)
            .order_by(RDPAssessmentCriterion.sort_order, RDPAssessmentCriterion.id)
        )
    ).scalars().all()

    evaluations = []
    if enrollment_ids:
        evaluations = (
            await db.execute(
                select(RDPAssessmentEvaluation)
                .where(RDPAssessmentEvaluation.enrollment_id.in_(enrollment_ids))
                .order_by(RDPAssessmentEvaluation.id.desc())
            )
        ).scalars().all()
    latest_eval: dict[tuple[int, int], RDPAssessmentEvaluation] = {}
    for ev in evaluations:
        latest_eval.setdefault((ev.enrollment_id, ev.criterion_id), ev)

    participants = []
    for e in enrollments:
        full_name = (e.application.full_name if e.application else None) or (e.user.full_name if e.user else f"Participant #{e.id}")
        item_submissions = []
        for it in items:
            prog = progress_by_pair.get((e.id, it.id))
            item_submissions.append(
                {
                    "item_id": it.id,
                    "title": it.title,
                    "item_type": it.item_type,
                    "status": prog.status if prog else "not_started",
                    "evidence": prog.evidence if prog else None,
                    "reviewed_feedback": prog.reviewed_feedback if prog else None,
                    "submitted_at": prog.submitted_at.isoformat() if prog and prog.submitted_at else None,
                    "reviewed_at": prog.reviewed_at.isoformat() if prog and prog.reviewed_at else None,
                }
            )
        evals_out = []
        for c in criteria:
            ev = latest_eval.get((e.id, c.id))
            evals_out.append(
                {
                    "criterion_id": c.id,
                    "code": c.code,
                    "title": c.title,
                    "max_score": c.max_score,
                    "pass_score": c.pass_score,
                    "evaluation": (
                        {
                            "id": ev.id,
                            "score": ev.score,
                            "evidence": ev.evidence,
                            "feedback": ev.feedback,
                            "assessed_at": ev.assessed_at.isoformat(),
                        }
                        if ev
                        else None
                    ),
                }
            )
        participants.append(
            {
                "enrollment_id": e.id,
                "participant_name": full_name,
                "completion_status": e.completion_status,
                "submissions": item_submissions,
                "rubric_evaluations": evals_out,
            }
        )

    return {
        "cohort_id": cohort_id,
        "cohort_label": cohort.label,
        "module_id": module_id,
        "module_title": assignment.module.title if assignment.module else f"Module #{module_id}",
        "criteria": [
            {
                "id": c.id,
                "code": c.code,
                "title": c.title,
                "description": c.description,
                "max_score": c.max_score,
                "pass_score": c.pass_score,
                "required": c.required,
            }
            for c in criteria
        ],
        "participants": participants,
    }


@router.put("/lecturer/assessments/{cohort_id}/{module_id}/enrollments/{enrollment_id}/items/{item_id}/review")
async def lecturer_review_submission(
    cohort_id: int,
    module_id: int,
    enrollment_id: int,
    item_id: int,
    payload: LecturerReviewIn,
    db: Db,
    lecturer: Lecturer,
):
    await _require_assessment_assignment(db, lecturer.id, cohort_id, module_id)
    e = await db.get(RDPEnrollment, enrollment_id)
    if e is None or e.cohort_id != cohort_id:
        raise HTTPException(404, "Participant enrolment not found in this cohort.")
    item = await db.get(RDPCurriculumItem, item_id)
    if item is None or item.module_id != module_id:
        raise HTTPException(404, "Curriculum item does not belong to this assigned module.")
    prog = (
        await db.execute(
            select(RDPCurriculumProgress).where(
                RDPCurriculumProgress.enrollment_id == e.id,
                RDPCurriculumProgress.item_id == item.id,
            )
        )
    ).scalar_one_or_none()
    if prog is None:
        raise HTTPException(409, "Participant has not submitted evidence for this item yet.")
    prog.status = payload.status
    prog.reviewed_feedback = payload.feedback.strip()
    prog.reviewed_at = datetime.utcnow()
    prog.reviewed_by_user_id = lecturer.id
    await db.commit()
    await db.refresh(prog)
    return {
        "id": prog.id,
        "enrollment_id": prog.enrollment_id,
        "item_id": prog.item_id,
        "status": prog.status,
        "reviewed_feedback": prog.reviewed_feedback,
        "reviewed_at": prog.reviewed_at.isoformat() if prog.reviewed_at else None,
    }


@router.post("/lecturer/assessments/{cohort_id}/{module_id}/enrollments/{enrollment_id}/evaluations", status_code=201)
async def lecturer_record_evaluation(
    cohort_id: int,
    module_id: int,
    enrollment_id: int,
    payload: LecturerEvaluationIn,
    db: Db,
    lecturer: Lecturer,
):
    assignment = await _require_assessment_assignment(db, lecturer.id, cohort_id, module_id)
    e = await db.get(RDPEnrollment, enrollment_id)
    if e is None or e.cohort_id != cohort_id:
        raise HTTPException(404, "Participant enrolment not found in this cohort.")
    criterion = await db.get(RDPAssessmentCriterion, payload.criterion_id)
    if (
        criterion is None
        or assignment.cohort is None
        or criterion.programme_version_id != assignment.cohort.programme_version_id
    ):
        raise HTTPException(422, "Assessment criterion does not belong to this programme version.")
    if payload.score > criterion.max_score:
        raise HTTPException(422, f"Score cannot exceed maximum score ({criterion.max_score}).")

    ev = RDPAssessmentEvaluation(
        enrollment_id=e.id,
        criterion_id=criterion.id,
        assessor_user_id=lecturer.id,
        score=payload.score,
        evidence=payload.evidence.strip(),
        feedback=payload.feedback.strip(),
    )
    db.add(ev)
    await db.commit()
    await db.refresh(ev)
    return {
        "id": ev.id,
        "enrollment_id": ev.enrollment_id,
        "criterion_id": ev.criterion_id,
        "assessor_user_id": ev.assessor_user_id,
        "score": ev.score,
        "evidence": ev.evidence,
        "feedback": ev.feedback,
        "assessed_at": ev.assessed_at.isoformat(),
    }
