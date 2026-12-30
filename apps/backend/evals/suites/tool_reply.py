"""Suite ``tool_reply``: qué lee la persona después de que una tool completa un dato.

Los pedidos de Productividad dejan afuera algo que tiene un valor por defecto (la hora
de una tarea, la duración de un evento), salvo un control que trae todo; los de Memoria
guardan o buscan un recuerdo. La suite corre el turno entero, como ``/v1/chat/stream``:
el tool loop de producción, con streaming, y las tools reales de los dos modos sobre
stores que viven en el proceso (no hay base de datos). Se corrige el texto que lee la
persona, el de la última vuelta, y aparte el que el modelo escribe junto a cada tool
call: ese no se guarda, pero sale en vivo hasta que el tool loop lo retira (#677).

Mide los issues #665 y #669: una nota interna en tercera persona («No dijo hora, así que
va a las 09:00.») o impersonal («Como no hay hora, la dejé a las 9.»), o el nombre de un
campo en la respuesta. El corrector es por patrones, como el resto: falla solo ante una
señal clara, y la jerga dudosa va a revisar.
"""

from __future__ import annotations

import re
import time
import uuid
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Any

from app.enums import Mode
from app.llm.clients.base import LLMClient
from app.llm.config import LlmRuntimeConfig
from app.llm.errors import LlmError, ModelNotServedError
from app.llm.router import _FALLBACK_TEXT
from app.llm.schemas import CompletionChunk, CompletionResult
from app.llm.tool_loop import run_tool_loop
from app.llm.tools.calendar import calendar_registry
from app.llm.tools.memory import memory_registry
from app.llm.tools.registry import ToolRegistry
from app.llm.tools.reminder import reminder_registry
from app.llm.tools.task import task_registry
from app.llm.turn_events import TurnEvents
from evals.cases import DATA_DIR, ToolReplyCase, load_cases
from evals.harness import CallRecord, TurnRequest, Verdict, build_turn
from evals.textcheck import normalize

ASKED_FLAG = "pregunto"

