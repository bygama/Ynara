"""Traza de un turno del chat: una línea de log con ids y números, nada de contenido.

Una línea JSON por turno en el logger ``app.services.turn_trace`` (nivel ``INFO``), con
el mensaje ``turn_trace {...}``. Es lo que hace falta para ajustar la caché, el esfuerzo
y el TTL: tokens por clase, costo, tiempo hasta el primer texto, cada tool con su estado
y su duración, y cuántos mensajes del historial recortó el router.

Por qué un log y no una tabla: los logs JSON ya existen (``app/core/logging_setup.py``)
y se consultan donde se consultan los demás; una tabla pediría migración, retención y un
lector, y el acumulado por día ya está en ``llm_usage_daily``. Si hace falta cruzar
turnos con SQL, se pasa a tabla con los mismos campos.

Regla #4a: solo ids opacos (usuario, sesión), enums (modo, ``finish_reason``), nombres
de tools del registry, códigos de error de ``tool_error`` y números. Ni el texto, ni los
argumentos, ni el resultado de una tool.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from app.llm.usage import UsageTally
from app.services.turn_actions import known_tool_name
from app.services.usage import tally_cost_micros

logger = logging.getLogger(__name__)

_CODE_MAX = 64


@dataclass(frozen=True)
class TurnTiming:
    """Los tiempos del turno: total, hasta el primer texto y de cada tool (en orden)."""

    total_ms: int
    first_token_ms: int | None = None
    tool_ms: Sequence[int] = ()


def _tool_status(result: object) -> str:
    """``ok``, ``error:<code>`` o el ``status`` propio de la tool (``confirmation_required``)."""
    if not isinstance(result, Mapping):
        return "ok"
    error = result.get("error")
    if isinstance(error, Mapping):
        code = error.get("code")
        return f"error:{code[:_CODE_MAX]}" if isinstance(code, str) else "error"
    status = result.get("status")
    if status in {"confirmation_required", "not_wired"}:
        return str(status)
    return "ok"


def _tools(actions: Sequence[Mapping[str, object]], tool_ms: Sequence[int]) -> list[dict]:
    """Cada tool con su estado y, si se midió (``/chat/stream``), su duración."""
    timed = len(tool_ms) == len(actions)
    tools: list[dict[str, object]] = []
    for index, action in enumerate(actions):
        tools.append(
            {
                # Un nombre que ningún registry conoce es texto del modelo (regla #4a).
                "name": known_tool_name(action.get("name"), action.get("result")),
                "status": _tool_status(action.get("result")),
                "ms": tool_ms[index] if timed else None,
            }
        )
    return tools


def build_turn_trace(
    *,
    user_id: UUID,
    session_id: str,
    mode: str,
    finish_reason: str | None,
    usage: UsageTally,
    classifier_usage: UsageTally | None,
    actions: Sequence[Mapping[str, object]],
    history_loaded: int,
    timing: TurnTiming,
) -> dict[str, object]:
    """Los campos de la traza (el uso del clasificador suma a los totales)."""
    total = UsageTally()
    total.merge(usage)
    if classifier_usage is not None:
        total.merge(classifier_usage)
    by_model = total.by_model()
    history_sent = usage.history_sent
    return {
        "user_id": str(user_id),
        "session_id": session_id,
        "mode": mode,
        "finish_reason": finish_reason,
        "models": sorted(by_model),
        "calls": sum(u.calls for u in by_model.values()),
        "unknown_calls": sum(u.unknown_calls for u in by_model.values()),
        "classifier_calls": (
            sum(u.calls for u in classifier_usage.by_model().values()) if classifier_usage else 0
        ),
        "prompt_tokens": sum(u.prompt_tokens for u in by_model.values()),
        "completion_tokens": sum(u.completion_tokens for u in by_model.values()),
        "cache_read_tokens": sum(u.cache_read_tokens for u in by_model.values()),
        "cache_write_tokens": sum(u.cache_write_tokens for u in by_model.values()),
        "cost_micros": sum(
            tally_cost_micros(
                model,
                prompt_tokens=u.prompt_tokens,
                completion_tokens=u.completion_tokens,
                cache_read_tokens=u.cache_read_tokens,
                cache_write_tokens=u.cache_write_tokens,
            )
            for model, u in by_model.items()
        ),
        "total_ms": timing.total_ms,
        "first_token_ms": timing.first_token_ms,
        "tools": _tools(actions, timing.tool_ms),
        "history_loaded": history_loaded,
        "history_sent": history_sent,
        "history_trimmed": (
            max(history_loaded - history_sent, 0) if history_sent is not None else None
        ),
    }


def log_turn_trace(**fields: Any) -> None:
    """Arma la traza (``build_turn_trace``) y la emite; nunca rompe el turno ya commiteado."""
    try:
        trace = build_turn_trace(**fields)
        logger.info("turn_trace %s", json.dumps(trace, sort_keys=True, ensure_ascii=False))
    except Exception as exc:
        logger.warning("turn_trace failed: %s", type(exc).__name__)
