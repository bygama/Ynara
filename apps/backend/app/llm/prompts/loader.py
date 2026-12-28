"""Ensamblador de system prompts por modo.

``load_prompt(mode)`` arma el prompt final concatenando los fragmentos
compartidos (identidad, voz, seguridad, crisis, salud) con el ``SYSTEM_PROMPT`` del modo
pedido. El resultado se cachea con ``lru_cache`` porque los prompts son
estaticos: no dependen del usuario ni de la sesion (la memoria viva la inyecta
el router en M8, no este loader).

Si el modo no tiene prompt registrado, levanta ``ValueError`` con el nombre del
modo. El mapa ``_MODE_PROMPTS`` es la fuente de verdad de que modos estan
cubiertos; el test de regresion verifica que cubra todos los miembros de
``Mode``.
"""

from __future__ import annotations

from functools import lru_cache

from app.enums import Mode
from app.llm.prompts import bienestar, estudio, memoria, productividad, vida
from app.llm.prompts.shared import (
    AGENDA_REPLY_AUTO,
    AGENDA_REPLY_PINNED,
    CRISIS_FRAGMENT,
    HEALTH_FRAGMENT,
    IDENTITY_FRAGMENT,
    REMEMBER_RULE,
    SAFETY_FRAGMENT,
    VOICE_FRAGMENT,
)

# Mapa modo -> SYSTEM_PROMPT del modo. Unica fuente de verdad de la cobertura.
_MODE_PROMPTS: dict[Mode, str] = {
    Mode.PRODUCTIVIDAD: productividad.SYSTEM_PROMPT,
    Mode.ESTUDIO: estudio.SYSTEM_PROMPT,
    Mode.BIENESTAR: bienestar.SYSTEM_PROMPT,
    Mode.VIDA: vida.SYSTEM_PROMPT,
    Mode.MEMORIA: memoria.SYSTEM_PROMPT,
}

# Modos sin agenda cuya respuesta a un pedido de agendar depende de cómo llegó el turno
# (ADR-038 D3). Bienestar no está: nunca promete hacerlo después.
_AGENDA_RULES: dict[Mode, str] = {
    Mode.ESTUDIO: estudio.AGENDA_RULE,
    Mode.VIDA: vida.AGENDA_RULE,
    Mode.MEMORIA: memoria.AGENDA_RULE,
}

# Modos que ofrecen recordar un dato (ADR-028 D3). Bienestar no ofrece; Productividad y
# Memoria tienen la tool de memoria.
_REMEMBER_MODES = frozenset({Mode.ESTUDIO, Mode.VIDA})

# Orden de los fragmentos compartidos que anteceden al prompt de modo.
_SHARED_FRAGMENTS: tuple[str, ...] = (
    IDENTITY_FRAGMENT,
    VOICE_FRAGMENT,
    SAFETY_FRAGMENT,
    CRISIS_FRAGMENT,
    HEALTH_FRAGMENT,
)


@lru_cache(maxsize=2 * len(Mode))
def load_prompt(mode: Mode, *, auto_routed: bool = False) -> str:
    """Devuelve el system prompt completo y estatico para ``mode``.

    Concatena identidad + voz + seguridad + crisis + salud + el prompt especifico del
    modo, separados por linea en blanco. Cacheado: la misma entrada devuelve siempre
    el mismo string.

    ``auto_routed``: el turno vino de «Automático» con el clasificador prendido y sin
    retención por crisis, así que un pedido repetido se vuelve a clasificar. En Estudio,
    Vida y Memoria cambia solo qué dicen ante un pedido de agendar (``AGENDA_RULE``):
    con ``True`` piden que lo repitan; con ``False``, que elijan Productividad en el
    botón de modo (ADR-038 D3). Hay dos variantes por modo, cada una estable para la
    cache de prefijos del proveedor.

    Raises:
        ValueError: si ``mode`` no tiene un ``SYSTEM_PROMPT`` registrado.
    """
    try:
        mode_prompt = _MODE_PROMPTS[mode]
    except KeyError as exc:
        raise ValueError(f"no hay system prompt para el modo: {mode!r}") from exc

    sections: tuple[str, ...] = (*_SHARED_FRAGMENTS, mode_prompt)
    agenda_rule = _AGENDA_RULES.get(mode)
    if agenda_rule is not None:
        reply = AGENDA_REPLY_AUTO if auto_routed else AGENDA_REPLY_PINNED
        sections = (*sections, agenda_rule.format(reply=reply))
    if mode in _REMEMBER_MODES:
        sections = (*sections, REMEMBER_RULE)
    return "\n\n".join(sections)
