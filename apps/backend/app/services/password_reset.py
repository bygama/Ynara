"""Recuperar la contraseña con un código de un solo uso (ADR-034).

El código lo genera el worker cuando la persona lo pide, y le llega por mail. Acá vive lo
que comparten el pedido y el uso: cómo se arma y se normaliza el código, y restablecer la
contraseña con él.

Regla #4: ni el código, ni el mail, ni la contraseña van a logs ni a excepciones.
"""

from __future__ import annotations

import asyncio
import secrets
from collections.abc import Collection
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.core.token_store import TokenStore
from app.models.user import User
from app.services.auth import bump_session_epoch, log_security_event, normalize_email

# 31 caracteres sin ambiguos: sin 0, O, 1, I ni L (ADR-034 D3).
RESET_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
RESET_CODE_LENGTH = 8
# El código vale 30 minutos y acepta 5 intentos (ADR-034 D3).
RESET_CODE_TTL_SECONDS = 30 * 60
RESET_CODE_MAX_ATTEMPTS = 5

# Id que ninguna cuenta tiene: contra él se consulta el código cuando no hay a quién
# cambiarle la contraseña, para que Redis se toque en todos los caminos (ver reset_password).
_NO_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000"


def generate_reset_code() -> str:
    """Un código nuevo de ``RESET_CODE_LENGTH`` caracteres, con ``secrets``."""
    return "".join(secrets.choice(RESET_CODE_ALPHABET) for _ in range(RESET_CODE_LENGTH))


def format_reset_code(code: str) -> str:
    """Para mostrarlo: dos grupos de 4 separados por un guion."""
    return f"{code[:4]}-{code[4:]}"


def normalize_reset_code(raw: str) -> str | None:
    """El código como se guardó, o ``None`` si no puede ser uno.

    Ignora mayúsculas, espacios y guiones. Algo que no tiene el largo o usa caracteres
    fuera del alfabeto no es un código: ni se intenta, así no gasta un intento.
    """
    code = "".join(ch for ch in raw.upper() if not ch.isspace() and ch != "-")
    if len(code) != RESET_CODE_LENGTH or any(ch not in RESET_CODE_ALPHABET for ch in code):
        return None
    return code


async def reset_password(
    session: AsyncSession,
    store: TokenStore,
    *,
    email: str,
    code: str,
    new_password: str,
    admin_ids: Collection[str],
    epoch_ttl_seconds: int,
) -> UUID | None:
    """Restablece la contraseña con el código. **Commitea** si sale bien.

    Devuelve el id del usuario, o ``None`` si no se pudo: el mail no tiene cuenta, la cuenta
    no tiene contraseña o es de un admin (``is_admin`` o ``admin_ids``: a un admin nunca se
    le manda un código, ADR-034 D2), el código no tiene forma de código o no es el vigente.
    El endpoint da el mismo 400 en todos los casos.

    Con un código con forma, Redis se consulta siempre, también cuando no hay a quién
    cambiarle la contraseña (contra un id que ninguna cuenta tiene): así un Redis caído da
    503 exista o no la cuenta, y los dos caminos tardan lo mismo. Si no, el 503 o la demora
    dirían qué mails tienen cuenta con contraseña.

    Si sale bien guarda la contraseña nueva y corta todas las sesiones
    (``bump_session_epoch``, que commitea todo junto). El código se consume antes: si el
    corte falla, el código ya se gastó y la persona pide otro.

    Raises:
        TokenStoreUnavailableError: Redis no respondió. La base no cambió, pero si falló el
            corte de las sesiones el código ya se gastó.
    """
    normalized = normalize_reset_code(code)
    if normalized is None:
        return None
    # FOR UPDATE: un reset y una unión con Google de la misma cuenta se ordenan.
    user = await session.scalar(
        select(User).where(User.email == normalize_email(email)).with_for_update()
    )
    eligible = (
        user is not None
        and user.password_hash is not None
        and not user.is_admin
        and str(user.id) not in admin_ids
    )
    target = str(user.id) if eligible and user is not None else _NO_ACCOUNT_ID
    consumed = await store.consume_password_reset_code(
        target, normalized, max_attempts=RESET_CODE_MAX_ATTEMPTS
    )
    if not eligible or not consumed or user is None:
        return None
    user_id = user.id
    # bcrypt fuera del event loop, como en el registro por invitación.
    user.password_hash = await asyncio.to_thread(hash_password, new_password)
    await session.flush()
    # Otro código pedido antes y todavía en la cola no puede pisar la contraseña nueva.
    await store.drop_password_reset_code(str(user_id))
    await bump_session_epoch(session, store, user_id, ttl_seconds=epoch_ttl_seconds)
    log_security_event("password_reset", user_id)
    return user_id
