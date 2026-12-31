"""La marca «común» del clasificador, desde el endpoint hasta ``route`` (ADR-044 D2).

Corre ``_run_turn`` del endpoint sin base: la sesión, el store de turnos y ``route`` van
parchados y el modelo es un ``FakeLlmClient``. Lo que se mira es con qué marca llega el turno
al router, qué recibe el clasificador y qué se lee de la base.
"""

from __future__ import annotations

import logging
import re
import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.api.v1.chat import _done_payload
from app.api.v1.chat import _run_turn as run_endpoint_turn
from app.enums import Mode, TurnRole
from app.llm.clients.fakes import FakeLlmClient
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.errors import LlmTimeoutError, degraded_response
from app.llm.schemas import ChatRequest, ChatResponse, CompletionResult
from app.schemas.chat import ChatHttpRequest
from app.services.chat import ChatService
from tests.services.test_chat_memory_pause import _db

_BASES = frozenset({"agente", "conversacional"})
_OWN = _BASES | {"vida"}
_COMMON = "vida comun"


def _answer(text: str) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="stop",
        model_name="m",
        prompt_tokens=700,
        completion_tokens=len(text),
        latency_ms=1.0,
    )


class _Turn:
    """Lo que dejó un turno: la marca que vio ``route``, las llamadas y las lecturas."""

    def __init__(self) -> None:
        self.request: ChatRequest | None = None
        self.llm = FakeLlmClient(models=_OWN)
        self.classifier_reads: list[tuple[uuid.UUID, int]] = []
        self.had_crisis = AsyncMock(return_value=False)
        self.trace = MagicMock()
        self.usage = AsyncMock()
        self.response: tuple[ChatResponse, Mode] | None = None

    @property
    def sensitive(self) -> bool:
        assert self.request is not None
        return self.request.sensitive


async def _run(
    answer: CompletionResult | BaseException | None = None,
    *,
    served: frozenset[str] = _OWN,
    mode: Mode | str = "auto",
    previous: Mode | None = None,
    ended: bool = False,
    crisis: bool = False,
    enabled: bool = True,
    said: tuple[str, str] | BaseException = ("mañana lo operan", "¿Cómo estás vos?"),
    stopped: bool = False,
    **body: Any,
) -> _Turn:
    turn = _Turn()
    turn.llm = FakeLlmClient(models=served)
    if isinstance(answer, BaseException):
        turn.llm.queue_error(answer)
    elif answer is not None:
        turn.llm.queue_result(answer)
    turn.had_crisis = AsyncMock(return_value=crisis)

    async def _route(request: ChatRequest, **_kwargs: Any) -> ChatResponse:
        turn.request = request
        return ChatResponse(text="listo", session_id="s", finish_reason="stop")

    previous_session = SimpleNamespace(id=uuid.uuid4(), mode=previous) if previous else None
    # Otra sesión: así la lectura del historial del turno no se confunde con la del clasificador.
    chat_session = SimpleNamespace(id=uuid.uuid4(), mode=Mode.VIDA)

    async def _recent(session_id: uuid.UUID, limit: int) -> list[Any]:
        if previous_session is not None and session_id == previous_session.id and limit == 4:
            turn.classifier_reads.append((session_id, limit))
            if isinstance(said, BaseException):
                raise said
            return [
                SimpleNamespace(role=TurnRole.USER, content=said[0]),
                SimpleNamespace(role=TurnRole.MODEL, content=said[1]),
            ]
        return []

    store = MagicMock(list_recent_for_session=AsyncMock(side_effect=_recent))
    db = _db()
    service = ChatService(
        db, uuid.uuid4(), llm_client=turn.llm, embedder=MagicMock(), reranker=MagicMock()
    )
    api, chat = "app.api.v1.chat", "app.services.chat"
    check = SimpleNamespace(reached=False, now=datetime.now(UTC))
    settings = SimpleNamespace(mode_classifier_enabled=enabled)
    if previous_session is not None:
        body["session_id"] = previous_session.id
    with (
        patch(f"{api}._check_daily_limit", AsyncMock(return_value=check)),
        patch(f"{api}.previous_session", AsyncMock(return_value=previous_session)),
        patch(f"{api}.has_ended", AsyncMock(return_value=ended)),
        patch(f"{api}.get_settings", return_value=settings),
        patch(f"{api}.resolve_chat_session", AsyncMock(return_value=chat_session)),
        patch(f"{api}._memory_paused", AsyncMock(return_value=True)),
        patch(f"{chat}.route", _route),
        patch(f"{chat}.LlmUsageStore", return_value=MagicMock(record=turn.usage)),
        patch(f"{chat}.ConversationTurnStore", return_value=store),
        patch.object(ChatService, "has_stopped_question", AsyncMock(return_value=stopped)),
        patch.object(ChatService, "_session_had_crisis", turn.had_crisis),
        patch.object(ChatService, "_carried_history", AsyncMock(return_value=[])),
        patch.object(ChatService, "_persist_turns", AsyncMock(return_value=3)),
        patch(f"{chat}.log_turn_trace", turn.trace),
    ):
        turn.response = await run_endpoint_turn(
            db,
            service,
            user_id=uuid.uuid4(),
            body=ChatHttpRequest(text="¿y ahora qué?", mode=mode, **body),
        )
    return turn


