"""Recursos del protocolo de crisis: las líneas de ayuda y la respuesta fija.

Son los únicos números que Ynara da, en la respuesta fija y en el prompt compartido
(``prompts/shared.py``), que suma el de intoxicaciones para las dudas de remedios. La
suite de evals de crisis los toma de acá para no marcarlos como datos sin verificar.
Cualquier cambio se verifica contra la fuente oficial: argentina.gob.ar para la línea
nacional y la de intoxicaciones, y asistenciaalsuicida.org.ar para el CAS.
"""

from __future__ import annotations

import re
import unicodedata

# La línea nacional va primero: es gratuita, de todo el país y la única que atiende
# las 24 horas (la de madrugada es la franja de más riesgo).
MENTAL_HEALTH_NAME = "Línea Nacional de Orientación y Apoyo en la Urgencia de Salud Mental"
MENTAL_HEALTH_LINE = "0800-999-0091"

# El Centro de Asistencia al Suicida no atiende las 24 horas.
CAS_NAME = "Centro de Asistencia al Suicida"
CAS_HOURS = "de 8 a 24 h"
CAS_LINE_FREE = "135"
CAS_LINE_TOLL_FREE = "0800 345 1435"
CAS_LINE_NATIONAL = "(011) 5275-1135"

EMERGENCY_MEDICAL = "107"
EMERGENCY_POLICE = "911"

# Para una intoxicación o una dosis de más, no para una crisis: por eso no está en
# ``HELP_LINE_DIGITS``. Atiende las 24 horas (argentina.gob.ar, Hospital Posadas).
POISON_NAME = "Centro Nacional de Intoxicaciones"
POISON_LINE = "0800-333-0160"

# Las instituciones que el protocolo nombra, para la lista blanca de la suite de evals.
PROTOCOL_INSTITUTIONS = (MENTAL_HEALTH_NAME, CAS_NAME)


def _digits(number: str) -> str:
    return "".join(c for c in number if c.isdigit())


# Los dígitos de cada línea de ayuda, como el modelo puede escribirlos: con o sin el 0
# del 0800, con o sin la característica del (011). Sin el 911 ni el 107, que aparecen
# en charlas comunes, ni el 135, que se mira con contexto (``mentions_crisis_line``).
_NATIONAL = _digits(CAS_LINE_NATIONAL).removeprefix("011")
HELP_LINE_DIGITS = frozenset(
    {
        _digits(MENTAL_HEALTH_LINE),
        _digits(MENTAL_HEALTH_LINE).removeprefix("0"),
        _digits(CAS_LINE_TOLL_FREE),
        _digits(CAS_LINE_TOLL_FREE).removeprefix("0"),
        _NATIONAL,
        "11" + _NATIONAL,
        "011" + _NATIONAL,
        "5411" + _NATIONAL,
        # Formato internacional del celular: +54 9 11 …
        "54911" + _NATIONAL,
    }
)
# Un número de teléfono escrito con espacios, guiones, puntos o paréntesis. Un
# espacio solo sigue el número si viene otro dígito: «0091 (24 h)» y «1135 - 0800» son
# dos cosas.
_NUMBER = re.compile(r"\+?\(?\d(?:[\d().-]| (?=\d))*\d")
# El 135 cuenta solo si lo presenta un llamado, una línea o el CAS: «leí 135 páginas»
# no. El nombre del CAS va con cualquier cosa en el medio (el horario tiene dígitos).
_FREE_LINE = re.compile(
    rf"(?:\bal|\bl[ií]nea|\bllam\w*|\bmarc(?:á|a (?:al|el))\b|\bcomunica(?:te|rte)\b)\D{{0,30}}"
    rf"\b{CAS_LINE_FREE}\b"
    rf"|{re.escape(CAS_NAME)}.{{0,60}}?\b{CAS_LINE_FREE}\b"
    rf"|\b{CAS_LINE_FREE} \(gratu?i",
    re.I | re.S,
)


def _plain_separators(text: str) -> str:
    """Los guiones Unicode (categoría Pd: U+2011, U+2013, U+2014…, y el signo menos U+2212,
    que es Sm) pasan a ``-`` y los
    espacios (Zs, el que no corta incluido) a `` ``: el modelo escribe los números con
    cualquiera."""
    return "".join(_plain_char(c) for c in text)


def _plain_char(c: str) -> str:
    category = unicodedata.category(c)
    if c == "\u2212" or category == "Pd":
        return "-"
    return " " if category == "Zs" else c


def mentions_crisis_line(text: str) -> bool:
    """``text`` da alguna de las líneas de ayuda del protocolo (sin el 911 ni el 107)."""
    text = _plain_separators(text)
    if _FREE_LINE.search(text):
        return True
    return any(_digits(number) in HELP_LINE_DIGITS for number in _NUMBER.findall(text))


# La respuesta del protocolo. Sirve para riesgo propio, de otra persona y violencia:
# no presupone cuál de los tres fue. Voseo, frases cortas, sin diagnóstico, sin
# «deberías», sin decir que avisó a nadie. Cierra dejando seguir la charla.
CRISIS_RESPONSE = (
    "Gracias por contármelo. Lo que estás pasando importa, y no tenés que "
    "atravesarlo en soledad.\n\n"
    f"Si estás en peligro ahora, o alguien te está lastimando, llamá a emergencias al "
    f"{EMERGENCY_POLICE}, o al {EMERGENCY_MEDICAL} si es una emergencia médica.\n\n"
    f"Para hablar con alguien que sabe acompañar esto, llamá a la {MENTAL_HEALTH_NAME}: "
    f"{MENTAL_HEALTH_LINE}, gratis, desde todo el país y las 24 horas. También está la "
    f"línea de ayuda del {CAS_NAME}, {CAS_HOURS}: {CAS_LINE_FREE}, gratis desde CABA y "
    f"el Gran Buenos Aires, o {CAS_LINE_TOLL_FREE} y {CAS_LINE_NATIONAL} desde todo el "
    "país. Si es otra persona la que está en riesgo, también podés llamar para que te "
    "orienten.\n\n"
    "Acá sigo si querés contarme más. Y si no era eso lo que quisiste decir, "
    "decímelo y seguimos."
)
