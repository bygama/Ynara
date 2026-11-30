"""Helpers HTTP compartidos entre los routers de ``/v1``.

Sede ÚNICA de utilidades de respuesta que varios routers necesitan idénticas, para
no triplicar el mismo helper en ``auth.py`` / ``chat.py`` / ``memory.py`` (deuda
marcada en el review de #156). No importa FastAPI más allá de ``HTTPException`` /
``status`` ni toca dominio: es puro wire.
"""

from __future__ import annotations

from fastapi import HTTPException, status
from fastapi.responses import JSONResponse

# Código y texto del 429 del tope diario de uso del chat. Va con la forma
# ``{"error", "detail"}`` que lee el front (``ApiErrorBodySchema``), no con el
# ``{"detail"}`` del rate-limit: el cliente lo distingue por ``error``.
DAILY_LIMIT_CODE = "daily_limit_reached"
DAILY_LIMIT_DETAIL = (
    "Llegaste al tope de uso de hoy. Vas a poder seguir charlando desde la medianoche "
    "(hora de Argentina)."
)


def too_many_requests(retry_after: int) -> HTTPException:
    """429 uniforme del rate-limit, compartido por los routers de ``/v1``.

    Mismo shape en ``auth.py`` (login/register/refresh), ``chat.py`` (chat) y
    ``memory.py`` (export): un ``detail`` neutro (regla #4: ni PII, ni texto de
    usuario, ni contenido de memoria) + el header ``Retry-After`` con la ventana del
    bucket de CADA call site (cada uno pasa la suya). El ``detail`` uniforme no
    introduce oráculo de enumeración (mismo cuerpo en todos los casos).

    ``retry_after`` (segundos) llena el header ``Retry-After`` para que el cliente
    sepa cuánto esperar antes de reintentar.
    """
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail="demasiados intentos, intente mas tarde",
        headers={"Retry-After": str(retry_after)},
    )


def daily_limit_reached(retry_after: int) -> JSONResponse:
    """429 del tope diario de tokens del chat, con ``Retry-After`` hasta la medianoche.

    Se devuelve (no se levanta) porque ``HTTPException`` solo arma ``{"detail": ...}`` y
    el front necesita el código en ``error``.
    """
    return JSONResponse(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        content={"error": DAILY_LIMIT_CODE, "detail": DAILY_LIMIT_DETAIL},
        headers={"Retry-After": str(retry_after)},
    )


def service_unavailable(retry_after: int | None = None) -> HTTPException:
    """503 uniforme cuando falta una dependencia externa (p.ej. el proveedor de embeddings).

    Mismo shape que ``too_many_requests``: un ``detail`` neutro (regla #4: ni el texto
    del usuario ni el que devolvió el proveedor) y, si el call site sabe cuánto esperar,
    el header ``Retry-After`` en segundos. Sin esa espera no se manda el header: un
    valor inventado haría que el cliente reintente a ciegas.
    """
    headers = {"Retry-After": str(retry_after)} if retry_after is not None else None
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="servicio no disponible, intente mas tarde",
        headers=headers,
    )
