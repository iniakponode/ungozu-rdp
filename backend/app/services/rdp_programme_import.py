"""Validate Programme Builder CSV bundles before any database writes."""

import csv
import re
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import date
from hashlib import sha256
from io import BytesIO, StringIO, TextIOWrapper
from typing import Annotated, get_args
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile
from zlib import error as InvalidCompression

from pydantic import BaseModel, Field, ValidationError

from app.schemas.rdp_builder import (
    CohortFields,
    CriterionIn,
    EntitlementIn,
    FeePlanFields,
    FeePlanIn,
    InstallmentIn,
    ItemIn,
    ModuleIn,
    PackageIn,
    ProgrammeIn,
    VersionIn,
)

MAX_UPLOAD = 1024 * 1024
MAX_EXPANDED = 2 * 1024 * 1024
MAX_ROWS = 2000
Code = Annotated[str, Field(min_length=2, max_length=80, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$")]


class ModuleRow(ModuleIn):
    module_code: Code


class ItemRow(ItemIn):
    module_code: Code
    item_code: Code


class EntitlementRow(EntitlementIn):
    package_code: Code


class CohortRow(CohortFields):
    cohort_code: Code


class FeePlanRow(FeePlanFields):
    cohort_code: Code
    package_code: Code


class InstallmentRow(InstallmentIn):
    fee_plan_code: Code


DATASETS: dict[str, tuple[type[BaseModel], dict[str, str]]] = {
    "programme.csv": (ProgrammeIn, {}),
    "version.csv": (VersionIn, {}),
    "modules.csv": (ModuleRow, {}),
    "items.csv": (ItemRow, {}),
    "packages.csv": (PackageIn, {"package_code": "code"}),
    "entitlements.csv": (EntitlementRow, {"entitlement_code": "code"}),
    "criteria.csv": (CriterionIn, {}),
    "cohorts.csv": (CohortRow, {}),
    "fee_plans.csv": (FeePlanRow, {}),
    "instalments.csv": (InstallmentRow, {}),
}


@dataclass(frozen=True)
class Issue:
    file: str
    line: int | None
    message: str


@dataclass(frozen=True)
class Row:
    line: int
    data: BaseModel


@dataclass
class Bundle:
    digest: str
    rows: dict[str, list[Row]] = field(default_factory=lambda: {name: [] for name in DATASETS})
    preview_rows: dict[str, list[dict]] = field(
        default_factory=lambda: {name: [] for name in DATASETS}
    )
    columns: dict[str, list[str]] = field(default_factory=dict)
    errors: list[Issue] = field(default_factory=list)

    def preview(self, receipt: dict | None = None) -> dict:
        return {
            "bundle_sha256": self.digest,
            "can_import": not self.errors and receipt is None,
            "receipt": receipt,
            "errors": [asdict(error) for error in self.errors],
            "warnings": [
                f"{filename} contains no records."
                for filename in ("modules.csv", "criteria.csv", "cohorts.csv")
                if not self.errors and not self.rows[filename]
            ],
            "datasets": [
                {"file": name, "columns": self.columns.get(name, []), "rows": rows}
                for name, rows in self.preview_rows.items()
            ],
        }


def template() -> bytes:
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        for name, (model, aliases) in DATASETS.items():
            public_names = {model_name: csv_name for csv_name, model_name in aliases.items()}
            text = StringIO(newline="")
            csv.writer(text).writerow(
                public_names.get(column, column) for column in model.model_fields
            )
            archive.writestr(name, text.getvalue())
    return output.getvalue()


def validation_messages(error: ValidationError, aliases: dict[str, str]) -> list[str]:
    display = {model_name: csv_name for csv_name, model_name in aliases.items()}
    messages = []
    for item in error.errors(include_url=False, include_input=False, include_context=False):
        location = ".".join(display.get(str(part), str(part)) for part in item["loc"])
        message = item["msg"].removeprefix("Value error, ")
        messages.append(f"{location}: {message}" if location else message)
    return messages


def read_csv(archive: ZipFile, name: str, bundle: Bundle, remaining: int) -> int:
    model, aliases = DATASETS[name]
    fields = model.model_fields
    available = (set(fields) - set(aliases.values())) | set(aliases)
    raw = archive.open(name)
    with TextIOWrapper(raw, encoding="utf-8-sig", newline="") as text:
        reader = csv.reader(text, strict=True)
        try:
            header = [part.strip() for part in next(reader, [])]
            missing = [
                key
                for key, info in fields.items()
                if info.is_required() and key not in {aliases.get(part, part) for part in header}
            ]
            if not header or len(header) != len(set(header)) or set(header) - available or missing:
                message = "Use the template column names, once per column."
                if missing:
                    display = {internal: external for external, internal in aliases.items()}
                    message += (
                        " Missing required columns: "
                        + ", ".join(display.get(key, key) for key in missing)
                        + "."
                    )
                bundle.errors.append(Issue(name, 1, message))
                return remaining
            bundle.columns[name] = header
            for cells in reader:
                if not any(cell.strip() for cell in cells):
                    continue
                if not remaining:
                    bundle.errors.append(
                        Issue(name, reader.line_num, f"The bundle exceeds {MAX_ROWS} data rows.")
                    )
                    return -1
                remaining -= 1
                line = reader.line_num
                if len(cells) != len(header) or any(
                    len(cell) > 8000 or "\x00" in cell for cell in cells
                ):
                    bundle.errors.append(
                        Issue(
                            name,
                            line,
                            "Check the column count and keep each cell under 8,001 characters.",
                        )
                    )
                    continue
                values = dict(zip(header, (cell.strip() for cell in cells), strict=True))
                bundle.preview_rows[name].append({"line": line, "values": values})
                data = {
                    aliases.get(key, key): value for key, value in values.items() if value != ""
                }
                invalid = False
                for key, value in data.items():
                    annotation = fields[key].annotation
                    if (annotation is int or int in get_args(annotation)) and (
                        not re.fullmatch(r"[0-9]{1,10}", value) or int(value) > 2147483647
                    ):
                        bundle.errors.append(
                            Issue(name, line, f"{key}: use a whole number within database range.")
                        )
                        invalid = True
                    if annotation is date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                        bundle.errors.append(Issue(name, line, f"{key}: use YYYY-MM-DD."))
                        invalid = True
                if invalid:
                    continue
                try:
                    bundle.rows[name].append(Row(line, model.model_validate(data)))
                except ValidationError as error:
                    bundle.errors.extend(
                        Issue(name, line, message)
                        for message in validation_messages(error, aliases)
                    )
        except (csv.Error, UnicodeError):
            bundle.errors.append(
                Issue(
                    name, reader.line_num or 1, "Use well-formed UTF-8 CSV with comma separators."
                )
            )
    return remaining


def key(value):
    return value.casefold() if isinstance(value, str) else value


def index(bundle: Bundle, filename: str, *fields: str) -> dict[tuple, Row]:
    found = {}
    for row in bundle.rows[filename]:
        ident = tuple(key(getattr(row.data, name)) for name in fields)
        if ident in found:
            bundle.errors.append(
                Issue(
                    filename,
                    row.line,
                    f"Duplicate {', '.join(fields)} on line {found[ident].line}.",
                )
            )
        else:
            found[ident] = row
    return found


def validate_relationships(bundle: Bundle) -> None:
    for filename in ("programme.csv", "version.csv"):
        if len(bundle.rows[filename]) != 1:
            bundle.errors.append(Issue(filename, None, "Exactly one row is required."))
    modules = index(bundle, "modules.csv", "module_code")
    packages = index(bundle, "packages.csv", "code")
    cohorts = index(bundle, "cohorts.csv", "cohort_code")
    fees = index(bundle, "fee_plans.csv", "code")
    for filename, fields in (
        ("modules.csv", ("sequence_number",)),
        ("items.csv", ("module_code", "item_code")),
        ("items.csv", ("module_code", "sequence_number")),
        ("cohorts.csv", ("slug",)),
        ("entitlements.csv", ("package_code", "code")),
        ("criteria.csv", ("code",)),
    ):
        index(bundle, filename, *fields)
    for filename, parent_key, parent in (
        ("items.csv", "module_code", modules),
        ("entitlements.csv", "package_code", packages),
        ("fee_plans.csv", "cohort_code", cohorts),
        ("fee_plans.csv", "package_code", packages),
        ("instalments.csv", "fee_plan_code", fees),
    ):
        for row in bundle.rows[filename]:
            code = getattr(row.data, parent_key)
            if (key(code),) not in parent:
                bundle.errors.append(Issue(filename, row.line, f"Unknown {parent_key} {code}."))

    schedules = defaultdict(list)
    for row in bundle.rows["instalments.csv"]:
        schedules[key(row.data.fee_plan_code)].append(
            row.data.model_dump(exclude={"fee_plan_code"})
        )
    for row in bundle.rows["fee_plans.csv"]:
        fee = row.data
        try:
            FeePlanIn.model_validate(
                {**fee.model_dump(), "package_id": 1, "installments": schedules[key(fee.code)]}
            )
        except ValidationError as error:
            bundle.errors.extend(
                Issue("fee_plans.csv", row.line, message)
                for message in validation_messages(error, {})
            )
        package = packages.get((key(fee.package_code),))
        cohort = cohorts.get((key(fee.cohort_code),))
        if (
            package
            and cohort
            and package.data.capacity is not None
            and package.data.capacity > cohort.data.capacity
        ):
            bundle.errors.append(
                Issue("fee_plans.csv", row.line, "Package capacity exceeds its cohort capacity.")
            )
        if package and fee.is_active and not package.data.is_active:
            bundle.errors.append(
                Issue("fee_plans.csv", row.line, "An active fee plan requires an active package.")
            )


def parse_bundle(content: bytes) -> Bundle:
    bundle = Bundle(sha256(content).hexdigest())
    try:
        if len(content) > MAX_UPLOAD:
            bundle.errors.append(Issue("ZIP", None, "The ZIP exceeds the 1 MiB upload limit."))
            return bundle
        with ZipFile(BytesIO(content)) as archive:
            entries = archive.infolist()
            if len(entries) != len(DATASETS) or {entry.filename for entry in entries} != set(
                DATASETS
            ):
                bundle.errors.append(
                    Issue(
                        "ZIP",
                        None,
                        "Include exactly the ten template CSV files at the root of the ZIP.",
                    )
                )
                return bundle
            if sum(entry.file_size for entry in entries) > MAX_EXPANDED or any(
                entry.flag_bits & 1 or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                for entry in entries
            ):
                bundle.errors.append(
                    Issue("ZIP", None, "Use an unencrypted ZIP that expands to at most 2 MiB.")
                )
                return bundle
            remaining = MAX_ROWS
            for name in DATASETS:
                remaining = read_csv(archive, name, bundle, remaining)
                if remaining < 0:
                    return bundle
    except (BadZipFile, EOFError, OSError, RuntimeError, InvalidCompression):
        bundle.errors.append(
            Issue("ZIP", None, "The ZIP could not be read. Create a new archive and retry.")
        )
        return bundle
    validate_relationships(bundle)
    return bundle
