"""Pedir el código para recuperar la contraseña (ADR-034 D2), sin DB ni broker (UNIT).

Cubre ``POST /v1/auth/password/forgot``: con el mail apagado es 503; si no, 202 sin buscar
la cuenta y con la task encolada (doble); el rate-limit por mail no lleva la IP y el de IP
corta muchos mails; si el broker no responde, 503. Datos sintéticos.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from unittest.mock import MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.core.config import get_settings
from app.core.deps import get_token_store
from app.core.token_store import InMemoryTokenStore
from app.main import app

_URL = "/v1/auth/password/forgot"
_EMAIL = "persona@ejemplo.com"


@pytest.fixture
def enqueue(monkeypatch: pytest.MonkeyPatch) -> Iterator[MagicMock]:
    """Mail en ``fake`` y la task encolada en un doble."""
    monkeypatch.setenv("MAIL_BACKEND", "fake")
    get_settings.cache_clear()
    double = MagicMock()
    monkeypatch.setattr("app.api.v1.auth.enqueue_password_reset_mail", double)
    yield double
    get_settings.cache_clear()


async def _post(
    store: InMemoryTokenStore, body: object, *, ip: str = "127.0.0.1"
) -> httpx.Response:
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app, client=(ip, 50000))
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post(_URL, json=body)
    finally:
        app.dependency_overrides.clear()


async def test_encola_con_el_mail_normalizado_y_responde_202(enqueue: MagicMock) -> None:
    res = await _post(InMemoryTokenStore(), {"email": "  Persona@Ejemplo.COM "})

    assert res.status_code == 202
    assert res.content == b""
    enqueue.assert_called_once_with(_EMAIL)


async def test_con_el_mail_apagado_da_503_sin_encolar(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MAIL_BACKEND", "off")
    get_settings.cache_clear()
    double = MagicMock()
    monkeypatch.setattr("app.api.v1.auth.enqueue_password_reset_mail", double)
    try:
        res = await _post(InMemoryTokenStore(), {"email": _EMAIL})
    finally:
        get_settings.cache_clear()

    assert res.status_code == 503
    double.assert_not_called()


async def test_tres_por_hora_por_mail_desde_cualquier_ip(enqueue: MagicMock) -> None:
    store = InMemoryTokenStore()
    statuses = [
        (await _post(store, {"email": _EMAIL}, ip=f"10.0.0.{i}")).status_code for i in range(4)
    ]

    assert statuses == [202, 202, 202, 429]
    assert enqueue.call_count == 3


async def test_el_mismo_mail_escrito_distinto_comparte_el_limite(enqueue: MagicMock) -> None:
    store = InMemoryTokenStore()
    variants = ["persona@ejemplo.com", "PERSONA@ejemplo.com", " Persona@Ejemplo.COM", _EMAIL]
    statuses = [
        (await _post(store, {"email": email}, ip=f"10.0.1.{i}")).status_code
        for i, email in enumerate(variants)
    ]

    assert statuses == [202, 202, 202, 429]


async def test_diez_por_hora_por_ip_con_muchos_mails(enqueue: MagicMock) -> None:
    store = InMemoryTokenStore()
    statuses = [
        (await _post(store, {"email": f"persona{i}@ejemplo.com"})).status_code for i in range(11)
    ]

    assert statuses == [202] * 10 + [429]
    assert enqueue.call_count == 10


async def test_una_ip_pasada_de_tope_no_le_gasta_los_pedidos_a_un_mail(
    enqueue: MagicMock,
) -> None:
    store = InMemoryTokenStore()
    # La IP del atacante agota su tope y sigue mandando el mail de la víctima: 429.
    for i in range(10):
        await _post(store, {"email": f"persona{i}@ejemplo.com"}, ip="10.9.9.9")
    for _ in range(5):
        assert (await _post(store, {"email": _EMAIL}, ip="10.9.9.9")).status_code == 429

    # Desde su IP, la víctima tiene sus 3 pedidos enteros.
    statuses = [
        (await _post(store, {"email": _EMAIL}, ip="10.1.1.1")).status_code for _ in range(4)
    ]
    assert statuses == [202, 202, 202, 429]


async def test_si_el_broker_no_responde_da_503_sin_el_mail_en_logs(
    enqueue: MagicMock, caplog: pytest.LogCaptureFixture
) -> None:
    enqueue.side_effect = ConnectionError(f"broker caido mientras mandaba {_EMAIL}")

    with caplog.at_level(logging.ERROR):
        res = await _post(InMemoryTokenStore(), {"email": _EMAIL})

    assert res.status_code == 503
    assert "ConnectionError" in caplog.text
    assert _EMAIL not in caplog.text


@pytest.mark.parametrize(
    "body", [{}, {"email": "no-es-un-mail"}, {"email": _EMAIL, "x": 1}, {"email": [_EMAIL]}]
)
async def test_body_invalido_422_sin_devolver_el_valor(
    enqueue: MagicMock, body: dict[str, object]
) -> None:
    res = await _post(InMemoryTokenStore(), body)

    assert res.status_code == 422
    assert "no-es-un-mail" not in res.text
    assert _EMAIL not in res.text
    enqueue.assert_not_called()
