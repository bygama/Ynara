"""La línea del registro de acciones y cómo sacarla si el modelo la repite.

El historial del modelo lleva, al final de cada turno con tools, una línea de registro
(``ACTIONS_LINE_PREFIX``, la arma ``app/services/turn_actions.py``). El modelo puede
imitarla en su propia respuesta. Esa línea nunca le llega a la persona ni se guarda:

- ``strip_actions_lines``: saca del texto entero toda línea que empiece con el registro,
  también con variantes (espacios, viñetas, negrita, cita o sin el corchete). Lo usa el
  turno antes de devolver y guardar la respuesta.
- ``ActionsLineFilter``: lo mismo sobre el texto que sale de a pedazos (``/chat/stream``).
  Retiene el comienzo de cada línea hasta saber si es el registro: si lo es, la línea
  entera no sale; si no, sale lo retenido y el resto de la línea pasa sin demora.
"""

from __future__ import annotations

import re

ACTIONS_LINE_PREFIX = "[Registro interno de las tools de este turno, no lo repitas: "

# Lo que identifica la línea, en minúsculas y sin decoración adelante.
_KEY = "registro interno de las tools"
# Decoración que puede ir antes: espacios, cita, viñeta, negrita/cursiva, código, título
# y el corchete de apertura.
_DECORATION = re.compile(r"^[\s>*_`~#\-\[]*")


def _normalized(line: str) -> str:
    return _DECORATION.sub("", line).lower()


def is_actions_line(line: str) -> bool:
    """``True`` si ``line`` es (una variante de) la línea del registro."""
    return _normalized(line).startswith(_KEY)


def strip_actions_lines(text: str) -> str:
    """``text`` sin las líneas del registro; si sacó alguna, sin blancos en los bordes."""
    lines = text.split("\n")
    kept = [line for line in lines if not is_actions_line(line)]
    if len(kept) == len(lines):
        return text
    return "\n".join(kept).strip()


class ActionsLineFilter:
    """Filtro incremental de la línea del registro, para el texto en streaming."""

    def __init__(self) -> None:
        self._at_line_start = True
        self._held = ""
        self._dropping = False

    def feed(self, delta: str) -> str:
        """Lo que se puede mostrar de ``delta`` (puede ser vacío: se retuvo o se descartó)."""
        out: list[str] = []
        for char in delta:
            if self._dropping:
                if char == "\n":
                    self._dropping = False
                    self._at_line_start = True
                continue
            if not self._at_line_start:
                out.append(char)
                self._at_line_start = char == "\n"
                continue
            self._held += char
            if char == "\n":
                out.append(self._held)
                self._held = ""
                continue
            normalized = _normalized(self._held)
            if normalized.startswith(_KEY):
                self._held = ""
                self._dropping = True
            elif not _KEY.startswith(normalized):
                out.append(self._held)
                self._held = ""
                self._at_line_start = False
        return "".join(out)

    def flush(self) -> str:
        """Al terminar el texto: lo retenido que resultó no ser el registro."""
        held, self._held = self._held, ""
        dropping = self._dropping
        # El tramo siguiente arranca en una línea nueva, sin nada descartándose.
        self._dropping = False
        self._at_line_start = True
        if dropping or is_actions_line(held):
            return ""
        return held
