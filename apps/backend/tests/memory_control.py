"""Respuestas del control de memoria (la segunda llamada de ``consolidate``) para los fakes."""

from __future__ import annotations

import json

from app.llm.memory_engine import _SAVING_OPS, _parse_ops


def control_verdicts(*verdicts: tuple[bool, bool]) -> str:
    """La respuesta del control: un ``(salud, permiso)`` por recuerdo propuesto."""
    return json.dumps(
        [
            {"i": i, "motivo": "de prueba", "salud": health, "permiso": permission}
            for i, (health, permission) in enumerate(verdicts)
        ]
    )


def control_ok(ops_text: str) -> str:
    """El control deja pasar todo lo que propone la extracción ``ops_text``, en cualquier modo."""
    proposed = [op for op in _parse_ops(ops_text) if op.op in _SAVING_OPS]
    return control_verdicts(*[(False, True)] * len(proposed))
