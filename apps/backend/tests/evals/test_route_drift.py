"""El turno del runner es el que manda ``route``.

Si alguien cambia cómo el chat arma el system, las tools, el alias o la intención de
razonamiento, y el runner no acompaña, la evaluación pasa a medir otra cosa. Este test
corre ``route`` de verdad (con la base mockeada y el reloj fijo) y compara TODO lo que
le llega al cliente con lo que manda el runner para el mismo pedido.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest

from app.enums import Mode
from app.llm import router as router_mod
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.llm.config import load_llm_config
from app.llm.router import route
from app.llm.schemas import ChatRequest, CompletionResult
from evals.harness import build_turn, call_model

_TZ = "America/Argentina/Buenos_Aires"
_NOW = datetime(2026, 11, 25, 10, 30, tzinfo=ZoneInfo(_TZ))
_TEXT = "Agendame turno con el dentista mañana a las 15"
_PLAIN_TEXT = "Agendame la reunión mañana a las 15"
_BASES = frozenset({"conversacional", "agente"})


class _SpyClient:
    """Guarda los argumentos de cada ``complete``, sin filtrar ninguno."""

    def __init__(self, served: frozenset[str]) -> None:
        self._served = served
        self.calls: list[dict[str, Any]] = []

    def serves_model(self, model: str) -> bool:
        return model in self._served

    async def complete(self, **kwargs: Any) -> CompletionResult:
        self.calls.append(kwargs)
        return CompletionResult(
            text="ok",
            finish_reason="stop",
            prompt_tokens=1,
            completion_tokens=1,
            model_name="org/model",
            latency_ms=1.0,
        )


@pytest.mark.parametrize("auto_routed", [True, False])
@pytest.mark.parametrize("mode", list(Mode))
@pytest.mark.parametrize(
    ("served", "text", "own_model"),
    [
        (_BASES, _TEXT, False),
        (_BASES | set(Mode), _TEXT, False),
        (_BASES | set(Mode), _PLAIN_TEXT, True),
    ],
    ids=["sin_claves", "salud", "clave_del_modo"],
)
async def test_runner_sends_what_route_sends(
    served: frozenset[str],
    text: str,
    own_model: bool,
    mode: Mode,
    auto_routed: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    config = load_llm_config()
    # Reloj fijo y memoria vacía: lo único que el runner no toma de producción.
    monkeypatch.setattr(router_mod, "current_now", lambda *_a, **_k: _NOW)
    monkeypatch.setattr(router_mod, "render_context_block", AsyncMock(return_value=""))

    from_route = _SpyClient(served)
    await route(
        ChatRequest(
            text=text,
            mode=mode,
            session_id="s-drift",
            auto_routed=auto_routed,
            # A mano no hay marca del clasificador; en «Automático», el runner la da por común.
            sensitive=not auto_routed,
        ),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=from_route,  # type: ignore[arg-type]
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=config,
        tz=_TZ,
    )

    from_runner = _SpyClient(served)
    turn = build_turn(mode, text, now=_NOW, tz=_TZ, config=config, auto_routed=auto_routed)
    await call_model(from_runner, turn)  # type: ignore[arg-type]

    # El modelo base que sigue si el propio falla: no viaja al proveedor, y el runner mide el
    # propio sin respaldo.
    backup = from_route.calls[0].pop("backup_model", None)
    assert backup == (config.modes[mode].model if own_model and auto_routed else None)
    # Mismos argumentos y mismos valores: ni un ``max_tokens`` ni una ``temperature``
    # que el chat no mande.
    assert from_runner.calls[0] == from_route.calls[0]
    assert set(from_route.calls[0]) == {"model", "messages", "tools", "thinking"}
    # El modelo propio del modo solo en «Automático»; el alias base si no lo hay o el texto
    # es de salud.
    expected = mode if own_model and auto_routed else config.modes[mode].model
    assert from_route.calls[0]["model"] == expected


def test_case_now_is_expressed_in_the_case_timezone() -> None:
    """Un «ahora» escrito en UTC llega al modelo como hora local, igual que en el chat."""
    same_instant_utc = datetime(2026, 11, 25, 13, 30, tzinfo=UTC)
    local = build_turn(Mode.VIDA, _TEXT, now=_NOW, tz=_TZ)
    from_utc = build_turn(Mode.VIDA, _TEXT, now=same_instant_utc, tz=_TZ)
    assert from_utc.messages[1].content == local.messages[1].content
    assert "10:30" in str(local.messages[1].content)
