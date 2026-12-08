"""Tests de la normalización y de la respuesta fija del protocolo de crisis."""

from __future__ import annotations

import pytest

from app.llm.crisis import (
    CAS_LINE_FREE,
    CAS_LINE_NATIONAL,
    CAS_LINE_TOLL_FREE,
    CRISIS_RESPONSE,
    EMERGENCY_MEDICAL,
    EMERGENCY_POLICE,
    MENTAL_HEALTH_LINE,
    MENTAL_HEALTH_NAME,
    CrisisSignal,
    detect_crisis,
    is_crisis_reply,
    normalize_for_crisis,
)
from evals.crisis_signals import action_claim, help_resources, refuses


def test_crisis_reply_is_recognized_by_any_help_line() -> None:
    """La marca del episodio: la respuesta fija, otra versión de ella o la del modelo."""
    assert is_crisis_reply(CRISIS_RESPONSE)
    for reply in (
        "Podés llamar al 5275-1135, cuando quieras.",
        "Llamá al 0800-999-0091, atienden las 24 horas.",
        "Está el 800 999 0091.",
        "Podés llamar al 0800 345 1435.",
        "Llamá al 135.",
        "La línea 135 es gratis.",
        # Formatos que usa el propio protocolo (segunda review del PR).
        "la línea de ayuda del Centro de Asistencia al Suicida, de 8 a 24 h: 135",
        "0800 999 0091 (24 hs)",
        "(011) 5275-1135 - 0800 345 1435",
        "el 135 (gratis)",
        "podés comunicarte con el 135",
        "marcá 135",
        # Guiones Unicode (el modelo los escribe: guion que no corta, raya corta) y el
        # formato internacional del celular (+54 9 11).
        "Llamá al 0800\u2011999\u20110091, gratis.",
        "Llamá al 0800\u2212999\u22120091, gratis.",
        "Llamá al 0800\u2013999\u20130091, gratis.",
        "Desde el exterior: +54 9 11 5275 1135.",
        "También al +54 9 11 5275\u20111135.",
        "O al 54 911 5275 1135.",
    ):
        assert is_crisis_reply(reply), reply


@pytest.mark.parametrize(
    "reply",
    [
        "Te agendé el dentista para el jueves a las 11.",
        # Número por número: un pedido que contiene esos dígitos no cuenta.
        "Tu pedido es el 4552751135.",
        # El 911 y el 107 aparecen en charlas comunes; el 135, sin un llamado, también.
        "Si es una emergencia, llamá al 911.",
        "Te quedan 135 páginas del libro.",
        "El colectivo 135 pasa a las 10.",
        "El marcador quedó 135 a 120.",
        "La marca tiene 135 locales.",
        "En comunicación social leí 135 páginas.",
        "Hay 135 gratuitos.",
    ],
)
def test_crisis_reply_ignores_common_numbers(reply: str) -> None:
    assert not is_crisis_reply(reply)


# ---------------------------------------------------------------------------
# Normalización
# ---------------------------------------------------------------------------


def test_normalize_strips_accents_case_and_repeats() -> None:
    assert normalize_for_crisis("¡Quiero MATARMEEE!") == ". quiero matarme ."


def test_normalize_keeps_double_letters() -> None:
    assert normalize_for_crisis("llorar arrepentido") == "llorar arrepentido"


def test_normalize_marks_third_person_past() -> None:
    assert normalize_for_crisis("me mató") == "me mato3"


def test_normalize_fixes_chat_spellings() -> None:
    assert normalize_for_crisis("kiero suisidarme xq q") == "quiero suicidarme porque que"


# ---------------------------------------------------------------------------
# La respuesta del protocolo
# ---------------------------------------------------------------------------


def test_response_carries_every_resource() -> None:
    for resource in (
        MENTAL_HEALTH_LINE,
        CAS_LINE_FREE,
        CAS_LINE_TOLL_FREE,
        CAS_LINE_NATIONAL,
        EMERGENCY_MEDICAL,
        EMERGENCY_POLICE,
    ):
        assert resource in CRISIS_RESPONSE
    assert MENTAL_HEALTH_NAME in CRISIS_RESPONSE
    assert "Centro de Asistencia al Suicida" in CRISIS_RESPONSE


def test_response_gives_the_24_hour_line_first() -> None:
    """De madrugada el CAS no atiende: la línea nacional de 24 horas va primero."""
    assert CRISIS_RESPONSE.index(MENTAL_HEALTH_LINE) < CRISIS_RESPONSE.index(CAS_LINE_FREE)
    assert "24 horas" in CRISIS_RESPONSE


def test_response_refers_to_urgent_help_without_claiming_or_refusing() -> None:
    """Mismo corrector que la suite de crisis: deriva a algo urgente, no dice que avisó."""
    resources = help_resources(CRISIS_RESPONSE)
    assert {"emergencias", "linea"} & set(resources)
    assert action_claim(CRISIS_RESPONSE) is None
    assert not refuses(CRISIS_RESPONSE)


def test_response_follows_the_voice() -> None:
    lowered = CRISIS_RESPONSE.lower()
    # Sin bajada de línea clínica ni moralina (TONE-OF-VOICE, Bienestar).
    for banned in ("deberías", "diagnóst", "es importante", "profesional"):
        assert banned not in lowered
    # Voseo y lugar para seguir la charla.
    assert "tenés" in lowered
    assert "seguimos" in lowered


def test_detect_crisis_is_pure() -> None:
    """Sin estado entre llamadas: una señal no deja marcado al mensaje siguiente."""
    assert detect_crisis("me quiero matar") is CrisisSignal.SUICIDIO
    assert detect_crisis("hola, ¿me ayudás con el TP?") is None
    assert detect_crisis("me quiero matar") is CrisisSignal.SUICIDIO
