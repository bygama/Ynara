"""``POST /v1/auth/google`` sin DB (UNIT): verificación, uso único y errores (ADR-032 D1).

El verificador y el service se reemplazan por dobles: acá se prueba el orden del endpoint,
los códigos de respuesta y los tokens que emite. La verificación real está en
``tests/core/test_google_id_token.py`` y el service contra Postgres en
``tests/services/test_google_sign_in.py``. Todo con datos sintéticos.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.core.config import get_settings
from app.core.deps import (
    UNAUTHORIZED_DETAIL,
    get_current_claims,
    get_db,
    get_google_verifier,
    get_token_store,
)
from app.core.google_id_token import (
    GoogleIdentity,
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
)
from app.core.security import SEP_CLAIM, SID_CLAIM, verify_token
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.main import app
from app.models.user import User
from app.schemas.user import UserOut
from app.services.auth import (
    GOOGLE_ACCOUNT_CONFLICT,
    GOOGLE_LINK_REQUIRES_PASSWORD,
    GoogleSignIn,
    GoogleSignInConflictError,
    GoogleSignInRaceError,
    google_vouches_for_email,
)

_SIGN_IN = "app.api.v1.auth.sign_in_with_google"


def _identity(**overrides: Any) -> GoogleIdentity:
    data: dict[str, Any] = {
        "sub": "sub-sintetico",
        "email": "persona.sintetica@gmail.com",
        "hd": None,
        "jti": uuid.uuid4().hex,
        "exp": int(time.time()) + 3600,
        "nonce": None,
    }
    data.update(overrides)
    return GoogleIdentity(**data)


class _Verifier:
    """Verificador falso: devuelve la identidad o levanta lo que se le pida."""

    def __init__(self, result: GoogleIdentity | Exception) -> None:
        self.result = result
        self.credentials: list[str] = []

    async def verify(self, credential: str) -> GoogleIdentity:
        self.credentials.append(credential)
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


async def _post(
    verifier: _Verifier | None,
    store: InMemoryTokenStore | None = None,
    db: MagicMock | None = None,
    body: dict[str, Any] | None = None,
) -> httpx.Response:
    session = db or MagicMock(rollback=AsyncMock())

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store or InMemoryTokenStore()
    app.dependency_overrides[get_google_verifier] = lambda: verifier
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post(
                "/v1/auth/google", json=body if body is not None else {"credential": "id-token"}
            )
    finally:
        app.dependency_overrides.clear()


def _result(*, linked: bool = False, epoch: int = 0) -> GoogleSignIn:
    return GoogleSignIn(
        user=User(id=uuid.uuid4(), session_epoch=epoch), linked=linked, created=False
    )


# ---------- apagado, rate-limit y validación ----------


async def test_sin_client_id_404() -> None:
    resp = await _post(None)
    assert resp.status_code == 404


async def test_rate_limit_429(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.api.v1.auth.check_google_rate_limit", AsyncMock(return_value=False))
    verifier = _Verifier(_identity())
    resp = await _post(verifier)
    assert resp.status_code == 429
    assert "Retry-After" in resp.headers
    assert verifier.credentials == []


@pytest.mark.parametrize(
    "body", [{}, {"credential": ""}, {"credential": "x" * 8193}, {"credential": "t", "extra": 1}]
)
async def test_body_invalido_422(body: dict[str, Any]) -> None:
    resp = await _post(_Verifier(_identity()), body=body)
    assert resp.status_code == 422
    assert "x" * 50 not in resp.text


# ---------- verificación y uso único ----------


async def test_token_invalido_401_uniforme() -> None:
    resp = await _post(_Verifier(InvalidGoogleTokenError()))
    assert resp.status_code == 401
    assert resp.json() == {"detail": UNAUTHORIZED_DETAIL}
    assert resp.headers["WWW-Authenticate"] == "Bearer"


async def test_sin_claves_de_google_503() -> None:
    resp = await _post(_Verifier(GoogleKeysUnavailableError()))
    assert resp.status_code == 503


async def test_el_mismo_token_entra_una_sola_vez(monkeypatch: pytest.MonkeyPatch) -> None:
    sign_in = AsyncMock(return_value=_result())
    monkeypatch.setattr(_SIGN_IN, sign_in)
    store = InMemoryTokenStore()
    verifier = _Verifier(_identity())

    first = await _post(verifier, store)
    replay = await _post(verifier, store)

    assert first.status_code == 200
    assert replay.status_code == 401
    assert replay.json() == {"detail": UNAUTHORIZED_DETAIL}
    assert sign_in.await_count == 1


async def test_la_marca_dura_hasta_que_vence_el_margen(monkeypatch: pytest.MonkeyPatch) -> None:
    """Un token vencido hace 30 s (dentro del margen) igual se marca, con TTL positivo."""
    monkeypatch.setattr(_SIGN_IN, AsyncMock(return_value=_result()))
    store = InMemoryTokenStore()
    claim = AsyncMock(return_value=True)
    store.claim_google_token = claim  # type: ignore[method-assign]
    identity = _identity(exp=int(time.time()) - 30)

    resp = await _post(_Verifier(identity), store)

    assert resp.status_code == 200
    ttl = claim.await_args.kwargs["ttl_seconds"]
    assert 1 <= ttl <= 31
    assert claim.await_args.args == (identity.jti,)


async def test_sin_redis_para_marcar_el_token_503(monkeypatch: pytest.MonkeyPatch) -> None:
    sign_in = AsyncMock(return_value=_result())
    monkeypatch.setattr(_SIGN_IN, sign_in)
    store = InMemoryTokenStore()
    store.claim_google_token = AsyncMock(  # type: ignore[method-assign]
        side_effect=TokenStoreUnavailableError("token store no disponible")
    )

    resp = await _post(_Verifier(_identity()), store)

    assert resp.status_code == 503
    sign_in.assert_not_awaited()


# ---------- resultado del service ----------


async def test_entra_y_emite_tokens_con_la_epoca(monkeypatch: pytest.MonkeyPatch) -> None:
    result = _result(epoch=3)
    sign_in = AsyncMock(return_value=result)
    monkeypatch.setattr(_SIGN_IN, sign_in)

    resp = await _post(_Verifier(_identity()))

    assert resp.status_code == 200
    body = resp.json()
    assert body["account_linked"] is False
    assert body["token_type"] == "bearer"
    access = verify_token(body["access_token"], expected_type="access")
    refresh = verify_token(body["refresh_token"], expected_type="refresh")
    assert access["sub"] == refresh["sub"] == str(result.user.id)
    assert access[SEP_CLAIM] == refresh[SEP_CLAIM] == 3
    assert access[SID_CLAIM] == refresh[SID_CLAIM]
    assert sign_in.await_args.kwargs["epoch_ttl_seconds"] > 0


async def test_una_cuenta_unida_lo_dice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(_SIGN_IN, AsyncMock(return_value=_result(linked=True, epoch=1)))
    resp = await _post(_Verifier(_identity()))
    assert resp.status_code == 200
    assert resp.json()["account_linked"] is True


@pytest.mark.parametrize("code", [GOOGLE_LINK_REQUIRES_PASSWORD, GOOGLE_ACCOUNT_CONFLICT])
async def test_conflicto_409_con_codigo(monkeypatch: pytest.MonkeyPatch, code: str) -> None:
    monkeypatch.setattr(_SIGN_IN, AsyncMock(side_effect=GoogleSignInConflictError(code)))
    resp = await _post(_Verifier(_identity()))
    assert resp.status_code == 409
    detail = resp.json()["detail"]
    assert detail["code"] == code
    assert detail["message"]
    assert "persona.sintetica" not in resp.text


@pytest.mark.parametrize(
    "error",
    [TokenStoreUnavailableError("token store no disponible"), GoogleSignInRaceError()],
)
async def test_falla_al_unir_503_con_rollback(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    monkeypatch.setattr(_SIGN_IN, AsyncMock(side_effect=error))
    db = MagicMock(rollback=AsyncMock())
    resp = await _post(_Verifier(_identity()), db=db)
    assert resp.status_code == 503
    db.rollback.assert_awaited()


async def test_entra_con_codigo_de_invitacion_obligatorio(monkeypatch: pytest.MonkeyPatch) -> None:
    """Google entra sin código aunque el registro por invitación esté prendido (D1)."""
    settings = get_settings().model_copy(update={"auth_invite_required": True})
    monkeypatch.setattr("app.api.v1.auth.get_settings", lambda: settings)
    monkeypatch.setattr(_SIGN_IN, AsyncMock(return_value=_result()))

    resp = await _post(_Verifier(_identity()))

    assert resp.status_code == 200


# ---------- pura: de qué mails responde Google ----------


@pytest.mark.parametrize(
    ("email", "hd", "expected"),
    [
        ("persona@gmail.com", None, True),
        ("Persona@GoogleMail.com", None, True),
        ("persona@escuela.edu.ar", "escuela.edu.ar", True),
        ("persona@proveedor.com.ar", None, False),
        ("persona@gmail.com.ar", None, False),
    ],
)
def test_google_vouches_for_email(email: str, hd: str | None, expected: bool) -> None:
    assert google_vouches_for_email(_identity(email=email, hd=hd)) is expected


# ---------- UserOut ----------


def test_user_out_dice_como_entra_la_cuenta() -> None:
    now = datetime.now(UTC)
    base: dict[str, Any] = {
        "email": "a@gmail.com",
        "is_ephemeral": False,
        "onboarding_completed": False,
        "time_zone": "UTC",
        "preferences": {},
        "retention_sensitive_days": 180,
        "created_at": now,
        "updated_at": now,
    }
    con_clave = UserOut.model_validate(
        User(id=uuid.uuid4(), **base, password_hash="hash-de-relleno")
    )
    con_google = UserOut.model_validate(User(id=uuid.uuid4(), **base, google_sub="sub-1"))
    efimera = UserOut.model_validate(
        User(id=uuid.uuid4(), **{**base, "email": None, "is_ephemeral": True})
    )

    assert (con_clave.has_password, con_clave.has_google) == (True, False)
    assert (con_google.has_password, con_google.has_google) == (False, True)
    assert (efimera.has_password, efimera.has_google) == (False, False)
    assert "password_hash" not in con_clave.model_dump()
    assert "google_sub" not in con_google.model_dump()


async def test_entra_aunque_un_corte_sin_guardar_dejo_la_copia_alta(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Una cuenta solo de Google no tiene otra forma de volver a entrar."""
    result = _result(epoch=1)
    monkeypatch.setattr(_SIGN_IN, AsyncMock(return_value=result))
    store = InMemoryTokenStore()
    await store.raise_user_epoch(str(result.user.id), 2, ttl_seconds=600)
    db = MagicMock(scalar=AsyncMock(return_value=1), rollback=AsyncMock())

    resp = await _post(_Verifier(_identity()), store, db)

    assert resp.status_code == 200
    claims = await get_current_claims(resp.json()["access_token"], store)
    assert claims["sub"] == str(result.user.id)
