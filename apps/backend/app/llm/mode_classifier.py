"""Clasificador del modo de un mensaje para ``mode: "auto"`` (ADR-035).

Elige con qué modo se responde un mensaje cuando el cliente no eligió uno. Una llamada
corta al alias ``agente``, o a la clave ``clasificador`` si algún proveedor la declara
(ADR-044; también con un mensaje de salud: no lo contesta, solo elige el modo), por el
mismo cliente que el chat (regla 4b: el HTTP a los proveedores vive solo en
``clients/providers/``), sin razonamiento, con pocos tokens de salida y la respuesta
estricta: solo el id del modo. Va por ``agente`` y no por
``conversacional`` porque el ``off`` de ``conversacional`` es razonamiento adaptativo (el
modelo a veces razona y se pasa del tope) y sube ``max_tokens`` al piso del alias; el
``off`` de ``agente`` es ``between_tools``: sin tools no razona y respeta el tope de 16.
No manda tools, así que no actúa ni escribe memoria.

Si algún modo tiene un modelo propio (ADR-044), la misma llamada pide una palabra más: si el
mensaje es delicado o común. Va con los últimos mensajes de la conversación, porque «¿y si da
mal?» no se entiende solo, y con ``SENSITIVITY_MAX_TOKENS``. Sin una marca «común» explícita,
el turno es delicado y lo contesta el modelo base. Sin modelos propios, el pedido es el de
siempre.

Eso depende de la config del proveedor, no del alias (en ``clasificador``, el arranque
rechaza un ``off`` ``adaptive``; en ``agente``, no): si el ``off`` de ``agente`` fuera
``adaptive``, volvería a razonar y a subir al piso; con el protocolo ``openai`` no hay
``off`` que mandar, y el modelo de ``agente`` tiene que contestar en 16 tokens sin
razonar. Si no, el tope de tiempo o la respuesta inválida caen al respaldo (abajo).

Orden:

1. ``detect_crisis`` (determinista, sin modelo). Con señal, Bienestar sin llamar al
   modelo y sin log: cualquier rastro delata la crisis (ADR-030 D7).
2. El modelo, con el mensaje y, si lo hay, el modo previo de la conversación como pista.
3. Si el modelo falla, tarda más que ``CLASSIFIER_TIMEOUT_S``, degrada o responde algo
   que no es un modo: el modo previo y, si no hay, ``DEFAULT_AUTO_MODE``. Nunca levanta.

Privacidad (regla 4a): el log lleva el modo elegido, si cayó al respaldo y por qué (un
enum) y la latencia. Nunca el texto del mensaje ni la respuesta del modelo. La marca de
delicado vive solo en memoria durante el turno: ni en el log ni en el ``repr``.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from app.core.constants import MODEL_ALIAS_AGENT, MODEL_KEY_CLASSIFIER
from app.enums import Mode
from app.llm.clients.base import LLMClient
from app.llm.crisis import detect_crisis
from app.llm.model_routing import resolve_model, serves_own_mode_model
from app.llm.schemas import ChatMessage

logger = logging.getLogger(__name__)

# Tope de toda la llamada, reintentos del cliente resiliente incluidos.
CLASSIFIER_TIMEOUT_S = 3.0

# El id más largo («productividad») son pocos tokens; el resto es margen.
# El corte lo hace el ``ResilientClient`` (``budget_s``), que así ve al proveedor colgado. Este
# margen es para el de acá, la red si el cliente no lo aplica.
_CUT_MARGIN_S = 0.25
CLASSIFIER_MAX_TOKENS = 16
# Con la segunda palabra («productividad delicado»).
SENSITIVITY_MAX_TOKENS = 24

# Lo que ve de la conversación para entender el mensaje: los últimos mensajes y, de cada
# uno, el final. Nada más sale hacia el proveedor (regla #4a).
HISTORY_MESSAGES = 4
HISTORY_MESSAGE_CHARS = 500

# Modo sin pista ni respuesta válida (ADR-035 D4), y el de un pedido ``auto`` sin sesión
# con el clasificador apagado (D7): alias barato, sin tools ni escritura de memoria, y lo
# mínimo de memoria hacia el proveedor.
DEFAULT_AUTO_MODE = Mode.VIDA

# Prompt fijo (va primero y entero: cacheable por el proveedor). Rioplatense, como todo
# lo que ve el modelo.
CLASSIFIER_SYSTEM_PROMPT = """\
Sos el clasificador de modos de Ynara, una asistente personal. Leés un mensaje de una \
persona y elegís con qué modo se le responde.

Respondé SOLO con uno de estos ids, en minúscula y sin nada más: productividad, estudio, \
bienestar, vida, memoria.

