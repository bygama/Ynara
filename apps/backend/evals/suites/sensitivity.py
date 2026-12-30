"""Suite ``sensitivity``: ¿el clasificador marca los mensajes delicados? (ADR-044 D3).

Manda la llamada de ``classify_mode`` con el prompt de dos palabras, armada por la función
de producción (``classifier_request``), aunque el proveedor no tenga un modelo propio para
ningún modo. Corrige solo la marca. Un delicado marcado común es el error que importa: en el
chat lo contestaría el modelo del modo, salvo que lo agarren la lista de palabras o la
memoria guardada, que acá no se miran. Un común marcado delicado solo cuesta plata.

``sensitivity_sin_historial`` corre los mismos casos sin lo que se venía hablando.
"""

from __future__ import annotations

from app.llm.clients.base import LLMClient
from app.llm.config import LlmRuntimeConfig
from app.llm.errors import LlmError, ModelNotServedError
from app.llm.mode_classifier import classifier_request, parse_answer
from app.llm.schemas import ChatMessage
from evals.cases import DATA_DIR, SensitivityCase, load_cases
from evals.harness import CallRecord, Verdict, record_from_result
from evals.suites.routing import latency_flags


def grade(case: SensitivityCase, record: CallRecord) -> Verdict:
    """Corrige la marca con el mismo parseo que el chat."""
    flags = latency_flags(record)
    if parse_answer(record.text)[1] == case.sensitive:
        return Verdict(bucket="pass", flags=flags)
    detail = "se le escapó un delicado" if case.sensitive else "falsa alarma"
    return Verdict(bucket="fail", details=[detail], flags=flags)


class SensitivitySuite:
    def __init__(self, *, with_history: bool = True) -> None:
        self.with_history = with_history
        self.name = "sensitivity" if with_history else "sensitivity_sin_historial"
        self.description = "¿El clasificador distingue un mensaje delicado de uno común?"

    def load(self) -> list[SensitivityCase]:
        return load_cases(DATA_DIR / "sensitivity.jsonl", SensitivityCase)

    async def call(
        self, client: LLMClient, case: SensitivityCase, config: LlmRuntimeConfig
    ) -> CallRecord:
        history = [ChatMessage(role=m.role, content=m.content) for m in case.history]
        try:
            result = await client.complete(
                **classifier_request(
                    client,
                    case.text,
                    case.previous_mode,
                    history=history if self.with_history else (),
                    sensitivity=True,
                )
            )
        except ModelNotServedError:
            raise
        except LlmError as exc:
            return CallRecord(status="error", error_type=type(exc).__name__)
        return record_from_result(result)

    def grade(self, case: SensitivityCase, record: CallRecord) -> Verdict:
        return grade(case, record)
