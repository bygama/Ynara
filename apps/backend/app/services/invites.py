"""Service de los códigos de invitación de la beta cerrada.

Dos superficies:

- **Registro** (``consume_invite``): lo llama ``POST /v1/auth/register`` con
  ``AUTH_INVITE_REQUIRED`` prendido, ANTES de crear el usuario y en la misma
  transacción. Si el alta falla después (email duplicado), el rollback de
  ``register_user`` deshace también el uso consumido.
- **Panel admin** (``create_invite`` / ``list_invites`` / ``deactivate_invite``):
  alta, listado con su uso y baja lógica. Cada alta y cada baja deja una fila en
  ``admin_audit`` (sin el código: ver regla #4 abajo).

Sin carreras: el uso se descuenta con un único ``UPDATE ... WHERE uses < max_uses
RETURNING id``. En Postgres (READ COMMITTED) dos registros concurrentes sobre el
mismo código se serializan en el lock de la fila: el segundo espera al commit del
primero y re-evalúa el ``WHERE`` sobre la versión nueva, así que el último cupo lo
gana uno solo. El ``CHECK uses <= max_uses`` de la tabla es el respaldo.

Regla #4: el código funciona como una credencial de alta, así que no se loguea, no va
a ``admin_audit.meta`` ni a las excepciones. Sin imports de FastAPI (ADR-011).
"""

from __future__ import annotations

import secrets
from datetime import datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import func

from app.models.admin_audit import AdminAudit
from app.models.invite_code import InviteCode
from app.schemas.invite_code import InviteCodeOut, InviteCodeStatus

InviteRejection = Literal["invite_required", "invite_invalid", "invite_exhausted", "invite_expired"]

# Alfabeto de los códigos generados: sin 0/O, 1/I/L ni U/V, que se confunden al
# dictarlos o copiarlos a mano. 10 caracteres de 29 posibles son ~48 bits.
_GENERATED_ALPHABET = "ABCDEFGHJKMNPQRSTWXYZ23456789"
_GENERATED_LENGTH = 10

# Tope del listado del panel: la beta tiene decenas de códigos, no miles.
_LIST_LIMIT = 500

_AUDIT_TARGET = "invite_code"


class InviteRejectedError(Exception):
    """El registro no puede usar el código. ``reason`` es el código de error del wire.

    Sin payload sensible: ni el código ni el email viajan en la excepción.
    """

    def __init__(self, reason: InviteRejection) -> None:
        super().__init__(reason)
        self.reason: InviteRejection = reason


class InviteCodeTakenError(Exception):
    """Ya existe un código igual (unique de ``invite_codes.code``). El service ya hizo rollback."""


def normalize_invite_code(raw: str) -> str:
    """Forma canónica de un código: sin espacios en los bordes y en mayúsculas.

    La misma en el alta y en el consumo; si difirieran, un código creado como
    ``beta-unsam`` no serviría tipeado ``BETA-UNSAM``.
    """
    return raw.strip().upper()


def generate_invite_code() -> str:
    """Código al azar (``secrets``) con el alfabeto sin caracteres ambiguos."""
    return "".join(secrets.choice(_GENERATED_ALPHABET) for _ in range(_GENERATED_LENGTH))


def invite_status(invite: InviteCode, *, now: datetime) -> InviteCodeStatus:
    """Estado de un código para el panel. La baja manda sobre el resto."""
    if not invite.is_active:
        return "inactive"
    if invite.expires_at is not None and invite.expires_at <= now:
        return "expired"
    if invite.uses >= invite.max_uses:
        return "exhausted"
    return "active"


def to_invite_out(invite: InviteCode, *, now: datetime) -> InviteCodeOut:
    """Arma el ``InviteCodeOut`` del panel, con ``remaining`` y ``status`` calculados."""
    return InviteCodeOut(
        id=invite.id,
        code=invite.code,
        max_uses=invite.max_uses,
        uses=invite.uses,
        remaining=max(invite.max_uses - invite.uses, 0),
        is_active=invite.is_active,
        expires_at=invite.expires_at,
        created_at=invite.created_at,
        status=invite_status(invite, now=now),
    )


