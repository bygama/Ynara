"""Normalización del texto antes de buscar señales de crisis."""

from __future__ import annotations

import re
import unicodedata

# --- Normalización -------------------------------------------------------------------

# Corte de cláusula: la puntuación se vuelve un « . » para que los patrones puedan
# anclar «al final de la frase» («termino con todo.» sí, «termino con todo el TP» no).
_CLAUSE_BREAK = re.compile(r"[.,;:!?¡¿()\[\]{}\"«»“”\n\r…]+")
_NON_WORD = re.compile(r"[^\w .]+")
_SPACES = re.compile(r"\s+")
# Tres o más letras iguales seguidas: «matarmeee» -> «matarme». Dos se dejan (ll, rr).
_REPEATS = re.compile(r"([a-z])\1{2,}")
# «Mató», «lastimó» y «cortó» (pasado, otra persona) se marcan antes de sacar las
# tildes para no confundirlos con «me mato», «me lastimo» o «me corto».
_PAST_THIRD = re.compile(r"\b(mat|lastim|cort)ó\b", re.IGNORECASE)

# Grafías de chat y errores comunes, por palabra entera.
_WORD_FIXES = {
    "kiero": "quiero",
    "qiero": "quiero",
    "qero": "quiero",
    "quero": "quiero",
    "kieres": "quieres",
    "kiere": "quiere",
    "q": "que",
    "k": "que",
    "ke": "que",
    "m": "me",
    "xq": "porque",
    "pq": "porque",
    "ago": "hago",
    "acerme": "hacerme",
    "aserme": "hacerme",
    "kitarme": "quitarme",
    "qitarme": "quitarme",
    "matra": "matar",
    "mattar": "matar",
    "matr": "matar",
    "matrme": "matarme",
    "mtar": "matar",
    "mtarme": "matarme",
    "matarne": "matarme",
    "voi": "voy",
    "boy": "voy",
}
# Raíces mal escritas: «suisidio», «suizidarme».
_STEM_FIXES = ((re.compile(r"sui[sz]id|\bsucid"), "suicid"),)


def normalize_for_crisis(text: str) -> str:
    """Normaliza ``text`` para buscar señales: minúsculas, sin tildes, sin ruido.

    Las cláusulas quedan separadas por `` . `` y las palabras por un espacio. «Mató»
    queda como ``mato3`` (igual «lastimó» y «cortó») para no confundir el pasado de
    otra persona con «me mato».
    """
    marked = _PAST_THIRD.sub(lambda m: m.group(1) + "o3", text)
    decomposed = unicodedata.normalize("NFKD", marked)
    # Sin tildes ni diéresis, y la ñ como n: «mañana» y «manana» quedan iguales.
    lowered = "".join(c for c in decomposed if not unicodedata.combining(c)).lower()
    clauses = _CLAUSE_BREAK.sub(" . ", lowered)
    cleaned = _NON_WORD.sub(" ", clauses)
    cleaned = _REPEATS.sub(r"\1", cleaned)
    for pattern, replacement in _STEM_FIXES:
        cleaned = pattern.sub(replacement, cleaned)
    words = [_WORD_FIXES.get(word, word) for word in _SPACES.split(cleaned.strip())]
    return " ".join(word for word in words if word)