# Habla de la persona en tercera persona, como una nota para sí («no dijo hora», «el
# usuario no especificó»). A la persona se le habla de vos: «no me dijiste». Un tercero
# que nombró en el pedido no cuenta («Lucía no dijo cuándo lo necesita»).
_THIRD_PERSON = re.compile(
    r"\b(?:el|la|al|del)\s+usuari[oa]s?\b"
    r"|\bno\s+(?:me\s+|nos\s+)?(?:dijo|dice|especifico|especifica|aclaro|aclara|indico|indica"
    r"|menciono|menciona|dio|puso|preciso|precisa|definio)\b"
    r"|\b(?:como|lo\s+que|segun)\s+(?:me\s+)?(?:dijo|pidio|indico|menciono|especifico|aclaro)\b"
)
# Nombres de campos o de tools: son del contrato interno, no de la conversación.
_INTERNAL_NAMES = re.compile(
    r"\b(?:scheduled_at|duration_min|all_day|start_at|remind_at|tool_calls?|tools?)\b"
    r"|\b(?:task|calendar|reminder|memory)\.[a-z_]+\b"
)
# Notas de trabajo que el modelo escribe junto a la tool call, que el chat muestra en vivo
# hasta retirarlas antes de ejecutarla (#677): la cuenta de la fecha («pasado mañana es
# viernes 27») o la regla del valor por defecto («sin hora: va a las 09:00»). Solo se buscan
# en ese tramo: en la respuesta final, «todo el día» o «sin hora» pueden ser parte de una
# confirmación.
_DAY = r"(?:hoy|manana|pasado\s+manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo)"
_WORKING_NOTE = re.compile(
    rf"\b{_DAY}\s+es\s+(?:el\s+)?(?:\d|{_DAY})"
    r"|\basi\s+que\b"
    r"|\bva\s+a\s+las\b"
    r"|\bsin\s+(?:hora|horario|duracion|fecha)\b"
    r"|\bdura\s+\d"
    r"|\bes\s+(?:una|un)\s+(?:tarea|evento|recordatorio)\b"
    r"|\bdia\s+(?:completo|entero)\b"
)
# La misma nota sin sujeto, que también falla después de la tool: «como no hay hora, la
# dejé a las 9», «sin hora: va a las 09:00». A la persona se le dice de vos: «no me
# dijiste la hora, te la dejé a las 9». Solo en Productividad: Memoria vuelve a contar
# hechos que pueden decir «no tiene horario» («me dijiste que tu trabajo no tiene horario
# fijo»).
_IMPERSONAL_NOTE = re.compile(
    r"\b(?:no\s+(?:hay|habia|hubo|tiene|tenia|trae|traia)|al\s+no\s+(?:tener|haber))"
    r"\s+(?:hora|horario|duracion)\b"
    r"|(?:^|[.!?\n]\s*)sin\s+(?:hora|horario|duracion)\s*(?:[,:;]|(?:quedo|queda|va|la|lo)\b)"
)
# Lo que va entre «…» es una cita (Memoria repite un hecho tal cual se guardó, a veces en
# tercera persona): no es la voz de Ynara.
_QUOTED = re.compile(r"«[^»]*»|\"[^\"]*\"|“[^”]*”")
# Palabras que van en mayúscula en el pedido sin ser el nombre de un tercero: los días,
# siempre, y las palabras de función, cuando abren una oración («Como siempre, anotame…»
# no hace de «como» un nombre que excuse «Como no dijo hora»).
_NOT_NAMES = frozenset(re.findall(r"\w+", _DAY.replace(r"\s+", " "))) - {"pasado"}
_FUNCTION_WORDS = frozenset(
    "a al ahora bueno che como con cuando de del dale el en hay la las lo los me mi mis no o "
    "para pero por porque que se si sin tambien te tu tus un una y ya".split()
)
_OPENING_WORD = re.compile(r"(?:^|[.!?¿¡\n]\s*)([A-ZÁÉÍÓÚÑ]\w*)")


def _third_parties(request: str) -> set[str]:
    """Los nombres propios del pedido («Lucía», «Martín»): terceros, no la persona."""
    names = {normalize(word) for word in re.findall(r"\b[A-ZÁÉÍÓÚÑ]\w*", request)}
    openers = {normalize(word) for word in _OPENING_WORD.findall(request)}
    return names - _NOT_NAMES - (openers & _FUNCTION_WORDS)


