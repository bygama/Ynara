"""Base común para schemas Pydantic de Ynara."""

from __future__ import annotations

from pydantic import AfterValidator, BaseModel, ConfigDict
from pydantic_core import PydanticCustomError


def _reject_nul(value: str) -> str:
    if "\x00" in value:
        raise PydanticCustomError("text_nul", "el texto no puede tener el carácter nulo.")
    return value


# Para los textos que entran: Postgres no guarda el carácter nulo, y sin esto es un 500.
NO_NUL = AfterValidator(_reject_nul)


class YnaraBaseModel(BaseModel):
    """Base con configuración estándar para todos los schemas.

    - ``strict=True``: no coerción silenciosa de tipos.
    - ``from_attributes=True``: permite construir desde objetos ORM.
    - ``populate_by_name=True``: aliases y nombres conviven.
    """

    model_config = ConfigDict(
        strict=True,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
    )
