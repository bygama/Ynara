"""Wire SSE del streaming real de ``POST /v1/chat/stream`` (#598).

El turno corre en una tarea propia (``asyncio.Task``) que manda sus eventos a una cola
mientras pasa: el texto a medida que el modelo lo escribe (``token``), el razonamiento
(``reasoning``) y cada tool que arranca y termina (``step``). La respuesta HTTP drena
esa cola. Eventos del stream (el contrato de ``packages/shared-schemas/src/sse.ts``)::

    event: reasoning   data: {"delta": "..."}
    event: token       data: {"delta": "..."}
    event: step        data: {"tool": "calendar.create_event", "status": "running"}
    event: done        data: {"session_id": "...", "actions": [...], "finish_reason": "stop"}
    event: error       data: {"code": "stream_error", "message": "..."}

Decisiones (no re-litigar sin leer #598):

(1) Status HTTP antes del stream. ``stream_turn`` espera el PRIMER evento del turno
    antes de devolver la respuesta. Todo lo que pasa antes (rate-limit, tope diario,
    resolver la sesión: 429 / 404 / 409, y un ``ModelNotServedError`` que propaga como
    500) sale como un status HTTP normal, con 0 bytes SSE, igual que antes. Un turno
    que termina sin emitir nada (el protocolo de crisis, que no llama al modelo) se
    re-emite entero, como hacía el endpoint antes del streaming real.

(2) Commit antes del ``done``. El ``done`` sale recién cuando ``run_turn`` volvió, y
    ``run_turn`` commitea al final (turnos, escrituras de tools y uso, atómicos). Si algo
    falla después del primer evento (el commit, un bug), el stream cierra con ``error``
    y la transacción se revierte: no se guarda nada del turno.

(3) Corte del cliente. Si la persona cierra la pestaña o cancela a mitad del stream, el
    turno NO se cancela: la tarea sigue hasta el commit, como cuando el endpoint corría
    el turno entero antes de streamear. Se guardan los dos turnos y lo que hicieron las
    tools (si el modelo agendó, quedó agendado), y el proveedor termina su respuesta
    (se cobra). ``_TurnStreamResponse`` espera la tarea antes de devolverle el control a
    FastAPI, así la sesión de la base (``get_db``) no se cierra con el turno en curso.

(4) ``StreamingResponse`` explícito, no el SSE nativo de FastAPI: fija el wire exacto
    que espera ``sse.ts`` y el ciclo de vida de la sesión de la base.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import anyio
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from app.llm.schemas import ChatResponse
from app.llm.turn_events import TurnEvents

logger = logging.getLogger(__name__)

# Ventana (en code-points) de cada ``token`` al re-emitir un turno que no se streameó
# (crisis). ``''.join(deltas)`` reconstruye el texto byte a byte.
TOKEN_CHUNK_SIZE = 6

# Código + mensaje del evento ``error``. Neutro, sin PII ni detalle técnico (regla #4):
# el message viaja al cliente.
STREAM_ERROR_CODE = "stream_error"
STREAM_ERROR_MESSAGE = "No se pudo completar la respuesta"

_SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}

TurnOutcome = ChatResponse | JSONResponse
RunTurn = Callable[[TurnEvents], Awaitable[TurnOutcome]]
DonePayload = Callable[[ChatResponse], dict[str, Any]]


def sse_event(name: str, payload: dict[str, Any]) -> str:
    """Serializa un evento SSE con nombre al wire que consume ``sse.ts``.

    Formato: ``event: <name>\\ndata: <json>\\n\\n``. El ``data`` SIEMPRE pasa por
    ``json.dumps(ensure_ascii=False)``: un ``'\\n'`` crudo dentro del payload partiría el
    bloque SSE (el separador de bloques es ``'\\n\\n'``).
    """
    return f"event: {name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _error_event() -> str:
    return sse_event("error", {"code": STREAM_ERROR_CODE, "message": STREAM_ERROR_MESSAGE})


def _replay(resp: ChatResponse) -> list[str]:
    """Un turno que no emitió nada en vivo, re-troceado como antes del streaming real.

    Primero el razonamiento (si lo hay y el turno no degradó), después el texto, en
    ventanas de ``TOKEN_CHUNK_SIZE``. Texto vacío: 0 ``token``.
    """
    events: list[str] = []
    reasoning = resp.reasoning or ""
    if reasoning and resp.finish_reason != "degraded":
        events.extend(
            sse_event("reasoning", {"delta": reasoning[i : i + TOKEN_CHUNK_SIZE]})
            for i in range(0, len(reasoning), TOKEN_CHUNK_SIZE)
        )
    events.extend(
        sse_event("token", {"delta": resp.text[i : i + TOKEN_CHUNK_SIZE]})
        for i in range(0, len(resp.text), TOKEN_CHUNK_SIZE)
    )
    return events


class _TurnStreamResponse(StreamingResponse):
    """``StreamingResponse`` que no termina hasta que termina el turno (decisión (3)).

    Con el cliente cortado, Starlette deja de iterar el body (por cancelación o por
    ``ClientDisconnect``) y FastAPI cerraría después la sesión de la base. Esperar la
    tarea acá, con la cancelación blindada, deja que el turno commitee primero.
    """

    def __init__(self, content: AsyncIterator[str], *, turn: asyncio.Task[TurnOutcome]) -> None:
        super().__init__(content, media_type="text/event-stream", headers=_SSE_HEADERS)
        self._turn = turn

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True), contextlib.suppress(Exception):
                await self._turn


async def stream_turn(run: RunTurn, *, done_payload: DonePayload) -> Response:
    """Arranca el turno y devuelve su stream SSE, o el status HTTP si falló antes.

    ``run`` corre el turno con el ``TurnEvents`` que se le pasa (en ``/chat/stream``,
    ``_run_turn`` con ``events``) y devuelve el ``ChatResponse`` o el 429 del tope
    diario (``JSONResponse``). ``done_payload`` arma el ``data`` del ``done``.
    """
    queue: asyncio.Queue[str | None] = asyncio.Queue()

    async def emit(name: str, payload: dict[str, str]) -> None:
        queue.put_nowait(sse_event(name, payload))

    async def turn() -> TurnOutcome:
        try:
            return await run(TurnEvents(emit))
        finally:
            queue.put_nowait(None)  # fin del turno, bien o mal

    task = asyncio.create_task(turn())
    try:
        first = await queue.get()
    except BaseException:
        # El request se cancela antes del primer evento: el turno sigue (decisión (3)) y
        # termina antes de que FastAPI cierre la sesión de la base.
        with anyio.CancelScope(shield=True), contextlib.suppress(Exception):
            await task
        raise
    if first is None:
        # Terminó sin emitir nada: un error propaga como status HTTP (decisión (1)).
        outcome = await task
        if isinstance(outcome, JSONResponse):
            return outcome
        return _TurnStreamResponse(
            _finish(task, queue, prefix=_replay(outcome), done_payload=done_payload, live=False),
            turn=task,
        )
    return _TurnStreamResponse(
        _finish(task, queue, prefix=[first], done_payload=done_payload, live=True), turn=task
    )


async def _finish(
    task: asyncio.Task[TurnOutcome],
    queue: asyncio.Queue[str | None],
    *,
    prefix: list[str],
    done_payload: DonePayload,
    live: bool,
) -> AsyncIterator[str]:
    """El body SSE: lo ya recibido, la cola hasta el fin del turno y el ``done``."""
    for event in prefix:
        yield event
    if live:
        while (event := await queue.get()) is not None:
            yield event
    try:
        outcome = await task
    except Exception as exc:
        # El commit o un bug a mitad del stream: sin PII en el log (regla #4a).
        logger.warning("chat stream: el turno fallo a mitad del stream: %s", type(exc).__name__)
        yield _error_event()
        return
    if isinstance(outcome, JSONResponse):  # el 429 sale antes de cualquier evento
        yield _error_event()
        return
    try:
        done = sse_event("done", done_payload(outcome))
    except Exception:  # red de seguridad: el payload se arma de primitivos
        done = _error_event()
    yield done