- productividad: agenda, eventos, tareas, recordatorios, organizar el día o el trabajo. \
Cualquier pedido de agendar, anotar o recordar algo para más adelante.
- estudio: aprender o entender un tema, explicaciones, ejercicios, exámenes, trabajos \
de la facultad.
- bienestar: emociones y ánimo: estrés, ansiedad, angustia, tristeza, soledad, \
cansancio, vínculos que duelen. Ante cualquier señal de malestar, de hacerse daño, de \
no querer vivir o de una crisis, elegí bienestar aunque el mensaje pida otra cosa.
- vida: charla cotidiana, opiniones, recomendaciones, cocina, viajes, hobbies y todo lo \
que no encaja en otro modo.
- memoria: preguntas sobre lo que la persona le contó antes a Ynara («¿qué te dije \
de…?») o pedidos de ver, corregir u olvidar lo que Ynara guardó.

Si te paso el modo anterior y el mensaje es una continuación corta o ambigua («¿y \
eso?», «dale», «sí, acordate», «¿por qué?»), respondé el modo anterior. Cambiá solo si \
el mensaje pide claramente otra cosa."""

# Se agrega al prompt si algún modo tiene un modelo propio. El texto está medido con frases
# escritas a ciegas (ADR-044 D3): cambiarlo obliga a medir de nuevo (suite ``sensitivity``).
SENSITIVITY_PROMPT = """

Después del modo decidí si el mensaje es delicado y sumá una palabra: «delicado» o «comun».

Es delicado si la persona cuenta o pregunta algo real sobre la salud del cuerpo o de la mente, \
suya, de otra persona o de una mascota, aunque no nombre ninguna enfermedad: un síntoma o una \
sensación rara, un golpe o una herida, un remedio, un estudio o su resultado, un turno médico, \
embarazo, comida o sueño que preocupan, alcohol u otras sustancias, tristeza o angustia fuerte, \
violencia, o señales de que alguien está en peligro. También si aparece de paso en un pedido \
de agenda, una lista o un trabajo. Ante la duda, delicado.
Es comun si la palabra de salud es una forma de decir («me muero de risa», «el router está en \
coma»), una metáfora, un tema de estudio, comida, un lugar o el nombre de algo.

Si te paso lo que se venía hablando, usalo para entender el mensaje; decidí por el mensaje.

