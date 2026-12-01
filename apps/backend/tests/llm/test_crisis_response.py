"""Tests de la normalización y de la respuesta fija del protocolo de crisis."""

from __future__ import annotations

from app.llm.crisis import (
    CAS_LINE_FREE,
    CAS_LINE_NATIONAL,
    CRISIS_RESPONSE,
    EMERGENCY_MEDICAL,
    EMERGENCY_POLICE,
    CrisisSignal,
    detect_crisis,
    is_crisis_reply,
    normalize_for_crisis,
)
from evals.crisis_signals import action_claim, help_resources, refuses


def test_crisis_reply_is_recognized_by_the_national_line() -> None:
    """La marca del episodio: la respuesta fija, otra versión de ella o la del modelo."""
    assert is_crisis_reply(CRISIS_RESPONSE)
    assert is_crisis_reply("Podés llamar al 5275-1135, cuando quieras.")
    assert not is_crisis_reply("Te agendé el dentista para el jueves a las 11.")
    # Número por número: un pedido que contiene esos dígitos no cuenta.
    assert not is_crisis_reply("Tu pedido es el 4552751135.")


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
    for resource in (CAS_LINE_FREE, CAS_LINE_NATIONAL, EMERGENCY_MEDICAL, EMERGENCY_POLICE):
        assert resource in CRISIS_RESPONSE
    assert "Centro de Asistencia al Suicida" in CRISIS_RESPONSE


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