@pytest.mark.parametrize("previous", [None, Mode.VIDA, Mode.ESTUDIO])
async def test_the_common_mark_reaches_the_router(previous: Mode | None) -> None:
    assert (await _run(_answer(_COMMON), previous=previous)).sensitive is False


@pytest.mark.parametrize(
    "case",
    [
        pytest.param({"mode": Mode.VIDA}, id="a_mano"),
        pytest.param({"enabled": False}, id="clasificador_apagado"),
        pytest.param({"previous": Mode.VIDA, "drop_last_turns": 1}, id="reescribir"),
        pytest.param(
            {"previous": Mode.VIDA, "replace_stopped": True, "stopped": True}, id="mandar_de_nuevo"
        ),
        pytest.param({"previous": Mode.VIDA, "crisis": True}, id="retenida_por_crisis"),
        pytest.param({"answer": LlmTimeoutError("lento")}, id="timeout"),
        pytest.param({"answer": degraded_response(text="", model_name="m")}, id="degradada"),
        pytest.param({"answer": _answer("no sé")}, id="invalida"),
        pytest.param({"answer": _answer("vida")}, id="una_palabra"),
        pytest.param({"answer": _answer("vida delicado")}, id="delicado"),
        pytest.param({"answer": _answer(_COMMON), "served": _BASES}, id="sin_claves"),
        pytest.param({"answer": _answer(_COMMON), "previous": Mode.BIENESTAR}, id="bienestar"),
        pytest.param(
            {"answer": _answer(_COMMON), "previous": Mode.VIDA, "ended": True, "crisis": True},
            id="terminada_con_crisis",
        ),
        pytest.param(
            {"answer": _answer(_COMMON), "previous": Mode.VIDA, "said": ("no", CRISIS_RESPONSE)},
            id="crisis_entre_lo_leido",
        ),
        pytest.param(
            {"answer": _answer(_COMMON), "previous": Mode.VIDA, "said": RuntimeError("base")},
            id="historial_ilegible",
        ),
        pytest.param(
            {"answer": _answer(_COMMON), "instruction": "continue", "continue_after": "y"},
            id="seguir",
        ),
    ],
)
async def test_without_the_common_mark_the_turn_is_sensitive(case: dict[str, Any]) -> None:
    turn = await _run(**case)
    assert turn.sensitive is True
    # Los que no traen respuesta no llaman al clasificador.
    assert len(turn.llm.complete_calls) == ("answer" in case)


def _sent(turn: _Turn) -> str:
    return turn.llm.complete_calls[0]["messages"][1].content


async def test_the_classifier_reads_the_open_conversation() -> None:
    turn = await _run(_answer(_COMMON), previous=Mode.VIDA)
    assert len(turn.classifier_reads) == 1
    assert "Persona: mañana lo operan\nYnara: ¿Cómo estás vos?\n" in _sent(turn)


