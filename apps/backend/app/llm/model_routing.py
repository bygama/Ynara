"""Qué clave de ``models`` se le pide al cliente en cada uso del modelo (ADR-044).

Los alias base (``conversacional`` y ``agente``) definen el rol: tools, memoria e
intención de razonamiento. Un proveedor puede declarar además un modelo propio para un
modo o para una tarea interna (``OPTIONAL_MODEL_KEYS``). ``resolve_model`` es el único
lugar que elige entre la clave y el alias:

1. Un texto de salud va siempre al alias base (``app/llm/health_topics.py``).
2. Si no, la clave, si algún proveedor la sirve.
3. Si no, el alias.

En el chat hace falta además que el clasificador haya marcado el mensaje como común
(``ChatRequest.sensitive``): sin esa marca, ``route`` pide el alias base sin llamarla.

El clasificador es la excepción a la primera: no contesta, así que no pasa textos y usa
siempre su clave.

Quien la llama lo hace una vez por turno, antes del tool loop, y usa el mismo valor en
todas las vueltas: los bloques de razonamiento se reenvían dentro del turno (ADR-031 D5).

Privacidad (regla 4a): la elección no se loguea. Con una clave propia, el modelo que
respondió ya dice si el texto era de salud: quien registre el modelo de un turno o de un
recuerdo tiene que mirar ``has_own_model`` y no nombrarlo en ninguno, tampoco en los que
no son de salud.
"""

from __future__ import annotations

from collections.abc import Iterable

from app.core.constants import MODE_MODEL_KEYS
from app.llm.clients.base import LLMClient
from app.llm.health_topics import mentions_health


def has_own_model(client: LLMClient, key: str) -> bool:
    """``True`` si algún proveedor sirve la clave opcional ``key``."""
    return client.serves_model(key)


def serves_own_mode_model(client: LLMClient) -> bool:
    """``True`` si algún modo tiene modelo propio: recién ahí importa si es delicado."""
    return any(has_own_model(client, key) for key in MODE_MODEL_KEYS)


def resolve_model(client: LLMClient, *, key: str, alias: str, texts: Iterable[str]) -> str:
    """El modelo que se pide: ``key`` si se sirve y ``texts`` no habla de salud, o ``alias``.

    Sin claves opcionales devuelve ``alias`` sin mirar los textos.
    """
    if not has_own_model(client, key) or any(mentions_health(text) for text in texts):
        return alias
    return key
