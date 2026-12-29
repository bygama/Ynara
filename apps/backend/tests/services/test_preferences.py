"""Tests puros (sin DB) de ``app/services/preferences.py`` (B6, B7, B9).

El merge de ``PreferencesPatch`` sobre ``users.preferences`` y los lectores tipados que
usan el chat (``memory_paused``) y la voz (``voice_speed``). La columna es un dict libre:
los lectores tienen que tolerar filas viejas (``{}``) o valores raros sin fallar.
"""

from __future__ import annotations

from datetime import time

import pytest

from app.schemas.user import PreferencesPatch
from app.services.preferences import (
    daily_brief_time,
    events_lead_minutes,
    memory_paused,
    merge_preferences,
    notify_enabled,
    voice_speed,
)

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


class TestNotifyPreferences:
    """``notify_reminders`` / ``notify_events`` / ``notify_daily`` (ADR-042)."""

    def test_patch_saves_only_what_comes(self) -> None:
        merged = merge_preferences(
            {"notify_events": False, "theme": "dark"}, _patch(notify_daily=False)
        )
        assert merged == {"notify_events": False, "theme": "dark", "notify_daily": False}

    def test_an_unrelated_patch_does_not_turn_them_back_on(self) -> None:
        merged = merge_preferences({"notify_reminders": False}, _patch(theme="light"))
        assert merged == {"notify_reminders": False, "theme": "light"}

    def test_turning_one_back_on(self) -> None:
        merged = merge_preferences({"notify_reminders": False}, _patch(notify_reminders=True))
        assert merged == {"notify_reminders": True}

    def test_non_boolean_is_rejected(self) -> None:
        with pytest.raises(ValueError, match="notify_events"):
            _patch(notify_events="tal vez")

    @pytest.mark.parametrize(
        ("prefs", "expected"),
        [
            (None, True),
            ({}, True),  # default prendido
            ({"notify_reminders": True}, True),
            ({"notify_reminders": None}, True),
            ({"notify_reminders": "false"}, True),  # solo el booleano apaga
            ({"notify_reminders": False}, False),
            ({"notify_events": False}, True),  # cada tipo es independiente
        ],
    )
    def test_default_on_and_only_false_turns_off(
        self, prefs: dict[str, object] | None, expected: bool
    ) -> None:
        assert notify_enabled(prefs, "reminders") is expected

    def test_each_kind_reads_its_own_key(self) -> None:
        prefs = {"notify_reminders": True, "notify_events": False, "notify_daily": False}
        assert notify_enabled(prefs, "reminders") is True
        assert notify_enabled(prefs, "events") is False
        assert notify_enabled(prefs, "daily") is False


class TestWhenToNotify:
    """``notify_events_lead_min`` y ``notify_daily_time``: cuándo avisar."""

    @pytest.mark.parametrize("lead", [5, 10, 15, 30, 60])
    def test_saves_and_reads_the_lead(self, lead: int) -> None:
        merged = merge_preferences({}, _patch(notify_events_lead_min=lead))
        assert events_lead_minutes(merged) == lead

    @pytest.mark.parametrize("at", ["05:00", "07:05", "11:55"])
    def test_saves_and_reads_the_time(self, at: str) -> None:
        merged = merge_preferences({}, _patch(notify_daily_time=at))
        assert merged == {"notify_daily_time": at}
        assert daily_brief_time(merged) == time.fromisoformat(at)

    @pytest.mark.parametrize(
        "fields",
        [
            {"notify_events_lead_min": 0},
            {"notify_events_lead_min": 20},
            {"notify_events_lead_min": True},
            {"notify_events_lead_min": "10"},
            {"notify_daily_time": "04:55"},
            {"notify_daily_time": "12:00"},
            {"notify_daily_time": "08:33"},
            {"notify_daily_time": "8:30"},
            {"notify_daily_time": "08:30\n"},
        ],
    )
    def test_other_values_are_rejected(self, fields: dict[str, object]) -> None:
        with pytest.raises(ValueError, match="notify_"):
            _patch(**fields)

    @pytest.mark.parametrize(
        "prefs",
        [
            None,
            {},
            {"notify_events_lead_min": None, "notify_daily_time": None},
            {"notify_events_lead_min": "60", "notify_daily_time": 830},
            {"notify_events_lead_min": 7, "notify_daily_time": "25:00"},
            {"notify_events_lead_min": [60], "notify_daily_time": "08:30\n"},
        ],
    )
    def test_without_a_valid_value_they_stay_as_always(
        self, prefs: dict[str, object] | None
    ) -> None:
        assert events_lead_minutes(prefs) == 10
        assert daily_brief_time(prefs) == time(8, 30)
