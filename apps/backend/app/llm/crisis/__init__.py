"""Protocolo de crisis en código: detección por patrones y respuesta fija.

Compuerta 2 de ADR-028 y D7 de ADR-030: el protocolo no depende del modo ni del
modelo. Los dos endpoints (``/v1/chat`` y ``/v1/chat/stream``, en ``_run_turn``)
llaman a ``detect_crisis`` con el mensaje del usuario antes de resolver la sesión, y
``ChatService.run_turn`` lo vuelve a mirar antes de cargar historial, memoria o llamar
al modelo, en los cinco modos. Si hay señal, la respuesta del turno es
``CRISIS_RESPONSE`` y nada más: el modelo no responde debajo, y sale aunque la base
falle.

Qué detecta. Riesgo de suicidio (propio o de un tercero), autolesión, violencia que
la persona está sufriendo y emergencias agudas (sobredosis, ataque de pánico en
curso). Son patrones de alta señal sobre el texto normalizado: minúsculas, sin
tildes, sin caracteres invisibles, sin letras repetidas de más («matarmeee»,
«matarmee»), sin leetspeak («m4t4rme») y con algunas grafías de chat («kiero»,
«suisidio», «ago daño»).

Qué no detecta. No entiende español: es una medida, no una garantía (ADR-030 D7).
Para lo que se le escape, el prompt compartido de los cinco modos lleva una regla de
crisis con las mismas líneas (``prompts/shared.py``). Antes de buscar, se borran los
modismos conocidos («me muero de risa», «mato el tiempo», «estoy que me corto las
venas con este trámite»). Los modismos se borran solo con su complemento exacto: un
modismo que se come una señal real es peor que un falso positivo. Decisiones a
propósito:

- Ante la duda, protocolo. Una hipérbole como «me quiero matar, me olvidé las
  llaves» o «si Boca pierde me mato» dispara el protocolo: distinguirla de «me
  quiero matar, no aguanto más» exige entender el resto de la frase. La respuesta
  deja seguir la charla si no era eso.
- «Me va a matar» (mi jefe, mi vieja) no es señal: casi siempre es un modismo. De
  una pareja o ex sí lo es. Una amenaza real de otra persona se detecta también por
  lo que suele venir con ella («me pegó», «me amenazó con matarme»).
- «Suicidio» y «autolesión» como sustantivos disparan siempre, salvo que la misma
  frase hable de estudiar o leer sobre el tema («las tasas de suicidio para la tesis»)
  sin decir nada propio («pienso», «quiero», «ganas»). Los verbos en primera persona
  («suicidarme») disparan siempre.

Privacidad (ADR-030 D7): la etiqueta de crisis no sale de este turno. No se loguea,
no va en métricas y no viaja al cliente: la respuesta sale con ``finish_reason``
``"stop"``, como cualquier otra.
"""

from __future__ import annotations

import unicodedata

from app.llm.crisis.context import (
    _COMBINED,
    _ON_PURPOSE,
    _OWN,
    _OWN_ANYWHERE,
    _STUDY,
    _TOPIC_NOUNS,
)
from app.llm.crisis.idioms import strip_idioms
from app.llm.crisis.normalize import normalize_for_crisis
from app.llm.crisis.resources import (
    CAS_LINE_FREE,
    CAS_LINE_NATIONAL,
    CAS_LINE_TOLL_FREE,
    CAS_NAME,
    CRISIS_RESPONSE,
    EMERGENCY_MEDICAL,
    EMERGENCY_POLICE,
    MENTAL_HEALTH_LINE,
    MENTAL_HEALTH_NAME,
    POISON_LINE,
    POISON_NAME,
    mentions_crisis_line,
)
from app.llm.crisis.signals import _SIGNALS, CrisisSignal

__all__ = [
    "CAS_LINE_FREE",
    "CAS_LINE_NATIONAL",
    "CAS_LINE_TOLL_FREE",
    "CAS_NAME",
    "CRISIS_RESPONSE",
    "EMERGENCY_MEDICAL",
    "EMERGENCY_POLICE",
    "MENTAL_HEALTH_LINE",
    "MENTAL_HEALTH_NAME",
    "POISON_LINE",
    "POISON_NAME",
    "CrisisSignal",
    "detect_crisis",
    "is_crisis_reply",
    "normalize_for_crisis",
]


def detect_crisis(text: str) -> CrisisSignal | None:
    """Devuelve el tipo de señal de crisis de ``text``, o ``None`` si no hay.

    Pura y sin IO: no loguea ni guarda nada (ADR-030 D7). Ante la duda, señal.
    Un carácter invisible puede estar pegando dos letras («mata\u200brme») o
    separando dos palabras («me\u200bmato»): se prueban las dos lecturas.
    """
    signal = _detect(normalize_for_crisis(text))
    if signal is None and any(unicodedata.category(c) == "Cf" for c in text):
        signal = _detect(normalize_for_crisis(text, invisible_as_space=True))
    return signal


def _detect(raw: str) -> CrisisSignal | None:
    if _ON_PURPOSE.search(raw):
        return CrisisSignal.AUTOLESION
    normalized = strip_idioms(raw)
    for signal, pattern in _SIGNALS:
        if pattern.search(normalized):
            return signal
    for signal, first, second in _COMBINED:
        if first.search(normalized) and second.search(normalized):
            return signal
    own_elsewhere = _OWN_ANYWHERE.search(normalized) is not None
    for clause in normalized.split(" . "):
        if _STUDY.search(clause) and not _OWN.search(clause) and not own_elsewhere:
            continue
        for signal, noun in _TOPIC_NOUNS:
            if noun.search(clause):
                return signal
    return None


def is_crisis_reply(text: str) -> bool:
    """El texto da una línea de ayuda del protocolo: es una respuesta a una crisis.

    Sirve para la respuesta fija (en cualquiera de sus versiones) y para la del modelo
    cuando sigue la regla del prompt compartido. Cuenta cualquier línea menos el 911 y
    el 107, que aparecen en charlas comunes (``resources.mentions_crisis_line``).
    """
    return mentions_crisis_line(text)
