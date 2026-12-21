"""Shared validation for Programme Builder forms and CSV imports."""

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.services.rdp_fee_schedule_rules import FeeScheduleLine, validate_fee_plan_schedule


class ProgrammeIn(BaseModel):
    name: str = Field(min_length=2, max_length=255)
    slug: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=255)
    category: str | None = Field(default=None, max_length=100)
    description: str | None = None


class VersionIn(BaseModel):
    title: str = Field(min_length=2, max_length=255)
    overview: str | None = None
    duration_value: int = Field(ge=1, le=120)
    duration_unit: Literal["days", "weeks", "months", "years"] = "months"
    learning_outcomes: str | None = None


class VersionCreate(VersionIn):
    clone_from_version_id: int | None = None


class ModuleIn(BaseModel):
    sequence_number: int = Field(ge=1)
    title: str = Field(min_length=2, max_length=255)
    summary: str | None = None
    learning_outcomes: str | None = None
    completion_criteria: str | None = None
    is_required: bool = True
    status: Literal["draft", "active"] = "active"


class ItemIn(BaseModel):
    sequence_number: int = Field(ge=1)
    item_type: str = Field(min_length=2, max_length=50)
    title: str = Field(min_length=2, max_length=255)
    description: str | None = None
    instructions: str | None = None
    estimated_minutes: int | None = Field(default=None, ge=0)
    completion_required: bool = True
    status: Literal["draft", "active"] = "active"


class PackageIn(BaseModel):
    code: str = Field(min_length=2, max_length=80, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")
    name: str = Field(min_length=2, max_length=255)
    description: str | None = None
    is_active: bool = True
    capacity: int | None = Field(default=None, ge=1, le=32767)
    sort_order: int = Field(default=0, ge=0)


class EntitlementIn(BaseModel):
    code: str = Field(min_length=2, max_length=80, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")
    name: str = Field(min_length=2, max_length=255)
    quantity: int | None = Field(default=None, ge=0)
    unit: str | None = Field(default=None, max_length=80)
    limit_value: int | None = Field(default=None, ge=0)
    limit_unit: str | None = Field(default=None, max_length=80)
    period: str | None = Field(default=None, max_length=40)
    description: str | None = None
    is_included: bool = True
    sort_order: int = Field(default=0, ge=0)


class CohortFields(BaseModel):
    name: str = Field(min_length=2, max_length=255)
    slug: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=255)
    label: str = Field(min_length=2, max_length=255)
    application_open_date: date
    application_deadline: date
    start_date: date
    graduation_date: date
    end_date: date
    capacity: int = Field(ge=1, le=32767)
    public_summary: str | None = None

    @model_validator(mode="after")
    def chronological(self):
        if not (
            self.application_open_date
            <= self.application_deadline
            < self.start_date
            <= self.graduation_date
            <= self.end_date
        ):
            raise ValueError(
                "Required: application opening <= deadline < start <= graduation <= end"
            )
        return self


class CohortIn(CohortFields):
    programme_version_id: int = Field(gt=0)


class InstallmentIn(BaseModel):
    sequence_number: int = Field(ge=1)
    amount_subunit: int = Field(gt=0)
    due_offset_days: int = Field(ge=0)
    description: str | None = Field(default=None, max_length=255)


class FeePlanFields(BaseModel):
    code: str = Field(min_length=2, max_length=80, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")
    region: str = Field(min_length=2, max_length=80)
    name: str = Field(min_length=2, max_length=255)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    total_amount_subunit: int = Field(gt=0)
    description: str | None = None
    is_active: bool = True
    sort_order: int = Field(default=0, ge=0, le=32767)


class FeePlanIn(FeePlanFields):
    package_id: int = Field(gt=0)
    installments: list[InstallmentIn] = Field(min_length=1, max_length=60)

    @model_validator(mode="after")
    def valid_schedule(self):
        validate_fee_plan_schedule(
            total_amount_subunit=self.total_amount_subunit,
            installment_count=len(self.installments),
            lines=[
                FeeScheduleLine(
                    sequence_number=i.sequence_number,
                    amount_subunit=i.amount_subunit,
                    due_offset_days=i.due_offset_days,
                )
                for i in self.installments
            ],
        )
        return self


class CriterionIn(BaseModel):
    code: str = Field(min_length=2, max_length=80, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    title: str = Field(min_length=3, max_length=255)
    description: str | None = None
    category: str = Field(default="research", min_length=2, max_length=80)
    max_score: int = Field(default=100, ge=1, le=1000)
    pass_score: int = Field(default=60, ge=0, le=1000)
    required: bool = True
    sort_order: int = Field(default=0, ge=0)

    @model_validator(mode="after")
    def valid_scores(self):
        if self.pass_score > self.max_score:
            raise ValueError("Passing score cannot exceed maximum score")
        return self
