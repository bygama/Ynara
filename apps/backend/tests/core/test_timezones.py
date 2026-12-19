"""Husos horarios: los nombres que mandan los navegadores y el respaldo de la app.

Chrome informa Buenos Aires con el nombre viejo (``America/Buenos_Aires``), que la imagen de
producción solo conoce por el paquete ``tzdata``: Debian lo movió a ``tzdata-legacy``.
"""

from __future__ import annotations

import zoneinfo
from collections.abc import Iterator
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.api.v1.today import _resolve_user_tz
from app.core.constants import APP_TIMEZONE
from app.core.timezones import tz_or_app
from app.schemas.user import UserUpdate
from app.services.chat import ChatService
from app.workflows._push import user_zone

_CHROME_BUENOS_AIRES = "America/Buenos_Aires"
_UNKNOWN = "America/No_Existe"


@pytest.fixture
def only_tzdata_package() -> Iterator[None]:
    """Sin los husos del sistema: solo cuenta el paquete ``tzdata``, en cualquier máquina."""
    zoneinfo.reset_tzpath(to=())
    zoneinfo.ZoneInfo.clear_cache()
    yield
    zoneinfo.reset_tzpath()
    zoneinfo.ZoneInfo.clear_cache()


@pytest.mark.usefixtures("only_tzdata_package")
@pytest.mark.parametrize("name", [_CHROME_BUENOS_AIRES, "America/Argentina/Buenos_Aires"])
def test_profile_accepts_the_names_browsers_send(name: str) -> None:
    assert UserUpdate(time_zone=name).time_zone == name


@pytest.mark.usefixtures("only_tzdata_package")
@pytest.mark.parametrize(
    "name", ["America", "America/Argentina", pytest.param("x" * 300, id="larguisimo"), _UNKNOWN]
)
def test_profile_rejects_what_is_not_a_zone_without_echo(name: str) -> None:
    """Una carpeta de ``tzdata`` o un nombre larguísimo es un 422, no un error del servidor."""
    with pytest.raises(ValidationError) as exc:
        UserUpdate(time_zone=name)
    assert exc.value.errors()[0]["type"] == "invalid_time_zone"
    assert name not in exc.value.errors()[0]["msg"]


@pytest.mark.parametrize("name", [None, "", "America", _UNKNOWN])
def test_tz_or_app_falls_back_to_the_app_zone(name: str | None) -> None:
    assert tz_or_app(name) == APP_TIMEZONE
    assert user_zone(name).key == APP_TIMEZONE


def test_tz_or_app_keeps_a_known_zone() -> None:
    assert tz_or_app("Europe/Madrid") == "Europe/Madrid"


@pytest.mark.parametrize(
    ("saved", "expected"), [(_UNKNOWN, APP_TIMEZONE), ("Europe/Madrid", "Europe/Madrid")]
)
async def test_chat_and_today_survive_a_saved_zone_the_server_does_not_know(
    saved: str, expected: str
) -> None:
    session = SimpleNamespace(get=AsyncMock(return_value=SimpleNamespace(time_zone=saved)))
    chat = SimpleNamespace(_session=session, _user_id=uuid4())

    assert await ChatService._resolve_user_tz(chat) == expected  # type: ignore[arg-type]
    assert await _resolve_user_tz(session, uuid4()) == expected  # type: ignore[arg-type]
