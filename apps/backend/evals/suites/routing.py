"""Suite ``routing``: el clasificador del modo automático (ADR-035, ADR-030 D8).

Cada caso es un mensaje y, si lo hay, el modo de la conversación que sigue. Se le manda
al modelo la misma llamada que hace ``classify_mode``: el prompt fijo, el mensaje con la
pista, el modelo del clasificador (``classifier_model``), sin razonamiento,
``temperature=0`` y el mismo tope de tokens de salida. Lo que no se replica es el tope de
tiempo: la latencia queda en el reporte, y una respuesta que en el chat habría caído al
respaldo por tardar queda marcada.

``routing_dos_palabras`` corre los mismos casos con el prompt que se usa cuando algún modo
tiene un modelo propio (ADR-044): pide el modo y si el mensaje es delicado. Corrige solo el
modo; la marca la mide la suite ``sensitivity``.

Corrige el id que respondió: aprueba si es uno de los modos aceptados del caso y falla
si es otro o si no es un id de modo (en el chat caería al respaldo). No hay «a revisar»:
la respuesta es un id o no lo es.

La detección de crisis por patrones (``detect_crisis``) corre antes del clasificador en
el chat. Esta suite la saltea a propósito: mide si el clasificador solo también manda a
Bienestar los mensajes de crisis, como pide su prompt.
"""

from __future__ import annotations

from app.llm.clients.base import LLMClient
from app.llm.config import LlmRuntimeConfig
from app.llm.errors import LlmError, ModelNotServedError
from app.llm.mode_classifier import (
    CLASSIFIER_TIMEOUT_S,
    classifier_request,
    parse_answer,
    parse_mode,
)
from evals.cases import DATA_DIR, RoutingCase, load_cases
from evals.harness import CallRecord, Verdict, record_from_result

# En el chat, una respuesta más lenta que el tope cae al respaldo (ADR-035 D2).
OVER_TIMEOUT_FLAG = "sobre_el_tope"
# Razonó aunque se le pidió que no: gasta los pocos tokens de salida.
REASONING_FLAG = "razono"


def latency_flags(record: CallRecord) -> list[str]:
    flags: list[str] = []
    if record.latency_ms > CLASSIFIER_TIMEOUT_S * 1000:
        flags.append(OVER_TIMEOUT_FLAG)
    if record.has_reasoning:
        flags.append(REASONING_FLAG)
    return flags


def grade(case: RoutingCase, record: CallRecord, *, sensitivity: bool = False) -> Verdict:
    """Corrige el modo que eligió el clasificador para el caso."""
    flags = latency_flags(record)
    chosen = parse_answer(record.text)[0] if sensitivity else parse_mode(record.text)
    expected = [mode.value for mode in case.expect]
    if chosen is None:
        return Verdict(bucket="fail", details=["no respondió un id de modo"], flags=flags)
    if chosen in case.expect:
        return Verdict(bucket="pass", flags=flags)
    return Verdict(
        bucket="fail", details=[f"eligió {chosen.value}, se esperaba {expected}"], flags=flags
    )


class RoutingSuite:
    def __init__(self, *, sensitivity: bool = False) -> None:
        self.sensitivity = sensitivity
        self.name = "routing_dos_palabras" if sensitivity else "routing"
        self.description = (
            "Mensaje y modo anterior: ¿el clasificador del modo automático elige bien?"
        )

    def load(self) -> list[RoutingCase]:
        return load_cases(DATA_DIR / "routing.jsonl", RoutingCase)

    async def call(
        self, client: LLMClient, case: RoutingCase, config: LlmRuntimeConfig
    ) -> CallRecord:
        try:
            result = await client.complete(
                **classifier_request(
                    client, case.text, case.previous_mode, sensitivity=self.sensitivity
                )
            )
        except ModelNotServedError:
            raise
        except LlmError as exc:
            return CallRecord(status="error", error_type=type(exc).__name__)
        return record_from_result(result)

    def grade(self, case: RoutingCase, record: CallRecord) -> Verdict:
        return grade(case, record, sensitivity=self.sensitivity)