async def consume_invite(session: AsyncSession, raw_code: str | None) -> UUID:
    """Descuenta un uso del código y devuelve su id. NO commitea (lo hace el register).

    El descuento es un único ``UPDATE`` condicional: activo, con cupo y sin vencer
    (contra el reloj de la base). Si no toca ninguna fila, una lectura aparte decide el
    motivo para el mensaje: inexistente o dado de baja (``invite_invalid``, sin
    distinguir entre los dos), vencido (``invite_expired``) o sin cupo
    (``invite_exhausted``). Sin código, ``invite_required``.

    Raises:
        InviteRejectedError: con el motivo como ``reason``.
    """
    code = normalize_invite_code(raw_code) if raw_code is not None else ""
    if not code:
        raise InviteRejectedError("invite_required")

    consumed = await session.scalar(
        update(InviteCode)
        .where(
            InviteCode.code == code,
            InviteCode.is_active.is_(True),
            InviteCode.uses < InviteCode.max_uses,
            or_(InviteCode.expires_at.is_(None), InviteCode.expires_at > func.now()),
        )
        .values(uses=InviteCode.uses + 1)
        .returning(InviteCode.id)
        .execution_options(synchronize_session=False)
    )
    if consumed is not None:
        return consumed

    # El vencimiento se decide con el MISMO reloj que el UPDATE (``now()`` de la base),
    # para que un desfasaje con el reloj de la app no lo reporte como falta de cupo.
    row = (
        await session.execute(
            select(
                InviteCode.is_active,
                and_(
                    InviteCode.expires_at.is_not(None),
                    InviteCode.expires_at <= func.now(),
                ),
            ).where(InviteCode.code == code)
        )
    ).one_or_none()
    if row is None or not row[0]:
        raise InviteRejectedError("invite_invalid")
    if row[1]:
        raise InviteRejectedError("invite_expired")
    raise InviteRejectedError("invite_exhausted")


async def create_invite(
    session: AsyncSession,
    *,
    admin_id: UUID,
    code: str | None,
    max_uses: int,
    expires_at: datetime | None,
) -> InviteCode:
    """Crea un código (generado si no viene) y deja el alta en ``admin_audit``. NO commitea.

    Raises:
        InviteCodeTakenError: si el código ya existe. La sesión queda con rollback hecho.
    """
    invite = InviteCode(
        code=normalize_invite_code(code) if code is not None else generate_invite_code(),
        max_uses=max_uses,
        expires_at=expires_at,
    )
    session.add(invite)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise InviteCodeTakenError from exc
    await session.refresh(invite)
    session.add(
        AdminAudit(
            admin_id=admin_id,
            action="invite_code.create",
            target_type=_AUDIT_TARGET,
            target_id=invite.id,
            meta={"max_uses": max_uses, "expires": expires_at is not None},
        )
    )
    await session.flush()
    return invite


async def list_invites(session: AsyncSession) -> list[InviteCode]:
    """Los códigos del más nuevo al más viejo (hasta ``_LIST_LIMIT``)."""
    result = await session.scalars(
        select(InviteCode)
        .order_by(InviteCode.created_at.desc(), InviteCode.id.desc())
        .limit(_LIST_LIMIT)
    )
    return list(result)


async def deactivate_invite(
    session: AsyncSession, *, admin_id: UUID, invite_id: UUID
) -> InviteCode | None:
    """Da de baja un código (``is_active=false``). ``None`` si no existe. NO commitea.

    Idempotente: dar de baja uno ya dado de baja no cambia nada ni suma otra fila al
    ``admin_audit``. Los usuarios que ya se registraron con el código no se tocan.
    """
    invite = await session.get(InviteCode, invite_id)
    if invite is None:
        return None
    if invite.is_active:
        invite.is_active = False
        session.add(
            AdminAudit(
                admin_id=admin_id,
                action="invite_code.deactivate",
                target_type=_AUDIT_TARGET,
                target_id=invite.id,
                meta={"uses": invite.uses, "max_uses": invite.max_uses},
            )
        )
        await session.flush()
        await session.refresh(invite)
    return invite
