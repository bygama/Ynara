"""Schemas del export completo de la cuenta (UNIT, sin DB).

Fijan el contrato de privacidad del envelope: qué campos existen y cuáles no pueden
aparecer nunca (token de push, hash de contraseña, flag de admin, marca interna de los
turnos). Datos sintéticos.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from app.enums import DevicePlatform, TurnRole
from app.schemas.account_export import (
    AccountDeviceExport,
    AccountExport,
    AccountSessionExport,
    AccountTurnExport,
)
from app.schemas.conversation_turn import ConversationTurnOut
from app.schemas.memory_api import MemoryExport
from app.schemas.user import UserOut
from app.services.account_export import device_entry, turn_entry

_NOW = datetime(2026, 11, 20, 12, 0, tzinfo=UTC)


def test_envelope_campos_de_primer_nivel() -> None:
    assert set(AccountExport.model_fields) == {
        "version",
        "exported_at",
        "profile",
        "memory",
        "sessions",
        "turns",
        "events",
        "tasks",
        "reminders",
        "devices",
        "google_calendar",
    }
    # La memoria es el mismo contrato que GET /v1/memory/export.
    assert AccountExport.model_fields["memory"].annotation is MemoryExport
    assert AccountExport.model_fields["profile"].annotation is UserOut


def test_perfil_sin_secretos() -> None:
    assert "password_hash" not in UserOut.model_fields
    assert "is_admin" not in UserOut.model_fields


def test_sesion_solo_ciclo_de_vida() -> None:
    assert set(AccountSessionExport.model_fields) == {"id", "mode", "started_at", "ended_at"}


def test_device_sin_token() -> None:
    assert "token" not in AccountDeviceExport.model_fields
    with pytest.raises(ValidationError):
        AccountDeviceExport.model_validate(
            {
                "id": str(uuid.uuid4()),
                "platform": "ios",
                "token": "token-sintetico",
                "last_seen_at": "2026-11-20T12:00:00Z",
            },
            strict=False,
        )


def test_device_entry_descarta_el_token() -> None:
    device_id = uuid.uuid4()
    entry = device_entry(
        {
            "id": str(device_id),
            "platform": "web",
            "token": "token-sintetico",
            "last_seen_at": "2026-11-20T12:00:00Z",
        }
    )
    assert entry.id == device_id
    assert entry.platform is DevicePlatform.WEB
    assert "token-sintetico" not in entry.model_dump_json()


def test_turn_entry_sin_user_id_ni_marca_interna() -> None:
    turn = ConversationTurnOut(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        session_id=uuid.uuid4(),
        role=TurnRole.MODEL,
        content="respuesta sintetica",
        seq=1,
        created_at=_NOW,
        updated_at=_NOW,
    )
    entry = turn_entry(turn)
    assert set(AccountTurnExport.model_fields) == {
        "id",
        "session_id",
        "role",
        "content",
        "seq",
        "created_at",
    }
    assert entry.content == "respuesta sintetica"
    assert entry.session_id == turn.session_id
