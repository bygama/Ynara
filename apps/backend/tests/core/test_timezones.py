"""Husos horarios: los nombres que mandan los navegadores.

Chrome informa Buenos Aires con el nombre viejo (``America/Buenos_Aires``), que la imagen de
producción solo conoce por el paquete ``tzdata``: Debian lo movió a ``tzdata-legacy``.
"""

from __future__ import annotations

import zoneinfo
from collections.abc import Iterator

import pytest
from pydantic import ValidationError

from app.schemas.user import UserUpdate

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
