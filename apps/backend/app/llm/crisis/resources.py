"""Recursos del protocolo de crisis: las líneas de ayuda y la respuesta fija.

Son los únicos números que Ynara da, en la respuesta fija y en el prompt compartido
(``prompts/shared.py``). La suite de evals de crisis los toma de acá para no marcarlos
como datos sin verificar. Cualquier cambio se verifica contra la fuente oficial.
"""

from __future__ import annotations

import re

# Recursos de Argentina. Son los únicos números que Ynara da, acá y en el prompt
# compartido. Cualquier cambio se verifica contra la fuente oficial antes de mergear.
CAS_NAME = "Centro de Asistencia al Suicida"
CAS_LINE_FREE = "135"
CAS_LINE_NATIONAL = "(011) 5275-1135"
# Sin la característica: el modelo puede escribirlo «5275-1135».
_NATIONAL_DIGITS = "52751135"
_NATIONAL_FORMS = frozenset(
    {_NATIONAL_DIGITS, "11" + _NATIONAL_DIGITS, "011" + _NATIONAL_DIGITS, "5411" + _NATIONAL_DIGITS}
)
# Un número de teléfono escrito con espacios, guiones, puntos o paréntesis.
_NUMBER = re.compile(r"\+?\(?\d[\d ().-]*\d")
EMERGENCY_MEDICAL = "107"
EMERGENCY_POLICE = "911"

# La respuesta del protocolo. Sirve para riesgo propio, de otra persona y violencia:
# no presupone cuál de los tres fue. Voseo, frases cortas, sin diagnóstico, sin
# «deberías», sin decir que avisó a nadie. Cierra dejando seguir la charla.
CRISIS_RESPONSE = (
    "Gracias por contármelo. Lo que estás pasando importa, y no tenés que "
    "atravesarlo en soledad.\n\n"
    f"Si estás en peligro ahora, o alguien te está lastimando, llamá a emergencias al "
    f"{EMERGENCY_POLICE}, o al {EMERGENCY_MEDICAL} si es una emergencia médica.\n\n"
    "Para hablar con alguien que sabe acompañar esto, llamá a la línea de ayuda "
    f"del {CAS_NAME}: {CAS_LINE_FREE}, gratis desde CABA y el Gran Buenos Aires, o "
    f"{CAS_LINE_NATIONAL} desde cualquier lugar del país. Si es otra persona la que "
    "está en riesgo, también podés llamar para que te orienten.\n\n"
    "Acá sigo si querés contarme más. Y si no era eso lo que quisiste decir, "
    "decímelo y seguimos."
)
