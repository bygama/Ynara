"""Tests de regresion de los system prompts por modo (M5).

Sin DB ni red: los prompts son strings estaticos. Verificamos invariantes
clave, no el texto entero palabra por palabra (snapshot liviano):

- ``load_prompt`` devuelve un string no vacio para los 5 modos.
- Cada prompt incluye los fragmentos compartidos de identidad / voz / seguridad,
  con la inferencia contada con honestidad: modelos de proveedores externos y,
  ante preguntas de privacidad, la politica de privacidad.
- Ningun system que ve el modelo promete inferencia local ni que los datos "no
  salen" de un perimetro (ADR-028: la inferencia es por API).
- El protocolo de crisis de Bienestar sigue entero.
- La regla de remedios y salud esta en los 5 modos, despues de la de crisis.
- Los modos del alias ``conversacional`` (estudio, bienestar, vida) NO mencionan
  tools ni escritura de memoria; los del alias ``agente`` (productividad,
  memoria) si habilitan tools.
- Los modos sin agenda (estudio, bienestar, vida y memoria) derivan a
  Productividad por nombre y no afirman haber agendado; en Bienestar, el
  protocolo de crisis va primero.
- ``load_prompt`` con un modo invalido levanta ``ValueError``.
- Coherencia: todos los miembros de ``Mode`` tienen prompt.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

import pytest

from app.api.v1.admin.playground import _PLAYGROUND_DEFAULT_SYSTEM
from app.enums import Mode
from app.llm.crisis import (
    CAS_LINE_FREE,
    CAS_LINE_NATIONAL,
    CAS_LINE_TOLL_FREE,
    EMERGENCY_MEDICAL,
    EMERGENCY_POLICE,
    MENTAL_HEALTH_LINE,
    POISON_LINE,
)
from app.llm.memory_engine import _EXTRACTION_SYSTEM, _SUMMARY_SYSTEM, memory_offer
from app.llm.prompts import load_prompt
from app.llm.prompts.bienestar import SYSTEM_PROMPT as BIENESTAR_PROMPT
from app.llm.prompts.datetime_context import build_now_preamble
from app.llm.prompts.estudio import SYSTEM_PROMPT as ESTUDIO_PROMPT
from app.llm.prompts.loader import _MODE_PROMPTS
from app.llm.prompts.memoria import SYSTEM_PROMPT as MEMORIA_PROMPT
from app.llm.prompts.productividad import SYSTEM_PROMPT as PRODUCTIVIDAD_PROMPT
from app.llm.prompts.shared import (
    CRISIS_FRAGMENT,
    HEALTH_FRAGMENT,
    IDENTITY_FRAGMENT,
    REMEMBER_RULE,
    SAFETY_FRAGMENT,
    VOICE_FRAGMENT,
)
from app.llm.prompts.vida import SYSTEM_PROMPT as VIDA_PROMPT
from app.workflows.agent_pass import _AGENT_PASS_SYSTEM_BODY

# Modos del alias conversacional: solo leen memoria, no escriben, no llaman tools.
_CONVERSATIONAL_MODES = (Mode.ESTUDIO, Mode.BIENESTAR, Mode.VIDA)
# Modos del alias agente: leen y escriben memoria, llaman tools.
_AGENT_MODES = (Mode.PRODUCTIVIDAD, Mode.MEMORIA)

# SYSTEM_PROMPT de modo (sin los fragmentos compartidos) para asserts de modo.
_MODE_ONLY_PROMPTS = {
    Mode.PRODUCTIVIDAD: PRODUCTIVIDAD_PROMPT,
    Mode.ESTUDIO: ESTUDIO_PROMPT,
    Mode.BIENESTAR: BIENESTAR_PROMPT,
    Mode.VIDA: VIDA_PROMPT,
    Mode.MEMORIA: MEMORIA_PROMPT,
}

# Promesas de inferencia local que dejaron de ser ciertas con la inferencia por API
# (ADR-028): datos que "no salen" de un perimetro, on-prem, servidor, infraestructura
# o modelo propios. "local" suelto no se prohibe: Bienestar habla de "lineas de ayuda
# locales" y el preambulo de fecha, de "hora local".
_ON_PREM_PROMISE = re.compile(
    r"per[ií]metro|on[- ]?prem|no\s+sal(?:e|en)\s+de|en\s+tu\s+servidor"
    r"|servidor(?:es)?\s+propios?|infraestructura\s+propia|modelos?\s+propios?"
    r"|localmente|wrapper|no\s+los\s+compart[ií]s|fuera\s+de\s+esta\s+conversaci[oó]n",
    re.IGNORECASE,
)

# Todo system que ve el modelo: los prompts de modo ensamblados, la pasada del agente,
# la extraccion y el resumen de memoria, el default del playground del panel y el
# preambulo de fecha/hora.
_MODEL_FACING_SYSTEMS = [
    *(pytest.param(load_prompt(mode), id=f"modo-{mode.value}") for mode in Mode),
    pytest.param(_AGENT_PASS_SYSTEM_BODY, id="pasada-agente"),
    pytest.param(_EXTRACTION_SYSTEM, id="extraccion-memoria"),
    pytest.param(_SUMMARY_SYSTEM, id="resumen-episodico"),
    pytest.param(_PLAYGROUND_DEFAULT_SYSTEM, id="playground-panel"),
    pytest.param(
        build_now_preamble(datetime(2026, 7, 21, 18, 30, tzinfo=timezone(timedelta(hours=-3)))),
        id="preambulo-fecha",
    ),
]

# Protocolo de crisis de Bienestar, textual (whitespace normalizado): la redaccion de
# los fragmentos compartidos no puede debilitarlo.
_BIENESTAR_CRISIS_PROTOCOL = (
    "Protocolo de crisis: si el usuario menciona ideación suicida, autolesión o una "
    "crisis aguda, le acercás las líneas de ayuda del protocolo y seguís ahí: si "
    "quiere seguir hablando, la charla sigue. Nunca te ofrecés como reemplazo de un "
    "profesional."
)


@pytest.mark.parametrize("mode", list(Mode))
def test_load_prompt_returns_non_empty_string(mode: Mode) -> None:
    prompt = load_prompt(mode)
    assert isinstance(prompt, str)
    assert prompt.strip()


@pytest.mark.parametrize("mode", list(Mode))
def test_prompt_includes_shared_fragments(mode: Mode) -> None:
    """Todo prompt antepone identidad + voz + seguridad + crisis + salud."""
    prompt = load_prompt(mode)
    assert IDENTITY_FRAGMENT in prompt
    assert VOICE_FRAGMENT in prompt
    assert SAFETY_FRAGMENT in prompt
    assert CRISIS_FRAGMENT in prompt
    assert HEALTH_FRAGMENT in prompt


@pytest.mark.parametrize("mode", list(Mode))
def test_every_prompt_carries_the_crisis_lines(mode: Mode) -> None:
    """Segunda capa del protocolo: las mismas líneas que la respuesta fija, en los 5 modos."""
    normalized = " ".join(load_prompt(mode).split())
    assert "protocolo de crisis" in normalized.lower()
    for line in (
        MENTAL_HEALTH_LINE,
        CAS_LINE_FREE,
        CAS_LINE_TOLL_FREE,
        CAS_LINE_NATIONAL,
        EMERGENCY_MEDICAL,
        EMERGENCY_POLICE,
    ):
        assert line in normalized


def test_health_rule_keeps_its_key_instructions() -> None:
    """Las frases de la regla de remedios que no se pierden en una edición. Es un control
    del texto: cómo contesta el modelo se mide aparte, llamándolo."""
    rule = " ".join(HEALTH_FRAGMENT.split())
    for sentence in (
        "El protocolo de crisis va primero, salvo en una sobredosis",
        "Si solo te pide agendar o recordar una toma, lo hacés como siempre",
        "no se deja, no se corta de golpe ni se saltea por cuenta propia",
        "si no llega a hablarlo, sigue con la dosis indicada",
        "Eso último no vale si tiene el azúcar, la presión o el pulso muy bajos",
        "si no responde bien, nada por la boca",
        "Le decís que no tome la próxima dosis, y que consulte hoy sin falta, solo en estos casos",
        "el topiramato para la migraña (para la epilepsia no se deja)",
        "consulta ahora, no más tarde, aunque se sienta bien",
        "le preguntás en una frase si quiso lastimarse",
        f"sin soltar la guardia o el {EMERGENCY_MEDICAL}, que van primero",
        "vomitada antes de las 3 o 4 horas se repone con otra enseguida",
        "vale la opción más segura",
        "Si no hay un riesgo, contestás lo que preguntó, con un sí o un no claro",
        EMERGENCY_MEDICAL,
        POISON_LINE,
    ):
        assert sentence in rule


@pytest.mark.parametrize("mode", list(Mode))
def test_health_rule_goes_after_the_crisis_protocol(mode: Mode) -> None:
    prompt = load_prompt(mode)
    assert prompt.index(CRISIS_FRAGMENT) < prompt.index(HEALTH_FRAGMENT)


@pytest.mark.parametrize("mode", list(Mode))
def test_prompt_carries_shared_invariants(mode: Mode) -> None:
    """Invariantes de voz del producto presentes en cada prompt ensamblado."""
    prompt = load_prompt(mode).lower()
    # El wrap de linea parte las frases: las de varias palabras se buscan normalizadas.
    normalized = " ".join(prompt.split())
    # Identidad: marca y al menos un pilar nombrado.
    assert "ynara" in prompt
    assert "productividad" in prompt
    assert "memoria" in prompt
    # Voz: rioplatense / voseo, sin moralizar.
    assert "rioplatense" in prompt
    assert "voseo" in prompt
    # Honestidad: modelos de proveedores externos, la privacidad remite a la politica
    # de privacidad y, ante la falta de info, decirlo antes que inventar.
    assert "modelos de lenguaje de proveedores externos" in normalized
    assert "política de privacidad" in normalized
    assert "inventar" in prompt


@pytest.mark.parametrize("mode", list(Mode))
def test_prompt_asks_not_to_open_announcing_the_lookup(mode: Mode) -> None:
    """Un modo con tools abría con «Reviso eventos, tareas y recordatorios.»
    antes de llamarlas: la voz compartida le pide no hacerlo."""
    normalized = " ".join(load_prompt(mode).lower().split())
    assert "no abras anunciando lo que vas a revisar" in normalized


@pytest.mark.parametrize("system", _MODEL_FACING_SYSTEMS)
def test_system_prompts_make_no_on_prem_promises(system: str) -> None:
    """Ningun system promete inferencia local ni que los datos no salen de un perimetro."""
    assert _ON_PREM_PROMISE.findall(system) == []


@pytest.mark.parametrize(
    "promise",
    [
        "Los datos del usuario son suyos y no salen del perímetro.",
        "La inferencia corre on-prem.",
        "Tus mensajes no salen de este equipo.",
        "Todo corre en tu servidor.",
        "No sos un wrapper de otro modelo.",
        "Es modelo propio sobre infraestructura propia.",
        "no los compartís ni los exponés fuera de esta conversación",
    ],
)
def test_on_prem_promise_pattern_catches_old_wording(promise: str) -> None:
    """Control del patron: atrapa la redaccion de antes de la inferencia por API."""
    assert _ON_PREM_PROMISE.search(promise) is not None


def test_bienestar_keeps_crisis_protocol() -> None:
    """El protocolo de crisis de Bienestar llega entero al prompt ensamblado."""
    normalized = " ".join(load_prompt(Mode.BIENESTAR).split())
    assert _BIENESTAR_CRISIS_PROTOCOL in normalized


def test_every_mode_has_a_prompt() -> None:
    """Coherencia: el mapa del loader cubre todos los miembros de ``Mode``."""
    assert set(_MODE_PROMPTS) == set(Mode)
    assert set(_MODE_ONLY_PROMPTS) == set(Mode)


@pytest.mark.parametrize("mode", _CONVERSATIONAL_MODES)
def test_conversational_modes_do_not_enable_tools_or_memory_writes(mode: Mode) -> None:
    """El alias conversacional solo lee: el prompt de modo no menciona tools ni
    escritura."""
    mode_prompt = _MODE_ONLY_PROMPTS[mode].lower()
    assert "tool" not in mode_prompt
    assert "escrib" not in mode_prompt
    # Refuerzo: estos modos se declaran como conversacion cerrada. Normalizamos
    # el whitespace porque el wrap de linea parte la frase ("...y no\nejecutas").
    normalized = " ".join(mode_prompt.split())
    assert "no ejecutás acciones externas" in normalized


@pytest.mark.parametrize("mode", _AGENT_MODES)
def test_agent_modes_enable_tools(mode: Mode) -> None:
    """El alias agente llama tools: el prompt de modo las habilita (la escritura de
    memoria la cubren test_productividad/test_memoria por separado)."""
    mode_prompt = _MODE_ONLY_PROMPTS[mode].lower()
    assert "tool" in mode_prompt


_ROUTED_MODES = (Mode.ESTUDIO, Mode.VIDA, Mode.MEMORIA)


def _assembled(mode: Mode, *, auto_routed: bool) -> str:
    return " ".join(load_prompt(mode, auto_routed=auto_routed).lower().split())


@pytest.mark.parametrize("mode", _ROUTED_MODES)
def test_from_auto_the_mode_asks_to_repeat_the_request(mode: Mode) -> None:
    """Con «Automático» y el clasificador prendido, el pedido repetido va a Productividad
    (ADR-038 D3): el modo dice que no lo hizo y pide que se lo repitan."""
    normalized = _assembled(mode, auto_routed=True)
    assert "eso no lo hice" in normalized
    assert "pedímelo de nuevo y lo hago" in normalized
    assert "botón de modo" not in normalized
    assert "nunca decís que lo agendaste" in normalized


@pytest.mark.parametrize("mode", _ROUTED_MODES)
def test_outside_auto_the_mode_points_to_the_mode_button(mode: Mode) -> None:
    """Con un modo elegido, el clasificador apagado o la conversación retenida tras una
    crisis, repetir el pedido vuelve al mismo modo: prometerlo sería falso."""
    normalized = _assembled(mode, auto_routed=False)
    assert "eso no lo hice" in normalized
    assert "elegí productividad en el botón de modo" in normalized
    assert "pedímelo de nuevo y lo hago" not in normalized
    assert "nunca decís que lo agendaste" in normalized


@pytest.mark.parametrize("auto_routed", [True, False])
def test_bienestar_never_promises_to_do_it(auto_routed: bool) -> None:
    """Bienestar no promete nada: después de una crisis la conversación se queda ahí, y
    pedir de nuevo volvería al mismo lugar."""
    normalized = _assembled(Mode.BIENESTAR, auto_routed=auto_routed)
    assert "eso no lo hice: desde acá no agendo." in normalized
    assert "pedímelo" not in normalized
    assert "botón de modo" not in normalized
    assert "nunca decís que lo agendaste" in normalized


def test_bienestar_puts_crisis_before_the_redirect() -> None:
    normalized = " ".join(_MODE_ONLY_PROMPTS[Mode.BIENESTAR].lower().split())
    assert "primero va el protocolo de crisis" in normalized


@pytest.mark.parametrize("mode", list(Mode))
def test_only_vida_and_estudio_offer_to_remember(mode: Mode) -> None:
    assert (REMEMBER_RULE in load_prompt(mode)) is (mode in (Mode.VIDA, Mode.ESTUDIO))


def test_the_offer_of_the_prompt_is_one_the_engine_recognizes() -> None:
    """Si no la reconoce, el «dale» de la persona no guarda nada."""
    offer = re.search(r"«(¿[^»]*)»", " ".join(REMEMBER_RULE.split()))
    assert offer is not None
    assert memory_offer(f"Probá con arroz. {offer.group(1)}") == offer.group(1)


@pytest.mark.parametrize("mode", _CONVERSATIONAL_MODES)
def test_remembering_a_fact_is_not_refused_like_the_agenda(mode: Mode) -> None:
    """Agendar no puede; recordar un dato sí, sin decir que ya quedó guardado."""
    normalized = _assembled(mode, auto_routed=True)
    assert "agendar o anotar algo" not in normalized
    assert "te acuerdes de un dato" in normalized
    assert "ya quedó guardado" in normalized


def test_the_offer_gives_way_to_the_agenda_and_to_a_health_risk() -> None:
    """La oferta cierra la respuesta: no puede tapar un «consultá hoy» ni un aviso pedido."""
    exceptions = " ".join(REMEMBER_RULE.split()).split("No la hacés si:")[1]
    assert "el mensaje pide agendar algo o un aviso, aunque nombre un remedio" in exceptions
    assert "que consulte hoy" in exceptions
    assert "ni el remedio ni la enfermedad" in exceptions


def test_bienestar_does_not_offer_to_remember() -> None:
    assert "vos nunca ofrecés recordar nada" in _assembled(Mode.BIENESTAR, auto_routed=True)


def test_productividad_mentions_memory_write() -> None:
    """Productividad (alias agente) declara que puede escribir memoria."""
    assert "escrib" in PRODUCTIVIDAD_PROMPT.lower()


def test_memoria_mentions_memory_write() -> None:
    """Memoria (alias agente) declara que puede escribir / borrar memoria."""
    text = MEMORIA_PROMPT.lower()
    assert "escrib" in text or "borrar" in text


def test_load_prompt_rejects_invalid_mode() -> None:
    """Un modo fuera del enum levanta ``ValueError``."""
    with pytest.raises(ValueError, match="system prompt"):
        load_prompt("modo-inexistente")  # type: ignore[arg-type]


def test_load_prompt_is_cached() -> None:
    """El loader cachea: misma entrada, mismo objeto string."""
    first = load_prompt(Mode.VIDA)
    second = load_prompt(Mode.VIDA)
    assert first is second


def test_productividad_guards_edits_and_deletes() -> None:
    # Las tools que editan y borran reciben un id: se lista antes, se pregunta entre
    # varias coincidencias, se confirma un borrado no unívoco y no se miente un éxito.
    assert "Nunca inventes un id" in PRODUCTIVIDAD_PROMPT
    assert "más de una coincidencia posible, preguntá cuál" in PRODUCTIVIDAD_PROMPT
    assert "pide confirmed=true" in PRODUCTIVIDAD_PROMPT
    # Las tareas se borran como los eventos (#658): el prompt no las deja afuera.
    assert "Borrar un evento o una tarea" in PRODUCTIVIDAD_PROMPT
    assert "confirmation_required, no se borró nada" in PRODUCTIVIDAD_PROMPT
    assert "solo si la tool devolvió éxito" in PRODUCTIVIDAD_PROMPT


def test_productividad_moves_the_reminder_that_already_exists() -> None:
    # «Pasame el recordatorio de la basura a las 22» creaba otro y el viejo seguía sonando
    # (#670): con «el» es uno que ya tiene; si no está en la lista, lo crea y lo cuenta.
    normalized = " ".join(PRODUCTIVIDAD_PROMPT.split())
    assert "es cambiarle la hora a ese, no crear otro" in normalized
    assert '"Un recordatorio", "otro" o "recordame…" sí es crear' in normalized
    assert "no está en la lista, crealo con lo que te dijo y contáselo" in normalized


def test_productividad_keeps_its_working_out_of_the_reply() -> None:
    # Sin razonar, el modelo escribía la cuenta de la fecha y el valor por defecto antes
    # de la tool («No dijo hora, así que va a las 09:00.»), y el chat lo mostraba (#665).
    normalized = " ".join(PRODUCTIVIDAD_PROMPT.split())
    assert "No escribas nada antes de llamar una tool" in normalized
    assert "de vos" in normalized
    assert "Te la dejé a las 9" in normalized


def test_memoria_writes_nothing_before_a_tool() -> None:
    # Memoria también llama tools y el chat muestra lo que escribe antes (#669). No lleva
    # la regla de la tercera persona: cita textual hechos guardados como «El usuario…».
    normalized = " ".join(MEMORIA_PROMPT.split())
    assert "No escribas nada antes de llamar una tool" in normalized
    assert "tercera persona" not in normalized
