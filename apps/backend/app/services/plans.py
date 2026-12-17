"""Planes de Ynara: cuál tiene una cuenta y qué topes le tocan (ADR-043).

Único lugar que resuelve el plan y sus topes. Premium es **solo más uso**: los mismos
modos, tools y memoria, con topes diarios de chat y voz más altos. Lo usan el chat
(``api/v1/chat.py``), la voz (``api/v1/voice.py``) y ``/v1/billing/me``.

- ``effective_plan``: ``premium`` mientras ``users.premium_until`` sea futuro; si no,
  ``free``. No mira si el cobro está prendido: un Premium otorgado a mano vale igual.
- ``plan_limits``: los topes del plan, leídos de ``Settings``. Los de ``free`` son los
  settings de siempre (``CHAT_DAILY_*``, ``VOICE_DAILY_*``), así que sin nadie Premium
  todo funciona exactamente como antes de los planes.

Sin FastAPI ni sesión de base: recibe todo por argumento.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum

from app.core.config import Settings

__all__ = ["Plan", "PlanLimits", "effective_plan", "plan_limits"]


class Plan(StrEnum):
    """El plan efectivo de una cuenta. No es una columna: sale de ``premium_until``."""

    FREE = "free"
    PREMIUM = "premium"


@dataclass(frozen=True)
class PlanLimits:
    """Los topes diarios de un plan.

    ``chat_cost_limit_usd`` en ``None`` es sin tope en plata: todo el uso cuenta en tokens
    contra ``chat_token_limit`` (``app/services/usage.py``).
    """

    chat_token_limit: int
    chat_cost_limit_usd: float | None
    voice_audio_seconds: int
    voice_speech_chars: int


def effective_plan(premium_until: datetime | None, now: datetime) -> Plan:
    """``premium`` si ``premium_until`` es posterior a ``now``; si no, ``free``."""
    if premium_until is not None and premium_until > now:
        return Plan.PREMIUM
    return Plan.FREE


def plan_limits(plan: Plan, settings: Settings) -> PlanLimits:
    """Los topes de ``plan`` según la config."""
    if plan is Plan.PREMIUM:
        return PlanLimits(
            chat_token_limit=settings.premium_chat_daily_token_limit,
            chat_cost_limit_usd=settings.premium_chat_daily_cost_limit_usd,
            voice_audio_seconds=settings.premium_voice_daily_audio_seconds,
            voice_speech_chars=settings.premium_voice_daily_speech_chars,
        )
    return PlanLimits(
        chat_token_limit=settings.chat_daily_token_limit,
        chat_cost_limit_usd=settings.chat_daily_cost_limit_usd,
        voice_audio_seconds=settings.voice_daily_audio_seconds,
        voice_speech_chars=settings.voice_daily_speech_chars,
    )
