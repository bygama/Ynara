"""Búsqueda de la cuenta del mail de recuperación contra Postgres (INTEGRATION).

El unit test usa un doble de la sesión; acá la consulta corre de verdad: el mail que llega
con mayúsculas y espacios encuentra la cuenta guardada normalizada. Datos sintéticos.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from app.workflows.password_reset_mail import RecipientKind, _find_recipient

pytestmark = pytest.mark.integration


async def _seed(session: AsyncSession, **fields: object) -> User:
    user = User(**fields)
    session.add(user)
    await session.flush()
    return user


async def test_encuentra_la_cuenta_con_el_mail_como_lo_escribio_la_persona(
    db_session: AsyncSession,
) -> None:
    local = f"persona-{uuid.uuid4().hex[:8]}"
    user = await _seed(
        db_session, email=f"{local}@ejemplo.com", password_hash="hash-de-relleno-no-credencial"
    )

    recipient = await _find_recipient(
        db_session, f"  {local.upper()}@Ejemplo.COM ", admin_ids=frozenset()
    )

    assert recipient is not None
    assert recipient.user_id == str(user.id)
    assert recipient.kind is RecipientKind.PASSWORD


async def test_una_cuenta_solo_con_google_recibe_el_aviso(db_session: AsyncSession) -> None:
    email = f"google-{uuid.uuid4().hex[:8]}@ejemplo.com"
    await _seed(db_session, email=email, google_sub=f"sub-{uuid.uuid4().hex}")

    recipient = await _find_recipient(db_session, email, admin_ids=frozenset())

    assert recipient is not None
    assert recipient.kind is RecipientKind.GOOGLE


async def test_un_mail_sin_cuenta_no_recibe_nada(db_session: AsyncSession) -> None:
    email = f"nadie-{uuid.uuid4().hex[:8]}@ejemplo.com"

    assert await _find_recipient(db_session, email, admin_ids=frozenset()) is None
