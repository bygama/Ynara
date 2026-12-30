"""Schemas HTTP del endpoint /v1/chat.

Contrato wire del chat: request/response del endpoint FastAPI, separado
de los schemas de dominio LLM (``app/llm/schemas.py``). Hereda
``YnaraBaseModel`` (strict=True, extra=forbid).

Mirror Zod: ``packages/shared-schemas/src/chat.ts``.

Nota de strict mode + el body de FastAPI (M9):
    El resto de los schemas hereda ``strict=True`` (``YnaraBaseModel``): no
    coerciona tipos en construccion Python. Pero el **request** que entra por
    HTTP es distinto: FastAPI parsea el body JSON a un ``dict`` de Python y
    valida con ``model_validate(dict)`` (NO ``model_validate_json`` sobre los
    bytes crudos). Bajo ``strict=True``, ese path RECHAZA ``mode`` y
    ``session_id`` como strings (un ``str`` no es instancia de ``Mode``/``UUID``)
    -> el front recibiria un 422 por mandar el wire documentado (mode y
    session_id como strings JSON). Por eso ``ChatHttpRequest`` relaja
    ``strict=False``: acepta la coercion de tipos wire (str->Mode, str->UUID)
    igual que lo haria ``model_validate_json``, manteniendo las constraints
    (``min_length``/``max_length``) y ``extra='forbid'``. Las responses
    (``Action`` / ``ChatHttpResponse``) siguen strict.
"""

from __future__ import annotations

from typing import Annotated, Any, Final, Literal
from uuid import UUID

from pydantic import ConfigDict, Field, StringConstraints, model_validator

from app.enums import Mode
from app.schemas.base import YnaraBaseModel

# Tope del mensaje del usuario, en caracteres. Espejo de ``CHAT_TEXT_MAX_LENGTH`` en
# ``packages/shared-schemas/src/chat.ts`` (mismo valor; ADR-028 D9 no lo cambia). No
# sale de un modelo concreto: el presupuesto de contexto es por alias
# (``context_tokens`` de ``ynara.config.json[models]``) y el router recorta el
# historial para que entren el system, este mensaje y la reserva de la respuesta.
# 4000 caracteres (~1333 tokens con ``estimate_tokens``) entran holgados en el alias
# mas chico (``conversacional``, 32768).
CHAT_TEXT_MAX_LENGTH = 4000

# ``mode`` del pedido que deja elegir el modo al backend (ADR-035 D1). Espejo de
# ``AUTO_MODE`` en ``packages/shared-schemas/src/chat.ts``.
AUTO_MODE: Final = "auto"

# Tope de ``drop_last_turns``: cuántos intercambios del final de la sesión se pueden
# reescribir en un pedido. Espejo de ``DROP_LAST_TURNS_MAX`` en
# ``packages/shared-schemas/src/chat.ts``.
DROP_LAST_TURNS_MAX = 50

# Lo que pide un botón del chat para esta respuesta (#633): «Repetir» más corta o más
# detallada y «Seguir» después de detener. El texto que ve el modelo lo arma el servidor
# (``app/llm/prompts/instructions.py``). Espejo de ``ChatInstructionSchema`` en
# ``packages/shared-schemas/src/chat.ts``.
ChatInstruction = Literal["shorter", "longer", "continue"]

# Tope de ``continue_after``: las últimas palabras que la persona leyó de la respuesta
# detenida. Espejo de ``CONTINUE_AFTER_MAX_LENGTH`` en ``packages/shared-schemas/src/chat.ts``.
CONTINUE_AFTER_MAX_LENGTH = 200


