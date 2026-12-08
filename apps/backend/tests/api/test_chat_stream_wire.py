"""Ciclo de vida del stream del chat (``app/api/v1/_chat_stream.py``, #598). Unit, sin DB.

``stream_turn`` con un turno de mentira (una función que emite por ``TurnEvents``) y la
respuesta ASGI llamada a mano, para ver lo que ``ASGITransport`` no deja ver (bufferea
todo y no corta):

- los eventos salen en orden y el ``done`` va al final, después de que el turno volvió;
- un error antes del primer evento propaga (el endpoint lo vuelve status HTTP) y un
  ``JSONResponse`` (el 429 del tope diario) se devuelve tal cual;
- un turno que no emitió nada (crisis) se re-emite entero;
- un error después del primer evento cierra con ``error``, sin ``done``;
- si el cliente se va a mitad del stream, el turno termina igual antes de que la
  respuesta le devuelva el control a FastAPI (las dos formas en que Starlette corta).
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest
from fastapi.responses import JSONResponse
from starlette.requests import ClientDisconnect

from app.api.v1._chat_stream import STREAM_ERROR_CODE, stream_turn
from app.llm.schemas import ChatResponse
from app.llm.turn_events import TurnEvents

_RESP = ChatResponse(text="Hola", actions=[], session_id="sess-1", finish_reason="stop")


def _done_payload(resp: ChatResponse) -> dict[str, Any]:
    return {"session_id": resp.session_id, "actions": [], "finish_reason": resp.finish_reason}


async def _body(response: Any) -> list[tuple[str, dict[str, Any]]]:
    """Itera el body de la respuesta y lo parsea a ``[(evento, data)]``."""
    raw = "".join([chunk async for chunk in response.body_iterator])
    events = []
    for block in raw.split("\n\n"):
        if not block:
            continue
        name_line, data_line = block.split("\n")
        events.append((name_line.removeprefix("event: "), json.loads(data_line[6:])))
    return events


async def test_events_in_order_and_done_last() -> None:
    async def run(events: TurnEvents) -> ChatResponse:
        await events.step("calendar.create_event", "running")
        await events.step("calendar.create_event", "done")
        await events.token("Ho")
        await events.token("la")
        return _RESP

    response = await stream_turn(run, done_payload=_done_payload)
    events = await _body(response)

    assert [name for name, _ in events] == ["step", "step", "token", "token", "done"]
    assert events[0][1] == {"tool": "calendar.create_event", "status": "running"}
    assert events[-1][1]["session_id"] == "sess-1"


async def test_error_before_the_first_event_propagates() -> None:
    async def run(events: TurnEvents) -> ChatResponse:
        raise RuntimeError("antes del stream")

    with pytest.raises(RuntimeError):
        await stream_turn(run, done_payload=_done_payload)


async def test_json_response_before_the_first_event_is_returned_as_is() -> None:
    limit = JSONResponse(status_code=429, content={"error": "daily_limit_reached"})

    async def run(events: TurnEvents) -> JSONResponse:
        return limit

    assert await stream_turn(run, done_payload=_done_payload) is limit


async def test_turn_without_live_events_is_replayed() -> None:
    async def run(events: TurnEvents) -> ChatResponse:
        return ChatResponse(
            text="Llamá al 135.", actions=[], session_id="sess-1", finish_reason="stop"
        )

    events = await _body(await stream_turn(run, done_payload=_done_payload))

    assert "".join(d["delta"] for n, d in events if n == "token") == "Llamá al 135."
    assert events[-1][0] == "done"


async def test_error_after_the_first_event_closes_with_error() -> None:
    async def run(events: TurnEvents) -> ChatResponse:
        await events.token("Hola")
        raise RuntimeError("commit boom")

    events = await _body(await stream_turn(run, done_payload=_done_payload))

    assert [name for name, _ in events] == ["token", "error"]
    assert events[-1][1]["code"] == STREAM_ERROR_CODE
    assert "boom" not in json.dumps(events)


def _slow_turn(state: dict[str, bool]) -> Any:
    """Un turno que emite un token y sigue un rato después (como el commit)."""

    async def run(events: TurnEvents) -> ChatResponse:
        await events.token("Hola")
        for _ in range(5):
            await asyncio.sleep(0.01)
        state["finished"] = True
        return _RESP

    return run


async def _never_disconnects() -> dict[str, Any]:
    await asyncio.sleep(3600)
    return {"type": "http.disconnect"}


async def test_client_gone_send_fails_the_turn_still_finishes() -> None:
    """ASGI 2.4: el ``send`` del body falla (``OSError``) y Starlette levanta."""
    state = {"finished": False}
    response = await stream_turn(_slow_turn(state), done_payload=_done_payload)

    async def send(message: dict[str, Any]) -> None:
        if message["type"] == "http.response.body":
            raise OSError("cliente cortado")

    scope = {"type": "http", "asgi": {"spec_version": "2.4"}}
    with pytest.raises(ClientDisconnect):
        await response(scope, _never_disconnects, send)
    assert state["finished"] is True


async def test_client_gone_disconnect_message_the_turn_still_finishes() -> None:
    """ASGI < 2.4: llega ``http.disconnect`` y Starlette cancela el envío del body."""
    state = {"finished": False}
    response = await stream_turn(_slow_turn(state), done_payload=_done_payload)
    sent: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        await asyncio.sleep(0)
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)
        await asyncio.sleep(0.005)

    await response({"type": "http", "asgi": {"spec_version": "2.3"}}, receive, send)
    assert state["finished"] is True
    # El stream se cortó antes del ``done``.
    assert not any(b"event: done" in m.get("body", b"") for m in sent)
