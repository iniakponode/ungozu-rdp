"""Run M4 browser acceptance against a disposable schema on Docker MariaDB."""

import argparse
import asyncio
import csv
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import zoneinfo
from datetime import date, timedelta
from io import BytesIO, StringIO
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen
from zipfile import ZipFile

import pymysql

backend = Path(__file__).absolute().parents[1]
frontend = backend.parent / "frontend"
marker = secrets.token_hex(5)
run_dir = backend.parent / ".runtime" / "m4-acceptance" / marker
database = f"rdp_m4_acceptance_{marker}"
api_port, web_port = 18124, 13124
api = f"http://127.0.0.1:{api_port}"
web = f"http://127.0.0.1:{web_port}"
node = shutil.which("node")
env = os.environ.copy()
env.update(
    DEBUG="true",
    SECRET_KEY=secrets.token_urlsafe(48),
    CREDENTIAL_ENCRYPTION_KEY="",
    RDP_PROTECTED_RESOURCE_DIR=str(run_dir / "protected"),
    FRONTEND_URL=web,
    BACKEND_PUBLIC_URL=api,
    BACKEND_URL=api,
    NEXT_PUBLIC_SITE_URL=web,
    NEXT_PUBLIC_RDP_URL=web,
    NEXT_PUBLIC_MAIN_SITE_URL="https://example.invalid",
    CORS_ORIGINS=json.dumps([web]),
    PAYMENT_ACTIVE_ENVIRONMENT="test",
    SMTP_HOST="",
    SMTP_USER="",
    SMTP_PASS="",
    SMTP_FROM="",
    STRIPE_SECRET_KEY="",
    STRIPE_PUBLISHABLE_KEY="",
    STRIPE_WEBHOOK_SECRET="",
    PAYSTACK_SECRET_KEY="",
    PAYSTACK_PUBLIC_KEY="",
    PYTHONIOENCODING="utf-8",
    NEXT_TELEMETRY_DISABLED="1",
    __NEXT_NODE_NATIVE_TS_LOADER_ENABLED="true",
    UNG_M4_LIVE_MODE="1",
    UNG_RDP_PROGRAMME_IMPORT_MODE="0",
    UNG_M4_LIVE_BASE=web,
    UNG_M4_BROWSER_CHANNEL="chrome",
    UNG_M4_LIVE_FIXTURE=str(run_dir / "fixture.json"),
    UNG_M4_LIVE_REPORTS=str(run_dir / "reports"),
)
processes = []


def start(name, command, cwd):
    log = run_dir / f"{name}.log"
    with log.open("wb") as output:
        process = subprocess.Popen(
            command,
            cwd=cwd,
            env=env,
            stdout=output,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    processes.append((process, log))
    return process


def wait_for(process, probe):
    deadline = time.monotonic() + 35
    last_error = None
    while process.poll() is None and time.monotonic() < deadline:
        try:
            with probe():
                return
        except (OSError, pymysql.err.OperationalError) as error:
            last_error = error
            if isinstance(error, pymysql.err.OperationalError) and error.args[0] in (
                1044,
                1045,
                1130,
            ):
                raise
            time.sleep(0.4)
    raise RuntimeError("Isolated service did not become ready") from last_error


def alembic(revision):
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", revision],
        check=True,
        env=env,
        cwd=backend,
        timeout=120,
    )


