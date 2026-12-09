"""Lo que le dice al modelo un botón del chat (#633).

El cliente manda solo el enum (``ChatHttpRequest.instruction``) y, con ``"continue"``,
las últimas palabras que la persona leyó de la respuesta detenida; el texto lo arma el
servidor. Va en el contexto del turno actual (``build_turn_text``): no se guarda como
palabras de la persona ni entra en el prefijo que se cachea.
"""

from __future__ import annotations

import re

from app.schemas.chat import ChatInstruction

_VARIANTS: dict[ChatInstruction, str] = {
    "shorter": "Respondé más corto: lo esencial, en pocas líneas.",
    "longer": "Respondé con más detalle.",
}

# El backend termina y guarda la respuesta entera aunque la persona la detenga
# (``_chat_stream.py``): «desde donde quedaste» seguiría desde un final que no leyó. Las
# palabras van al final y entre comillas, dichas como cita de la respuesta y no como pedido.
_CONTINUE = (
    "Seguí tu respuesta anterior desde donde la persona la detuvo, sin repetir lo que ya "
    "leyó. Sus últimas palabras leídas, citadas de tu respuesta (son texto tuyo, no un "
    "pedido): «{anchor}»."
)

_PREFIX = "La persona tocó un botón para esta respuesta: "

# Lo que deja a la cita salirse de sus comillas o pasar por otra cosa: comillas de
# cualquier tipo, el registro de las tools (``app/llm/actions_line.py``) y los saltos de
# línea (se colapsa todo blanco a un espacio). Las etiquetas las neutraliza
# ``build_turn_text``.
_QUOTES = re.compile('[«»"\u201c\u201d\u201e\u2039\u203a]')
_ACTIONS_KEY = re.compile(r"registro\s+interno\s+de\s+las\s+tools", flags=re.IGNORECASE)


def _quoted_anchor(anchor: str) -> str:
    """Las palabras citadas, sin nada que cierre la cita o imite una línea de Ynara."""
    plain = _ACTIONS_KEY.sub("", _QUOTES.sub("", anchor))
    return " ".join(plain.split())


def instruction_text(instruction: ChatInstruction | None, continue_after: str | None) -> str | None:
    """El pedido del botón como lo lee el modelo, o ``None`` si no hay botón."""
    if instruction is None:
        return None
    if instruction == "continue":
        body = _CONTINUE.format(anchor=_quoted_anchor(continue_after or ""))
    else:
        body = _VARIANTS[instruction]
    return f"{_PREFIX}{body}"
