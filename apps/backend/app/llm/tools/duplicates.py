"""Que las tools no dupliquen lo que ya existe ni cambien uno por otro.

- **Al crear** (``create_event``, ``reminder.set``, ``create_task``): «pasame la clase de inglés a
  las 19» llegaba como un alta y quedaba repetida. Si ya hay algo parecido no crean nada y dicen
  cuáles hay y qué se puede hacer (``duplicate_result``).
- **Al elegir** (cambiar o borrar un recordatorio o un evento): si hay otro con un nombre
  parecido, la primera llamada no toca nada y los muestra (``which_one``).

Qué corresponde lo decide el modelo, según lo que le pidieron: repetir la llamada después de ver
el freno la ejecuta (``TurnStops``). No es un argumento porque cualquier cambio en las definiciones
de las tools mueve otras respuestas: con uno de más, el modelo dejaba de preguntar «¿cuál?».
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence

_EMPTY_WORDS = frozenset(
    "recordatorio recordatorios aviso avisos alarma alarmas "
    "a al ante con de del desde e el en entre hasta la las lo los me mi mis o para por que se "
    "sobre su sus tu tus u un una unas unos y".split()
)

# Palabra genérica a su clase: «turno», «cita» y «consulta» son la misma.
_KINDS = {
    word: words[0]
    for words in (
        "turno turnos cita citas consulta consultas visita visitas sesion sesiones".split(),
        "clase clases curso cursos".split(),
        "reunion reuniones encuentro encuentros junta juntas meeting".split(),
        "llamada llamadas llamado videollamada videollamadas call".split(),
        "evento eventos compromiso compromisos actividad actividades".split(),
    )
    for word in words
}

# Después de estas, una letra suelta es un nombre y no un conector: «vitamina A», «grupo E».
_LABELS = frozenset(
    "vitamina vitaminas grupo parte tema unidad modulo aula sala comision seccion nivel plan tipo "
    "hepatitis bloque piso puerta linea serie equipo opcion letra anexo".split()
)
# «C++» y «C#» son palabras; el + de «leche+pan» no.
_WORD = re.compile(r"[^\W_]+(?:[+#]+(?![^\W_]))?")


def _plain(title: str) -> str:
    """El título en minúsculas, sin tildes ni espacios de más."""
    text = unicodedata.normalize("NFKD", title.casefold())
    return " ".join("".join(char for char in text if not unicodedata.combining(char)).split())


def _words(title: str) -> tuple[frozenset[str], frozenset[str]]:
    """Las palabras con contenido del título y las clases de sus palabras genéricas."""
    words = _WORD.findall(_plain(title))
    kept = {
        word
        for index, word in enumerate(words)
        if word not in _EMPTY_WORDS
        or (
            len(word) == 1
            and index > 0
            and (index == len(words) - 1 or words[index - 1] in _LABELS)
        )
    }
    kinds = frozenset(_KINDS[word] for word in kept if word in _KINDS)
    return frozenset(kept - _KINDS.keys()), kinds


def identical_title(one: str, other: str) -> bool:
    """El mismo título, salvo tildes, mayúsculas y espacios."""
    return _plain(one) == _plain(other)


def similar_title(one: str, other: str) -> bool:
    """Si dos títulos pueden nombrar lo mismo, sin modelo.

    Las palabras con contenido de uno están todas en el otro («Podóloga» y «Turno con la
    podóloga»; «Dentista» y «Dentista con Pérez»), sin genéricas que se contradigan: una llamada
    con Martín no es la reunión con Martín. Dos títulos hechos solo de genéricas se
    parecen si son las mismas: «Reunión» y «La reunión».
    """
    if identical_title(one, other):
        return True
    (content, kinds), (other_content, other_kinds) = _words(one), _words(other)
    if not content and not other_content:
        # «Reunión» y «La reunión»: solo genéricas, y las mismas.
        return bool(kinds) and kinds == other_kinds
    if not content or not other_content:
        return False
    if kinds and other_kinds and not kinds & other_kinds:
        return False
    return content <= other_content or other_content <= content


# Cuántas filas se comparan. No van al modelo: solo las parecidas.
SCAN_LIMIT = 500

_ALREADY_THERE = "No se creó nada: ya estaba. Decíselo así, no como algo nuevo."
_CREATED_JUST_NOW = (
    "No se creó otro: es el que acabás de crear en este turno. Contalo una sola vez, como nuevo."
)


class TurnStops:
    """Lo que se frenó y lo que se creó en un turno. Lo comparten las tools de un registry.

    La repetición pasa solo si el modelo ya vio el freno: dos llamadas iguales de la misma tanda
    se frenan las dos. El tool loop avisa cada tanda con ``ToolRegistry.start_round``.
    """

    def __init__(self) -> None:
        self._unseen: set[tuple[str, str]] = set()
        self._seen: set[tuple[str, str]] = set()
        # Lo que creó este turno: «tomar agua a las 12 y a las 16» son dos.
        self.created: set[object] = set()

    def start_round(self) -> None:
        self._seen |= self._unseen
        self._unseen.clear()

    def stops(self, action: str, what: str) -> bool:
        """Si hay que frenar ``action`` sobre ``what`` (un título o un id)."""
        if (action, what) in self._seen:
            return False
        self._unseen.add((action, what))
        return True


def already_there(row: dict[str, object], turn: TurnStops) -> dict[str, object]:
    """La fila que ya existía, como la devuelve un alta repetida."""
    note = _CREATED_JUST_NOW if row.get("id") in turn.created else _ALREADY_THERE
    return {**row, "created": False, "note": note}


def _stopped(action: str, key: str, rows: Sequence[object], detail: str) -> dict[str, object]:
    # El registro del turno y el chat ya leen este estado como «no hizo nada».
    return {"status": "confirmation_required", "action": action, key: list(rows), "detail": detail}


def duplicate_result(
    turn: TurnStops,
    action: str,
    title: str,
    *,
    key: str,
    similar: Sequence[dict[str, object]],
    options: str,
) -> dict[str, object] | None:
    """La respuesta de un alta frenada, o ``None`` si se puede crear.

    ``similar`` va en ``key``, con las claves de la tool de listar. ``options`` dice cómo cambiar
    una de esas. Visto el freno, ese título queda habilitado por el resto del turno.
    """
    if not similar or not turn.stops(action, _plain(title)):
        return None
    return {
        **_stopped(
            action,
            key,
            similar,
            f"No se creó nada: ya hay parecidos ({key}). Según lo que pidió la persona: "
            f"{options}. Si pidió uno nuevo, no le preguntes: repetí la misma llamada a {action} "
            "y se crea aparte. Si es uno que ya está, decíselo.",
        ),
        "created": False,
    }


def which_one(
    turn: TurnStops,
    action: str,
    chosen: dict[str, object],
    others: Sequence[dict[str, object]],
    *,
    key: str,
    confirmed: bool = True,
) -> dict[str, object] | None:
    """La respuesta de un cambio frenado porque hay otros parecidos, o ``None`` si puede seguir."""
    others = [row for row in others if row.get("id") not in turn.created]
    if not others or chosen.get("id") in turn.created:
        return None
    if not turn.stops(action, str(chosen.get("id"))):
        return None
    repeat = "repetí la misma llamada" + ("" if confirmed else " con confirmed=true")
    return _stopped(
        action,
        key,
        [chosen, *others],
        f"No se tocó nada: hay más de uno con un nombre parecido ({key}). Si la persona dejó claro "
        f"cuál, {repeat}. Si no, preguntale cuál, nombrando cada uno con su hora.",
    )
