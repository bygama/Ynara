"""Tests Pydantic puros (sin DB) de ``ReminderPatch`` (B4: el estado ``done``).

``done`` lo pone la persona al tocar el recordatorio en Hoy y se deshace volviendo a
``pending``; ``sent`` sigue siendo solo del scheduler (422).
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.enums import ReminderStatus
from app.schemas.reminder import ReminderCreate, ReminderPatch


@pytest.mark.parametrize("value", ["pending", "cancelled", "done"])
def test_settable_statuses(value: str) -> None:
    patch = ReminderPatch.model_validate({"status": value})
    assert patch.status is ReminderStatus(value)


def test_sent_is_not_settable() -> None:
    with pytest.raises(ValidationError) as exc_info:
        ReminderPatch.model_validate({"status": "sent"})
    assert exc_info.value.errors()[0]["type"] == "reminder_status_not_settable"


def test_done_is_a_status_value() -> None:
    assert ReminderStatus.DONE.value == "done"


def test_a_null_character_in_the_text_is_a_422() -> None:
    body = {"text": "agua\x00", "remind_at": "2026-12-30T15:00:00Z"}
    for model in (ReminderCreate, ReminderPatch):
        with pytest.raises(ValidationError, match="text_nul"):
            model.model_validate(body)
