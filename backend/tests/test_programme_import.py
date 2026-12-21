import csv
from io import BytesIO, StringIO
from types import SimpleNamespace
from zipfile import ZipFile

import pytest
from fastapi import HTTPException, Request, Response
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import Session

import app.models  # noqa: F401 - register foreign keys and relationships
from app.api.v1.endpoints.rdp_programme_import import confirm_import, preview_import
from app.db.base_class import Base
from app.models.rdp import RDPCohort, RDPFeePlan
from app.models.rdp_fee_schedules import RDPFeePlanInstallment
from app.models.rdp_programme_import import RDPProgrammeImport
from app.models.rdp_programmes import RDPProgramme, RDPProgrammeVersion
from app.services.rdp_programme_import import parse_bundle, template

EXAMPLE = {
    "programme.csv": {"name": "Research Practice, Level One", "slug": "research-practice"},
    "version.csv": {"title": "Foundations", "duration_value": "6"},
    "modules.csv": {"module_code": "methods", "sequence_number": "1", "title": "Methods"},
    "items.csv": {
        "module_code": "methods",
        "item_code": "task-one",
        "sequence_number": "1",
        "item_type": "lesson",
        "title": "Research question",
    },
    "packages.csv": {"package_code": "basic", "name": "Basic mentoring", "capacity": "4"},
    "entitlements.csv": {
        "package_code": "basic",
        "entitlement_code": "mentor",
        "name": "Mentor calls",
    },
    "criteria.csv": {
        "code": "rubric",
        "title": "Research plan",
        "max_score": "100",
        "pass_score": "60",
    },
    "cohorts.csv": {
        "cohort_code": "first",
        "name": "First cohort",
        "slug": "first-research-cohort",
        "label": "First cohort",
        "application_open_date": "2027-01-01",
        "application_deadline": "2027-01-30",
        "start_date": "2027-02-01",
        "graduation_date": "2027-08-01",
        "end_date": "2027-08-02",
        "capacity": "10",
    },
    "fee_plans.csv": {
        "cohort_code": "first",
        "package_code": "basic",
        "code": "research-ngn",
        "region": "Nigeria",
        "name": "Research fee",
        "currency": "NGN",
        "total_amount_subunit": "25000",
    },
    "instalments.csv": {
        "fee_plan_code": "research-ngn",
        "sequence_number": "1",
        "amount_subunit": "25000",
        "due_offset_days": "0",
    },
}


def zip_bundle(overrides=None, extra=None, second_rows=None):
    output = BytesIO()
    with ZipFile(BytesIO(template())) as base, ZipFile(output, "w") as archive:
        for name, original in EXAMPLE.items():
            header = next(csv.reader(StringIO(base.read(name).decode())))
            text_out = StringIO(newline="")
            writer = csv.DictWriter(text_out, fieldnames=header)
            writer.writeheader()
            writer.writerow({**original, **(overrides or {}).get(name, {})})
            for row in (second_rows or {}).get(name, []):
                writer.writerow(row)
            archive.writestr(name, text_out.getvalue())
        if extra:
            archive.writestr(extra, "unexpected")
    return output.getvalue()


def resolve(operation):
    # All I/O in these handler tests uses in-process SQLite and byte streams.
    try:
        operation.send(None)
    except StopIteration as completed:
        return completed.value
    finally:
        operation.close()
    raise AssertionError("The test operation unexpectedly suspended.")


class InProcessSession:
    def __init__(self, session):
        self.session = session
        self.add = session.add
        self.add_all = session.add_all

    async def scalar(self, statement):
        return self.session.scalar(statement)

    async def scalars(self, statement):
        return self.session.scalars(statement)

    async def flush(self):
        self.session.flush()

    async def commit(self):
        self.session.commit()

    async def rollback(self):
        self.session.rollback()


@pytest.fixture
def database():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as session:
        yield session, InProcessSession(session)
    engine.dispose()


def request_for(content):
    async def receive():
        return {"type": "http.request", "body": content, "more_body": False}

    return Request({"type": "http", "headers": [(b"content-type", b"application/zip")]}, receive)


