"""Redacción de los hechos semánticos que siembra el onboarding (sin DB).

Memoria muestra cada recuerdo como una cita que Ynara le dice a la persona, así que
los hechos del seed van en segunda persona con voseo, nunca «el usuario…». Los tests
de ``tests/api/test_onboarding_memory_seed.py`` solo chequean substrings de lo que
cargó la persona (y se saltean sin ``TEST_DATABASE_URL``); estos fijan la plantilla.
"""

from __future__ import annotations

from app.schemas.onboarding import AboutYou, OnboardingIntake
from app.services.onboarding_seed import _about_facts, _mood_fact, _semantic_facts


def test_mood_fact_with_moods_only() -> None:
    assert _mood_fact(["tranqui", " con sueño "], None) == (
        "Cuando arrancaste el onboarding te sentías: tranqui, con sueño."
    )


def test_mood_fact_with_free_text_only() -> None:
    assert _mood_fact([], "  con energía  ") == (
        "Cuando arrancaste el onboarding me contaste cómo te sentías."
        " En tus palabras: “con energía”."
    )


def test_mood_fact_with_moods_and_free_text() -> None:
    assert _mood_fact(["tranqui"], "arrancando el día") == (
        "Cuando arrancaste el onboarding te sentías: tranqui. En tus palabras: “arrancando el día”."
    )


def test_mood_fact_without_signal_is_none() -> None:
    assert _mood_fact([" ", ""], "   ") is None
    assert _mood_fact([], None) is None


def test_about_facts_one_per_field() -> None:
    about = AboutYou(
        study_what="ingeniería",
        work_what="freelance",
        purpose="organizarme",
        interests="música, running",
    )
    assert _about_facts(about) == [
        "Estudiás ingeniería.",
        "Trabajás en freelance.",
        "Querés usar Ynara para organizarme.",
        "Te interesan: música, running.",
    ]


def test_about_facts_skips_empty_fields() -> None:
    assert _about_facts(None) == []
    assert _about_facts(AboutYou(study_what="física")) == ["Estudiás física."]


def test_semantic_facts_never_in_third_person() -> None:
    intake = OnboardingIntake.model_validate(
        {
            "display_name": "Ana",
            "interested_modes": ["estudio"],
            "a11y": {"text_size": "md", "high_contrast": False, "motion": "auto"},
            "mood": ["tranqui"],
            "mood_free_text": "arrancando el día",
            "about": {
                "study_what": "ingeniería",
                "work_what": "freelance",
                "purpose": "organizarme",
                "interests": "música",
            },
        }
    )
    facts = _semantic_facts(intake)
    assert len(facts) == 5
    for fact in facts:
        assert "usuario" not in fact.lower()
