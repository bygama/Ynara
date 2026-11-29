"""Perfil del usuario: ``PATCH /v1/users/me`` y ``GET /v1/users/me/export``.

Escritura parcial del propio perfil (``display_name``, ``onboarding_completed``,
``retention_sensitive_days``). Es la identidad **PROPIA** (``CurrentUser`` del
JWT), no un recurso ajeno: el ``GET`` de la identidad vive en ``/v1/auth/me``;
acá va la edición. Sin migración (las columnas ya existen) y sobre la tabla
``users`` (operativa, **no** sagrada — regla #3 no aplica).

El export completo de la cuenta (perfil + memoria + sesiones + turnos vivos + agenda +
tareas + recordatorios + dispositivos) lo arma ``AccountExportService``
(``app/services/account_export.py``); acá queda solo lo HTTP: rate-limit, 401 si la
identidad caducó y el header de descarga.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse

from app.api.v1._http import too_many_requests
from app.core.config import get_settings
from app.core.deps import (
    UNAUTHORIZED_DETAIL,
    CurrentUser,
    DbSession,
    TokenStoreDep,
    get_embedder,
    get_reranker,
)
from app.core.ratelimit import check_memory_export_rate_limit
from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.reranker import Reranker
from app.models.user import User
from app.schemas.user import UserOut, UserUpdate
from app.services.account_export import AccountExportService, AccountNotFoundError

router = APIRouter()

EmbedderDep = Annotated[EmbeddingClient, Depends(get_embedder)]
RerankerDep = Annotated[Reranker, Depends(get_reranker)]

# Nombre del archivo que propone el header de descarga del export de la cuenta.
_ACCOUNT_EXPORT_FILENAME = "ynara-account-export.json"


def _unauthorized() -> HTTPException:
    """401 de identidad propia caduca (mismo shape que ``/v1/auth/me``)."""
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )


@router.patch("/users/me", response_model=UserOut, status_code=status.HTTP_200_OK)
async def update_me(
    payload: UserUpdate,
    session: DbSession,
    user_id: CurrentUser,
) -> UserOut:
    """Update parcial del perfil propio. 200 con el ``UserOut`` actualizado.

    - ``user_id`` sale del JWT (``CurrentUser``): 401 si el token falta / es
      inválido / expiró (lo resuelve ``get_current_user`` antes de entrar acá).
    - Solo se tocan los campos **enviados con valor no nulo** (``exclude_none``):
      un PATCH sin campos es un no-op idempotente y NO se puede pisar con ``null``
      un campo NOT NULL (``onboarding_completed`` / ``retention_sensitive_days``).
      Los rangos los valida ``UserUpdate`` (``display_name`` ≤40,
      ``retention_sensitive_days`` 30-365 → 422 fuera de rango).
    - 401 (no 404) si el ``sub`` válido ya no tiene fila: es la identidad PROPIA
      caduca, mismo criterio que ``/v1/auth/me`` (re-autenticarse).
    - **Sin rate-limit** (a diferencia de sessions/memory, que sí lo tienen): es un
      write de bajo costo sobre la PROPIA fila (un UPDATE puntual), sin vector de
      enumeración ni de DoS (no escanea ni dispara trabajo caro). Omisión
      deliberada; si se quisiera cobertura uniforme con el resto de los endpoints
      autenticados, sumar un bucket por ``user_id`` (patrón
      ``check_sessions_rate_limit``) es trivial.

    Regla #4: ``UserOut`` nunca expone ``password_hash`` (no es campo del schema).
    """
    user = await session.get(User, user_id)
    if user is None:
        raise _unauthorized()

    updates = payload.model_dump(exclude_none=True)
    for field, value in updates.items():
        setattr(user, field, value)

    await session.commit()
    await session.refresh(user)
    return UserOut.model_validate(user)


@router.get("/users/me/export", status_code=status.HTTP_200_OK)
async def export_account(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    embedder: EmbedderDep,
    reranker: RerankerDep,
) -> JSONResponse:
    """Exporta TODO lo que el backend guarda del usuario como un JSON descargable.

    - Contenido (``AccountExport``): perfil sin secretos, las 3 capas de memoria
      descifradas (el mismo ``MemoryExport`` de ``/v1/memory/export``), sesiones de chat,
      los turnos crudos que todavía no se purgaron (descifrados), agenda, tareas,
      recordatorios y dispositivos SIN el token de push.
    - Rate-limit: el MISMO bucket por ``user_id`` que ``GET /v1/memory/export``
      (``check_memory_export_rate_limit``), chequeado ANTES de tocar la DB. Las dos rutas
      descifran las mismas 3 capas: compartir la cuota evita que alternarlas duplique el
      techo del trabajo caro. fail-open si Redis cae; 429 con ``Retry-After``.
    - 401 si el token falta / es inválido, **o** si el ``sub`` válido ya no tiene fila
      (identidad propia caduca, mismo criterio que ``/v1/auth/me``; nunca 404).
    - Solo lectura: no escribe ``audit_log`` ni commitea (ver el service).

    Returns:
        ``JSONResponse`` con el ``AccountExport`` serializado, el header de descarga y
        ``Cache-Control: no-store`` (mismo criterio que ``/v1/memory/export``).
    """
    if not await check_memory_export_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().memory_export_window_seconds)
    service = AccountExportService(session, user_id, embedder=embedder, reranker=reranker)
    try:
        export = await service.export_all()
    except AccountNotFoundError as exc:
        raise _unauthorized() from exc
    return JSONResponse(
        content=export.model_dump(mode="json"),
        headers={
            "Content-Disposition": f'attachment; filename="{_ACCOUNT_EXPORT_FILENAME}"',
            "Cache-Control": "no-store",
        },
    )
