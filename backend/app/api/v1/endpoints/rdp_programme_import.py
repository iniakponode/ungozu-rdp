"""Authenticated preview and atomic create-only Programme Builder import."""

from collections import defaultdict
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_active_admin
from app.db.session import get_db
from app.models.rdp import RDPCohort, RDPFeePlan
from app.models.rdp_completion import RDPAssessmentCriterion
from app.models.rdp_curriculum import RDPCurriculumItem, RDPCurriculumModule
from app.models.rdp_fee_schedules import RDPFeePlanInstallment
from app.models.rdp_packages import RDPPackage, RDPPackageEntitlement
from app.models.rdp_programme_import import RDPProgrammeImport
from app.models.rdp_programmes import RDPProgramme, RDPProgrammeVersion
from app.models.user import User
from app.services.rdp_programme_import import MAX_UPLOAD, Bundle, Issue, key, parse_bundle, template

router = APIRouter(prefix="/rdp/admin/builder/import", tags=["programme-builder"])
Db = Annotated[AsyncSession, Depends(get_db)]
Admin = Annotated[User, Depends(get_current_active_admin)]


async def read_bundle(request: Request) -> Bundle:
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "application/zip":
        raise HTTPException(415, "Upload a ZIP archive.")
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > MAX_UPLOAD:
            raise HTTPException(413, "The ZIP exceeds the 1 MiB upload limit.")
        content.extend(chunk)
    return parse_bundle(bytes(content))


async def imported_receipt(db: AsyncSession, digest: str) -> dict | None:
    row = await db.scalar(
        select(RDPProgrammeImport).where(RDPProgrammeImport.bundle_sha256 == digest)
    )
    if row is None:
        return None
    return {
        name: getattr(row, name)
        for name in ("programme_id", "programme_slug", "version_id", "row_counts")
    }


async def check_existing_slugs(db: AsyncSession, bundle: Bundle) -> None:
    for filename, model in (("programme.csv", RDPProgramme), ("cohorts.csv", RDPCohort)):
        rows = bundle.rows[filename]
        if not rows:
            continue
        slugs = [row.data.slug for row in rows]
        existing = {
            slug.casefold()
            for slug in await db.scalars(select(model.slug).where(model.slug.in_(slugs)))
        }
        for row in rows:
            if row.data.slug in existing:
                bundle.errors.append(
                    Issue(filename, row.line, f"Slug {row.data.slug} already exists.")
                )


async def write_bundle(db: AsyncSession, bundle: Bundle, actor: User) -> dict:
    def rows(filename: str):
        return [row.data for row in bundle.rows[filename]]

    programme = RDPProgramme(
        **rows("programme.csv")[0].model_dump(), status="draft", is_published=False
    )
    db.add(programme)
    await db.flush()
    version = RDPProgrammeVersion(
        **rows("version.csv")[0].model_dump(),
        programme_id=programme.id,
        version_number=1,
        status="draft",
    )
    db.add(version)
    await db.flush()

    modules = {
        key(row.module_code): RDPCurriculumModule(
            programme_version_id=version.id, **row.model_dump(exclude={"module_code"})
        )
        for row in rows("modules.csv")
    }
    packages = {
        key(row.code): RDPPackage(programme_version_id=version.id, **row.model_dump())
        for row in rows("packages.csv")
    }
    cohorts = {
        key(row.cohort_code): RDPCohort(
            programme_version_id=version.id,
            status="draft",
            is_published=False,
            **row.model_dump(exclude={"cohort_code"}),
        )
        for row in rows("cohorts.csv")
    }
    db.add_all([*modules.values(), *packages.values(), *cohorts.values()])
    await db.flush()

    db.add_all(
        RDPCurriculumItem(
            module_id=modules[key(row.module_code)].id,
            **row.model_dump(exclude={"module_code", "item_code"}),
        )
        for row in rows("items.csv")
    )
    db.add_all(
        RDPPackageEntitlement(
            package_id=packages[key(row.package_code)].id,
            **row.model_dump(exclude={"package_code"}),
        )
        for row in rows("entitlements.csv")
    )
    db.add_all(
        RDPAssessmentCriterion(programme_version_id=version.id, **row.model_dump())
        for row in rows("criteria.csv")
    )

    schedules = defaultdict(list)
    for line in rows("instalments.csv"):
        schedules[key(line.fee_plan_code)].append(line)
    plans = {}
    for row in rows("fee_plans.csv"):
        lines = schedules[key(row.code)]
        first = min(lines, key=lambda line: line.sequence_number)
        plans[key(row.code)] = RDPFeePlan(
            cohort_id=cohorts[key(row.cohort_code)].id,
            package_id=packages[key(row.package_code)].id,
            installment_count=len(lines),
            installment_amount_subunit=first.amount_subunit,
            **row.model_dump(exclude={"cohort_code", "package_code"}),
        )
    db.add_all(plans.values())
    await db.flush()
    db.add_all(
        RDPFeePlanInstallment(
            fee_plan_id=plans[code].id, **line.model_dump(exclude={"fee_plan_code"})
        )
        for code, lines in schedules.items()
        for line in lines
    )

    receipt = {
        "programme_id": programme.id,
        "programme_slug": programme.slug,
        "version_id": version.id,
        "row_counts": {name: len(entries) for name, entries in bundle.rows.items()},
    }
    db.add(RDPProgrammeImport(bundle_sha256=bundle.digest, actor_user_id=actor.id, **receipt))
    await db.commit()
    return receipt


@router.get("/template")
async def import_template(admin: Admin):
    return Response(
        template(),
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="rdp_programme_import_template.zip"',
        },
    )


@router.post("/preview")
async def preview_import(request: Request, db: Db, admin: Admin):
    bundle = await read_bundle(request)
    receipt = None
    if not bundle.errors:
        receipt = await imported_receipt(db, bundle.digest)
        if receipt is None:
            await check_existing_slugs(db, bundle)
    return bundle.preview(receipt)


@router.post("/confirm", status_code=201)
async def confirm_import(
    request: Request,
    response: Response,
    db: Db,
    admin: Admin,
    bundle_sha256: Annotated[str, Query(pattern=r"^[a-f0-9]{64}$")],
    confirmed: Literal["yes"],
):
    bundle = await read_bundle(request)
    if bundle.digest != bundle_sha256:
        raise HTTPException(409, "The upload has changed. Preview the current ZIP again.")
    if bundle.errors:
        raise HTTPException(422, "Correct the ZIP errors in Preview before importing.")
    receipt = await imported_receipt(db, bundle.digest)
    if receipt is not None:
        response.status_code = 200
        return receipt
    await check_existing_slugs(db, bundle)
    if bundle.errors:
        raise HTTPException(409, bundle.errors[0].message)
    try:
        return await write_bundle(db, bundle, admin)
    except IntegrityError as error:
        await db.rollback()
        receipt = await imported_receipt(db, bundle.digest)
        if receipt is not None:
            response.status_code = 200
            return receipt
        raise HTTPException(
            409, "An existing record conflicts with this bundle. Preview the ZIP again."
        ) from error
