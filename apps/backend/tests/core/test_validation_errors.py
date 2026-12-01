"""El 422 de validación nunca devuelve lo que mandó el cliente (regla #4).

Unit (sin DB): las dependencias de los endpoints se reemplazan por dummies, así la
validación del body corre igual que en producción y el handler de
``app/core/validation_errors.py`` arma la respuesta. Cada caso manda un marcador
(un "secreto" o un texto de usuario) y exige 422 sin que el marcador aparezca en el
body de la respuesta.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from httpx import ASGITransport

from app.core.deps import (
    get_current_admin,
    get_current_user,
    get_db,
    get_embedder,
    get_llm_client,
    get_reranker,
    get_token_store,
)
from app.core.token_store import InMemoryTokenStore
from app.core.validation_errors import public_validation_errors
from app.main import app

SECRET = "MarcadorSecreto-9f3k"
LONG_TEXT = "texto del usuario " + SECRET + " " + "x" * 4100


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    async def _fake_db() -> AsyncIterator[object]:
        yield object()

    store = InMemoryTokenStore()
    app.dependency_overrides.update(
        {
            get_db: _fake_db,
            get_token_store: lambda: store,
            get_current_user: lambda: uuid.uuid4(),
            get_current_admin: lambda: uuid.uuid4(),
            get_llm_client: lambda: object(),
            get_embedder: lambda: object(),
            get_reranker: lambda: object(),
        }
    )
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as http:
            yield http
    finally:
        app.dependency_overrides.clear()


_REGISTER = "/v1/auth/register"

# (método, path, kwargs de httpx). Todos llevan SECRET en algún lugar del request.
CASES: dict[str, tuple[str, str, dict[str, Any]]] = {
    "missing_devuelve_el_body": (
        "POST",
        _REGISTER,
        {"json": {"password": SECRET + "1a", "invite_code": SECRET}},
    ),
    "extra_forbidden_password_confirmation": (
        "POST",
        _REGISTER,
        {
            "json": {
                "email": "a@example.com",
                "password": "supersecreta1",
                "password_confirmation": SECRET,
            }
        },
    ),
    "extra_forbidden_refresh_mal_escrito": (
        "POST",
        "/v1/auth/refresh",
        {"json": {"refresh_tokn": SECRET}},
    ),
    "body_string": ("POST", _REGISTER, {"json": f"password={SECRET}"}),
    "body_lista": ("POST", _REGISTER, {"json": [SECRET, {"password": SECRET}]}),
    "clave_con_otra_capitalizacion": (
        "POST",
        _REGISTER,
        {"json": {"email": "a@example.com", "Password": SECRET}},
    ),
    "text_plain_no_da_500": (
        "POST",
        _REGISTER,
        {"content": f"password={SECRET}".encode(), "headers": {"Content-Type": "text/plain"}},
    ),
    "form_no_da_500": ("POST", _REGISTER, {"data": {"password": SECRET}}),
    "chat_sin_mode": ("POST", "/v1/chat", {"json": {"text": SECRET}}),
    "chat_texto_largo": ("POST", "/v1/chat", {"json": {"text": LONG_TEXT, "mode": "vida"}}),
    "memoria_con_clave_de_mas": (
        "PATCH",
        "/v1/memory/semantic/ref-1",
        {"json": {"content": "ok", "otra": SECRET}},
    ),
    "admin_codigo_invalido": (
        "POST",
        "/v1/admin/invite-codes",
        {"json": {"code": SECRET + " !", "max_uses": 1}},
    ),
    "admin_falta_el_cupo": ("POST", "/v1/admin/invite-codes", {"json": {"code": SECRET}}),
}


@pytest.mark.parametrize("case", list(CASES), ids=list(CASES))
async def test_422_sin_eco_de_lo_enviado(client: httpx.AsyncClient, case: str) -> None:
    method, path, kwargs = CASES[case]
    resp = await client.request(method, path, **kwargs)

    assert resp.status_code == 422
    assert SECRET not in resp.text
    detail = resp.json()["detail"]
    assert detail
    for error in detail:
        assert "input" not in error
        assert set(error) <= {"type", "loc", "msg", "ctx"}


def test_public_validation_errors_normaliza_el_ctx() -> None:
    """El ``ctx`` sale serializable: excepciones a texto, fechas en ISO, sin bytes."""
    when = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
    [error] = public_validation_errors(
        [
            {
                "type": "value_error",
                "loc": ("body", "expires_at"),
                "msg": "Value error, el vencimiento tiene que ser a futuro",
                "input": SECRET,
                "ctx": {"error": ValueError("a futuro"), "when": when, "raw": b"crudo"},
                "url": "https://errors.pydantic.dev",
            }
        ]
    )
    assert error == {
        "type": "value_error",
        "loc": ("body", "expires_at"),
        "msg": "Value error, el vencimiento tiene que ser a futuro",
        "ctx": {"error": "a futuro", "when": when.isoformat(), "raw": None},
    }
