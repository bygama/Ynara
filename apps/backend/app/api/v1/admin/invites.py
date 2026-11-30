"""Códigos de invitación de la beta cerrada: alta, listado con su uso y baja.

Capa FINA sobre ``app/services/invites.py``. Gate: ``CurrentAdmin`` en las tres rutas
(sin admin, el 401 estático de ``get_current_admin``). Son las únicas escrituras del
panel sobre la base: no tocan contenido de usuarios ni tablas sagradas, solo la tabla
operativa ``invite_codes`` y su rastro en ``admin_audit``.

Regla #4: el código se devuelve al admin (lo necesita para repartirlo) pero no se
loguea ni va a ``admin_audit``.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, status

from app.core.deps import CurrentAdmin, DbSession
from app.schemas.invite_code import InviteCodeCreate, InviteCodeList, InviteCodeOut
from app.services.invites import (
    InviteCodeTakenError,
    create_invite,
    deactivate_invite,
    list_invites,
    to_invite_out,
)

router = APIRouter()


@router.get("/admin/invite-codes", response_model=InviteCodeList, status_code=200)
async def admin_list_invite_codes(session: DbSession, admin_id: CurrentAdmin) -> InviteCodeList:
    """Los códigos con su uso (``uses``/``max_uses``/``remaining``) y su estado."""
    now = datetime.now(UTC)
    invites = await list_invites(session)
    return InviteCodeList(items=[to_invite_out(invite, now=now) for invite in invites])


@router.post(
    "/admin/invite-codes", response_model=InviteCodeOut, status_code=status.HTTP_201_CREATED
)
async def admin_create_invite_code(
    body: InviteCodeCreate, session: DbSession, admin_id: CurrentAdmin
) -> InviteCodeOut:
    """Crea un código con cupo. 201; 409 si el código pedido ya existe; 422 validación."""
    try:
        invite = await create_invite(
            session,
            admin_id=admin_id,
            code=body.code,
            max_uses=body.max_uses,
            expires_at=body.expires_at,
        )
    except InviteCodeTakenError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="ese código ya existe"
        ) from exc
    await session.commit()
    return to_invite_out(invite, now=datetime.now(UTC))


@router.delete("/admin/invite-codes/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
async def admin_deactivate_invite_code(
    invite_id: UUID, session: DbSession, admin_id: CurrentAdmin
) -> Response:
    """Da de baja un código (baja lógica, idempotente). 204; 404 si no existe.

    La fila queda con ``is_active=false`` para conservar el historial de uso; los
    registros que ya entraron con el código no se tocan.
    """
    invite = await deactivate_invite(session, admin_id=admin_id, invite_id=invite_id)
    if invite is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="código inexistente")
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
