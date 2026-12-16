"""Tests de la config de Web Push (``VAPID_*``, ADR-042): apagado por default y fail-fast.

Las tres variables van juntas o ninguna; la pública tiene que salir de la privada y el
``VAPID_SUBJECT`` es un ``mailto:`` o una URL https. Los errores nunca incluyen una clave.
"""

from __future__ import annotations

import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import ValidationError

from app.core.config import Settings
from app.core.ratelimit import check_push_test_rate_limit
from app.core.token_store import InMemoryTokenStore
from app.integrations.web_push_crypto import b64url_encode, public_key_b64


def _settings(**overrides: object) -> Settings:
    kwargs: dict[str, object] = {
        "_env_file": None,
        "DATABASE_URL": "postgresql://test:test@localhost/test",
        "REDIS_URL": "redis://localhost:6379/0",
        "JWT_SECRET": "x" * 40,
        "VAPID_PUBLIC_KEY": "",
        "VAPID_PRIVATE_KEY": "",
        "VAPID_SUBJECT": "",
    }
    kwargs.update(overrides)
    return Settings(**kwargs)  # type: ignore[arg-type]


def _keys() -> tuple[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    private = b64url_encode(key.private_numbers().private_value.to_bytes(32, "big"))
    return public_key_b64(key), private


def test_off_by_default() -> None:
    settings = _settings()
    assert settings.push_available is False
    assert settings.vapid_public_key == ""


def test_on_with_the_three_variables() -> None:
    public, private = _keys()
    settings = _settings(
        VAPID_PUBLIC_KEY=f"  {public}  ",
        VAPID_PRIVATE_KEY=private,
        VAPID_SUBJECT="mailto:avisos@example.com",
    )
    assert settings.push_available is True
    assert settings.vapid_public_key == public


@pytest.mark.parametrize("missing", ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"])
def test_partial_config_fails(missing: str) -> None:
    public, private = _keys()
    values = {
        "VAPID_PUBLIC_KEY": public,
        "VAPID_PRIVATE_KEY": private,
        "VAPID_SUBJECT": "https://ynara.app",
    }
    values[missing] = ""
    with pytest.raises(ValidationError, match="las tres juntas"):
        _settings(**values)


def test_public_key_must_match_the_private_one() -> None:
    _public, private = _keys()
    other_public, _ = _keys()
    with pytest.raises(ValidationError, match="no corresponde") as exc:
        _settings(
            VAPID_PUBLIC_KEY=other_public,
            VAPID_PRIVATE_KEY=private,
            VAPID_SUBJECT="mailto:a@b.c",
        )
    assert private not in str(exc.value)


def test_private_key_must_be_a_p256_scalar() -> None:
    public, _ = _keys()
    with pytest.raises(ValidationError, match="escalar P-256") as exc:
        _settings(VAPID_PUBLIC_KEY=public, VAPID_PRIVATE_KEY="corta", VAPID_SUBJECT="mailto:a@b.c")
    assert "corta" not in str(exc.value)


def test_subject_must_be_mailto_or_https() -> None:
    public, private = _keys()
    with pytest.raises(ValidationError, match="mailto: o https://"):
        _settings(VAPID_PUBLIC_KEY=public, VAPID_PRIVATE_KEY=private, VAPID_SUBJECT="ynara")


async def test_push_test_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PUSH_TEST_MAX_REQUESTS", "2")
    from app.core.config import get_settings

    get_settings.cache_clear()
    try:
        store = InMemoryTokenStore()
        assert await check_push_test_rate_limit(store, user_id="u1")
        assert await check_push_test_rate_limit(store, user_id="u1")
        assert not await check_push_test_rate_limit(store, user_id="u1")
        assert await check_push_test_rate_limit(store, user_id="u2")
    finally:
        get_settings.cache_clear()
