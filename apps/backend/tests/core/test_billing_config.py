"""Config de planes y cobro (ADR-043): defaults, topes de Premium y fail-fast de production.

- El cobro arranca apagado y los topes gratuitos son los de siempre.
- Cada tope de Premium es al menos el de la gratuita: uno configurado menor no arranca; uno
  con su default se sube al de la gratuita (subir un tope gratuito no rompe el arranque).
- En production, ``BILLING_ENABLED=true`` exige ``MP_ACCESS_TOKEN``, ``MP_WEBHOOK_SECRET`` y
  ``WEB_APP_URL`` https. Los errores no repiten secretos.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.ratelimit import check_billing_rate_limit
from app.core.token_store import InMemoryTokenStore
from tests.core.test_config import _PROD_CLEAN, _settings


def test_billing_is_off_by_default_and_free_limits_do_not_change() -> None:
    settings = _settings()
    assert settings.billing_enabled is False
    assert settings.chat_daily_token_limit == 200_000
    assert settings.chat_daily_cost_limit_usd == 2.0
    assert settings.voice_daily_audio_seconds == 1800
    assert settings.voice_daily_speech_chars == 20000
    assert settings.premium_chat_daily_token_limit == 600_000
    assert settings.premium_chat_daily_cost_limit_usd == 6.0
    assert settings.premium_voice_daily_audio_seconds == 5400
    assert settings.premium_voice_daily_speech_chars == 60000
    assert settings.billing_premium_price_ars == 6900
    assert settings.billing_grace_days == 3
    assert settings.mp_api_base_url == "https://api.mercadopago.com"


@pytest.mark.parametrize(
    ("free", "premium"),
    [
        ("CHAT_DAILY_TOKEN_LIMIT", "PREMIUM_CHAT_DAILY_TOKEN_LIMIT"),
        ("VOICE_DAILY_AUDIO_SECONDS", "PREMIUM_VOICE_DAILY_AUDIO_SECONDS"),
        ("VOICE_DAILY_SPEECH_CHARS", "PREMIUM_VOICE_DAILY_SPEECH_CHARS"),
    ],
)
def test_explicit_premium_below_free_does_not_boot(free: str, premium: str) -> None:
    with pytest.raises(ValidationError, match="menor que el de la gratuita"):
        _settings(**{free: 10_000, premium: 9_999})


@pytest.mark.parametrize(
    ("free", "field"),
    [
        ("CHAT_DAILY_TOKEN_LIMIT", "premium_chat_daily_token_limit"),
        ("VOICE_DAILY_AUDIO_SECONDS", "premium_voice_daily_audio_seconds"),
        ("VOICE_DAILY_SPEECH_CHARS", "premium_voice_daily_speech_chars"),
    ],
)
def test_default_premium_follows_a_raised_free_limit(free: str, field: str) -> None:
    """Subir un tope gratuito por encima del default de Premium no rompe el arranque."""
    settings = _settings(**{free: 9_000_000})
    assert getattr(settings, field) == 9_000_000


def test_premium_cost_limit() -> None:
    with pytest.raises(ValidationError, match="PREMIUM_CHAT_DAILY_COST_LIMIT_USD"):
        _settings(CHAT_DAILY_COST_LIMIT_USD=3.0, PREMIUM_CHAT_DAILY_COST_LIMIT_USD=2.5)
    # Default de Premium por debajo de una gratuita subida: toma el de la gratuita.
    assert _settings(CHAT_DAILY_COST_LIMIT_USD=9.0).premium_chat_daily_cost_limit_usd == 9.0
    # La gratuita sin tope en plata (vacío): Premium con su default también queda sin tope.
    off = _settings(CHAT_DAILY_COST_LIMIT_USD="")
    assert off.chat_daily_cost_limit_usd is None
    assert off.premium_chat_daily_cost_limit_usd is None
    # Premium sin tope en plata siempre vale (es más que cualquier tope).
    assert _settings(PREMIUM_CHAT_DAILY_COST_LIMIT_USD="").premium_chat_daily_cost_limit_usd is None
    with pytest.raises(ValidationError):
        _settings(CHAT_DAILY_COST_LIMIT_USD="", PREMIUM_CHAT_DAILY_COST_LIMIT_USD=5.0)


def test_production_with_billing_off_needs_nothing() -> None:
    assert _settings(**_PROD_CLEAN).billing_enabled is False


@pytest.mark.parametrize("missing", ["MP_ACCESS_TOKEN", "MP_WEBHOOK_SECRET"])
def test_production_billing_needs_the_credentials(missing: str) -> None:
    values = {
        "BILLING_ENABLED": True,
        "MP_ACCESS_TOKEN": "APP_USR-token-de-mentira",
        "MP_WEBHOOK_SECRET": "secreto-de-mentira",
        "WEB_APP_URL": "https://app.ynara.test",
        missing: "  ",
    }
    with pytest.raises(ValidationError, match=missing) as excinfo:
        _settings(**_PROD_CLEAN, **values)
    assert "de-mentira" not in str(excinfo.value)


def test_production_billing_needs_a_public_web_url() -> None:
    values = {
        "BILLING_ENABLED": True,
        "MP_ACCESS_TOKEN": "APP_USR-token-de-mentira",
        "MP_WEBHOOK_SECRET": "secreto-de-mentira",
    }
    with pytest.raises(ValidationError, match="WEB_APP_URL"):
        _settings(**_PROD_CLEAN, **values)
    ok = _settings(**_PROD_CLEAN, **values, WEB_APP_URL="https://app.ynara.test/")
    assert ok.web_app_url == "https://app.ynara.test"


def test_billing_urls_are_validated() -> None:
    with pytest.raises(ValidationError):
        _settings(MP_API_BASE_URL="http://api.mercadopago.com")
    with pytest.raises(ValidationError):
        _settings(WEB_APP_URL="https://app.ynara.test/?x=1")


async def test_billing_rate_limit_per_user(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _settings(BILLING_CHECKOUT_MAX_REQUESTS=2)
    monkeypatch.setattr("app.core.ratelimit.get_settings", lambda: settings)
    store = InMemoryTokenStore()
    assert await check_billing_rate_limit(store, user_id="a")
    assert await check_billing_rate_limit(store, user_id="a")
    assert not await check_billing_rate_limit(store, user_id="a")
    assert await check_billing_rate_limit(store, user_id="b")


def test_empty_billing_urls_are_the_defaults() -> None:
    """El compose pasa ``WEB_APP_URL`` vacía con el cobro apagado: no rompe el arranque."""
    settings = _settings(WEB_APP_URL="", MP_API_BASE_URL=" ")
    assert settings.web_app_url == "http://localhost:3000"
    assert settings.mp_api_base_url == "https://api.mercadopago.com"
    assert _settings(**_PROD_CLEAN, WEB_APP_URL="").billing_enabled is False


def test_provider_configured_follows_the_access_token() -> None:
    """Baja, sync, webhook y reconciliación dependen del token, no de ``BILLING_ENABLED``."""
    assert _settings().billing_provider_configured is False
    assert _settings(MP_ACCESS_TOKEN="  ").billing_provider_configured is False
    with_token = _settings(MP_ACCESS_TOKEN="APP_USR-token-de-mentira")
    assert with_token.billing_provider_configured is True
    assert with_token.billing_enabled is False


def test_production_only_talks_to_the_real_mercadopago_api() -> None:
    with pytest.raises(ValidationError, match="MP_API_BASE_URL"):
        _settings(**_PROD_CLEAN, MP_API_BASE_URL="https://api.mercadopago.test")
    assert _settings(**_PROD_CLEAN).mp_api_base_url == "https://api.mercadopago.com"
    # Fuera de production se puede apuntar a otro host (tests, sandbox propio).
    assert _settings(MP_API_BASE_URL="https://api.mercadopago.test").mp_api_base_url


@pytest.mark.parametrize(
    "web_app_url",
    [
        "https://localhost:3000",
        "https://app.localhost",
        "https://127.0.0.1",
        "https://10.0.0.5",
        "https://[::1]",
    ],
)
def test_production_billing_needs_a_non_local_web_url(web_app_url: str) -> None:
    values = {
        "BILLING_ENABLED": True,
        "MP_ACCESS_TOKEN": "APP_USR-token-de-mentira",
        "MP_WEBHOOK_SECRET": "secreto-de-mentira",
        "WEB_APP_URL": web_app_url,
    }
    with pytest.raises(ValidationError, match="WEB_APP_URL"):
        _settings(**_PROD_CLEAN, **values)