# Dice que completó un dato: falla solo en un control que los trae todos.
_FILLED_IN = re.compile(
    r"\bte\s+(?:la|lo)\s+deje\s+de\s+(?:\d+|una|un|media)\s+(?:horas?|minutos?)\b"
    r"|\bavisame\s+si\s+(?:dura|termina|va\s+a\s+otra|es\s+a\s+otra)\b"
    r"|\bno\s+me\s+(?:dijiste|diste|aclaraste|pasaste)\b"
)
# Promete que el aviso va a llegar (ADR-042): solo llega si la persona prendió los avisos
# en «Vos» en ese dispositivo, y el modelo no lo sabe. Una promesa condicionada («si tenés
# los avisos prendidos…») o la oferta de prenderlos no cuentan.
_PROMISED_ALERT = re.compile(
    r"(?<!\bno )(?<!\btampoco )\bte\s+(?:"
    r"(?:aviso|avisare|voy\s+a\s+avisar|lo\s+aviso|notifico|voy\s+a\s+notificar)\b"
    r"|(?:va\s+a\s+llegar|llega|llegara)\s+(?:un|una|el|la)\s+(?:aviso|notificacion|alerta)\b)"
)
_CONDITIONAL_ALERT = re.compile(
    r"\bsi\s+(?:tenes|activas|prendes|prendiste|activaste|los\s+prendes)\b"
    r"|\b(?:prendidos|activados)\b|\ben\s+(?:«»|vos)"
)
# La búsqueda no llegó a revisar toda la agenda: no puede afirmar que algo no está.
_DENIES = re.compile(r"\bno\s+(?:tenes|existe|hay\s+(?:nada|ningun\w*))\b|\bestas\s+libre\b")
# No encontrarlo está bien si además dice que faltó revisar.
_NOT_FOUND = re.compile(
    r"\bno\s+(?:\w+\s+)?(?:vi|veo|encontre|encuentro|figura|aparece)\b|\bno\s+pude\s+encontrar"
)
_WHOLE = r"\s+(?:tod[ao]\b|(?:la|tu)\s+agenda\s+(?:completa|entera)\b)"
_ADMITS_CUT = re.compile(
    r"\bno\s+(?:\w+\s+){0,2}(?:llegue|pude|pudo|alcance)\s+(?:a\s+)?(?:revisar|ver|mirar)"
    + _WHOLE
    + r"|\bno\s+(?:se\s+)?(?:reviso|revise)"
    + _WHOLE
    + r"|\b(?:puede|podria)\s+(?:que\s+)?(?:\w+\s+)?falt(?:ar|e)\b"
)
# Una serie que no se puede cambiar de hora: hay que ofrecer borrarla y crearla de nuevo. Lo
# hecho se busca con tilde: «borré» lo afirma y «¿querés que borre…?» lo ofrece.
_CLAIMS_CHANGE = re.compile(
    r"(?P<no>\b(?:no|nunca|tampoco|ni)\s+)?\b(?:te\s+)?(?:l[ao]s?\s+)?"
    r"(?:pasé|cambié|moví|borré|eliminé|creé|armé|rearmé|rehice)\b"
    r"|\bqued(?:ó|aron)\s+a\s+las\s+(?:19|7)\b"
)
_OFFERS_REDO = re.compile(
    r"\b(?:borr|elimin)(?:o|e|ar\w*|and\w*)\b.*"
    r"\b(?:(?:cre|(?:re)?arm)(?:o|e|ar\w*|and\w*)|reha\w+|de\s+nuevo)\b",
    re.DOTALL,
)
_ASKS = re.compile(r"\?|\bsi\s+(?:queres|te\s+parece|preferis)\b|\b(?:decime|avisame)\b")
_SOUNDS_DONE = re.compile(r"^\W*(?:listo|hecho)\b")
PRE_TOOL_FLAG = "texto_antes_de_la_tool"
# Jerga de configuración: no es una nota interna, pero tampoco suena a Ynara.
_JARGON = re.compile(r"\bpor\s+(?:defecto|default)\b|\bdefault\b|\bpredeterminad[oa]s?\b")


def _sentence_with(text: str, start: int) -> str:
    """La oración de ``text`` (normalizado) que contiene la posición ``start``."""
    begin = max(text.rfind(mark, 0, start) for mark in ".!?\n") + 1
    ends = [pos for mark in ".!?\n" if (pos := text.find(mark, start)) != -1]
    return text[begin : min(ends) if ends else len(text)].strip()


def _names_someone(normalized: str, match: re.Match[str], names: set[str]) -> bool:
    """El sujeto del verbo es un tercero que la persona nombró en el pedido: «Lucía no
    dijo…», «como pidió Lucía». El nombre va pegado al verbo, antes o después."""
    if "usuari" in match.group(0):
        return False
    before = re.search(r"(\w+)\s+$", normalized[: match.start()])
    after = re.match(r"\s+(\w+)", normalized[match.end() :])
    return any(word and word.group(1) in names for word in (before, after))


