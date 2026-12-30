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
enum) y la latencia. Nunca el texto del mensaje ni la respuesta del modelo.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from enum import StrEnum

from app.core.constants import MODEL_ALIAS_AGENT, MODEL_KEY_CLASSIFIER
from app.enums import Mode
from app.llm.clients.base import LLMClient
from app.llm.crisis import detect_crisis
from app.llm.model_routing import resolve_model
from app.llm.schemas import ChatMessage

logger = logging.getLogger(__name__)

# Tope de toda la llamada, reintentos del cliente resiliente incluidos.
CLASSIFIER_TIMEOUT_S = 3.0

# El id más largo («productividad») son pocos tokens; el resto es margen.
CLASSIFIER_MAX_TOKENS = 16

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

_VALID_IDS = {mode.value: mode for mode in Mode}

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
    """El modo elegido para el mensaje y cómo se llegó a él."""

    mode: Mode
    source: ModeSource
    fallback_reason: FallbackReason | None = None


def parse_mode(raw: str) -> Mode | None:
    """El ``Mode`` que nombra la respuesta del modelo, o ``None`` si no es exactamente uno.

    Estricto: tolera mayúsculas, espacios, comillas y un punto final, nada más. «Modo
    vida» o una frase que contiene el id son inválidos.
    """
    return _VALID_IDS.get(raw.strip(_STRIP_CHARS).lower())


def build_classifier_messages(text: str, previous_mode: Mode | None) -> list[ChatMessage]:
    """Los mensajes de la llamada del clasificador: el prompt fijo y el mensaje con la pista.

    También los arma la suite ``routing`` de ``evals/``, así mide lo mismo que manda el chat.
    """
    previous = previous_mode.value if previous_mode is not None else "ninguno"
    return [
        ChatMessage(role="system", content=CLASSIFIER_SYSTEM_PROMPT),
        ChatMessage(role="user", content=f"Modo anterior: {previous}\n\nMensaje:\n{text}"),
    ]


def classifier_model(client: LLMClient) -> str:
    """El modelo de la llamada (ver la docstring del módulo). Lo usa también ``evals/``.

    Sin textos a propósito: es el mismo para todos los mensajes y no delata nada.
    """
    return resolve_model(client, key=MODEL_KEY_CLASSIFIER, alias=MODEL_ALIAS_AGENT, texts=())


async def classify_mode(
    text: str,
    *,
    llm_client: LLMClient,
    previous_mode: Mode | None,
    timeout_s: float = CLASSIFIER_TIMEOUT_S,
) -> ModeChoice:
    """Elige el modo con que se responde ``text``. Nunca levanta (salvo cancelación).

    ``previous_mode`` es el modo de la conversación que sigue el mensaje, si la hay: va
    al modelo como pista y es el respaldo si el modelo no da un modo válido.
    """
    if detect_crisis(text) is not None:
        # Sin log a propósito (ADR-030 D7): la etiqueta de crisis no queda en ningún lado.
        return ModeChoice(mode=Mode.BIENESTAR, source=ModeSource.CRISIS_PRECHECK)

    started = time.perf_counter()
    reason: FallbackReason | None = None
    mode: Mode | None = None
    try:
        async with asyncio.timeout(timeout_s):
            result = await llm_client.complete(
                model=classifier_model(llm_client),
                messages=build_classifier_messages(text, previous_mode),
                max_tokens=CLASSIFIER_MAX_TOKENS,
                temperature=0.0,
                thinking=False,
                timeout_s=timeout_s,
            )
    except TimeoutError:
        reason = FallbackReason.TIMEOUT
    except Exception:
        # Cualquier falla del cliente: el turno sigue con el respaldo. Ni el tipo de la
        # excepción hace falta acá; el cliente resiliente ya registra las suyas.
        reason = FallbackReason.ERROR
    else:
        if result.finish_reason == "degraded":
            reason = FallbackReason.DEGRADED
        else:
            mode = parse_mode(result.text)
            if mode is None:
                reason = FallbackReason.INVALID
    latency_ms = round((time.perf_counter() - started) * 1000)

    if mode is not None:
        choice = ModeChoice(mode=mode, source=ModeSource.CLASSIFIER)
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
