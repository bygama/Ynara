"""Lo que el modelo ve de las tools de agenda, recordatorios y tareas, byte a byte.

Un cambio ahí mueve otras respuestas: con un argumento de más en las tres que crean, Haiku dejó
de preguntar cuál de dos recordatorios parecidos (de 35/36 a 26/36). Si lo cambiás a propósito,
medí la suite ``tool_reply`` y actualizá la huella.
"""

from __future__ import annotations

import hashlib
import json
from unittest.mock import MagicMock

from app.llm.tools.base import to_spec
from app.llm.tools.calendar import calendar_registry
from app.llm.tools.reminder import reminder_registry
from app.llm.tools.task import task_registry

_FINGERPRINTS = {
    "calendar.create_event": "3685b19bc10d1e5ba049044de41d2f51d9380ef951c5d00d4d96095c1561f321",
    "calendar.list_events": "e59384bb8949c1778a231a72ed6db930c04cbffc1c6b942f25470dfa5ec10578",
    "calendar.update_event": "8de8d04cf2083f385a5e2696210caaea003066d4b76266431224ab579fbf79bd",
    "calendar.delete_event": "b3493743979ce3ac4fb7d900d75cbdc51654afdd11980e756d67ed1a19fe4270",
    "reminder.set": "4c2fc157fe07b5c79250faef089b8e41b1efbf5c3911c2d8c59eea83cf5216ce",
    "reminder.list": "38bf14250bd4f1eae66f1cdbd8d6a8219c599ab726b98d3ec8840e5bb45e5060",
    "reminder.update": "455fc0eec66e9504de0afbdb6490ed7dfda80a90a55031ffd2c664160e4f41db",
    "reminder.cancel": "3349afc3f5008f2ee05e1bf8b03aeb25eb24fdd465b1810179908fe24391c213",
    "task.create_task": "0c77ebf7f5861f7069524070febe4b049e5efc6260b68e2f17444b3fc8a27f32",
    "task.list_tasks": "21c34c000b3c91ed57cd80501e4ae5016f9070aaad8b11dd8a8b84db7586ca06",
    "task.complete_task": "5b08308a10f6cdc6d86dfff396ea60b0af10a78ad0e433c8178c04adc6455345",
    "task.delete_task": "a797750dd06946a9c5918db8512bfeb3ebb69d2d043dac7fe0bb0358d353268e",
}


def test_the_definitions_have_not_changed() -> None:
    found = {}
    for build in (calendar_registry, reminder_registry, task_registry):
        for tool in build(MagicMock()).tools():
            spec = to_spec(tool)
            text = json.dumps([spec.name, spec.description, spec.parameters], ensure_ascii=False)
            found[spec.name] = hashlib.sha256(text.encode()).hexdigest()
    assert found == _FINGERPRINTS
