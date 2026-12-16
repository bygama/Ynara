"""Motor de extraccion de memoria semantica + procedural (M8 Ola 2).

NO es un store (no toca SQL ni las tablas sagradas directamente).
Es la inteligencia que LLAMA a los stores: extrae ops del turno del
usuario/modelo y las aplica via ``SemanticMemoryStore`` /
``ProceduralMemoryStore``.

Componentes:
- ``MemoryOp``: op atómica que describe qué escribir/borrar.
- ``TurnExtraction``: las ops de un turno + el id del modelo que las extrajo.
- ``MemoryEngine`` (Protocol): contrato de extraccion.
- ``AgentMemoryEngine``: implementacion real via el alias ``agente`` (LLM call +
  parseo defensivo).
- ``FakeMemoryEngine``: implementacion para tests (sin LLM).
- ``apply_ops()``: aplica una lista de ``MemoryOp`` contra los stores.

Decisiones (ADR-010 + critica adversarial M8, NO re-litigar):
1. Solo el alias agente escribe. ``route()`` solo encola si ``model_cfg.writes_memory``.
2. source_session_id (provenance, M10 Ola 1): ``apply_ops`` recibe el
   ``source_session_id`` (UUID de la ``ChatSession``) y lo persiste SOLO en el
   ADD semantic (no en UPDATE/DELETE). Es FK opcional a ``sessions.id``.
3. NUNCA episodica: layer = 'semantic' | 'procedural' solamente.
4. Parseo defensivo: JSON invalido -> [] sin crashear el worker.
5. Sin dedup search-based en Ola 2: ops directo sin search-before-add.
   (gateado por embedder/reranker real; FakeReranker no modela similitud).
6. Ningun dato de usuario a logs (regla #4).
7. Una falla TRANSITORIA del proveedor (``LlmTransientError``: 429, 5xx, timeout,
   breaker abierto, respuesta degradada) se PROPAGA, en la extraccion, en el resumen
   y en el embedder de ``apply_ops``: el worker reintenta el turno entero. Tragarla
   (devolver ``[]`` o un resumen vacio) perdia el turno como si no hubiera nada que
   guardar. Lo permanente (credencial, request invalido) se sigue descartando. Las
   excepciones de control que el worker pasa en ``reraise`` (el soft limit de Celery)
   se propagan igual: el catch-all las tragaba como un error permanente. Este modulo
   no importa Celery; la tupla la arma ``app.workflows.consolidation``.
8. Auditoria con el modelo real (ADR-028): ``consolidate`` y ``summarize`` devuelven
   tambien el id del modelo que respondio, tal como lo informa el cliente
   (``CompletionResult.model_name``), normalizado para ``audit_log.origin_model_id``
   (o el alias, si el cliente no informa uno). Los escritores lo pasan a cada fila de
   audit; ``origin_model`` (el enum de antes de ADR-028) queda en NULL.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Literal, Protocol, runtime_checkable
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import MODEL_ALIAS_AGENT
from app.enums import AuditOperation, MemoryLayer, Mode
from app.llm.clients.base import LLMClient
from app.llm.errors import LlmTransientError
from app.llm.schemas import ChatMessage, CompletionResult
from app.llm.text_utils import THINK_BLOCK_RE
from app.memory.hashing import compute_record_hash, procedural_hash_payload
from app.models.audit import ORIGIN_MODEL_ID_MAX_LENGTH
from app.schemas.memory import ProceduralMemoryUpsert, SemanticMemoryCreate

if TYPE_CHECKING:
    from app.memory.audit import AuditStore

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# MemoryOp — op atómica de escritura/borrado
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MemoryOp:
    """Operacion atomica de consolidacion de memoria.

    Campos:
        op: ADD | UPDATE | DELETE | NOOP.
        layer: 'semantic' (hechos) o 'procedural' (preferencias estructuradas).
        content: Texto del hecho (ADD/UPDATE semantic).
        key: Clave de la entrada procedural (ADD/UPDATE/DELETE procedural).
        value: Dict de la preferencia (ADD/UPDATE procedural).
        target_id: UUID como str del registro a actualizar/borrar (UPDATE/DELETE
            semantic).
    """

    op: Literal["ADD", "UPDATE", "DELETE", "NOOP"]
    layer: Literal["semantic", "procedural"]
    content: str = ""
    key: str | None = None
    value: dict[str, Any] | None = field(default=None)
    target_id: str | None = None


@dataclass(frozen=True)
class SessionSummary:
    """Resumen episodico de una sesion completa (output de ``summarize``).

    Campos:
        summary: Parrafo con lo que paso en la sesion, dicho a la persona en segunda
            persona con voseo (asi lo lee en Memoria; ver ``_SUMMARY_SYSTEM``). Vacio
            ("") cuando el LLM no devolvio un resumen utilizable (parseo
            defensivo): el caller (worker episodico) NO debe persistir un
            episodio con summary vacio.
        topics: Metadata estructurada de la sesion (temas, tono, etc.). Dict
            vacio cuando no hay metadata.
        model_id: Id del modelo que respondio, listo para
            ``audit_log.origin_model_id`` (ver ``_audit_model_id``). ``None`` cuando
            el modelo no respondio (error permanente descartado).
    """

    summary: str = ""
    topics: dict[str, Any] = field(default_factory=dict)
    model_id: str | None = None


@dataclass(frozen=True)
class TurnExtraction:
    """Resultado de ``consolidate``: las ops de un turno + el modelo que las extrajo.

    Campos:
        ops: ``MemoryOp`` a aplicar. Vacia si no hay nada que guardar.
        model_id: Id del modelo que respondio, listo para
            ``audit_log.origin_model_id`` (ver ``_audit_model_id``). ``None`` cuando
            el modelo no respondio (error permanente descartado); en ese caso
            ``ops`` tambien viene vacia.
    """

    ops: list[MemoryOp] = field(default_factory=list)
    model_id: str | None = None


# ---------------------------------------------------------------------------
# MemoryEngine — Protocol
# ---------------------------------------------------------------------------


@runtime_checkable
class MemoryEngine(Protocol):
    """Contrato del motor de memoria: extracción de ops por turno + resumen de sesión."""

    async def consolidate(
        self,
        *,
        user_msg: str,
        model_response: str,
        mode: str,
    ) -> TurnExtraction:
        """Extrae ops de memoria del turno (user_msg + model_response).

        Args:
            user_msg: Mensaje del usuario (plaintext, no loguear).
            model_response: Respuesta del modelo (plaintext, no loguear).
            mode: Modo activo de la sesion (p.ej. 'vida', 'estudio').

        Returns:
            ``TurnExtraction`` con las ``MemoryOp`` a aplicar (vacia si no hay nada
            que guardar) y el id del modelo que las extrajo, para la auditoria.

        Raises:
            LlmTransientError: falla transitoria del proveedor; el caller reintenta.
        """
        ...

    async def summarize(self, *, transcript: str, mode: str) -> SessionSummary:
        """Resume un transcript de sesión completo a un ``SessionSummary``.

        Lo usa el worker episódico (``consolidate_session``) al cerrar la sesión.
        El transcript NO se loguea (regla #4). Ante un error permanente del LLM o
        JSON inválido devuelve un ``SessionSummary`` vacío (``summary=""``) sin
        propagar: el caller NO crea el episodio cuando el summary es vacío. Una
        falla transitoria (``LlmTransientError``) sí se propaga: el caller reintenta.
        Si el modelo respondió, ``model_id`` trae su id para la auditoría.
        """
        ...


# ---------------------------------------------------------------------------
# Prompt de extraccion
# ---------------------------------------------------------------------------

_EXTRACTION_SYSTEM = """\
Sos el extractor de memoria de Ynara, un asistente personal.
Tu única tarea es analizar un turno de conversación (el mensaje del usuario y la \
respuesta del asistente) y devolver una lista JSON de operaciones de memoria. El \
usuario es la persona con la que habla Ynara; el asistente es Ynara.

REGLAS ESTRICTAS:
1. Solo extraé las capas "semantic" y "procedural". NUNCA la episódica.
2. "semantic": hechos concretos y duraderos sobre la persona (nombre, edad, \
trabajo, relaciones, objetivos, eventos importantes). Un hecho por op.
3. "procedural": preferencias o patrones de comportamiento estructurados \
(idioma preferido, estilo de respuesta, configuraciones, hábitos). \
Usá una key descriptiva en snake_case y un value como dict con los atributos.
4. NO inventes información que no esté en el turno. Si no hay nada relevante, \
devolvé [{"op":"NOOP","layer":"semantic"}].
5. Usá ADD para hechos o preferencias nuevos, UPDATE para corregir o refinar algo \
existente (requiere target_id para semantic) y DELETE para eliminar algo \
invalidado (requiere target_id para semantic o key para procedural).
6. Para ADD y UPDATE semantic, el "content" es el hecho dicho a la persona, como \
se lo diría Ynara: en segunda persona, con voseo rioplatense y con tildes. La \
persona lo lee en la app como un recuerdo que Ynara le cuenta.
   - Bien: "Te llamás Carlos.", "Trabajás como médico pediatra."
   - Mal: "El usuario se llama Carlos.", "El usuario trabaja como médico pediatra.", \
"Me dijiste que te llamás Carlos."
   - Nunca escribas "el usuario", "la usuaria", "el asistente" ni "Ynara".
   - Afirmá el hecho directo, sin "me dijiste que" ni "contaste que".
   - No le asignes un género a la persona si el turno no lo deja claro.
7. Para ADD/UPDATE procedural: "key" en snake_case, "value" como dict.
8. NO incluyas datos médicos sensibles sin el consentimiento explícito de la persona.

FORMATO DE SALIDA (SOLO JSON, sin texto extra, sin markdown):
[
  {"op": "ADD", "layer": "semantic", "content": "Trabajás como médico pediatra."},
  {"op": "ADD", "layer": "procedural", "key": "idioma_preferido", \
"value": {"idioma": "es-AR", "tono": "informal"}},
  {"op": "NOOP", "layer": "semantic"}
]

Campos válidos por op:
- ADD semantic: op, layer, content
- ADD procedural: op, layer, key, value
- UPDATE semantic: op, layer, content, target_id (UUID del hecho a reemplazar)
- UPDATE procedural: op, layer, key, value
- DELETE semantic: op, layer, target_id
- DELETE procedural: op, layer, key
- NOOP: op, layer
"""

_EXTRACTION_USER_TMPL = """\
[MODO: {mode}]

[MENSAJE DEL USUARIO]
{user_msg}

[RESPUESTA DEL ASISTENTE]
{model_response}

Devolvé SOLO la lista JSON de operaciones de memoria. Nada más."""


# ---------------------------------------------------------------------------
# Prompt de resumen episodico
# ---------------------------------------------------------------------------

_SUMMARY_SYSTEM = """\
Sos el resumidor de conversaciones de Ynara, un asistente personal.
Tu única tarea es leer el transcript de una sesión completa y devolver un objeto \
JSON con un resumen episódico de la sesión. En el transcript, "Usuario" es la \
persona con la que habla Ynara y "Asistente" es Ynara.

REGLAS ESTRICTAS:
1. El "summary" es un párrafo que captura lo que pasó en la sesión: de qué \
hablaron, qué pidió la persona, qué se resolvió. Conciso pero completo (2 a 5 \
oraciones).
2. La persona lo lee en la app como un recuerdo que Ynara le cuenta. Escribilo en \
segunda persona, con voseo rioplatense y con tildes: "Arrancaste la charla con un \
saludo", "Contaste que venís durmiendo poco". Si hace falta nombrar a Ynara, va en \
primera persona: "Me pediste compañía", "Te propuse un plan para la semana".
3. Nunca escribas "el usuario", "la usuaria", "el asistente" ni "Ynara". No le \
asignes un género a la persona si el transcript no lo deja claro.
4. Para lo que siente la persona, usá sus palabras: sin diagnósticos, etiquetas \
clínicas ni juicios.
5. "topics" es un objeto con metadata estructurada de la sesión (p.ej. \
{"temas": ["trabajo", "salud"], "tono": "reflexivo"}). Puede ir vacío ({}).
6. NO inventes información que no esté en el transcript.
7. NO incluyas datos sensibles innecesarios; resumí a nivel de tema, no de detalle \
íntimo, salvo que sea central a la sesión.

FORMATO DE SALIDA (SOLO JSON, sin texto extra, sin markdown):
{"summary": "Me contaste que ... Hablamos de ... y quedaste en ...", \
"topics": {"temas": ["..."]}}
"""

_SUMMARY_USER_TMPL = """\
[MODO: {mode}]

[TRANSCRIPT DE LA SESIÓN]
{transcript}

Devolvé SOLO el objeto JSON con "summary" y "topics". Nada más."""


# ---------------------------------------------------------------------------
# AgentMemoryEngine
# ---------------------------------------------------------------------------

_VALID_OPS: frozenset[str] = frozenset({"ADD", "UPDATE", "DELETE", "NOOP"})
_VALID_LAYERS: frozenset[str] = frozenset({"semantic", "procedural"})

# El alias ``agente`` puede caer en un modelo *thinking*. consolidate/summarize
# fuerzan thinking=False (output JSON limpio, ADR-028 D3), pero si el proveedor
# igual antepone un bloque <think>...</think> (sin canal de reasoning) o envuelve
# el JSON en un fence markdown, se limpia ANTES de json.loads para no degradar la
# extraccion a [] / summary vacio en silencio (#235). El regex vive ahora en
# ``app.llm.text_utils`` (util publico compartido); se reexporta con el nombre
# privado historico para no cambiar el uso interno de este modulo.
_THINK_BLOCK_RE = THINK_BLOCK_RE


def _strip_reasoning_and_fences(raw_text: str) -> str:
    """Quita bloques ``<think>...</think>`` y fences markdown del texto del LLM.

    Defensa en profundidad del parseo (el alias ``agente`` puede caer en un modelo
    thinking): aunque ``consolidate``/``summarize`` mandan ``thinking=False``, esto
    tolera que el proveedor emita razonamiento igual o devuelva el JSON dentro de un
    fence ```` ```json ... ``` ````.
    """
    cleaned = _THINK_BLOCK_RE.sub("", raw_text).strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9]*\n?", "", cleaned)
        cleaned = re.sub(r"\n?```\s*$", "", cleaned)
    return cleaned.strip()


def _parse_ops(raw_text: str) -> list[MemoryOp]:
    """Parseo defensivo del JSON de ops devuelto por el modelo.

    Regla #6 (critica adversarial M8): si el parse falla o el resultado
    no es lista, devuelve [] sin propagar. El worker jamas debe caerse
    por un JSON malo del modelo.
    """
    try:
        data = json.loads(_strip_reasoning_and_fences(raw_text))
    except (json.JSONDecodeError, ValueError, RecursionError):
        # ``RecursionError``: un JSON anidado miles de veces agota el parser.
        logger.debug("memory_engine: JSON invalido en respuesta del modelo (descartado)")
        return []

    if not isinstance(data, list):
        logger.debug("memory_engine: respuesta del modelo no es lista (descartado)")
        return []

    ops: list[MemoryOp] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        op_val = item.get("op")
        layer_val = item.get("layer")
        # Solo strings: una lista o un objeto en ``op`` / ``layer`` no se puede buscar en
        # el frozenset (``TypeError``): se perdia el turno entero en vez de saltear la op.
        if not isinstance(op_val, str) or not isinstance(layer_val, str):
            continue
        if op_val not in _VALID_OPS or layer_val not in _VALID_LAYERS:
            continue
        if op_val == "NOOP":
            ops.append(MemoryOp(op="NOOP", layer=layer_val))  # type: ignore[arg-type]
            continue
        content = item.get("content")
        value = item.get("value")
        ops.append(
            MemoryOp(
                op=op_val,  # type: ignore[arg-type]
                layer=layer_val,  # type: ignore[arg-type]
                # Un campo de otro tipo cuenta como ausente: ``str(None)`` guardaria el
                # texto "None" como si fuera un hecho del usuario. Uno hecho solo de
                # espacios, tambien: seria un hecho vacio.
                content=content if isinstance(content, str) and content.strip() else "",
                key=_non_empty_str(item.get("key")),
                value=value if isinstance(value, dict) else None,
                target_id=_non_empty_str(item.get("target_id")),
            )
        )

    return ops


def _non_empty_str(value: object) -> str | None:
    """``value`` si es un string con algo mas que espacios; si no, ``None``."""
    return value if isinstance(value, str) and value.strip() else None


def _parse_summary(raw_text: str) -> SessionSummary:
    """Parseo defensivo del JSON de resumen episodico devuelto por el modelo.

    Espejo de ``_parse_ops`` (regla #6): si el parse falla, el resultado no es un
    objeto, o ``summary`` no es un str no-vacio, devuelve un ``SessionSummary``
    vacio (``summary=""``) sin propagar. El worker episodico jamas debe caerse por
    un JSON malo del modelo; con ``summary=""`` el caller decide no crear el episodio.
    """
    try:
        data = json.loads(_strip_reasoning_and_fences(raw_text))
    except (json.JSONDecodeError, ValueError, RecursionError):
        # ``RecursionError``: igual que en ``_parse_ops``, un JSON anidado miles de veces.
        logger.debug("memory_engine: JSON invalido en resumen del modelo (descartado)")
        return SessionSummary()

    if not isinstance(data, dict):
        logger.debug("memory_engine: resumen del modelo no es objeto (descartado)")
        return SessionSummary()

    summary = data.get("summary", "")
    if not isinstance(summary, str) or not summary.strip():
        logger.debug("memory_engine: resumen del modelo sin 'summary' valido (descartado)")
        return SessionSummary()

    topics = data.get("topics", {})
    if not isinstance(topics, dict):
        topics = {}

    return SessionSummary(summary=summary.strip(), topics=topics)


def _raise_if_degraded(result: CompletionResult) -> None:
    """Levanta ``LlmTransientError`` si la respuesta es la degradada del cliente.

    Un cliente que degrada (``finish_reason="degraded"``) devuelve un texto de cortesia
    para el chat, no JSON: parsearlo daria ``[]`` / un resumen vacio y el turno se
    perderia como si no hubiera nada que guardar. Es una falla transitoria del
    proveedor y el worker la reintenta.
    """
    if result.finish_reason == "degraded":
        raise LlmTransientError("respuesta degradada")


def _is_refusal(result: CompletionResult) -> bool:
    """``True`` si el proveedor rechazó la respuesta (``content_filter``, ADR-031 D7).

    El texto de un rechazo puede venir cortado y no es una extracción ni un resumen:
    nunca llega a la memoria. Reintentar el mismo pedido se rechazaría igual, así que
    se descarta sin reintento.
    """
    return result.finish_reason == "content_filter"


def _printable_id(value: str) -> str:
    """``value`` sin caracteres no imprimibles, recortado al largo de la columna."""
    cleaned = "".join(ch for ch in value if ch.isprintable()).strip()
    return cleaned[:ORIGIN_MODEL_ID_MAX_LENGTH].strip()


def _audit_model_id(reported: str, alias: str) -> str | None:
    """Id del modelo para ``audit_log.origin_model_id``, a partir del que informo el cliente.

    ``reported`` es ``CompletionResult.model_name``: el id que devolvio el proveedor
    (p.ej. ``org/modelo-2026-06``). Viene de afuera, asi que se limpia para que entre
    en la columna tal como la valida ``AuditStore.record``: sin caracteres de control,
    sin espacios en los bordes y de hasta ``ORIGIN_MODEL_ID_MAX_LENGTH`` caracteres. Si
    no queda nada (un cliente que no informa el id, como el fake de los tests), se usa
    el alias pedido. Es el UNICO punto de fallback: los escritores pasan lo que sale
    de aca sin tocarlo. ``None`` solo si tampoco el alias deja un id usable.
    """
    return _printable_id(reported) or _printable_id(alias) or None


class AgentMemoryEngine:
    """Extractor de memoria usando el alias ``agente`` via ``LLMClient``.

    Llama al modelo con un prompt de extraccion y parsea la respuesta JSON
    de forma defensiva (decision #6 M8): nunca propaga errores de parseo.
    Fuerza ``thinking=False`` en ambas llamadas (ADR-028 D3): la extraccion y el
    resumen necesitan JSON puro, y el razonamiento de un modelo thinking
    contaminaria ``result.text`` y degradaria el parseo en silencio (#235).

    ``reraise`` son las excepciones de control de quien corre el motor (el worker pasa
    el soft limit de Celery) que el catch-all NO debe tragar: se propagan igual que una
    falla transitoria (decision #7). Vacio por default; este modulo no importa Celery.
    """

    def __init__(
        self,
        llm_client: LLMClient,
        model: str = MODEL_ALIAS_AGENT,
        *,
        reraise: tuple[type[BaseException], ...] = (),
    ) -> None:
        self._client = llm_client
        self._model = model
        self._reraise = reraise

    async def consolidate(
        self,
        *,
        user_msg: str,
        model_response: str,
        mode: str,
    ) -> TurnExtraction:
        """Extrae ops de memoria del turno via el alias ``agente``.

        El contenido del turno NO se loguea (regla #4: ningun dato de
        usuario a logs). Si el LLM falla por algo permanente devuelve una
        ``TurnExtraction`` vacia (sin ops ni modelo) sin propagar; si responde JSON
        invalido, sin ops pero con el modelo que respondio. Una falla transitoria (o
        una respuesta degradada) levanta ``LlmTransientError``: el worker reintenta.
        """
        user_content = _EXTRACTION_USER_TMPL.format(
            mode=mode,
            user_msg=user_msg,
            model_response=model_response,
        )
        messages = [
            ChatMessage(role="system", content=_EXTRACTION_SYSTEM),
            ChatMessage(role="user", content=user_content),
        ]
        try:
            result = await self._client.complete(
                model=self._model,
                messages=messages,
                temperature=0.1,  # baja temperatura para extraccion estructurada
                # thinking OFF (ADR-028 D3): la extraccion quiere JSON puro. Si el alias
                # cae en un modelo thinking, su razonamiento contaminaria result.text y
                # romperia el parseo (-> [] mudo). El default del proveedor no es
                # confiable aca.
                thinking=False,
                max_tokens=512,
            )
        except (LlmTransientError, *self._reraise):
            # 429, 5xx, timeout, breaker abierto o cadena agotada: mas tarde puede andar.
            # Se propaga para que el worker reintente el turno en vez de perderlo. Igual
            # una excepcion de control del worker (``reraise``, p.ej. el soft limit).
            raise
        except Exception as exc:
            # Permanente (credencial rechazada, request invalido, modelo no servido) u
            # otro fallo: reintentar da lo mismo. Regla #4a: solo el tipo, sin contenido.
            logger.warning("memory_engine: extraccion descartada (%s)", type(exc).__name__)
            return TurnExtraction()

        _raise_if_degraded(result)
        if _is_refusal(result):
            logger.warning("memory_engine: extraccion descartada (rechazo del proveedor)")
            return TurnExtraction()
        return TurnExtraction(
            ops=_parse_ops(result.text),
            model_id=_audit_model_id(result.model_name, self._model),
        )

    async def summarize(self, *, transcript: str, mode: str) -> SessionSummary:
        """Resume un transcript de sesion a un ``SessionSummary`` via el alias ``agente``.

        Lo usa el worker episodico (``consolidate_session``) al cerrar la sesion:
        recibe el transcript reconstruido de los turnos descifrados y devuelve el
        ``summary`` (a cifrar + embeddear en ``episodic_memory``) + ``topics``.

        El contenido del transcript NO se loguea (regla #4: ningun dato de usuario
        a logs). Si el LLM falla por algo permanente o devuelve JSON invalido,
        devuelve un ``SessionSummary`` vacio (``summary=""``) sin propagar: el
        caller NO crea el episodio cuando el summary es vacio. Una falla
        transitoria (o una respuesta degradada) levanta ``LlmTransientError``. Si el
        modelo respondio, ``model_id`` trae su id (ver ``_audit_model_id``).
        """
        user_content = _SUMMARY_USER_TMPL.format(mode=mode, transcript=transcript)
        messages = [
            ChatMessage(role="system", content=_SUMMARY_SYSTEM),
            ChatMessage(role="user", content=user_content),
        ]
        try:
            result = await self._client.complete(
                model=self._model,
                messages=messages,
                temperature=0.2,  # baja temperatura para un resumen estable
                # thinking OFF (ADR-028 D3): el resumen quiere JSON puro; un <think>
                # del modelo romperia el parseo (-> summary vacio mudo).
                thinking=False,
                max_tokens=512,
            )
        except (LlmTransientError, *self._reraise):
            # Mas tarde puede andar: se propaga para que el worker reintente el cierre.
            # Igual una excepcion de control del worker (``reraise``).
            raise
        except Exception as exc:
            # Permanente u otro fallo: se descarta. Regla #4a: solo el tipo.
            logger.warning("memory_engine: resumen descartado (%s)", type(exc).__name__)
            return SessionSummary()

        _raise_if_degraded(result)
        if _is_refusal(result):
            logger.warning("memory_engine: resumen descartado (rechazo del proveedor)")
            return SessionSummary()
        return replace(
            _parse_summary(result.text),
            model_id=_audit_model_id(result.model_name, self._model),
        )


# ---------------------------------------------------------------------------
# FakeMemoryEngine
# ---------------------------------------------------------------------------


class FakeMemoryEngine:
    """Implementacion para tests: ops + summary prefijados, sin llamar al LLM.

    ``model_id`` es el id de modelo que devuelve ``consolidate`` junto a las ops
    (``None`` por default: el fake no simula un proveedor).
    """

    def __init__(
        self,
        ops: list[MemoryOp],
        *,
        summary: SessionSummary | None = None,
        model_id: str | None = None,
    ) -> None:
        self._ops = list(ops)
        self._summary = summary if summary is not None else SessionSummary()
        self._model_id = model_id
        self.consolidate_calls: list[dict[str, str]] = []
        self.summarize_calls: list[dict[str, str]] = []

    async def consolidate(
        self,
        *,
        user_msg: str,
        model_response: str,
        mode: str,
    ) -> TurnExtraction:
        self.consolidate_calls.append(
            {"user_msg": user_msg, "model_response": model_response, "mode": mode}
        )
        return TurnExtraction(ops=list(self._ops), model_id=self._model_id)

    async def summarize(self, *, transcript: str, mode: str) -> SessionSummary:
        self.summarize_calls.append({"transcript": transcript, "mode": mode})
        return self._summary


# ---------------------------------------------------------------------------
# apply_ops — aplica ops contra los stores reales
# ---------------------------------------------------------------------------


async def apply_ops(
    ops: list[MemoryOp],
    *,
    session: AsyncSession | None = None,
    semantic_store: Any,
    procedural_store: Any,
    source_session_id: UUID | None = None,
    audit_store: AuditStore | None = None,
    origin_model_id: str | None = None,
    origin_mode: Mode | None = None,
    reraise: tuple[type[BaseException], ...] = (),
) -> int:
    """Aplica cada op contra los stores de memoria.

    Reglas de aplicacion (decision #5 M8 — sin dedup search-based):
    - ADD semantic    -> semantic_store.add(SemanticMemoryCreate(content=...,
      source_session_id=...))
    - ADD/UPDATE proc -> procedural_store.upsert(ProceduralMemoryUpsert(key, value))
    - UPDATE semantic -> semantic_store.update(UUID(target_id), content)
    - DELETE semantic -> semantic_store.delete(UUID(target_id))
    - DELETE proc     -> procedural_store.delete(key)
    - NOOP            -> skip

    Robustez: si target_id/key faltan para una op que los requiere, la op
    se skippea silenciosamente. No propaga los errores individuales de ops
    (regla: el worker no muere por una op mala), salvo una falla TRANSITORIA
    del embedder (``LlmTransientError``: 429, 5xx, timeout): esa se propaga
    para que el worker reintente el turno entero, porque saltear la op perdia
    el hecho en silencio. Lo mismo con las excepciones de control de ``reraise``
    (el soft limit que pasa el worker). El savepoint ya revirtio esa op, pero las
    anteriores quedan en la transaccion: quien llama tiene que descartar el intento
    completo (el worker revierte la transaccion entera antes de reintentar).

    NOTA: sin dedup search-based en Ola 2. El search-before-add para evitar
    duplicados semanticos queda gateado por el embedder/reranker real
    (FakeReranker no modela similitud). Se implementa en Ola 3+.

    PROVENANCE (M10 Ola 1): ``source_session_id`` se setea SOLO en el branch
    ADD semantic (alta de un hecho nuevo). NO se propaga a UPDATE ni a DELETE:
    un UPDATE refina el texto del hecho pero NO cambia de que sesion vino el
    hecho original (su provenance se decidio cuando se hizo el ADD), y un DELETE
    lo borra. Es FK opcional a ``sessions.id`` (``ondelete=SET NULL``): si la
    ``ChatSession`` se borra, el hecho sobrevive con ``source_session_id`` NULL.

    AUDIT (issue #158): si ``audit_store`` no es ``None``, tras CADA op
    EFECTIVAMENTE aplicada se escribe una fila de ``audit_log`` con la metadata
    de la operacion (``operation`` / ``target_layer`` / ``target_id`` /
    ``origin_*``) + un ``record_hash`` sha256. REGLA #4: el ``record_hash`` es el
    sha256 hex (64 chars) del contenido/identificador afectado, NUNCA el
    contenido en claro — cero PII a la tabla de auditoria. ``apply_ops`` NUNCA
    toca episodica (donde vive lo sensible), asi que ``sensitive=False`` siempre.
    NOOP y ops skippeadas (target_id/key faltante, update/delete sin match) NO se
    auditan: solo se audita lo que de verdad cambio el estado de la memoria.

    ATOMICIDAD POR-OP (savepoint): cuando ``session`` se pasa (path real), cada op
    + su fila de audit corren en un ``begin_nested()`` (SAVEPOINT). Asi la op de
    memoria y su auditoria son ATOMICAS (las dos o ninguna) y, sobre todo, un fallo
    NO envenena la transaccion: en Postgres un statement que falla aborta la tx
    entera, asi que sin el savepoint el ``except`` por-op daria FALSA sensacion de
    aislamiento (las ops siguientes fallarian con ``PendingRollbackError`` y el
    ``commit`` final tumbaria el worker). El savepoint acota el rollback a esa sola
    op; ``applied`` cuenta solo las que confirmaron. Con ``session=None`` (unit
    tests con stores fake, sin transaccion real) se corre sin savepoint.

    Args:
        ops: Lista de ``MemoryOp`` a aplicar.
        session: ``AsyncSession`` compartida por los stores, para el savepoint
            por-op (``begin_nested``). ``None`` (default) = sin savepoint
            (back-compat con los unit tests de stores fake).
        semantic_store: Instancia de ``SemanticMemoryStore`` del usuario.
        procedural_store: Instancia de ``ProceduralMemoryStore`` del usuario.
        source_session_id: UUID de la ``ChatSession`` que origino el turno, o
            ``None`` si no se pudo determinar. Se persiste SOLO en ADD semantic
            como provenance del hecho (M10 Ola 1).
        audit_store: ``AuditStore`` del usuario (misma sesion que los stores de
            memoria) o ``None``. Si es ``None``, no se escribe auditoria (back-compat
            con los tests/callers que no la pasan).
        origin_model_id: Id del modelo que extrajo las ops (``TurnExtraction.model_id``
            en el path real). Se persiste como ``origin_model_id`` en cada fila de
            audit; ``origin_model`` (el enum de antes de ADR-028) queda en NULL.
        origin_mode: Modo activo de la sesion, ya parseado a ``Mode`` (o ``None`` si
            el modo era invalido). Se persiste como ``origin_mode`` en cada fila.
        reraise: Excepciones de control del caller que el ``except`` por-op NO debe
            tragar (el worker pasa el soft limit de Celery). Se propagan como una
            falla transitoria. Vacio (default) = solo ``LlmTransientError``.

    Returns:
        Cantidad de ops efectivamente aplicadas (NOOP y skips no cuentan).
    """
    applied = 0
    op_kwargs: dict[str, Any] = {
        "semantic_store": semantic_store,
        "procedural_store": procedural_store,
        "source_session_id": source_session_id,
        "audit_store": audit_store,
        "origin_model_id": origin_model_id,
        "origin_mode": origin_mode,
    }
    for op in ops:
        if op.op == "NOOP":
            continue
        try:
            if session is not None:
                # SAVEPOINT por-op: aisla la op + su audit (atomico-o-nada) y evita
                # envenenar la transaccion de las ops siguientes ante un fallo.
                async with session.begin_nested():
                    did_apply = await _apply_single_op(op, **op_kwargs)
            else:
                did_apply = await _apply_single_op(op, **op_kwargs)
            if did_apply:
                applied += 1
        except (LlmTransientError, *reraise):
            # El embedder no respondio (429, 5xx, timeout) o el worker corto el intento
            # (``reraise``): el savepoint revirtio ESTA op y se propaga para reintentar el
            # turno entero (ver el docstring).
            raise
        except Exception:
            # La op (o su audit) fallo: el savepoint ya revirtio ESTA op. Se loguea
            # SIN contenido (regla #4) a WARNING para que un fallo de auditoria NO
            # quede invisible, y se sigue con la proxima op.
            logger.warning("memory_engine: op %s/%s revertida (savepoint), skip", op.op, op.layer)
            continue

    return applied


async def _apply_single_op(
    op: MemoryOp,
    *,
    semantic_store: Any,
    procedural_store: Any,
    source_session_id: UUID | None,
    audit_store: AuditStore | None,
    origin_model_id: str | None,
    origin_mode: Mode | None,
) -> bool:
    """Aplica UNA op (memoria + su fila de audit) y devuelve ``True`` si cambio el estado.

    Corre DENTRO del savepoint del caller (ver ``apply_ops``): si la op o su audit
    fallan, el ``begin_nested`` revierte AMBAS y el caller NO la cuenta. NOOP/skip
    devuelven ``False`` sin escribir nada. El ``record_hash`` es siempre sha256 hex
    (regla #4: digest, no contenido); ``sensitive=False`` (apply_ops no toca
    episodica, donde vive lo sensible).
    """

    async def _audit(
        *,
        operation: AuditOperation,
        target_layer: MemoryLayer,
        target_id: UUID | None,
        record_hash: str,
    ) -> None:
        if audit_store is not None:
            await audit_store.record(
                operation=operation,
                target_layer=target_layer,
                target_id=target_id,
                record_hash=record_hash,
                origin_model_id=origin_model_id,
                origin_mode=origin_mode,
                sensitive=False,
            )

    if op.layer == "semantic":
        if op.op == "ADD":
            if not op.content:
                return False
            # source_session_id SOLO aca (provenance del hecho nuevo). NO en
            # UPDATE/DELETE: un update refina el texto pero no cambia de que sesion
            # vino el hecho original (M10 Ola 1).
            out = await semantic_store.add(
                SemanticMemoryCreate(content=op.content, source_session_id=source_session_id)
            )
            await _audit(
                operation=AuditOperation.WRITE,
                target_layer=MemoryLayer.SEMANTIC,
                target_id=out.id,
                record_hash=compute_record_hash(op.content),
            )
            return True
        if op.op == "UPDATE":
            if not op.target_id or not op.content:
                return False
            result = await semantic_store.update(UUID(op.target_id), op.content)
            if result is None:
                return False
            await _audit(
                operation=AuditOperation.UPDATE,
                target_layer=MemoryLayer.SEMANTIC,
                target_id=result.id,
                record_hash=compute_record_hash(op.content),
            )
            return True
        if op.op == "DELETE":
            if not op.target_id:
                return False
            deleted = await semantic_store.delete(UUID(op.target_id))
            if not deleted:
                return False
            await _audit(
                operation=AuditOperation.DELETE,
                target_layer=MemoryLayer.SEMANTIC,
                target_id=UUID(op.target_id),
                record_hash=compute_record_hash(op.target_id),
            )
            return True
        return False

    if op.layer == "procedural":
        if op.op in ("ADD", "UPDATE"):
            if not op.key or op.value is None:
                return False
            out = await procedural_store.upsert(ProceduralMemoryUpsert(key=op.key, value=op.value))
            # ADD -> WRITE, UPDATE -> UPDATE (ambos van al mismo upsert; la semantica
            # de la op distingue la operacion auditada).
            operation = AuditOperation.WRITE if op.op == "ADD" else AuditOperation.UPDATE
            await _audit(
                operation=operation,
                target_layer=MemoryLayer.PROCEDURAL,
                target_id=out.id,
                record_hash=compute_record_hash(procedural_hash_payload(op.key, op.value)),
            )
            return True
        if op.op == "DELETE":
            if not op.key:
                return False
            deleted = await procedural_store.delete(op.key)
            if not deleted:
                return False
            # target_id=None: la procedural se identifica por key; el delete-by-key no
            # retorna id, y record_hash=sha256(key) ya ata la fila a la entrada borrada.
            await _audit(
                operation=AuditOperation.DELETE,
                target_layer=MemoryLayer.PROCEDURAL,
                target_id=None,
                record_hash=compute_record_hash(op.key),
            )
            return True
        return False

    return False
