"""Tramos de un turno del chat, para la traza (``app/services/turn_trace.py``).

Un ``TurnPhases`` por turno vive en un ``ContextVar``: lo abre el endpoint del chat
(``turn_phases()``) antes del lock y del tope diario, y lo llenan, sin pasarlo por
argumento, las piezas que hacen cada tramo:

- el embedding del mensaje (``_TurnQueryEmbedder`` de ``app/llm/context.py``):
  ``embed_ms`` y ``embed_status``;
- el clasificador del modo «Automático» (``ChatService.choose_mode``): ``classifier_ms``.
  Sus llamadas al modelo corren con el registro pausado (``paused_turn_phases``) y no
  cuentan como llamadas del turno;
- cada llamada al modelo del turno (``ResilientClient``): cuántos intentos hizo y cuánto
  tardó en llegar el primer chunk con contenido. La primera marca ``prep_ms``: desde que
  arrancó el turno hasta que se pide el modelo.

Fuera de un turno (el worker, los tests que llaman a un cliente suelto) no hay
``TurnPhases`` y todo es un no-op. Las tasks que se crean dentro del turno (el embedding
se lanza con ``ensure_future``) copian el contexto y ven el mismo objeto: por eso se muta
y nunca se vuelve a ``set()``.

Regla #4a: solo números y enums.
"""

from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Literal

EmbedStatus = Literal["ok", "timeout", "error", "cancelled"]


def elapsed_ms(since: float) -> int:
    """Milisegundos desde ``since`` (un ``time.monotonic()``)."""
    return round((time.monotonic() - since) * 1000)


@dataclass
class LlmCallPhase:
    """Una llamada al modelo: intentos y tiempo hasta el primer chunk con contenido.

    ``first_chunk_ms`` se mide desde que se pidió la llamada (reintentos incluidos). En un
    ``complete`` no hay chunks: queda ``None``.
    """

    started: float = field(default_factory=time.monotonic)
    attempts: int = 0
    first_chunk_ms: int | None = None

    def first_chunk(self) -> None:
        """Marca el primer chunk con contenido (las siguientes veces no hace nada)."""
        if self.first_chunk_ms is None:
            self.first_chunk_ms = elapsed_ms(self.started)


@dataclass
class TurnPhases:
    """Los tramos de un turno. Lo llenan las piezas del turno; lo lee la traza."""

    started: float = field(default_factory=time.monotonic)
    prep_ms: int | None = None
    classifier_ms: int | None = None
    embed_ms: int | None = None
    embed_status: EmbedStatus | None = None
    llm_calls: list[LlmCallPhase] = field(default_factory=list)

    def llm_call(self) -> LlmCallPhase:
        """Abre el registro de una llamada al modelo; la primera cierra ``prep_ms``."""
        if self.prep_ms is None:
            self.prep_ms = elapsed_ms(self.started)
        call = LlmCallPhase()
        self.llm_calls.append(call)
        return call


_current: ContextVar[TurnPhases | None] = ContextVar("turn_phases", default=None)


def current_turn_phases() -> TurnPhases | None:
    """El ``TurnPhases`` del turno en curso, o ``None`` fuera de un turno (o en pausa)."""
    return _current.get()


@contextmanager
def turn_phases() -> Iterator[TurnPhases]:
    """Abre los tramos de un turno nuevo y los cierra al salir."""
    phases = TurnPhases()
    token = _current.set(phases)
    try:
        yield phases
    finally:
        _current.reset(token)


@contextmanager
def paused_turn_phases() -> Iterator[None]:
    """Pausa el registro: lo que corre adentro no cuenta como tramo del turno."""
    token = _current.set(None)
    try:
        yield
    finally:
        _current.reset(token)


def start_llm_call() -> LlmCallPhase | None:
    """El registro de una llamada al modelo del turno en curso, o ``None`` fuera de uno."""
    phases = _current.get()
    return phases.llm_call() if phases is not None else None