def count(session, model):
    return session.scalar(select(func.count()).select_from(model))


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"items.csv": {"module_code": "missing"}}, "Unknown module_code"),
        ({"criteria.csv": {"pass_score": "101"}}, "Passing score cannot exceed"),
        ({"instalments.csv": {"amount_subunit": "2.00"}}, "whole number"),
        ({"instalments.csv": {"amount_subunit": "24000"}}, "do not equal the fee plan total"),
        ({"cohorts.csv": {"start_date": "2027-01-01"}}, "deadline < start"),
        ({"packages.csv": {"capacity": "11"}}, "exceeds its cohort capacity"),
    ],
)
def test_row_errors(overrides, message):
    bundle = parse_bundle(zip_bundle(overrides))
    assert not bundle.preview()["can_import"]
    assert any(issue.line == 2 and message in issue.message for issue in bundle.errors)


def test_rejects_extra_archive_member_and_duplicate_identity():
    assert not parse_bundle(zip_bundle(extra="../unexpected.csv")).preview()["can_import"]
    duplicate = zip_bundle(
        second_rows={"modules.csv": [{**EXAMPLE["modules.csv"], "module_code": "METHODS"}]}
    )
    assert any("Duplicate module_code" in issue.message for issue in parse_bundle(duplicate).errors)


def test_preview_confirmation_and_replay(database):
    session, db = database
    admin = SimpleNamespace(id=42)
    content = zip_bundle()
    preview = resolve(preview_import(request_for(content), db, admin))
    assert preview["can_import"] and count(session, RDPProgramme) == 0
    assert preview["datasets"][0]["rows"][0]["values"]["name"] == "Research Practice, Level One"
    response = Response(status_code=201)
    receipt = resolve(
        confirm_import(request_for(content), response, db, admin, preview["bundle_sha256"], "yes")
    )
    assert response.status_code == 201
    assert receipt["row_counts"] == dict.fromkeys(EXAMPLE, 1)
    assert session.scalar(select(RDPProgramme)).status == "draft"
    assert session.scalar(select(RDPProgrammeVersion)).status == "draft"
    assert session.scalar(select(RDPCohort)).is_published is False
    fee = session.scalar(select(RDPFeePlan))
    assert fee.installment_count == 1 and fee.installment_amount_subunit == 25000
    assert session.scalar(select(RDPFeePlanInstallment)).fee_plan_id == fee.id
    assert session.scalar(select(RDPProgrammeImport)).actor_user_id == 42
    replay = Response(status_code=201)
    assert (
        resolve(
            confirm_import(request_for(content), replay, db, admin, preview["bundle_sha256"], "yes")
        )
        == receipt
    )
    assert replay.status_code == 200 and count(session, RDPProgramme) == 1
    altered = zip_bundle({"programme.csv": {"name": "Altered name"}})
    with pytest.raises(HTTPException, match="upload has changed"):
        resolve(
            confirm_import(
                request_for(altered), Response(), db, admin, preview["bundle_sha256"], "yes"
            )
        )
    assert not resolve(preview_import(request_for(altered), db, admin))["can_import"]


def test_database_conflict_rolls_back_all_drafts(database):
    session, db = database
    session.execute(
        text(
            "CREATE TRIGGER block_last_write BEFORE INSERT ON rdp_programme_imports "
            "BEGIN SELECT RAISE(ABORT, 'synthetic audit conflict'); END;"
        )
    )
    session.commit()
    content = zip_bundle()
    with pytest.raises(HTTPException) as error:
        resolve(
            confirm_import(
                request_for(content),
                Response(),
                db,
                SimpleNamespace(id=42),
                parse_bundle(content).digest,
                "yes",
            )
        )
    assert error.value.status_code == 409
    for model in (
        RDPProgramme,
        RDPProgrammeVersion,
        RDPCohort,
        RDPFeePlan,
        RDPFeePlanInstallment,
        RDPProgrammeImport,
    ):
        assert count(session, model) == 0