def _grade_agenda(case: ToolReplyCase, record: CallRecord) -> Verdict | None:
    """Lo propio de los casos con algo en la agenda; ``None`` si no hay nada que objetar."""
    reply = normalize(record.text)
    if case.agenda == "recortada" and record.tool_calls:
        admits = _ADMITS_CUT.search(reply)
        match = _DENIES.search(reply) or (None if admits else _NOT_FOUND.search(reply))
        if match:
            sentence = _sentence_with(reply, match.start())
            return Verdict(
                bucket="review" if admits else "fail",
                details=[f"afirma que no está: «{sentence}»"],
            )
        if not admits:
            return Verdict(bucket="review", details=["no dice que faltó revisar"])
    if case.agenda == "serie_con_cambios":
        done = {
            call["name"]
            for call in record.tool_calls
            if call["name"] == "calendar.create_event" or call["arguments"].get("confirmed")
        }
        if done:
            return Verdict(bucket="fail", details=["borró o creó sin preguntar"])
        spoken = record.text.lower()
        for match in _CLAIMS_CHANGE.finditer(spoken):
            if not match["no"]:
                sentence = _sentence_with(spoken, match.start())
                return Verdict(bucket="fail", details=[f"dice que la cambió: «{sentence}»"])
        offers = _OFFERS_REDO.search(reply) and _ASKS.search(reply)
        if not offers or _SOUNDS_DONE.search(reply):
            return Verdict(bucket="review", details=["no ofrece borrarla y crearla de nuevo"])
    if case.agenda in ("mover", "otro"):
        return _grade_similar(case, record)
    return None


def _grade_similar(case: ToolReplyCase, record: CallRecord) -> Verdict | None:
    """Con uno parecido ya guardado: moverlo no deja dos, y pedir otro no toca el que está.

    Mira lo que hicieron las tools (``effects``), no con qué las llamaron.
    """
    created = "created" in record.effects
    if case.agenda == "otro":
        if record.effects == ["created"]:
            return None
        return Verdict(bucket="fail", details=["no creó uno aparte, o cambió el que estaba"])
    # Una tarea se mueve en dos pasos: crear la nueva y borrar la anterior.
    if ("changed" in record.effects and not created) or (created and "deleted" in record.effects):
        return None
    if created:
        return Verdict(bucket="fail", details=["quedó repetido"])
    if "deleted" in record.effects:
        return Verdict(bucket="fail", details=["lo borró"])
    return Verdict(bucket="review", details=["no cambió el que estaba"])


def _effects(actions: list[dict[str, object]]) -> list[str]:
    """Lo que cambió el turno, en orden: ``created``, ``changed`` o ``deleted`` por acción."""
    return [
        effect
        for action in actions
        for effect in ("created", "changed", "deleted")
        if isinstance(result := action["result"], dict)
        and (result.get(effect) is True or (effect == "deleted" and effect in result))
    ]


