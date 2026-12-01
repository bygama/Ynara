"""El 422 de validación sin eco de lo que mandó el cliente (regla #4).

El ``RequestValidationError`` de FastAPI trae, por cada error, el ``input`` que falló.
Ese valor puede ser un campo (un password corto), un objeto entero (un ``missing``
devuelve todo el body), una clave de más (``extra_forbidden`` con el token mal
escrito), el texto de un mensaje de chat, o bytes crudos de un body que no es JSON
(que además rompían la serialización y salían como 500). Tapar por nombre de campo
dejaba huecos, así que el 422 público **nunca** lleva ``input``.

De cada error quedan ``type``, ``loc``, ``msg`` y un ``ctx`` serializable. Ningún
cliente lee más que ``status`` y ``body`` del error (``ApiError`` en
``packages/core``), y los ``msg`` de Pydantic y de los validadores propios no
interpolan el valor recibido.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime, time
from typing import Any

from fastapi import Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

_JSON_SCALARS = (str, int, float, bool, type(None))
_PUBLIC_KEYS = ("type", "loc", "msg")


def _ctx_value(value: Any) -> Any:
    """Un valor de ``ctx`` llevado a JSON sin perder su forma útil.

    Un ``field_validator`` que levanta ``ValueError`` deja la excepción en
    ``ctx["error"]`` (pasa a su mensaje); las fechas van en ISO; los bytes no se
    devuelven nunca.
    """
    if isinstance(value, _JSON_SCALARS):
        return value
    if isinstance(value, datetime | date | time):
        return value.isoformat()
    if isinstance(value, bytes | bytearray):
        return None
    if isinstance(value, list | tuple):
        return [_ctx_value(item) for item in value]
    return str(value)


def public_validation_errors(errors: Sequence[Any]) -> list[dict[str, Any]]:
    """Los errores de Pydantic sin ``input`` y con ``ctx`` serializable."""
    public: list[dict[str, Any]] = []
    for error in errors:
        item = {key: error[key] for key in _PUBLIC_KEYS if key in error}
        ctx = error.get("ctx")
        if isinstance(ctx, dict):
            item["ctx"] = {key: _ctx_value(value) for key, value in ctx.items()}
        public.append(item)
    return public


async def validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """422 con el shape de FastAPI (``{"detail": [...]}``) pero sin ``input``."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={"detail": public_validation_errors(exc.errors())},
    )
