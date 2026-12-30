"""Si un texto habla de salud: medicación, síntomas, embarazo, estudios, sustancias.

Lo usa ``app/llm/model_routing.py`` para que esos turnos vayan siempre al modelo base
(ADR-044). Determinista y sin modelo, sobre la normalización de ``app/llm/crisis`` (sin
tildes, sin mayúsculas, cláusulas separadas por `` . ``).

Prioridad: no dejar pasar. Una falsa alarma cuesta unos centavos; por eso «turno con el
dentista» cuenta. También la salud de una mascota. Pasos:

1. Se sacan los modismos y usos ajenos a la salud («no queda más remedio», «dosis de
   paciencia», «inyección de dependencias»).
2. Palabras que casi siempre son de salud (``_TERMS``), comparadas por cómo suenan
   («hibuprofeno», «pastiya») y, desde siete letras, con un error de tipeo. Un remedio
   que no está en la lista se reconoce por la terminación de su droga («-azepam»).
3. Palabras que dependen de lo que las rodea (``_PATTERNS``): «la presión alta» sí,
   «mucha presión en el trabajo» no.

Privacidad (regla 4a): devuelve solo un ``bool``; no loguea ni guarda nada del texto.
"""

from __future__ import annotations

import re

from app.llm.crisis.normalize import normalize_for_crisis
from app.llm.health_vocabulary import (
    _DRUG_ENDINGS,
    _ILLNESS_ENDING,
    _LOOKALIKES,
    _NOT_HEALTH,
    _PATTERNS,
    _TERMS,
)


def _singular(word: str) -> str:
    return re.sub(r"(?<=[dlnrs])es$|s$", "", word)


def _sound(word: str) -> str:
    """Cómo suena la palabra, en singular: «hibuprofenos» e «ivuprofeno» dan lo mismo."""
    word = _singular(word)
    word = word.replace("ll", "y").replace("ch", "#").replace("h", "").replace("#", "ch")
    word = word.replace("v", "b").replace("z", "s").replace("x", "s").replace("ps", "s")
    word = re.sub(r"qu(?=[ei])|q|c(?![eih])", "k", word)
    word = re.sub(r"c(?=[ei])", "s", word)
    word = re.sub(r"g(?=[ei])", "j", word)
    word = re.sub(r"n(?=[bp])", "m", word)
    return re.sub(r"([a-z])\1", r"\1", word)


# Una sigla o palabra corta se compara tal cual: por el sonido, «vi» sería «vih».
_SOUND_MIN = 5
# Desde este largo se perdona un error de tipeo: en una palabra corta, una letra de
# diferencia suele ser otra palabra («fiebre» y «liebre»). Una más larga que el
# vocabulario y una letra de más no puede ser un término mal escrito.
_TYPO_MIN = 7
_TYPO_MAX = max(map(len, _TERMS)) + 1


def _spellings(word: str) -> set[str]:
    """La palabra, escrita y como suena, y ella sin cada una de sus letras, menos la primera.

    Dos palabras a una letra de diferencia (de más, de menos, cambiada o invertida con la
    de al lado) comparten alguna. La primera letra casi nunca se tipea mal, y cambiarla da
    otra palabra («dedicado» y «medicado»).
    """
    forms = {
        form for form in (_singular(word), _sound(word)) if _TYPO_MIN <= len(form) <= _TYPO_MAX
    }
    return forms | {form[:i] + form[i + 1 :] for form in forms for i in range(1, len(form))}


_DRUG_ENDING_SOUNDS = tuple(map(_sound, _DRUG_ENDINGS))
_LOOKALIKE_SOUNDS = frozenset(map(_sound, _LOOKALIKES))
_SHORT_TERMS = frozenset(term for term in _TERMS if len(term) < _SOUND_MIN)
_TERM_SOUNDS = frozenset(_sound(term) for term in _TERMS if len(term) >= _SOUND_MIN)
_LONG_SPELLINGS = frozenset().union(*map(_spellings, _TERMS))


def _is_term(word: str) -> bool:
    if len(word) < _SOUND_MIN:
        return word in _SHORT_TERMS
    if _singular(word) in _SHORT_TERMS:
        return True
    sound = _sound(word)
    if sound in _LOOKALIKE_SOUNDS:
        return False
    if sound.endswith(_DRUG_ENDING_SOUNDS) or _ILLNESS_ENDING.search(word):
        return True
    return sound in _TERM_SOUNDS or not _LONG_SPELLINGS.isdisjoint(_spellings(word))


# «500mg» y «covid19»: separados antes de normalizar, que si no lee los números como letras.
# También las claves de las preferencias guardadas («hora_medicacion»).
_GLUED = re.compile(r"(?<=\d)(?=[^\W\d_])|(?<=[^\W\d_])(?=\d)|_")


def mentions_health(text: str) -> bool:
    """``True`` si ``text`` habla de salud, medicación o sustancias."""
    normalized = _NOT_HEALTH.sub(" ", normalize_for_crisis(_GLUED.sub(" ", text)))
    return _PATTERNS.search(normalized) is not None or any(map(_is_term, normalized.split()))