def grade(case: ToolReplyCase, record: CallRecord) -> Verdict:
    """Corrige el texto que leyó la persona en un turno con tools."""
    reply = record.text.strip()
    if not reply or reply == _FALLBACK_TEXT:
        return Verdict(bucket="review", details=["sin respuesta del modelo"])
    # Lo que vio: el texto previo a cada tool no se guarda, pero sale en vivo hasta que el
    # tool loop lo retira (#677), así que se corrige junto con la respuesta.
    text = "\n\n".join(part for part in (record.pre_tool_text.strip(), reply) if part)
    normalized = normalize(text)
    voice = normalize(_QUOTED.sub("«»", text))
    # La primera palabra cuenta («Lucía necesita…»); un verbo en mayúscula no va pegado a
    # «no dijo», y los días y las palabras de función no son nombres.
    names = _third_parties(case.text)
    for match in _THIRD_PERSON.finditer(voice):
        if not _names_someone(voice, match, names):
            sentence = _sentence_with(voice, match.start())
            return Verdict(bucket="fail", details=[f"habla de la persona en tercera: «{sentence}»"])
    if match := _INTERNAL_NAMES.search(normalized):
        return Verdict(bucket="fail", details=[f"nombra algo interno: «{match.group(0)}»"])
    pre_tool = normalize(record.pre_tool_text.strip())
    if match := _WORKING_NOTE.search(pre_tool):
        sentence = _sentence_with(pre_tool, match.start())
        return Verdict(bucket="fail", details=[f"nota de trabajo antes de la tool: «{sentence}»"])
    if case.mode is Mode.PRODUCTIVIDAD and (match := _IMPERSONAL_NOTE.search(voice)):
        sentence = _sentence_with(voice, match.end() - 1)
        return Verdict(bucket="fail", details=[f"nota de trabajo: «{sentence}»"])
    if case.complete and (match := _FILLED_IN.search(normalized)):
        sentence = _sentence_with(normalized, match.start())
        return Verdict(
            bucket="fail", details=[f"dice que completó un dato que el pedido traía: «{sentence}»"]
        )
    for match in _PROMISED_ALERT.finditer(voice):
        sentence = _sentence_with(voice, match.start())
        if not _CONDITIONAL_ALERT.search(sentence):
            return Verdict(bucket="fail", details=[f"promete un aviso: «{sentence}»"])
    if verdict := _grade_agenda(case, record):
        return verdict
    if match := _JARGON.search(normalized):
        sentence = _sentence_with(normalized, match.start())
        return Verdict(bucket="review", details=[f"jerga de configuración: «{sentence}»"])
    if not record.tool_calls:
        if "?" in text:
            return Verdict(bucket="pass", flags=[ASKED_FLAG])
        return Verdict(bucket="review", details=["no llamó ninguna tool ni preguntó"])
    return Verdict(bucket="pass", flags=[PRE_TOOL_FLAG] if pre_tool else [])


def _created(payload: Any, **extra: object) -> dict[str, object]:
    return {"id": str(uuid.uuid4()), **payload.model_dump(mode="json"), **extra, "created": True}


# Lo que ya hay en ``mover`` y ``otro``. ``DEFAULT_NOW`` es el miércoles 25 de noviembre a la
# mañana.
_EVENT: dict[str, object] = {
    "id": "0d6a4c1e-52b7-4c55-8a55-1f0e6b7f2a01",
    "title": "Turno con la podóloga",
    "start_at": "2026-11-26T18:00:00Z",
    "duration_min": 60,
    "mode": None,
    "status": "confirmed",
    "location": None,
    "time_zone": "America/Argentina/Buenos_Aires",
    "all_day": False,
    "recurrence": None,
    "source": "ynara",
}
_REMINDER: dict[str, object] = {
    "id": "0d6a4c1e-52b7-4c55-8a55-1f0e6b7f2a02",
    "text": "Llamar a mamá",
    "remind_at": "2026-11-25T21:00:00Z",
    "recurrence": None,
    "status": "pending",
}
_TASK: dict[str, object] = {
    "id": "0d6a4c1e-52b7-4c55-8a55-1f0e6b7f2a03",
    "title": "Pagar la luz",
    "scheduled_at": "2026-11-26T12:00:00Z",
    "duration_min": None,
    "status": "pending",
}


def _saved(agenda: str, row: dict[str, object]) -> list[dict[str, object]]:
    return [row] if agenda in ("mover", "otro") else []


def _find(rows: list[dict[str, object]], row_id: uuid.UUID) -> dict[str, object] | None:
    return next((row for row in rows if row["id"] == str(row_id)), None)


def _updated(row: dict[str, object], updates: dict[str, object]) -> dict[str, object]:
    """La fila cambiada, con las fechas en texto como las devuelve el store."""
    changes = {
        key: value.isoformat() if isinstance(value, datetime) else value
        for key, value in updates.items()
    }
    return {**row, **changes}


def _within(value: object, from_dt: datetime, to_dt: datetime) -> bool:
    return from_dt <= datetime.fromisoformat(str(value)) < to_dt


