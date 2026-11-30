"""Schemas de los códigos de invitación (``/v1/admin/invite-codes``).

``InviteCodeCreate`` es el body del alta desde el panel admin; ``InviteCodeOut`` es la
fila con su uso. ``status`` no es columna: lo calcula el service a partir de
``is_active``, ``uses``/``max_uses`` y ``expires_at``, para que el panel no repita esa
lógica.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, ConfigDict, Field, field_validator

from app.core.constants import INVITE_CODE_MAX_LENGTH
from app.schemas.base import YnaraBaseModel

# Mínimo de un código elegido a mano: los cortos o de diccionario se adivinan, y el
# 403 ``invite_exhausted``/``invite_expired`` confirma que existen. Los generados
# tienen 10 caracteres al azar.
INVITE_CODE_MIN_LENGTH = 8
# Tope del cupo de un código: alcanza para una cohorte entera de la beta y evita un
# código que en la práctica es registro abierto por un error de tipeo.
INVITE_MAX_USES_LIMIT = 10_000

# Letras, dígitos y guiones, ya normalizado a mayúsculas.
_CODE_PATTERN = re.compile(r"^[A-Z0-9-]+$")

InviteCodeStatus = Literal["active", "exhausted", "expired", "inactive"]


class InviteCodeCreate(YnaraBaseModel):
    """Body de ``POST /v1/admin/invite-codes``.

    ``code`` es opcional: sin él, el service genera uno al azar. Si viene, se
    normaliza (sin espacios en los bordes, en mayúsculas) y tiene que quedar con
    letras, dígitos y guiones.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
    )

    code: str | None = Field(default=None, max_length=INVITE_CODE_MAX_LENGTH)
    max_uses: int = Field(ge=1, le=INVITE_MAX_USES_LIMIT)
    expires_at: AwareDatetime | None = None

    @field_validator("code")
    @classmethod
    def _normalize_code(cls, value: str | None) -> str | None:
        """Normaliza el código y exige el alfabeto y el largo mínimo (sin ecoar el valor)."""
        if value is None:
            return None
        normalized = value.strip().upper()
        if len(normalized) < INVITE_CODE_MIN_LENGTH:
            raise ValueError(f"el código debe tener al menos {INVITE_CODE_MIN_LENGTH} caracteres")
        if not _CODE_PATTERN.fullmatch(normalized):
            raise ValueError("el código solo puede tener letras, números y guiones")
        return normalized

    @field_validator("expires_at")
    @classmethod
    def _expires_in_future(cls, value: datetime | None) -> datetime | None:
        """Un vencimiento en el pasado crearía un código vencido de entrada."""
        if value is not None and value <= datetime.now(UTC):
            raise ValueError("el vencimiento tiene que ser a futuro")
        return value


class InviteCodeOut(YnaraBaseModel):
    """Un código de invitación con su uso, para el panel admin."""

    id: UUID
    code: str
    max_uses: int
    uses: int
    remaining: int
    is_active: bool
    expires_at: datetime | None
    created_at: datetime
    status: InviteCodeStatus


class InviteCodeList(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/invite-codes``: los códigos, del más nuevo al más viejo."""

    items: list[InviteCodeOut]