def docx(name, content):
    filename = run_dir / name
    with ZipFile(filename, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        )
        archive.writestr(
            "_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        )
        archive.writestr(
            "word/document.xml",
            f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{content}</w:t></w:r></w:p></w:body></w:document>',
        )
    return str(filename)


async def seed():
    sys.path.insert(0, str(backend))
    os.environ.update(env)
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.auth.password import hash_password
    from app.core.config import settings
    from app.models.rdp import RDPApplication, RDPCohort, RDPEnrollment, RDPResource
    from app.models.rdp_curriculum import RDPCurriculumModule
    from app.models.rdp_programmes import RDPProgramme, RDPProgrammeVersion
    from app.models.user import User

    assert settings.DATABASE_URL == env["DATABASE_URL"]
    password = secrets.token_urlsafe(20) + "P4!"
    engine = create_async_engine(settings.async_database_url)
    session = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with session.begin() as db:
            admin = User(
                email=f"admin-{marker}@example.invalid",
                full_name="Acceptance Admin",
                role="admin",
                is_admin=True,
                is_active=True,
                hashed_password=hash_password(password),
            )
            db.add(admin)
            programme = RDPProgramme(
                name="M4 Acceptance Programme",
                slug=f"m4-{marker}",
                status="published",
                is_published=True,
            )
            db.add(programme)
            await db.flush()
            versions = [
                RDPProgrammeVersion(
                    programme_id=programme.id,
                    version_number=i,
                    title=f"Acceptance curriculum {i}",
                    duration_value=6,
                    duration_unit="months",
                    status="published",
                )
                for i in (1, 2)
            ]
            db.add_all(versions)
            await db.flush()
            modules = [
                RDPCurriculumModule(
                    programme_version_id=versions[0].id,
                    sequence_number=i,
                    title=f"Acceptance module {i}",
                    status="active",
                )
                for i in (1, 2)
            ]
            db.add_all(modules)
            await db.flush()
            cohort_ids, enrollment_ids, emails = [], [], []
            today = date.today()
            for index, version in enumerate(versions, 1):
                email = f"participant-{index}-{marker}@example.invalid"
                user = User(
                    email=email,
                    full_name=f"Participant {index}",
                    role="programme_mentee",
                    is_admin=False,
                    is_active=True,
                    hashed_password=hash_password(password),
                )
                cohort = RDPCohort(
                    programme_version_id=version.id,
                    name=f"Acceptance cohort {index}",
                    slug=f"m4-{marker}-{index}",
                    label=f"Acceptance cohort {index}",
                    application_open_date=today - timedelta(days=10),
                    application_deadline=today - timedelta(days=5),
                    start_date=today - timedelta(days=2),
                    graduation_date=today + timedelta(days=180),
                    end_date=today + timedelta(days=181),
                    status="in_progress",
                    is_published=True,
                )
                db.add_all([user, cohort])
                await db.flush()
                application = RDPApplication(
                    cohort_id=cohort.id,
                    application_ref=f"M4-{marker}-{index}",
                    access_token_hash=secrets.token_hex(32),
                    full_name=user.full_name,
                    email=email,
                    country="Nigeria",
                    institution="Synthetic institution",
                    career_stage="Researcher",
                    discipline="Computing",
                    research_interests="Testing",
                    goals="Acceptance",
                    challenges="None",
                    commitment="Synthetic",
                    status="enrolled",
                )
                db.add(application)
                await db.flush()
                enrolment = RDPEnrollment(
                    cohort_id=cohort.id,
                    application_id=application.id,
                    user_id=user.id,
                    status="active_paid",
                    completion_status="in_progress",
                )
                db.add(enrolment)
                await db.flush()
                cohort_ids.append(cohort.id)
                enrollment_ids.append(enrolment.id)
                emails.append(email)
            db.add(
                RDPResource(
                    cohort_id=cohort_ids[0],
                    module_id=modules[0].id,
                    title="Module reference",
                    resource_type="link",
                    url="https://example.invalid/reference",
                    is_published=True,
                )
            )
            return {
                "adminEmail": admin.email,
                "participantEmails": emails,
                "password": password,
                "versionId": versions[0].id,
                "moduleId": modules[1].id,
                "moduleTitle": modules[1].title,
                "moduleSequenceNumber": modules[1].sequence_number,
                "cohortIds": cohort_ids,
                "enrollmentIds": enrollment_ids,
                "marker": marker,
                "docxInitial": docx("m4-live-initial.docx", "Original acceptance document"),
                "docxReplacement": docx("m4-live-replacement.docx", "Updated acceptance document"),
            }
    finally:
        await engine.dispose()


def programme_zip():
    from app.services.rdp_programme_import import template

    slug = f"csv-acceptance-{marker}"
    filename = run_dir / "programme.zip"
    sample = {
        "programme.csv": {"name": "CSV acceptance programme", "slug": slug},
        "version.csv": {"title": "Acceptance version", "duration_value": "6"},
        "modules.csv": {
            "module_code": "research",
            "title": "Research methods",
            "sequence_number": "1",
        },
        "items.csv": {
            "module_code": "research",
            "item_code": "introduction",
            "sequence_number": "1",
            "title": "Introduction",
            "item_type": "lesson",
        },
        "cohorts.csv": {
            "cohort_code": "first",
            "name": "First cohort",
            "label": "First cohort",
            "slug": f"{slug}-cohort",
            "application_open_date": "2027-01-01",
            "application_deadline": "2027-01-31",
            "start_date": "2027-02-01",
            "graduation_date": "2027-08-01",
            "end_date": "2027-08-02",
            "capacity": "10",
        },
    }
    with ZipFile(BytesIO(template())) as source, ZipFile(filename, "w") as archive:
        for name in source.namelist():
            columns = next(csv.reader(StringIO(source.read(name).decode("utf-8"))))
            text = StringIO(newline="")
            writer = csv.DictWriter(text, fieldnames=columns)
            writer.writeheader()
            if name in sample:
                writer.writerow(sample[name])
            archive.writestr(name, text.getvalue())
    return str(filename), slug


def run(include_programme_import=False):
    if not node or not (frontend / ".next" / "BUILD_ID").is_file():
        raise RuntimeError("Build the frontend before running browser acceptance.")
    server = "ungozu-rdp-migration-test"
    inspection = subprocess.run(
        ["docker", "inspect", server], check=True, capture_output=True, text=True, timeout=20
    )
    instance = json.loads(inspection.stdout)[0]
    variables = dict(entry.split("=", 1) for entry in instance["Config"]["Env"] if "=" in entry)
    port_mapping = instance["NetworkSettings"]["Ports"]["3306/tcp"]
    if (
        not instance["State"]["Running"]
        or port_mapping != [{"HostIp": "127.0.0.1", "HostPort": "3308"}]
        or variables.get("MARIADB_DATABASE", variables.get("MYSQL_DATABASE"))
        != "ungozu_rdp_migration_test"
    ):
        raise RuntimeError("Expected the isolated migration container on 127.0.0.1:3308")
    password = variables.get("MARIADB_ROOT_PASSWORD") or variables.get("MYSQL_ROOT_PASSWORD")
    if not password:
        raise RuntimeError("The isolated container has no configured root login")

    # Check loopback and reserve no ports unless the test can connect to Docker.
    with socket.create_connection(("127.0.0.1", 3308), timeout=3):
        pass
    for port in (api_port, web_port):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", port))
    try:
        zoneinfo.ZoneInfo("Africa/Lagos")
    except zoneinfo.ZoneInfoNotFoundError:
        tz_root = backend / ".venv" / "Lib" / "site-packages" / "tzdata" / "zoneinfo"
        if not (tz_root / "Africa" / "Lagos").is_file():
            raise RuntimeError(
                "The project Python environment needs its declared tzdata dependency"
            ) from None
        zoneinfo.reset_tzpath([str(tz_root)])
        env["PYTHONTZPATH"] = str(tz_root)

    schema = database
    if not re.fullmatch(r"rdp_m4_acceptance_[0-9a-f]{10}", schema):
        raise RuntimeError("Unexpected name for the disposable test schema")
    env["DATABASE_URL"] = f"mysql+pymysql://root:{quote(password, safe='')}@127.0.0.1:3308/{schema}"

    def sql(statement):
        result = subprocess.run(
            [
                "docker",
                "exec",
                "-i",
                server,
                "sh",
                "-ec",
                'MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" mariadb -uroot --batch --skip-column-names',
            ],
            input=statement,
            text=True,
            capture_output=True,
            check=True,
            timeout=25,
        )
        return result.stdout.strip()

    fixture_path = Path(env["UNG_M4_LIVE_FIXTURE"])
    run_dir.mkdir(parents=True)
    sql(f"CREATE DATABASE `{schema}` CHARACTER SET utf8mb4;")
    try:
        alembic("rdp0016_learning_resources")
        sql(
            f"USE `{schema}`; INSERT INTO rdp_resources (cohort_id,title,resource_type,is_published,sort_order,created_at,updated_at) VALUES (1,'Pre-M4 reference','link',1,0,NOW(),NOW());"
        )
        alembic("rdp0018_learning_resource_lifecycle")
        assert (
            sql(f"USE `{schema}`; SELECT version_num FROM alembic_version;")
            == "rdp0018_learning_resource_lifecycle"
        )
        assert (
            sql(
                f"USE `{schema}`; SELECT module_id IS NULL FROM rdp_resources WHERE title='Pre-M4 reference';"
            )
            == "1"
        )
        print(
            "PASS: M3 to M4 upgrade on Docker MariaDB and existing reference preserved.", flush=True
        )
        fixture = asyncio.run(seed())
        if include_programme_import:
            alembic("rdp0019_programme_imports")
            fixture["programmeZip"], fixture["programmeSlug"] = programme_zip()
            env["UNG_RDP_PROGRAMME_IMPORT_MODE"] = "1"
        fixture_path.write_text(json.dumps(fixture), encoding="utf-8")
        api_process = start(
            "fastapi",
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(api_port),
            ],
            backend,
        )
        wait_for(api_process, lambda: urlopen(f"{api}/api/v1/health", timeout=2))
        web_process = start(
            "next",
            [
                node,
                "node_modules/next/dist/bin/next",
                "start",
                "--hostname",
                "127.0.0.1",
                "--port",
                str(web_port),
            ],
            frontend,
        )
        wait_for(web_process, lambda: urlopen(f"{web}/status", timeout=2))
        subprocess.run(
            [
                node,
                "node_modules/@playwright/test/cli.js",
                "test",
                "--config",
                "playwright.m4.live.config.ts",
            ],
            cwd=frontend,
            env=env,
            check=True,
            timeout=230,
        )
        print(f"Playwright report: {run_dir / 'reports' / 'html' / 'index.html'}", flush=True)
    finally:
        for process, _log in reversed(processes):
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)
        fixture_path.unlink(missing_ok=True)
        sql(f"DROP DATABASE `{schema}`;")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--include-programme-import", action="store_true")
    run(parser.parse_args().include_programme_import)