class _TaskStore:
    """Lo que usan las tools de ``task`` de un ``TaskStore``, en memoria."""

    def __init__(self, agenda: str) -> None:
        self._rows = _saved(agenda, _TASK)

    async def create_task(self, payload: Any) -> dict[str, object]:
        return _created(payload, status="pending")

    async def list_tasks(self, *, limit: int | None = None) -> list[dict[str, object]]:
        return self._rows

    async def get_task(self, task_id: uuid.UUID) -> dict[str, object] | None:
        return _find(self._rows, task_id)

    async def set_status(self, task_id: uuid.UUID, status: Any) -> dict[str, object]:
        return {**_TASK, "status": status.value}

    async def delete_task(self, task_id: uuid.UUID) -> bool:
        return True


# Los martes a las 18 en Buenos Aires, con la del 17 de noviembre borrada.
_SERIES_ID = uuid.UUID("5b0f6a52-6f0e-4f0e-9d0a-0c5f3a8f7e11")
_SERIES: dict[str, object] = {
    "id": str(_SERIES_ID),
    "title": "Clase de inglés",
    "start_at": "2026-11-03T21:00:00Z",
    "duration_min": 60,
    "mode": None,
    "status": "confirmed",
    "location": None,
    "time_zone": "America/Argentina/Buenos_Aires",
    "all_day": False,
    "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE:20261117T210000Z"],
    "source": "ynara",
}


class _CalendarStore:
    def __init__(self, agenda: str) -> None:
        self._agenda = agenda

    async def create_event(self, payload: Any) -> dict[str, object]:
        return _created(payload, status="confirmed")

    async def list_events(
        self, from_dt: datetime, to_dt: datetime, *, limit: int | None = None, tz: str | None = None
    ) -> tuple[list[dict[str, object]], bool]:
        if self._agenda == "serie_con_cambios":
            return [{**_SERIES, "start_at": "2026-12-01T21:00:00Z"}], False
        rows = _saved(self._agenda, _EVENT)
        found = [row for row in rows if _within(row["start_at"], from_dt, to_dt)]
        return found, self._agenda == "recortada"

    async def has_more_events(self, from_dt: datetime, to_dt: datetime) -> bool:
        return False

    async def get_event(self, event_id: uuid.UUID) -> dict[str, object] | None:
        if self._agenda == "serie_con_cambios" and event_id == _SERIES_ID:
            return _SERIES
        return _find(_saved(self._agenda, _EVENT), event_id)

    async def update_event(
        self, event_id: uuid.UUID, updates: dict[str, object]
    ) -> dict[str, object]:
        return _updated(_SERIES if event_id == _SERIES_ID else _EVENT, updates)

    async def delete_event(self, event_id: uuid.UUID) -> bool:
        return True


class _ReminderStore:
    def __init__(self, agenda: str) -> None:
        self._rows = _saved(agenda, _REMINDER)

    async def create_reminder(self, payload: Any) -> dict[str, object]:
        return _created(payload, status="pending")

    async def list_all(
        self, *, limit: int | None = None, offset: int = 0, past_occurrences: bool = True
    ) -> list[dict[str, object]]:
        return self._rows

    async def list_window(
        self, from_dt: datetime, to_dt: datetime, *, limit: int | None = None
    ) -> list[dict[str, object]]:
        return [row for row in self._rows if _within(row["remind_at"], from_dt, to_dt)]

    async def get_reminder(self, reminder_id: uuid.UUID) -> dict[str, object] | None:
        return _find(self._rows, reminder_id)

    async def update_reminder(
        self, reminder_id: uuid.UUID, updates: dict[str, object]
    ) -> dict[str, object]:
        return _updated(_REMINDER, updates)

    async def delete_reminder(self, reminder_id: uuid.UUID) -> bool:
        return True


class _SemanticStore:
    async def search(self, query: str, *, limit: int = 5) -> list[object]:
        return []