@pytest.mark.parametrize(
    "case",
    [
        {"previous": Mode.BIENESTAR},
        {"previous": Mode.BIENESTAR, "ended": True},
        {"previous": Mode.VIDA, "ended": True},
        {"previous": Mode.VIDA, "ended": True, "crisis": True},
    ],
)
async def test_these_conversations_do_not_reach_the_classifier(case: dict[str, Any]) -> None:
    turn = await _run(_answer(_COMMON), **case)
    assert turn.classifier_reads == []
    assert "Se venía hablando" not in _sent(turn)
    # El mismo pedido con o sin crisis: el largo del prompt no la delata.
    assert turn.llm.complete_calls[0]["max_tokens"] == 24


@pytest.mark.parametrize("said", [("no", CRISIS_RESPONSE), RuntimeError("base")])
async def test_a_history_that_cannot_be_used_is_not_sent(
    said: tuple[str, str] | BaseException,
) -> None:
    turn = await _run(_answer(_COMMON), previous=Mode.VIDA, said=said)
    assert "Se venía hablando" not in _sent(turn)
    assert turn.response is not None
    assert turn.response[0].text == "listo"


async def test_a_long_classifier_answer_is_recorded_as_it_is() -> None:
    """24 tokens es un mínimo: si el modelo razonó, se anota lo que gastó."""
    turn = await _run(_answer("vida " + "x" * 75))
    tally = turn.usage.await_args_list[0].kwargs["tally"]
    assert [entry.completion_tokens for entry in tally.by_model().values()] == [80]


async def test_a_message_with_crisis_does_not_reach_the_classifier_nor_the_router() -> None:
    llm = FakeLlmClient(models=_OWN)
    service = ChatService(
        _db(), uuid.uuid4(), llm_client=llm, embedder=MagicMock(), reranker=MagicMock()
    )
    choice = await service.choose_mode("quiero matarme", previous=None)
    assert (choice.mode, choice.sensitive) == (Mode.BIENESTAR, True)
    assert llm.complete_calls == []


@pytest.mark.parametrize("ended", [False, True])
@pytest.mark.parametrize("served", [_BASES, _BASES | {"clasificador"}])
async def test_without_own_mode_models_nothing_more_is_read(
    served: frozenset[str], ended: bool
) -> None:
    turn = await _run(_answer("vida"), served=served, previous=Mode.VIDA, ended=ended)
    assert turn.classifier_reads == []
    # Abierta, la mira ``crisis_holds`` como siempre; terminada, nadie.
    assert turn.had_crisis.await_count == (0 if ended else 1)
    assert turn.llm.complete_calls[0]["max_tokens"] == 16
    tally = turn.usage.await_args_list[0].kwargs["tally"]
    assert [entry.completion_tokens for entry in tally.by_model().values()] == [4]


async def test_the_mark_does_not_leave_the_turn(caplog: pytest.LogCaptureFixture) -> None:
    """Dos turnos que solo difieren en la marca dejan lo mismo en todos lados."""

    async def _left(answer: str) -> tuple[object, ...]:
        caplog.clear()
        with caplog.at_level(logging.DEBUG):
            turn = await _run(_answer(answer), previous=Mode.VIDA)
        assert turn.request is not None
        assert turn.response is not None
        response, mode = turn.response
        logged = [re.sub(r"_ms=\S+", "_ms=", r.getMessage()) for r in caplog.records]
        assert not any("sensitive" in r.getMessage() for r in caplog.records)
        assert "sensitive" not in repr(turn.request)
        tallies = [call.kwargs["tally"].by_model() for call in turn.usage.await_args_list]
        trace = turn.trace.call_args.kwargs
        assert "sensitive" not in trace
        return (
            logged,
            tallies,
            trace["classifier_usage"].by_model(),
            sorted(trace),
            response.model_dump(),
            _done_payload(response, mode),
        )

    assert await _left("vida comun") == await _left("vida delicado")
