from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class Schema(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid", allow_inf_nan=False)


class LoginIn(Schema):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=200)


class AIProviderIn(Schema):
    api_key: str = Field(min_length=1, max_length=500)
    model: str = Field(min_length=1, max_length=120)
    base_url: str = Field(default="", max_length=500)

    @field_validator("api_key", "model")
    @classmethod
    def strip_required_value(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Este campo não pode ficar vazio.")
        return value

    @field_validator("base_url")
    @classmethod
    def strip_base_url(cls, value):
        return value.strip()


class UserCreate(Schema):
    email: str = Field(min_length=3, max_length=254)
    name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=10, max_length=200)
    is_admin: bool = False

    @field_validator("email")
    @classmethod
    def valid_email(cls, value):
        value = value.strip().lower()
        if "@" not in value or any(c.isspace() for c in value):
            raise ValueError("E-mail inválido")
        return value


class UserPatch(Schema):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    password: str | None = Field(default=None, min_length=10, max_length=200)
    active: bool | None = None


class UserOut(Schema):
    id: str
    email: str
    name: str
    is_admin: bool
    active: bool


class ProjectCreate(Schema):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=5000)


class ProjectPatch(Schema):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=5000)
    archived: bool | None = None
    prompt: str | None = Field(default=None, max_length=12000)


class LabelCreate(Schema):
    name: str = Field(min_length=1, max_length=100)
    color: str = Field(default="#6366f1", pattern=r"^#[0-9a-fA-F]{6}$")
    hotkey: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9]$")


class LabelPatch(Schema):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    archived: bool | None = None
    hotkey: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9]$")


class LabelConfigItem(Schema):
    name: str = Field(min_length=1, max_length=100)
    color: str = Field(default="#6d66dc", pattern=r"^#[0-9a-fA-F]{6}$")
    hotkey: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9]$")

    @field_validator("name")
    @classmethod
    def strip_label_name(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("O nome da label não pode ficar vazio.")
        return value


class LabelConfigIn(Schema):
    labels: list[LabelConfigItem] = Field(default_factory=list, max_length=300)


class Box(Schema):
    id: str = Field(min_length=1, max_length=100)
    label_id: str
    x: float = Field(ge=0)
    y: float = Field(ge=0)
    width: float = Field(gt=0)
    height: float = Field(gt=0)


class AnnotationIn(Schema):
    expected_revision: int = Field(ge=0)
    boxes: list[Box]


class BindingIn(Schema):
    model_id: str
    mapping: dict[str, str]


class MemberIn(Schema):
    email: str = Field(min_length=3, max_length=254)


class PredictionIn(Schema):
    source: Literal["local", "openai", "gemini", "claude"]
    scope: Literal["pending", "all", "selected"] = "pending"
    image_ids: list[str] = Field(default_factory=list, max_length=10000)
    model_id: str | None = None
    prompt: str = Field(default="", max_length=12000)
    confidence: float = Field(default=0.25, ge=0.01, le=1)
    iou: float = Field(default=0.45, ge=0.01, le=1)
    imgsz: int = Field(default=640, ge=32, le=2048, multiple_of=32)


class ExportIn(Schema):
    train_ratio: float = Field(default=0.8, ge=0.1, le=0.9)
    seed: int = Field(default=42, ge=0, le=2147483647)
