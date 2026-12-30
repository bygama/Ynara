"""Tests unit (sin DB) de cuándo Vida, Estudio y Bienestar encolan ``consolidate_turn``.

Su modelo no escribe memoria: el turno se consolida solo si la persona pide recordar algo o
si contesta una oferta de Ynara de recordarlo. ``route()`` y los stores van parchados.
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.enums import Mode, TurnRole
from app.llm.clients.fakes import FakeLlmClient
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.schemas import ChatResponse
from app.schemas.chat import ChatHttpRequest
from app.services.chat import ChatService, _asks_to_remember
from tests.services.test_chat_memory_pause import _db
from tests.services.test_chat_service import _turn

_OFFER = "Un risotto va perfecto. ¿Querés que me acuerde de que sos celíaca?"
_OTHER_OFFER = "Hay varias sin gluten. ¿Te busco recetas por tu celiaquía?"


async def _enqueue_calls(
    text: str,
    *,
    previous: str | None = None,
    carried: str | None = None,
    mode: Mode = Mode.VIDA,
    finish_reason: str = "stop",
    reply: str = "Dale, tengo en cuenta que sos celíaca.",
    memory_paused: bool = False,
) -> list[dict[str, Any]]:
    """Corre un turno y devuelve los kwargs de cada ``consolidate_turn.delay``.

    ``previous`` es lo último que dijo Ynara en la sesión; ``carried``, en la sesión de la
    que viene un cambio de modo.
    """
    session = SimpleNamespace(id=uuid.uuid4(), mode=mode)
    other = SimpleNamespace(id=uuid.uuid4(), mode=Mode.PRODUCTIVIDAD)

    async def _recent(session_id: uuid.UUID, _limit: int) -> list[Any]:
        said = previous if session_id == session.id else carried
        if said is None:
            return []
        return [_turn(TurnRole.USER, "¿qué ceno?", 0), _turn(TurnRole.MODEL, said, 1)]

    route = AsyncMock(
        return_value=ChatResponse(text=reply, session_id="s", finish_reason=finish_reason)
    )
    service = ChatService(
        _db(),
        uuid.uuid4(),
        llm_client=FakeLlmClient(models=frozenset({"agente", "conversacional"})),
        embedder=MagicMock(),
        reranker=MagicMock(),
    )
    with (
        patch("app.services.chat.route", route),
        patch("app.services.chat.LlmUsageStore", return_value=MagicMock(record=AsyncMock())),
        patch(
            "app.services.chat.ConversationTurnStore",
            return_value=MagicMock(list_recent_for_session=_recent),
        ),
        patch.object(ChatService, "_persist_turns", AsyncMock(return_value=2)),
        patch.object(ChatService, "_session_had_crisis", AsyncMock(return_value=False)),
        patch("app.services.chat.consolidate_turn") as consolidate_turn,
    ):
        await service.run_turn(
            session,  # type: ignore[arg-type]
            ChatHttpRequest(text=text, mode=mode),
            carry_from=other if carried else None,  # type: ignore[arg-type]
            memory_paused=memory_paused,
        )
    return [call.kwargs for call in consolidate_turn.delay.call_args_list]


@pytest.mark.parametrize("mode", [Mode.VIDA, Mode.ESTUDIO])
async def test_accepting_an_offer_enqueues_the_turn(mode: Mode) -> None:
    calls = await _enqueue_calls("dale", previous=_OFFER, mode=mode)
    assert len(calls) == 1
    assert (calls[0]["turn_seq"], calls[0]["mode"]) == (2, mode.value)


async def test_rejecting_an_offer_also_enqueues_and_the_control_decides() -> None:
    """El filtro no interpreta la respuesta: si hay permiso lo decide el motor."""
    assert len(await _enqueue_calls("no, gracias", previous=_OFFER)) == 1


@pytest.mark.parametrize("mode", [Mode.VIDA, Mode.ESTUDIO, Mode.BIENESTAR])
async def test_asking_to_remember_enqueues_without_an_offer(mode: Mode) -> None:
    assert len(await _enqueue_calls("Acordate que soy celíaca", mode=mode)) == 1


@pytest.mark.parametrize(
    ("text", "previous"),
    [
        ("Soy celíaca, ¿qué ceno?", None),  # lo cuenta, no lo pide
        ("¿Qué serie miro hoy?", "Una de suspenso."),
        ("dale", _OTHER_OFFER),  # acepta otra cosa
    ],
)
async def test_small_talk_does_not_enqueue(text: str, previous: str | None) -> None:
    assert await _enqueue_calls(text, previous=previous) == []


async def test_an_offer_from_the_session_it_comes_from_does_not_count() -> None:
    """El worker busca la oferta solo en la sesión del turno: encolarlo sería al pedo."""
    assert await _enqueue_calls("dale", carried=_OFFER) == []


async def test_paused_memory_does_not_enqueue() -> None:
    assert await _enqueue_calls("dale", previous=_OFFER, memory_paused=True) == []
    assert await _enqueue_calls("Acordate que soy celíaca", memory_paused=True) == []


@pytest.mark.parametrize("finish_reason", ["degraded", "content_filter"])
async def test_degraded_or_refused_turn_does_not_enqueue(finish_reason: str) -> None:
    calls = await _enqueue_calls("dale", previous=_OFFER, finish_reason=finish_reason)
    assert calls == []


async def test_crisis_does_not_enqueue() -> None:
    """Ni con el protocolo en código ni cuando el modelo atiende la crisis por su regla."""
    assert await _enqueue_calls("acordate de que me quiero matar", previous=_OFFER) == []
    calls = await _enqueue_calls("acordate de esto", previous=_OFFER, reply=CRISIS_RESPONSE)
    assert calls == []


@pytest.mark.parametrize(
    "text",
    [
        "acordate que soy celiaca",
        "¿Podés acordarte de que tengo asma?",
        "Me gustaría que te acuerdes de que tengo ansiedad",
        "Guardá que soy alérgica a la penicilina",
        "Mi hijo es asmático, guardalo porfa",
        "Guardátelo para cuando hablemos de cansancio",
        "Anotá que soy hipertenso",
        "No olvides que soy celíaca",
        "No te vayas a olvidar de que soy zurda",
        "No te olvidés que soy celíaca",
        "Que no se te olvide que soy celíaca",
        "Registrá que soy alérgico al maní",
        "Recuerda que soy celíaca",
        "Guárdalo",
        "Ten en cuenta que uso bastón",
        "tene\u0301 en cuenta que uso bastón",
        "¿Me anotás que uso audífonos? Anotalo",
        "Recordá que no puedo tomar ibuprofeno",
        "Te pido que recuerdes esto",
        "Nunca te olvides de que tengo una prótesis",
        "No te lo olvides",
        "Tenelo presente cuando te pida recetas",
        "Tené siempre en cuenta que soy zurdo",
        "Tomá nota: soy intolerante a la lactosa",
        "Sumá a tu memoria que estoy embarazada",
        "Memorizá que tengo un marcapasos",
    ],
)
def test_memory_requests_are_recognized(text: str) -> None:
    assert _asks_to_remember(text, None)


@pytest.mark.parametrize(
    "text",
    [
        "¿Te acordás de mi perra?",
        "No me acuerdo cómo se llamaba",
        "Recordame a las 22 la pastilla",
        "¿Cómo hago para recordar las fórmulas?",
        "¿Cuánta memoria RAM necesito?",
        "¿Qué hay que tener en cuenta para alquilar?",
        "dale",
    ],
)
def test_other_messages_are_not_memory_requests(text: str) -> None:
    assert not _asks_to_remember(text, None)