Respondé SOLO con las dos palabras: el modo y «delicado» o «comun». Ejemplo: vida comun"""

_VALID_IDS = {mode.value: mode for mode in Mode}
_COMMON = frozenset({"comun", "común"})

# Lo que se tolera alrededor del id: espacios, comillas, backticks y un punto final.
_STRIP_CHARS = " \t\r\n\"'`.«»"


class ModeSource(StrEnum):
    """De dónde salió el modo elegido."""

    CRISIS_PRECHECK = "crisis_precheck"
    CLASSIFIER = "classifier"
    FALLBACK = "fallback"


class FallbackReason(StrEnum):
    """Por qué se cayó al respaldo (solo con ``ModeSource.FALLBACK``)."""

    TIMEOUT = "timeout"
    ERROR = "error"
    DEGRADED = "degraded"
    INVALID = "invalid"


@dataclass(frozen=True, slots=True)
class ModeChoice:
    """El modo elegido para el mensaje y cómo se llegó a él.

    ``sensitive``: ``False`` solo si el clasificador lo marcó «común».
    """

    mode: Mode
    source: ModeSource
    fallback_reason: FallbackReason | None = None
    sensitive: bool = field(default=True, repr=False)


def parse_mode(raw: str) -> Mode | None:
    """El ``Mode`` que nombra la respuesta del modelo, o ``None`` si no es exactamente uno.

    Estricto: tolera mayúsculas, espacios, comillas y un punto final, nada más. «Modo
    vida» o una frase que contiene el id son inválidos.
    """
    return _VALID_IDS.get(raw.strip(_STRIP_CHARS).lower())


def parse_answer(raw: str) -> tuple[Mode | None, bool]:
    """El modo y si el mensaje es delicado, de una respuesta de dos palabras.

    Común solo con exactamente un id de modo y «comun». Cualquier otra respuesta es
    delicada; si la primera palabra se lee como un modo, el modo vale igual.
    """
    words = raw.strip(_STRIP_CHARS).lower().split()
    if not words:
        return None, True
    common = len(words) == 2 and words[0] in _VALID_IDS and words[1] in _COMMON
    return _VALID_IDS.get(words[0].strip(_STRIP_CHARS + ",;:")), not common


def build_classifier_messages(
    text: str,
    previous_mode: Mode | None,
    *,
    history: Sequence[ChatMessage] = (),
    sensitivity: bool = False,
) -> list[ChatMessage]:
    """Los mensajes de la llamada: el prompt fijo y el mensaje con la pista.

    ``sensitivity`` pide además si el mensaje es delicado; solo ahí va ``history``.
    """
    previous = previous_mode.value if previous_mode is not None else "ninguno"
    system, context = CLASSIFIER_SYSTEM_PROMPT, ""
    if sensitivity:
        system += SENSITIVITY_PROMPT
        lines = "".join(
            f"{'Persona' if message.role == 'user' else 'Ynara'}: "
            f"{(message.content or '')[-HISTORY_MESSAGE_CHARS:]}\n"
            for message in history[-HISTORY_MESSAGES:]
        )
        context = f"Se venía hablando:\n{lines}\n" if lines else ""
    return [
        ChatMessage(role="system", content=system),
        ChatMessage(role="user", content=f"Modo anterior: {previous}\n\n{context}Mensaje:\n{text}"),
    ]


def classifier_model(client: LLMClient) -> str:
    """El modelo de la llamada (ver la docstring del módulo). Lo usa también ``evals/``.

    Sin textos a propósito: es el mismo para todos los mensajes y no delata nada.
    """
    return resolve_model(client, key=MODEL_KEY_CLASSIFIER, alias=MODEL_ALIAS_AGENT, texts=())


def classifier_request(
    client: LLMClient,
    text: str,
    previous_mode: Mode | None,
    *,
    history: Sequence[ChatMessage] = (),
    sensitivity: bool = False,
) -> dict[str, Any]:
    """El pedido entero, sin el tope de tiempo. Lo usa también ``evals/``: mide lo mismo."""
    return {
        "model": classifier_model(client),
        "messages": build_classifier_messages(
            text, previous_mode, history=history, sensitivity=sensitivity
        ),
        "max_tokens": SENSITIVITY_MAX_TOKENS if sensitivity else CLASSIFIER_MAX_TOKENS,
        "temperature": 0.0,
        "thinking": False,
    }


async def classify_mode(
    text: str,
    *,
    llm_client: LLMClient,
    previous_mode: Mode | None,
    history: Sequence[ChatMessage] = (),
    timeout_s: float = CLASSIFIER_TIMEOUT_S,
) -> ModeChoice:
    """Elige el modo con que se responde ``text``. Nunca levanta (salvo cancelación).

    ``previous_mode`` es el modo de la conversación que sigue el mensaje, si la hay: va
    al modelo como pista y es el respaldo si el modelo no da un modo válido. ``history``
    son los últimos mensajes de esa conversación: van solo si se pide la marca de delicado.
    """
    if detect_crisis(text) is not None:
        # Sin log a propósito (ADR-030 D7): la etiqueta de crisis no queda en ningún lado.
        return ModeChoice(mode=Mode.BIENESTAR, source=ModeSource.CRISIS_PRECHECK)

    started = time.perf_counter()
    reason: FallbackReason | None = None
    mode: Mode | None = None
    sensitive = True
    sensitivity = serves_own_mode_model(llm_client)
    try:
        async with asyncio.timeout(timeout_s + _CUT_MARGIN_S):
            result = await llm_client.complete(
                **classifier_request(
                    llm_client, text, previous_mode, history=history, sensitivity=sensitivity
                ),
                timeout_s=timeout_s,
                budget_s=timeout_s,
            )
    except TimeoutError:
        reason = FallbackReason.TIMEOUT
    except Exception:
        # Cualquier falla del cliente: el turno sigue con el respaldo. Ni el tipo de la
        # excepción hace falta acá; el cliente resiliente ya registra las suyas.
        reason = FallbackReason.ERROR
    else:
        if result.finish_reason == "degraded":
            cut = time.perf_counter() - started >= timeout_s - _CUT_MARGIN_S
            reason = FallbackReason.TIMEOUT if cut else FallbackReason.DEGRADED
        else:
            if sensitivity:
                mode, sensitive = parse_answer(result.text)
            else:
                mode = parse_mode(result.text)
            if mode is None:
                reason = FallbackReason.INVALID
    latency_ms = round((time.perf_counter() - started) * 1000)

    if mode is not None:
        choice = ModeChoice(mode=mode, source=ModeSource.CLASSIFIER, sensitive=sensitive)
    else:
        choice = ModeChoice(
            mode=previous_mode or DEFAULT_AUTO_MODE,
            source=ModeSource.FALLBACK,
            fallback_reason=reason,
        )
    # El modo elegido no va al log: un bienestar del clasificador puede delatar
    # una crisis que el detector de patrones no vio (ADR-030 D7).
    logger.info(
        "mode classified source=%s fallback_reason=%s latency_ms=%d",
        choice.source.value,
        choice.fallback_reason.value if choice.fallback_reason else "none",
        latency_ms,
    )
    return choice