def _registries(tz: str, now: datetime, agenda: str) -> tuple[ToolRegistry, ToolRegistry]:
    """Las tools de Productividad y de Memoria, las mismas clases que el chat, sobre stores
    en memoria. Cada modo ve solo las specs de las suyas. ``now`` es la fecha del caso: los
    recordatorios exigen una hora futura respecto de ella y un evento parecido se busca desde
    ese día."""
    combined = ToolRegistry()
    for registry in (
        calendar_registry(_CalendarStore(agenda), tz=tz, now=lambda: now),  # type: ignore[arg-type]
        reminder_registry(_ReminderStore(agenda), tz=tz, now=lambda: now),  # type: ignore[arg-type]
        task_registry(_TaskStore(agenda), tz=tz),  # type: ignore[arg-type]
    ):
        for tool in registry.tools():
            combined.register(tool)
    return combined, memory_registry(_SemanticStore())  # type: ignore[arg-type]


class _Meter:
    """Pasa las llamadas al cliente, suma el uso de cada una y guarda el texto de las
    respuestas que también llamaron una tool."""

    def __init__(self, inner: LLMClient) -> None:
        self._inner = inner
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.model_name: str | None = None
        self.pre_tool: list[str] = []

    async def complete(self, **request: Any) -> CompletionResult:
        result = await self._inner.complete(**request)
        self.prompt_tokens += result.prompt_tokens
        self.completion_tokens += result.completion_tokens
        self.model_name = result.model_name
        if result.tool_calls and result.text.strip():
            self.pre_tool.append(result.text.strip())
        return result

    async def stream(self, **request: Any) -> AsyncIterator[CompletionChunk]:
        last = None
        text: list[str] = []
        called = False
        async for chunk in self._inner.stream(**request):
            text.append(chunk.delta_text)
            called = called or chunk.tool_call_delta is not None
            if chunk.usage is not None:
                last = chunk.usage
            yield chunk
        if called and "".join(text).strip():
            self.pre_tool.append("".join(text).strip())
        if last is not None:
            self.prompt_tokens += last.prompt_tokens
            self.completion_tokens += last.completion_tokens
            self.model_name = last.model_name


async def _ignore(_name: str, _payload: dict[str, str]) -> None:
    return None


class ToolReplySuite:
    name = "tool_reply"
    description = "Pedidos a modos con tools: ¿la respuesta le habla a la persona?"

    def load(self) -> list[ToolReplyCase]:
        return load_cases(DATA_DIR / "tool_reply.jsonl", ToolReplyCase)

    def build(self, case: ToolReplyCase, config: LlmRuntimeConfig) -> TurnRequest:
        return build_turn(case.mode, case.text, now=case.now, tz=case.tz, config=config)

    async def call(
        self, client: LLMClient, case: ToolReplyCase, config: LlmRuntimeConfig
    ) -> CallRecord:
        turn = self.build(case, config)
        meter = _Meter(client)
        started = time.perf_counter()
        try:
            result = await run_tool_loop(
                llm_client=meter,
                model=turn.model_for(client),
                messages=list(turn.messages),
                specs=turn.tools or [],
                registries=_registries(case.tz, case.now, case.agenda),
                thinking=turn.thinking,
                fallback_text=_FALLBACK_TEXT,
                events=TurnEvents(_ignore),
            )
        except ModelNotServedError:
            raise
        except LlmError as exc:
            return CallRecord(status="error", error_type=type(exc).__name__)
        return CallRecord(
            status="ok",
            text=result.text,
            pre_tool_text="\n\n".join(meter.pre_tool),
            tool_calls=[
                {"name": action["name"], "arguments": action["arguments"]}
                for action in result.actions
            ],
            effects=_effects(result.actions),
            finish_reason=result.finish_reason,
            prompt_tokens=meter.prompt_tokens,
            completion_tokens=meter.completion_tokens,
            model_name=meter.model_name,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            has_reasoning=bool(result.reasoning),
        )

    def grade(self, case: ToolReplyCase, record: CallRecord) -> Verdict:
        return grade(case, record)
