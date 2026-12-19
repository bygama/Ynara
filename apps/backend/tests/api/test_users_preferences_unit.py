"""Tests unit (sin DB) del merge de ``preferences`` en ``PATCH /v1/users/me`` (B6).

El merge lee y reescribe la columna JSONB: dos PATCH simultáneos se pisarían. El
endpoint toma la fila con ``SELECT ... FOR UPDATE`` (y ``populate_existing``) solo
cuando el PATCH trae ``preferences``, y mergea sobre esa fila fresca. La sesión es un
``MagicMock``; el caso con base real está en ``test_users.py`` (integración).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

from sqlalchemy.dialects import postgresql

from app.api.v1.users import update_me
from app.models.user import User
from app.schemas.user import UserUpdate


def _user(preferences: dict[str, object]) -> User:
    now = datetime.now(UTC)
    return User(
        id=uuid.uuid4(),
        email=None,
        display_name="Demo",
        is_ephemeral=False,
        onboarding_completed=True,
        time_zone="UTC",
        preferences=preferences,
        retention_sensitive_days=180,
        created_at=now,
        updated_at=now,
    )


def _session(user: User) -> MagicMock:
    session = MagicMock()
    session.scalar = AsyncMock(return_value=user)
    session.get = AsyncMock(return_value=user)
    session.commit = AsyncMock()
    session.refresh = AsyncMock()
    return session


async def test_preferences_patch_locks_the_row_and_merges_on_it() -> None:
    user = _user({"interested_modes": ["vida"], "theme": "light"})
    session = _session(user)

    out = await update_me(
        UserUpdate.model_validate({"preferences": {"voice_speed": 1.1}}), session, user.id
    )

    session.get.assert_not_awaited()
    [stmt] = session.scalar.await_args.args
    sql = str(stmt.compile(dialect=postgresql.dialect()))
    assert "FOR NO KEY UPDATE" in sql
    assert stmt.get_execution_options().get("populate_existing") is True
    assert out.preferences == {"interested_modes": ["vida"], "theme": "light", "voice_speed": 1.1}
    session.commit.assert_awaited_once()


async def test_patch_without_preferences_does_not_lock() -> None:
    user = _user({"theme": "dark"})
    session = _session(user)

    out = await update_me(UserUpdate.model_validate({"display_name": "Otro"}), session, user.id)

    session.scalar.assert_not_awaited()
    assert out.display_name == "Otro"
    assert out.preferences == {"theme": "dark"}
