"""Compuerta del registro por invitación para ``POST /v1/auth/register`` (privado del router).

Con ``AUTH_INVITE_REQUIRED`` prendido, el register llama a ``admit_with_invite`` antes
del alta: rechaza sin código, hashea la contraseña fuera del lock y descuenta un uso
del código en la misma transacción. Vive acá (y no en el service) porque arma el 403
de FastAPI; el descuento en sí es ``app.services.invites.consume_invite``.

Regla #4: ni el código ni el email viajan en el 403.
"""

from __future__ import annotations

import asyncio

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.services.invites import InviteRejectedError, InviteRejection, consume_invite

# Mensajes del 403. Neutros: no repiten el código ni el email. El cliente decide el
# copy por ``code``; ``message`` es el texto de respaldo.
_INVITE_REJECTION_MESSAGES: dict[InviteRejection, str] = {
    "invite_required": "hace falta un código de invitación para crear la cuenta",
    "invite_invalid": "el código de invitación no es válido",
    "invite_exhausted": "el código de invitación ya no tiene cupo",
    "invite_expired": "el código de invitación venció",
}


def invite_rejected(reason: InviteRejection) -> HTTPException:
    """403 del registro sin un código de invitación usable: ``{code, message}`` en ``detail``.

    Mismo shape de ``detail`` objeto que el 409 del wipe de memoria
    (``app/api/v1/memory.py``), para que el cliente distinga el motivo por ``code`` sin
    parsear texto.
    """
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={"code": reason, "message": _INVITE_REJECTION_MESSAGES[reason]},
    )


async def admit_with_invite(
    session: AsyncSession, *, invite_code: str | None, password: str
) -> str:
    """Valida y consume el código; devuelve el hash bcrypt de ``password`` ya calculado.

    NO commitea: el register commitea el uso junto con el alta. Si el alta falla después
    (409), su rollback devuelve el uso. Y sin un código usable no se llega al 409, que
    revela si un email existe.

    Raises:
        HTTPException: 403 con ``code`` ``invite_required``, ``invite_invalid``,
            ``invite_exhausted`` o ``invite_expired``. La sesión queda con rollback hecho.
    """
    # Sin código no hay nada que consumir: se rechaza antes de gastar un bcrypt.
    if not (invite_code or "").strip():
        raise invite_rejected("invite_required")
    # El bcrypt va ANTES de consumir y en un thread: el UPDATE del consumo toma el lock
    # de la fila del código hasta el commit, y con el hash adentro los registros de una
    # misma cohorte se encolarían detrás del bcrypt de cada uno. Que un código inválido
    # también lo pague es a propósito: así el 403 tarda lo mismo que un alta y el tiempo
    # de respuesta no distingue un código bueno de uno malo. No "optimizarlo".
    password_hash = await asyncio.to_thread(hash_password, password)
    try:
        await consume_invite(session, invite_code)
    except InviteRejectedError as exc:
        await session.rollback()
        raise invite_rejected(exc.reason) from exc
    return password_hash