class ChatHttpRequest(YnaraBaseModel):
    """Payload de ``POST /v1/chat`` (y ``POST /v1/chat/stream``).

    ``mode`` y ``session_id`` llegan como strings JSON desde el front. FastAPI
    valida el body con ``model_validate`` sobre el ``dict`` ya parseado; bajo el
    ``strict=True`` heredado eso rechazaria los strings wire (no son instancias
    de ``Mode``/``UUID``). Este schema override-a ``strict=False`` para aceptar
    la coercion de wire types (manteniendo constraints + ``extra='forbid'``);
    ver la nota del modulo.
    """

    # Override del strict heredado SOLO para el request wire: permite str->Mode /
    # str->UUID como manda el front por HTTP. Constraints y extra=forbid siguen.
    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
    )

    text: str = Field(min_length=1, max_length=CHAT_TEXT_MAX_LENGTH)
    # Uno de los cinco modos (lo eligió la persona: no se clasifica) o ``"auto"`` (lo
    # elige el backend con el clasificador, ADR-035). ``ChatService`` recibe siempre el
    # pedido con el modo ya resuelto: el endpoint reemplaza ``"auto"`` antes de llamarlo.
    mode: Mode | Literal["auto"]
    session_id: UUID | None = None
    # El id que el cliente le pone a la sesión de una charla nueva, para reintentar si la red
    # se corta antes de saber cuál le tocó: si no existe se crea con él, y si ya existe se la
    # sigue. Va sin ``session_id``.
    new_session_id: UUID | None = None
    # Regenerar o editar y reenviar: antes de guardar este turno se borran de la
    # sesión los últimos N intercambios (turno del usuario + respuesta). Regenerar
    # manda 1; editar la k-ésima pregunta desde el final manda k. 0 no borra nada.
    drop_last_turns: int = Field(default=0, ge=0, le=DROP_LAST_TURNS_MAX)
    # «Mandar de nuevo» una pregunta detenida antes de su respuesta (#634): el backend
    # pudo guardar ese turno o no (degradado, vacío o revertido). Reemplaza el último
    # intercambio de la sesión solo si su pregunta es exactamente ``text``; si no, no
    # borra nada. No va junto con ``drop_last_turns``.
    replace_stopped: bool = False
    # La instrucción de un botón (#633), aparte de ``text``: el modelo la ve en el contexto
    # del turno actual y no se guarda como palabras de la persona. ``continue_after`` (las
    # últimas palabras que leyó de la respuesta detenida) va solo, y siempre, con
    # ``"continue"``.
    instruction: ChatInstruction | None = None
    continue_after: (
        Annotated[
            str,
            StringConstraints(
                strip_whitespace=True, min_length=1, max_length=CONTINUE_AFTER_MAX_LENGTH
            ),
        ]
        | None
    ) = None

    @model_validator(mode="after")
    def _one_session(self) -> ChatHttpRequest:
        if self.session_id is not None and self.new_session_id is not None:
            raise ValueError("new_session_id va sin session_id")
        return self

    @model_validator(mode="after")
    def _one_way_to_replace(self) -> ChatHttpRequest:
        if self.replace_stopped and self.drop_last_turns > 0:
            raise ValueError("replace_stopped y drop_last_turns no van juntos")
        return self

    @model_validator(mode="after")
    def _anchor_only_to_continue(self) -> ChatHttpRequest:
        if (self.instruction == "continue") != (self.continue_after is not None):
            raise ValueError('continue_after va solo, y siempre, con instruction "continue"')
        # «Repetir» un «Seguí» reemplaza ese intercambio (1) y sigue la respuesta de antes;
        # con 2 o más, el pedido descartaría la respuesta que dice seguir.
        if self.instruction == "continue" and self.drop_last_turns > 1:
            raise ValueError('instruction "continue" va con drop_last_turns de 0 o 1')
        return self

    @property
    def replaces(self) -> bool:
        """Si el turno reemplaza mensajes de la sesión: sigue en ella, en su modo."""
        return self.drop_last_turns > 0 or self.replace_stopped


class Action(YnaraBaseModel):
    """Una accion ejecutada por el agente (tool call + resultado).

    Alinea con ``ActionSchema`` de ``chat.ts``:
    ``{ id, name, arguments, result }``.

    ``result`` es el dict de la tool (``docs/TOOLS.md``). Claves que el cliente lee, por
    tool:

    - ``created`` (bool) en ``calendar.create_event``, ``task.create_task`` y
      ``reminder.set``: ``True`` solo si el turno insertó la fila (con ``False`` ya
      existía, y un «deshacer» no la borra).
    - ``changed`` (bool) en ``calendar.update_event``, ``task.complete_task`` y
      ``reminder.update``: ``False`` si ya estaba así.
    - ``deleted``: en ``calendar.delete_event``, ``task.delete_task`` y ``reminder.cancel``
      es la fila borrada (dict); en ``memory.delete`` es ``True``, con el ``id`` aparte.
    - ``status == "confirmation_required"`` en ``calendar.delete_event``,
      ``calendar.update_event`` (un evento que se repite o que tiene otro parecido),
      ``task.delete_task``, ``reminder.update`` (hay otro parecido), ``reminder.cancel``,
      ``memory.update`` y ``memory.delete``, y en las tres que crean si ya hay algo parecido
      (con ``created: False``): no se hizo nada.
    - ``error`` en cualquiera, si la tool falló.
    """

    id: str
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] = Field(default_factory=dict)


class ChatHttpResponse(YnaraBaseModel):
    """Response de ``POST /v1/chat``.

    ``finish_reason`` es ``None`` hasta que el tool loop lo surfacee
    (prerequisito duro para el evento ``done`` SSE).

    ``mode`` es el modo que respondió el turno: el pedido si fue explícito, el que eligió
    el clasificador si fue ``"auto"`` (ADR-035 D1). Campo nuevo; el evento ``done`` del
    stream lo lleva igual.
    """

    text: str
    actions: list[Action] = Field(default_factory=list)
    session_id: UUID
    finish_reason: str | None = None
    mode: Mode
