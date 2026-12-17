"""Plan efectivo y topes por plan (ADR-043). Unit, sin DB.

La invariante del cobro apagado: sin Premium, los topes son EXACTAMENTE los settings de
siempre (``CHAT_DAILY_*`` y ``VOICE_DAILY_*``), así chat y voz responden igual que antes de
los planes. Los tests de ``test_chat_daily_limit.py`` y ``test_voice.py`` lo cubren en los
endpoints; ``tests/api/test_billing.py`` cubre que no se llama a Mercado Pago.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.config import get_settings
from app.services.plans import Plan, PlanLimits, effective_plan, plan_limits

_NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)


def test_effective_plan() -> None:
    assert effective_plan(None, _NOW) is Plan.FREE
    assert effective_plan(_NOW, _NOW) is Plan.FREE  # vence en el instante
    assert effective_plan(_NOW - timedelta(seconds=1), _NOW) is Plan.FREE
    assert effective_plan(_NOW + timedelta(seconds=1), _NOW) is Plan.PREMIUM


def test_free_limits_are_the_settings_of_always() -> None:
    """Invariante: el plan gratuito usa los mismos settings, con los mismos valores."""
    settings = get_settings()
    assert plan_limits(Plan.FREE, settings) == PlanLimits(
        chat_token_limit=settings.chat_daily_token_limit,
        chat_cost_limit_usd=settings.chat_daily_cost_limit_usd,
        voice_audio_seconds=settings.voice_daily_audio_seconds,
        voice_speech_chars=settings.voice_daily_speech_chars,
    )


def test_premium_limits_are_the_premium_settings_and_not_lower() -> None:
    settings = get_settings()
    premium = plan_limits(Plan.PREMIUM, settings)
    free = plan_limits(Plan.FREE, settings)
    assert premium == PlanLimits(
        chat_token_limit=settings.premium_chat_daily_token_limit,
        chat_cost_limit_usd=settings.premium_chat_daily_cost_limit_usd,
        voice_audio_seconds=settings.premium_voice_daily_audio_seconds,
        voice_speech_chars=settings.premium_voice_daily_speech_chars,
    )
    assert premium.chat_token_limit >= free.chat_token_limit
    assert premium.voice_audio_seconds >= free.voice_audio_seconds
    assert premium.voice_speech_chars >= free.voice_speech_chars


def test_plan_values_are_the_wire_values() -> None:
    assert [plan.value for plan in Plan] == ["free", "premium"]
