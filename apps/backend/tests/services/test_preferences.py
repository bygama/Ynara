"""Tests puros (sin DB) de ``app/services/preferences.py`` (B6, B7, B9).

El merge de ``PreferencesPatch`` sobre ``users.preferences`` y los lectores tipados que
usan el chat (``memory_paused``) y la voz (``voice_speed``). La columna es un dict libre:
los lectores tienen que tolerar filas viejas (``{}``) o valores raros sin fallar.
"""

from __future__ import annotations

import pytest

from app.schemas.user import PreferencesPatch
from app.services.preferences import memory_paused, merge_preferences, voice_speed

_ONBOARDED = {
    "interested_modes": ["productividad", "estudio"],
    "a11y": {"text_size": "md", "high_contrast": False, "motion": "auto"},
}


def _patch(**fields: object) -> PreferencesPatch:
    return PreferencesPatch.model_validate(fields)


class TestMergePreferences:
    def test_keeps_interested_modes_and_untouched_keys(self) -> None:
        merged = merge_preferences(_ONBOARDED, _patch(theme="dark"))
        assert merged == {**_ONBOARDED, "theme": "dark"}

    def test_merges_a11y_field_by_field(self) -> None:
        merged = merge_preferences(_ONBOARDED, _patch(a11y={"text_size": "lg"}))
        assert merged["a11y"] == {"text_size": "lg", "high_contrast": False, "motion": "auto"}
        assert merged["interested_modes"] == ["productividad", "estudio"]

    def test_a11y_on_an_account_without_a11y_is_completed(self) -> None:
        """Sin ``a11y`` guardado, el merge parte de los defaults: nunca queda a medias."""
        merged = merge_preferences({}, _patch(a11y={"high_contrast": True}))
        assert merged == {"a11y": {"text_size": "md", "high_contrast": True, "motion": "auto"}}

    def test_null_means_do_not_touch(self) -> None:
        current = {**_ONBOARDED, "theme": "dark", "memory_paused": True}
        merged = merge_preferences(current, _patch(theme=None, memory_paused=None))
        assert merged == current

    def test_false_is_a_real_value(self) -> None:
        """``False`` no es «no tocar»: despausar la memoria tiene que guardarse."""
        merged = merge_preferences({"memory_paused": True}, _patch(memory_paused=False))
        assert merged == {"memory_paused": False}

    def test_returns_a_new_dict(self) -> None:
        """La columna JSONB no es mutable-tracked: el merge no puede tocar el original."""
        current = {"a11y": {"text_size": "md"}}
        merged = merge_preferences(current, _patch(a11y={"text_size": "sm"}, hands_free=True))
        assert current == {"a11y": {"text_size": "md"}}
        assert merged is not current

    def test_none_current(self) -> None:
        assert merge_preferences(None, _patch(voice_speed=1.1)) == {"voice_speed": 1.1}

    def test_all_fields(self) -> None:
        merged = merge_preferences(
            {},
            _patch(
                theme="system",
                hands_free=True,
                speak_replies=False,
                voice_speed=0.9,
                memory_paused=True,
            ),
        )
        assert merged == {
            "theme": "system",
            "hands_free": True,
            "speak_replies": False,
            "voice_speed": 0.9,
            "memory_paused": True,
        }


class TestMemoryPaused:
    @pytest.mark.parametrize(
        ("prefs", "expected"),
        [
            (None, False),
            ({}, False),
            ({"memory_paused": False}, False),
            ({"memory_paused": "true"}, False),  # solo el booleano cuenta.
            ({"memory_paused": 1}, False),
            ({"memory_paused": True}, True),
        ],
    )
    def test_only_true_pauses(self, prefs: dict[str, object] | None, expected: bool) -> None:
        assert memory_paused(prefs) is expected


class TestVoiceSpeed:
    @pytest.mark.parametrize(
        ("prefs", "expected"),
        [
            (None, None),
            ({}, None),
            ({"voice_speed": None}, None),
            ({"voice_speed": "1.2"}, None),
            ({"voice_speed": True}, None),  # un bool no es una velocidad.
            ({"voice_speed": float("nan")}, None),
            ({"voice_speed": 1}, 1.0),
            ({"voice_speed": 1.15}, 1.15),
            ({"voice_speed": 5}, 1.3),  # tope arriba.
            ({"voice_speed": 0.1}, 0.8),  # tope abajo.
        ],
    )
    def test_reads_and_caps(self, prefs: dict[str, object] | None, expected: float | None) -> None:
        assert voice_speed(prefs) == expected
