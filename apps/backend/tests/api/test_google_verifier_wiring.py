"""Cableado del verificador de Google: el lifespan lo arma solo con Client ID (ADR-032 D1).

Corre el lifespan real de ``app.main`` sin servicios externos: el verificador no baja
claves hasta el primer ``verify``.
"""

from __future__ import annotations

from collections.abc import Iterator
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.deps import get_google_verifier
from app.core.google_id_token import GoogleIdTokenVerifier


@pytest.fixture
def _settings_fresh() -> Iterator[None]:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.mark.usefixtures("_settings_fresh")
def test_sin_client_id_no_hay_verificador(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "")
    from app.main import app

    with TestClient(app, raise_server_exceptions=True):
        assert app.state.google_verifier is None


@pytest.mark.usefixtures("_settings_fresh")
def test_con_client_id_hay_verificador_y_se_cierra(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "cliente-sintetico.apps.googleusercontent.com")
    from app.main import app

    with TestClient(app, raise_server_exceptions=True):
        verifier = app.state.google_verifier
        assert isinstance(verifier, GoogleIdTokenVerifier)
        http = verifier._http
        assert not http.is_closed

    assert http.is_closed


def test_la_dep_lee_el_verificador_de_app_state() -> None:
    verifier = GoogleIdTokenVerifier("cliente", httpx.AsyncClient())
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(google_verifier=verifier)))
    assert get_google_verifier(request) is verifier  # type: ignore[arg-type]


def test_la_dep_sin_lifespan_devuelve_none() -> None:
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    assert get_google_verifier(request) is None  # type: ignore[arg-type]
