"""Lo que le dice al modelo un botón del chat (#633).

El cliente manda solo el enum (``ChatHttpRequest.instruction``) y, con ``"continue"``,
las últimas palabras que la persona leyó de la respuesta detenida; el texto lo arma el
servidor. Va en el contexto del turno actual (``build_turn_text``): no se guarda como
palabras de la persona ni entra en el prefijo que se cachea.
"""

from __future__ import annotations

from app.schemas.chat import ChatInstruction

_VARIANTS: dict[ChatInstruction, str] = {
    "shorter": "Respondé más corto: lo esencial, en pocas líneas.",
    "longer": "Respondé con más detalle.",
}

# El backend termina y guarda la respuesta entera aunque la persona la detenga
# (``_chat_stream.py``): «desde donde quedaste» seguiría desde un final que no leyó.
_CONTINUE = "Seguí tu respuesta anterior desde «{anchor}»: la persona la detuvo ahí."

_PREFIX = "La persona tocó un botón para esta respuesta: "


def instruction_text(instruction: ChatInstruction | None, continue_after: str | None) -> str | None:
    """El pedido del botón como lo lee el modelo, o ``None`` si no hay botón."""
    if instruction is None:
        return None
    if instruction == "continue":
        body = _CONTINUE.format(anchor=continue_after or "")
    else:
        body = _VARIANTS[instruction]
    return f"{_PREFIX}{body}"
